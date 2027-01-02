'use strict';

// What the bot's GitHub-to-Discord feeds share: a timer, one run at a time, and GitHub and Discord calls that respect
// rate limits and never send a Discord post twice.

const { discord, explain, USER_AGENT } = require('./discord-api');

const GITHUB = 'https://api.github.com';
const TIMEOUT_MS = 10_000;
const DISCORD_RETRIES = 3;

/** A rate limit or a temporary failure: the run stops and nothing is asked again before `at`. */
class RetryLater extends Error {
  constructor(message, at = 0) {
    super(message);
    this.at = at;
  }
}

/** Discord's answer to a call that failed, with its HTTP status. */
class DiscordError extends Error {
  constructor(status, data, permissions) {
    super(status === 403 ? permissions : explain(status, data));
    this.status = status;
  }
}

/** GitHub text is shown as plain text: no masked links, formatting, headings or small print from a description or a title. */
const plain = (text) => text.replace(/[\\`*_~|>[\]()]/g, '\\$&').replace(/^(\s*-?)#/gm, '$1\\#');

/** A feed does its work in `pass()`, which may throw: the failure is logged and the next run tries again. */
class Feed {
  /**
   * @param {object} options
   * @param {string} options.name Starts every log line.
   * @param {string} options.permissions What to say when Discord refuses for a missing permission.
   * @param {string} options.token The bot token.
   * @param {string} [options.githubToken] Any GitHub token; no permissions needed.
   * @param {number} options.intervalMs Time between runs.
   * now, sleep and log are injectable for tests.
   */
  constructor(options) {
    this.name = options.name;
    this.permissions = options.permissions;
    this.token = options.token;
    this.githubToken = options.githubToken;
    this.intervalMs = options.intervalMs;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.log = options.log ?? ((...args) => console.log(new Date().toISOString(), ...args));
    /** The API base Discord last answered from. Posts go there only, once. */
    this.base = undefined;
    this.notBefore = 0;
    this.running = false;
    this.timer = null;
  }

  start() {
    this.run();
    this.timer = setInterval(() => this.run(), this.intervalMs);
  }

  stop() {
    clearInterval(this.timer);
  }

  /** Runs one pass unless one is running or a rate limit says to wait. Never throws. */
  async run() {
    if (this.running || this.now() < this.notBefore) return;
    this.running = true;
    try {
      await this.pass();
    } catch (error) {
      if (error instanceof RetryLater) this.notBefore = error.at;
      this.log(`${this.name}: ${error.message} Trying again ${error.at > this.now() ? `after ${new Date(error.at).toISOString()}` : 'on the next run'}.`);
    } finally {
      this.running = false;
    }
  }

  /**
   * A Discord call that waits out rate limits and throws DiscordError on any other failure. Only reads fall back to
   * the second API base; a write is sent once, to the base that answered last, so a lost answer is never replayed.
   */
  async api(method, path, body) {
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await discord(method, path, { token: this.token, body, base: method === 'GET' ? undefined : this.base });
      } catch (error) {
        throw new RetryLater(error.message);
      }
      this.base = res.base;
      if (res.ok) return res.data;
      if (res.status === 429 && attempt < DISCORD_RETRIES) {
        await this.sleep(Math.ceil((Number(res.data.retry_after) || 5) * 1000));
        continue;
      }
      if (res.status >= 500) throw new RetryLater(explain(res.status, res.data));
      throw new DiscordError(res.status, res.data, this.permissions);
    }
  }

  async github(path, accept = 'application/vnd.github+json') {
    let res;
    try {
      res = await fetch(`${GITHUB}${path}`, {
        headers: { Accept: accept, 'User-Agent': USER_AGENT, ...(this.githubToken && { Authorization: `Bearer ${this.githubToken}` }) },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new RetryLater(`GitHub could not be reached (${error.cause?.code ?? error.name}).`);
    }
    if (res.ok || res.status === 404) return res;
    const retryAfter = Number(res.headers.get('retry-after'));
    const reset = Number(res.headers.get('x-ratelimit-reset'));
    const limited = res.status === 429 || retryAfter > 0 || res.headers.get('x-ratelimit-remaining') === '0';
    if (!limited && res.status === 451 && path.endsWith('/readme')) return res;
    const at = retryAfter > 0 ? this.now() + retryAfter * 1000 : limited && reset > 0 ? reset * 1000 : 0;
    throw new RetryLater(limited ? 'GitHub rate limit reached.' : `GitHub answered HTTP ${res.status}.`, at);
  }
}

module.exports = { Feed, RetryLater, DiscordError, plain, TIMEOUT_MS };
