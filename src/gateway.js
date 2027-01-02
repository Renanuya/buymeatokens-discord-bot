'use strict';

// Keeps the bot online and dispatches message events. The website receives role button interactions over HTTP.
//
// Discord resets the bot token if an app uses up its 1000 identifies in 24 hours, and that token also grants the
// roles on the site. So this never identifies in a tight loop: it resumes whenever it can, spaces identifies out,
// backs off on failures, and checks the remaining budget before every identify.

const { name } = require('../package.json');
const { USER_AGENT } = require('./discord-api');

const DEFAULT_API = 'https://discord.com/api/v10';
const OP = { DISPATCH: 0, HEARTBEAT: 1, IDENTIFY: 2, PRESENCE: 3, RESUME: 6, RECONNECT: 7, INVALID_SESSION: 9, HELLO: 10, ACK: 11 };
/** Closes after which connecting again can't help until someone fixes the token or the app. */
const FATAL_CLOSE = new Set([4004, 4010, 4011, 4012, 4013, 4014]);
/** Closed for asking for an intent the app hasn't enabled in the Developer Portal. */
const DISALLOWED_INTENTS = 4014;
/** Privileged: needs "Message Content Intent" on in the Developer Portal. */
const MESSAGE_CONTENT = 1 << 15;
/** Closes after which the session is gone and the next connection must identify. */
const NO_RESUME_CLOSE = new Set([4007, 4009]);
/** Identifies left in the 24-hour budget below which we wait for it to reset instead. */
const MIN_IDENTIFIES_LEFT = 25;
const IDENTIFY_SPACING_MS = 5_500;
const MAX_BACKOFF_MS = 10 * 60_000;
const FATAL_RETRY_MS = 30 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;
const HELLO_TIMEOUT_MS = 20_000;
/** Time each custom status is shown. Discord allows 120 Gateway events a minute, so this is far below the limit. */
const STATUS_INTERVAL_MS = 30_000;

/** Discord reports seconds. Reject delays that would overflow Node's timer and retry immediately. */
function retryDelayMs(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const ms = Math.ceil(Number(value) * 1000);
  return ms > 0 && ms <= 2_147_483_647 ? ms : null;
}

/** A custom status ("Verifying roles · buymeatokens.com"), shown under the bot's name. */
function presence(statusText) {
  return {
    since: null,
    afk: false,
    status: 'online',
    activities: statusText ? [{ type: 4, name: 'Custom Status', state: statusText }] : [],
  };
}

class Gateway {
  /**
   * @param {object} options
   * @param {string} options.token The bot token.
   * @param {string[]} [options.statusTexts] The custom statuses. With more than one, they take turns.
   * Everything else (WebSocket, fetch, timers, random, now, log, api) is injectable for tests.
   */
  constructor(options) {
    this.token = options.token;
    this.statusTexts = options.statusTexts ?? [];
    this.statusIndex = 0;
    this.statusTimer = null;
    this.presence = presence(this.statusTexts[0]);
    /** What to subscribe to. A privileged intent the portal refuses is dropped and the bot stays online without it. */
    this.intents = options.intents ?? 0;
    /** Called with (type, data) for every event; errors in it are logged, never fatal. */
    this.onDispatch = options.onDispatch ?? null;
    this.userId = null;
    this.api = options.api ?? DEFAULT_API;
    this.WebSocket = options.WebSocket ?? globalThis.WebSocket;
    this.fetch = options.fetch ?? globalThis.fetch;
    this.setTimeout = options.setTimeout ?? setTimeout;
    this.clearTimeout = options.clearTimeout ?? clearTimeout;
    this.setInterval = options.setInterval ?? setInterval;
    this.clearInterval = options.clearInterval ?? clearInterval;
    this.random = options.random ?? Math.random;
    this.now = options.now ?? Date.now;
    this.log = options.log ?? ((...args) => console.log(new Date().toISOString(), ...args));

    /** idle, connecting, ready, waiting or stopped. */
    this.state = 'idle';
    this.readySince = null;
    this.ws = null;
    this.seq = null;
    this.sessionId = null;
    this.resumeUrl = null;
    this.failures = 0;
    this.lastIdentify = -Infinity;
    this.identifies = 0;
    this.acked = true;
    this.firstBeat = null;
    this.beats = null;
    this.timer = null;
    this.helloTimer = null;
    this.stopped = false;
  }

  start() {
    this.stopped = false;
    this.connect();
  }

  /** Goes offline cleanly: closing with 1000 ends the session, so the dot turns grey at once. */
  stop() {
    this.stopped = true;
    this.state = 'stopped';
    this.readySince = null;
    this.clearTimeout(this.timer);
    this.stopHelloTimeout();
    this.stopHeartbeat();
    this.clearInterval(this.statusTimer);
    this.statusTimer = null;
    // A 1000 close ends the session on Discord's side, so it can't be resumed afterwards.
    this.forgetSession();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        ws.close(1000);
      } catch {
        // already closed
      }
    }
  }

  canResume() {
    return Boolean(this.sessionId && this.resumeUrl && this.seq !== null);
  }

  forgetSession() {
    this.sessionId = null;
    this.resumeUrl = null;
    this.seq = null;
  }

  later(ms, fn) {
    this.clearTimeout(this.timer);
    this.timer = this.setTimeout(fn, Math.max(0, Math.round(ms)));
  }

  /** ±20%, so a fleet of restarts doesn't line up. */
  jitter(ms) {
    return ms * (0.8 + this.random() * 0.4);
  }

  /** 5 s, 10 s, 20 s … up to 10 minutes. */
  backoff() {
    return Math.min(MAX_BACKOFF_MS, 5_000 * 2 ** Math.min(this.failures, 10));
  }

  async connect() {
    if (this.stopped) return;
    this.state = 'connecting';
    this.readySince = null;
    if (this.canResume()) {
      this.open(this.resumeUrl, true);
      return;
    }

    const wait = this.lastIdentify + IDENTIFY_SPACING_MS - this.now();
    if (wait > 0) {
      this.later(wait, () => this.connect());
      return;
    }

    let info;
    try {
      info = await this.gatewayBot();
    } catch (error) {
      if (this.stopped) return;
      this.state = 'waiting';
      if (error.status === 401) {
        this.log('Discord rejected the bot token. Check DISCORD_BOT_TOKEN; trying again in 30 minutes.');
        this.later(FATAL_RETRY_MS, () => this.connect());
      } else if (error.status === 429) {
        let ms = error.retryAfterMs;
        if (ms == null) {
          this.failures += 1;
          ms = this.jitter(this.backoff());
        }
        this.log(`Rate limited by Discord; trying again in ${Math.round(ms / 1000)} s.`);
        this.later(ms, () => this.connect());
      } else {
        this.failures += 1;
        const ms = this.jitter(this.backoff());
        this.log(`Could not reach Discord (${error.cause?.code ?? error.message}); trying again in ${Math.round(ms / 1000)} s.`);
        this.later(ms, () => this.connect());
      }
      return;
    }
    if (this.stopped) return;

    const limit = info.session_start_limit ?? {};
    if (typeof limit.remaining === 'number' && limit.remaining <= MIN_IDENTIFIES_LEFT) {
      this.state = 'waiting';
      const ms = (Number(limit.reset_after) || 60 * 60_000) + 1000;
      this.log(`Only ${limit.remaining} identifies left today; waiting ${Math.round(ms / 60_000)} min for the limit to reset.`);
      this.later(ms, () => this.connect());
      return;
    }
    this.open(info.url, false);
  }

  async gatewayBot() {
    const res = await this.fetch(`${this.api}/gateway/bot`, {
      headers: {
        Authorization: `Bot ${this.token}`,
        'User-Agent': USER_AGENT,
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      const error = new Error(`GET /gateway/bot returned HTTP ${res.status}`);
      error.status = res.status;
      if (res.status === 429) {
        error.retryAfterMs = retryDelayMs(body?.retry_after) ?? retryDelayMs(res.headers.get('Retry-After'));
      }
      throw error;
    }
    const info = await res.json();
    if (typeof info.url !== 'string' || !info.url.startsWith('wss://')) throw new Error('GET /gateway/bot returned no URL');
    return info;
  }

  open(url, resume) {
    const ws = new this.WebSocket(`${url.replace(/\/+$/, '')}/?v=10&encoding=json`);
    this.ws = ws;
    this.acked = true;
    ws.addEventListener('message', (event) => this.onMessage(ws, event, resume));
    ws.addEventListener('close', (event) => this.onClose(ws, event));
    ws.addEventListener('error', () => {
      // A close event follows; it decides what happens next.
    });
    this.helloTimer = this.setTimeout(() => {
      if (ws !== this.ws) return;
      this.failures += 1;
      const ms = this.jitter(this.backoff());
      this.log(`No Hello from Discord; reconnecting in ${Math.round(ms / 1000)} s.`);
      this.replace(ws, true, ms);
    }, HELLO_TIMEOUT_MS);
  }

  send(ws, payload) {
    if (ws === this.ws && ws.readyState === 1) ws.send(JSON.stringify(payload));
  }

  onMessage(ws, event, resume) {
    if (ws !== this.ws) return;
    let message;
    try {
      message = JSON.parse(typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8'));
    } catch {
      return;
    }

    switch (message.op) {
      case OP.HELLO:
        this.stopHelloTimeout();
        this.startHeartbeat(ws, message.d.heartbeat_interval);
        if (resume) {
          this.send(ws, { op: OP.RESUME, d: { token: this.token, session_id: this.sessionId, seq: this.seq } });
        } else {
          this.lastIdentify = this.now();
          this.identifies += 1;
          this.send(ws, {
            op: OP.IDENTIFY,
            d: {
              token: this.token,
              intents: this.intents,
              properties: { os: process.platform, browser: name, device: name },
              presence: this.presence,
            },
          });
        }
        break;
      case OP.ACK:
        this.acked = true;
        break;
      case OP.HEARTBEAT:
        this.beat(ws);
        break;
      case OP.DISPATCH:
        if (message.s !== null && message.s !== undefined) this.seq = message.s;
        if (message.t === 'READY') {
          this.sessionId = message.d.session_id;
          this.resumeUrl = message.d.resume_gateway_url;
          this.userId = message.d.user?.id ?? null;
          this.ready(`Online as ${message.d.user?.username ?? 'the bot'}.`);
        } else if (message.t === 'RESUMED') {
          this.ready('Resumed the session.');
        }
        if (this.onDispatch && message.t) {
          Promise.resolve()
            .then(() => this.onDispatch(message.t, message.d))
            .catch((error) => this.log(`Event handler failed: ${error.message}`));
        }
        break;
      case OP.RECONNECT:
        this.log('Discord asked for a reconnect; resuming.');
        this.replace(ws, true, this.jitter(1000));
        break;
      case OP.INVALID_SESSION:
      {
        this.failures += 1;
        // Discord asks for a random wait of 1-5 s; a fresh identify also backs off, so a run of invalid sessions
        // can't burn through the daily identify budget.
        const wait = 1000 + this.random() * 4000;
        const ms = message.d === true ? wait : Math.max(wait, this.jitter(this.backoff()));
        this.log(`Session invalidated; ${message.d ? 'resuming' : 'identifying again'} in ${Math.round(ms / 1000)} s.`);
        this.replace(ws, message.d === true, ms);
        break;
      }
      default:
        break;
    }
  }

  ready(text) {
    this.failures = 0;
    this.state = 'ready';
    this.readySince = this.now();
    this.log(text);
    if (this.statusTexts.length > 1) this.statusTimer ??= this.setInterval(() => this.nextStatus(), STATUS_INTERVAL_MS);
  }

  /** Shows the next custom status. While reconnecting it waits, so no status is skipped. */
  nextStatus() {
    if (this.state !== 'ready') return;
    this.statusIndex = (this.statusIndex + 1) % this.statusTexts.length;
    this.presence = presence(this.statusTexts[this.statusIndex]);
    this.send(this.ws, { op: OP.PRESENCE, d: this.presence });
  }

  onClose(ws, event) {
    if (ws !== this.ws) return;
    this.ws = null;
    this.stopHelloTimeout();
    this.stopHeartbeat();
    if (this.stopped) return;
    this.state = 'connecting';
    this.readySince = null;

    const code = event.code;
    if (code === DISALLOWED_INTENTS && this.intents & MESSAGE_CONTENT) {
      this.forgetSession();
      this.intents &= ~MESSAGE_CONTENT;
      this.failures += 1;
      const ms = this.jitter(this.backoff());
      this.log('Message Content Intent is off in the Developer Portal. Mention the bot with "setup" to post the role card.');
      this.later(ms, () => this.connect());
      return;
    }
    if (FATAL_CLOSE.has(code)) {
      this.forgetSession();
      this.state = 'waiting';
      this.log(`Discord closed the connection with ${code} (${event.reason || 'no reason'}); this needs a fix, trying again in 30 minutes.`);
      this.later(FATAL_RETRY_MS, () => this.connect());
      return;
    }
    if (NO_RESUME_CLOSE.has(code)) this.forgetSession();
    this.failures += 1;
    const ms = this.canResume() ? this.jitter(1000 * Math.min(this.failures, 5)) : this.jitter(this.backoff());
    this.log(`Connection closed (${code}); ${this.canResume() ? 'resuming' : 'reconnecting'} in ${Math.round(ms / 1000)} s.`);
    this.later(ms, () => this.connect());
  }

  /** Drops a connection ourselves and connects again after `ms`. 4000 keeps the session resumable. */
  replace(ws, resumable, ms) {
    if (!resumable) this.forgetSession();
    this.ws = null;
    this.stopHelloTimeout();
    this.stopHeartbeat();
    this.state = 'connecting';
    this.readySince = null;
    try {
      ws.close(4000);
    } catch {
      // already closed
    }
    this.later(ms, () => this.connect());
  }

  stopHelloTimeout() {
    this.clearTimeout(this.helloTimer);
    this.helloTimer = null;
  }

  startHeartbeat(ws, interval) {
    this.stopHeartbeat();
    const tick = () => {
      if (ws !== this.ws) return;
      // No answer to the last heartbeat: the connection is a zombie.
      if (!this.acked) {
        this.log('Heartbeat not acknowledged; resuming.');
        this.replace(ws, true, this.jitter(1000));
        return;
      }
      this.beat(ws);
    };
    // The first heartbeat waits a random part of the interval, as Discord asks.
    this.firstBeat = this.setTimeout(() => {
      tick();
      this.beats = this.setInterval(tick, interval);
    }, interval * this.random());
  }

  beat(ws) {
    this.acked = false;
    this.send(ws, { op: OP.HEARTBEAT, d: this.seq });
  }

  stopHeartbeat() {
    this.clearTimeout(this.firstBeat);
    this.clearInterval(this.beats);
    this.firstBeat = null;
    this.beats = null;
  }
}

module.exports = { Gateway, presence, MIN_IDENTIFIES_LEFT, IDENTIFY_SPACING_MS, STATUS_INTERVAL_MS, MESSAGE_CONTENT };
