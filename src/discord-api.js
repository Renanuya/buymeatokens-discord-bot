'use strict';

// What the scripts share: the token (from the environment or the repo's .env), Discord's REST API with a fallback
// for networks that block discord.com, and plain-language explanations of Discord's errors.

const { existsSync } = require('node:fs');
const { join } = require('node:path');
const { repository, version } = require('../package.json');

const APIS = ['https://discord.com/api/v10', 'https://canary.discord.com/api/v10'];
const TIMEOUT_MS = 10_000;
/** For a card with pictures: the role card's GIF is almost 10 MB, which a slow line needs time for. */
const UPLOAD_TIMEOUT_MS = 60_000;
const USER_AGENT = `DiscordBot (${repository.url}, ${version})`;

/** Loads <repo>/.env when there is one. Variables already set in the environment win. */
function loadEnv() {
  const file = join(__dirname, '..', '.env');
  if (existsSync(file) && typeof process.loadEnvFile === 'function') process.loadEnvFile(file);
}

/** The bot token, forgiving a pasted "Bot " prefix or quotes. Null when it is missing. */
function botToken() {
  const raw = (process.env.DISCORD_BOT_TOKEN ?? '').trim().replace(/^['"]|['"]$/g, '').replace(/^Bot\s+/i, '');
  return raw || null;
}

/** DISCORD_API when set, otherwise discord.com and then canary.discord.com (reachable where discord.com is blocked). */
function readApiBases(env = process.env) {
  const raw = (env.DISCORD_API ?? '').trim();
  if (!raw) return APIS;

  let url = null;
  try {
    url = new URL(raw);
  } catch {
    // Reported with the setting's name below.
  }
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
    throw new Error('DISCORD_API must be a valid http: or https: address, like https://discord.com/api/v10.');
  }
  return [url.toString().replace(/\/+$/, '')];
}

/**
 * One REST call. Tries each API base in turn, but only moves on when a base can't be reached at all: an HTTP error is
 * Discord's answer and is returned as is. Throws when no base answers.
 *
 * Pass `base` (the base an earlier call was answered from) for a call that must not be sent twice: it is tried there
 * once, because a call that timed out may still have gone through.
 */
async function discord(method, path, { token, body, base: only } = {}) {
  const failures = [];
  for (const base of only ? [only] : readApiBases()) {
    try {
      const headers = { 'User-Agent': USER_AGENT };
      if (token) headers.Authorization = `Bot ${token}`;
      if (body && !(body instanceof FormData)) headers['Content-Type'] = 'application/json';
      const res = await fetch(`${base}${path}`, {
        method,
        headers,
        body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(body instanceof FormData ? UPLOAD_TIMEOUT_MS : TIMEOUT_MS),
      });
      const data = await res.json().catch(() => ({}));
      return { ok: res.ok, status: res.status, data, base };
    } catch (error) {
      failures.push(`${new URL(base).host}: ${error.cause?.code ?? error.name ?? error.message}`);
    }
  }
  throw new Error(`Could not reach Discord (${failures.join('; ')}).`);
}

/** What a failed answer means and what to do about it. */
function explain(status, data) {
  const code = data && Number.isInteger(data.code) ? ` (code ${data.code})` : '';
  if (status === 401) {
    return 'Discord rejected the token. Check DISCORD_BOT_TOKEN against your app’s bot token in the Developer Portal.';
  }
  if (status === 403) {
    return `Missing permission${code}. In the role channel the bot needs View Channel, Send Messages, Attach Files and Read Message History.`;
  }
  if (status === 404) return `Not found${code}. The channel or the message no longer exists, or the bot can't see it.`;
  if (status === 429) return `Rate limited; try again in ${Math.ceil(Number(data.retry_after) || 5)} s.`;
  if (status === 400) return `Discord refused the message${code}: ${JSON.stringify(data.errors ?? data.message ?? data)}`;
  return `Discord answered HTTP ${status}${code}: ${data?.message ?? ''}`;
}

module.exports = { loadEnv, botToken, readApiBases, discord, explain, USER_AGENT };
