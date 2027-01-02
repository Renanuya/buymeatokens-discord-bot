'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Gateway, MIN_IDENTIFIES_LEFT, IDENTIFY_SPACING_MS, STATUS_INTERVAL_MS } = require('../src/gateway');

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

/** Timers on a clock the test moves by hand. */
function fakeClock() {
  let now = 1_000_000;
  let next = 0;
  const timers = new Map();
  const add = (fn, ms, every) => {
    next += 1;
    timers.set(next, { at: now + Math.max(0, ms), fn, every });
    return next;
  };
  return {
    now: () => now,
    setTimeout: (fn, ms) => add(fn, ms),
    clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, ms) => add(fn, ms, ms),
    clearInterval: (id) => timers.delete(id),
    pending: () => timers.size,
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        const [id, timer] = due;
        now = timer.at;
        if (timer.every) timer.at += timer.every;
        else timers.delete(id);
        await timer.fn();
        await flush();
      }
      now = end;
      await flush();
    },
  };
}

/** WebSockets that the test plays Discord's side of. */
function fakeSockets() {
  const all = [];
  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.sent = [];
      this.readyState = 1;
      this.listeners = {};
      this.closedWith = null;
      all.push(this);
    }

    addEventListener(type, fn) {
      (this.listeners[type] ||= []).push(fn);
    }

    send(data) {
      this.sent.push(JSON.parse(data));
    }

    close(code) {
      this.closedWith = code;
      this.drop(code);
    }

    drop(code, reason = '') {
      if (this.readyState === 3) return;
      this.readyState = 3;
      for (const fn of this.listeners.close ?? []) fn({ code, reason });
    }

    server(message) {
      for (const fn of this.listeners.message ?? []) fn({ data: JSON.stringify(message) });
    }
  }
  return { all, FakeWebSocket, last: () => all[all.length - 1] };
}

function setup({ limits = [], status = 200, statusTexts = ['Verifying roles'] } = {}) {
  const clock = fakeClock();
  const sockets = fakeSockets();
  const requests = [];
  const logs = [];
  const fetch = async (url, init) => {
    requests.push({ url, auth: init.headers.Authorization });
    if (status !== 200) return Response.json({ retry_after: 2 }, { status });
    const remaining = limits.length ? limits.shift() : 1000;
    return Response.json({
      url: 'wss://gateway.discord.gg',
      shards: 1,
      session_start_limit: { total: 1000, remaining, reset_after: 3_600_000, max_concurrency: 1 },
    });
  };
  const gateway = new Gateway({
    token: 'test-token',
    statusTexts,
    WebSocket: sockets.FakeWebSocket,
    fetch,
    random: () => 0.5,
    log: (...args) => logs.push(args.join(' ')),
    ...clock,
  });
  return { gateway, clock, sockets, requests, logs };
}

const HELLO = { op: 10, d: { heartbeat_interval: 40_000 } };
const ready = (s = 1) => ({
  op: 0,
  t: 'READY',
  s,
  d: { session_id: 'session-1', resume_gateway_url: 'wss://resume.discord.gg', user: { username: 'BMT' } },
});

async function online(t) {
  t.gateway.start();
  await flush();
  const ws = t.sockets.last();
  ws.server(HELLO);
  ws.server(ready());
  return ws;
}

test('identifies once with no intents and an online custom status, then heartbeats with the last sequence', async () => {
  const t = setup();
  t.gateway.start();
  await flush();
  assert.equal(t.requests.length, 1);
  assert.equal(t.requests[0].auth, 'Bot test-token');
  const ws = t.sockets.last();
  assert.equal(ws.url, 'wss://gateway.discord.gg/?v=10&encoding=json');

  ws.server(HELLO);
  assert.deepEqual(ws.sent[0].op, 2);
  assert.equal(ws.sent[0].d.token, 'test-token');
  assert.equal(ws.sent[0].d.intents, 0);
  assert.deepEqual(ws.sent[0].d.presence, {
    since: null,
    afk: false,
    status: 'online',
    activities: [{ type: 4, name: 'Custom Status', state: 'Verifying roles' }],
  });

  ws.server(ready(1));
  assert.equal(t.gateway.state, 'ready');
  ws.server({ op: 0, t: 'GUILD_CREATE', s: 2, d: {} });

  await t.clock.advance(20_000); // the first beat waits random() x interval
  assert.deepEqual(ws.sent[1], { op: 1, d: 2 });
  ws.server({ op: 11 });
  await t.clock.advance(40_000);
  assert.deepEqual(ws.sent[2], { op: 1, d: 2 });

  ws.server({ op: 1 }); // Discord may ask for a beat at any time
  assert.deepEqual(ws.sent[3], { op: 1, d: 2 });
});

test('resumes a dropped session on its resume URL without identifying again', async () => {
  const t = setup();
  await online(t);
  t.sockets.last().drop(1006);
  assert.equal(t.gateway.state, 'connecting');
  await t.clock.advance(2_000);

  const ws = t.sockets.last();
  assert.equal(t.sockets.all.length, 2);
  assert.equal(ws.url, 'wss://resume.discord.gg/?v=10&encoding=json');
  ws.server(HELLO);
  assert.deepEqual(ws.sent[0], { op: 6, d: { token: 'test-token', session_id: 'session-1', seq: 1 } });
  ws.server({ op: 0, t: 'RESUMED', s: 2, d: {} });
  assert.equal(t.gateway.state, 'ready');
  assert.equal(t.requests.length, 1);
  assert.equal(t.gateway.identifies, 1);
});

test('retries a silent new connection without spending an identify', async () => {
  const t = setup();
  t.gateway.start();
  await flush();
  const first = t.sockets.last();
  await t.clock.advance(19_999);
  assert.equal(first.closedWith, null);
  await t.clock.advance(1);
  assert.equal(first.closedWith, 4000);
  assert.equal(t.gateway.identifies, 0);
  await t.clock.advance(9_999);
  assert.equal(t.sockets.all.length, 1);
  await t.clock.advance(1);
  assert.equal(t.sockets.all.length, 2);
  assert.equal(t.requests.length, 2);
  const second = t.sockets.last();
  second.server(HELLO);
  assert.equal(second.sent[0].op, 2);
  second.server(ready());
  assert.equal(t.clock.pending(), 1); // only the first heartbeat remains
  await t.clock.advance(20_000);
  assert.equal(second.closedWith, null);
  assert.equal(second.sent[1].op, 1);
});

test('retries a silent resume with backoff and keeps the session resumable', async () => {
  const t = setup();
  const first = await online(t);
  first.drop(1006);
  await t.clock.advance(1_000);
  const silent = t.sockets.last();
  await t.clock.advance(20_000);
  assert.equal(silent.closedWith, 4000);
  await t.clock.advance(19_999);
  assert.equal(t.sockets.all.length, 2);
  assert.equal(t.clock.pending(), 1);
  await t.clock.advance(1);
  const next = t.sockets.last();
  assert.notEqual(next, silent);
  assert.equal(next.url, 'wss://resume.discord.gg/?v=10&encoding=json');
  next.server(HELLO);
  assert.deepEqual(next.sent[0], { op: 6, d: { token: 'test-token', session_id: 'session-1', seq: 1 } });
  assert.equal(t.gateway.identifies, 1);
  assert.equal(t.requests.length, 1);
});

test('clears the Hello timeout on close, replacement and stop', async () => {
  const t = setup();
  t.gateway.start();
  await flush();
  const first = t.sockets.last();
  assert.equal(t.clock.pending(), 1);
  first.drop(1006);
  assert.equal(t.clock.pending(), 1); // reconnect, not the old timeout
  await t.clock.advance(10_000);
  const second = t.sockets.last();
  assert.notEqual(second, first);
  // A reconnect request can replace the socket before Hello arrives.
  second.server({ op: 7, d: null });
  assert.equal(t.clock.pending(), 1);
  await t.clock.advance(1_000);
  assert.notEqual(t.sockets.last(), second);
  assert.equal(t.clock.pending(), 1);
  t.gateway.stop();
  assert.equal(t.clock.pending(), 0);
  await t.clock.advance(60_000);
  assert.equal(t.sockets.all.length, 3);
});

test('treats an unanswered heartbeat as a dead connection and resumes', async () => {
  const t = setup();
  const ws = await online(t);
  await t.clock.advance(20_000); // beat, never acknowledged
  await t.clock.advance(40_000);
  assert.equal(ws.closedWith, 4000);
  await t.clock.advance(2_000);
  const next = t.sockets.last();
  assert.notEqual(next, ws);
  next.server(HELLO);
  assert.equal(next.sent[0].op, 6);
});

test('follows a reconnect request by resuming, and an invalid session by identifying again', async () => {
  const t = setup();
  const first = await online(t);
  first.server({ op: 7, d: null });
  assert.equal(first.closedWith, 4000);
  await t.clock.advance(2_000);
  const second = t.sockets.last();
  second.server(HELLO);
  assert.equal(second.sent[0].op, 6);

  second.server({ op: 9, d: false });
  assert.equal(second.closedWith, 4000);
  await t.clock.advance(15_000);
  assert.equal(t.requests.length, 2);
  const third = t.sockets.last();
  assert.equal(third.url, 'wss://gateway.discord.gg/?v=10&encoding=json');
  third.server(HELLO);
  assert.equal(third.sent[0].op, 2);
});

test('waits for the daily identify budget to reset instead of spending the last of it', async () => {
  const t = setup({ limits: [MIN_IDENTIFIES_LEFT, 900] });
  t.gateway.start();
  await flush();
  assert.equal(t.sockets.all.length, 0);
  assert.equal(t.gateway.state, 'waiting');
  await t.clock.advance(3_600_000);
  assert.equal(t.sockets.all.length, 0);
  await t.clock.advance(2_000);
  assert.equal(t.requests.length, 2);
  assert.equal(t.sockets.all.length, 1);
});

test('spaces identifies out and backs off while sessions keep failing', async () => {
  const t = setup();
  const identifiedAt = [];
  t.gateway.start();
  // Respond before the Hello timeout so this test isolates invalid sessions,
  // rather than mixing them with silent connections.
  for (let i = 0; i < 180; i += 1) {
    await flush();
    const ws = t.sockets.last();
    if (ws && ws.readyState === 1 && ws.sent.length === 0) {
      ws.server(HELLO);
      if (ws.sent[0]?.op === 2) identifiedAt.push(t.clock.now());
      ws.server({ op: 9, d: false });
    }
    await t.clock.advance(10_000);
  }
  // Within 30 minutes of constant failures: a handful of identifies, never closer than the spacing, slowing down.
  assert.ok(identifiedAt.length >= 4 && identifiedAt.length <= 10, `identified ${identifiedAt.length} times`);
  const gaps = identifiedAt.slice(1).map((at, i) => at - identifiedAt[i]);
  assert.ok(gaps.every((gap) => gap >= IDENTIFY_SPACING_MS));
  assert.ok(gaps[gaps.length - 1] >= 5 * 60_000, `last gap ${gaps[gaps.length - 1]}`);
});

test('Gateway connection logs prefer the network cause and preserve other errors', async () => {
  const t = setup();
  t.gateway.fetch = async () => {
    throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } });
  };
  await t.gateway.connect();
  assert.match(t.logs.at(-1), /Could not reach Discord \(ENOTFOUND\)/);
  t.gateway.fetch = async () => { throw new Error('request timed out'); };
  await t.clock.advance(10_000);
  assert.match(t.logs.at(-1), /Could not reach Discord \(request timed out\)/);

  const http = setup({ status: 503 });
  await http.gateway.connect();
  assert.match(http.logs.at(-1), /GET \/gateway\/bot returned HTTP 503/);
});

test('a ready session resets the backoff', async () => {
  const t = setup();
  const ws = await online(t);
  ws.drop(4009); // session timed out: identify again, after a short backoff
  await t.clock.advance(15_000);
  const next = t.sockets.last();
  next.server(HELLO);
  assert.equal(next.sent[0].op, 2);
  next.server(ready());
  assert.equal(t.gateway.failures, 0);
});

test('stops trying for 30 minutes after a fatal close or a rejected token', async () => {
  const t = setup();
  const ws = await online(t);
  ws.drop(4004, 'Authentication failed.');
  assert.equal(t.gateway.state, 'waiting');
  await t.clock.advance(29 * 60_000);
  assert.equal(t.sockets.all.length, 1);
  await t.clock.advance(60_000);
  assert.equal(t.requests.length, 2);

  const rejected = setup({ status: 401 });
  rejected.gateway.start();
  await flush();
  await rejected.clock.advance(29 * 60_000);
  assert.equal(rejected.requests.length, 1);
  assert.match(rejected.logs.join('\n'), /rejected the bot token/);
  await rejected.clock.advance(60_000);
  assert.equal(rejected.requests.length, 2);
  assert.equal(rejected.sockets.all.length, 0);
});

test('Gateway rate limits use the JSON delay before Retry-After, including non-JSON replies', async () => {
  const t = setup();
  const options = { status: 429, headers: { 'Retry-After': '3600' } };
  const replies = [
    Response.json({ retry_after: 1.25 }, options),
    new Response('Too many requests', options),
    Response.json({ retry_after: -1 }, options),
  ];
  const fetch = t.gateway.fetch;
  const attempts = [];
  t.gateway.fetch = (...args) => {
    attempts.push(t.clock.now());
    return replies.shift() ?? fetch(...args);
  };
  await t.gateway.connect();
  for (const delay of [1250, 3_600_000, 3_600_000]) {
    const previous = attempts.at(-1);
    await t.clock.advance(delay);
    assert.equal(attempts.at(-1) - previous, delay);
  }
  assert.equal(t.sockets.all.length, 1);
});

test('Gateway rate limits without a usable delay follow the normal growing backoff', async () => {
  const t = setup();
  const attempts = [];
  t.gateway.fetch = async () => {
    attempts.push(t.clock.now());
    if (attempts.length === 1) return new Response(null, { status: 429 });
    return Response.json({ retry_after: 0 }, { status: 429, headers: { 'Retry-After': 'invalid' } });
  };
  const start = t.clock.now();
  await t.gateway.connect();
  await t.clock.advance(30_000);
  assert.deepEqual(attempts, [start, start + 10_000, start + 30_000]);
});

test('backs off while Discord cannot be reached', async () => {
  const t = setup({ status: 503 });
  t.gateway.start();
  await flush();
  await t.clock.advance(60_000);
  // 10 s, then 20 s, then 40 s: three tries within the first minute, not dozens.
  assert.ok(t.requests.length <= 4, `${t.requests.length} requests`);
});

test('stop() goes offline with 1000 and never reconnects', async () => {
  const t = setup();
  const ws = await online(t);
  t.gateway.stop();
  assert.equal(ws.closedWith, 1000);
  assert.equal(t.gateway.state, 'stopped');
  await t.clock.advance(60 * 60_000);
  assert.equal(t.sockets.all.length, 1);
  assert.equal(t.requests.length, 1);
});

test('never identifies twice within the spacing, even when restarted at once', async () => {
  const t = setup();
  await online(t);
  t.gateway.stop();
  t.gateway.start();
  await flush();
  assert.equal(t.requests.length, 1);
  await t.clock.advance(IDENTIFY_SPACING_MS - 100);
  assert.equal(t.requests.length, 1);
  await t.clock.advance(200);
  assert.equal(t.requests.length, 2);
  t.sockets.last().server(HELLO);
  assert.equal(t.sockets.last().sent[0].op, 2);
});

test('hands events to the handler and remembers the bot id', async () => {
  const t = setup();
  const events = [];
  t.gateway.onDispatch = (type, data) => events.push([type, data]);
  t.gateway.intents = 33280;
  t.gateway.start();
  await flush();
  const ws = t.sockets.last();
  ws.server(HELLO);
  assert.equal(ws.sent[0].d.intents, 33280);
  ws.server({ ...ready(), d: { ...ready().d, user: { id: '900000000000000012', username: 'BMT' } } });
  ws.server({ op: 0, t: 'MESSAGE_CREATE', s: 2, d: { content: '!setup' } });
  await flush();
  assert.equal(t.gateway.userId, '900000000000000012');
  assert.deepEqual(events.map(([type]) => type), ['READY', 'MESSAGE_CREATE']);

  t.gateway.onDispatch = () => {
    throw new Error('boom');
  };
  ws.server({ op: 0, t: 'MESSAGE_CREATE', s: 3, d: {} });
  await flush();
  assert.equal(t.gateway.state, 'ready');
  assert.match(t.logs.join('\n'), /Event handler failed: boom/);
});

test('stays online without Message Content when the portal has it off, instead of waiting 30 minutes', async () => {
  const t = setup();
  t.gateway.intents = 33280; // GUILD_MESSAGES | MESSAGE_CONTENT
  t.gateway.start();
  await flush();
  const first = t.sockets.last();
  first.server(HELLO);
  first.drop(4014, 'Disallowed intent(s).');
  await t.clock.advance(15_000);
  const second = t.sockets.last();
  assert.notEqual(second, first);
  second.server(HELLO);
  assert.equal(second.sent[0].op, 2);
  assert.equal(second.sent[0].d.intents, 512);
  assert.match(t.logs.join('\n'), /Message Content Intent is off/);

  second.drop(4014, 'Disallowed intent(s).'); // still refused without it: a real misconfiguration, so wait
  await t.clock.advance(29 * 60_000);
  assert.equal(t.sockets.all.length, 2);
});

test('custom statuses take turns, wait out a reconnect and stop with the bot', async () => {
  const t = setup({ statusTexts: ['one', 'two', 'three'] });
  const shown = (ws) => ws.sent.filter((m) => m.op === 3).map((m) => m.d.activities[0].state);
  const first = await online(t);
  first.server({ op: 11 });
  assert.equal(first.sent[0].d.presence.activities[0].state, 'one');
  await t.clock.advance(STATUS_INTERVAL_MS);
  first.server({ op: 11 });
  assert.deepEqual(shown(first), ['two']);

  first.drop(1006);
  await t.clock.advance(1_000);
  const second = t.sockets.last();
  await t.clock.advance(18_000); // still no Hello
  second.server(HELLO);
  second.server({ op: 0, t: 'RESUMED', s: 2, d: {} });
  await t.clock.advance(STATUS_INTERVAL_MS);
  second.server({ op: 11 });
  await t.clock.advance(STATUS_INTERVAL_MS);
  assert.deepEqual(shown(second), ['three', 'one']);

  t.gateway.stop();
  assert.equal(t.clock.pending(), 0);
});
