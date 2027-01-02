'use strict';

const assert = require('node:assert/strict');
const { test, afterEach } = require('node:test');
const { isSetupCommand, runSetup, readSetupConfig } = require('../src/setup-command');
const { discord } = require('../src/discord-api');

const GUILD = '900000000000000010';
const OWNER = '900000000000000011';
const BOT = '900000000000000012';
const CHANNEL = '900000000000000013';
const setup = readSetupConfig({ SETUP_GUILD_ID: GUILD, SETUP_USER_IDS: OWNER });
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.DISCORD_API;
});

const command = (content, overrides = {}) => ({
  id: '900000000000000001',
  guild_id: GUILD,
  channel_id: CHANNEL,
  author: { id: OWNER },
  content,
  ...overrides,
});

test('only configured users can run setup in the configured server', () => {
  assert.equal(isSetupCommand(command('!setup'), BOT, setup), true);
  assert.equal(isSetupCommand(command('  !SETUP '), BOT, setup), true);
  assert.equal(isSetupCommand(command(`<@${BOT}> setup`), BOT, setup), true);
  assert.equal(isSetupCommand(command(`<@!${BOT}>setup`), BOT, setup), true);
  assert.equal(isSetupCommand(command('!setup', { author: { id: '111111111111111111' } }), BOT, setup), false);
  assert.equal(isSetupCommand(command('!setup', { author: { id: OWNER, bot: true } }), BOT, setup), false);
  assert.equal(isSetupCommand(command('!setup', { guild_id: '999999999999999999' }), BOT, setup), false);
  assert.equal(isSetupCommand(command('!setup', { guild_id: undefined }), BOT, setup), false);
  assert.equal(isSetupCommand(command('!setup please'), BOT, setup), false);
  assert.equal(isSetupCommand(command('setup'), BOT, setup), false);
  assert.equal(isSetupCommand(command('', { author: { id: OWNER } }), BOT, setup), false);
});

test('accepts multiple setup users and has no default allowlist', () => {
  const secondUser = '900000000000000014';
  const config = readSetupConfig({ SETUP_GUILD_ID: GUILD, SETUP_USER_IDS: `${OWNER}, ${secondUser}` });
  assert.deepEqual(config, { guildId: GUILD, users: new Set([OWNER, secondUser]) });
  assert.equal(isSetupCommand(command('!setup', { author: { id: secondUser } }), BOT, config), true);
  for (const value of [`${OWNER},`, `,${OWNER}`, `${OWNER},,${secondUser}`]) {
    const parsed = readSetupConfig({ SETUP_GUILD_ID: GUILD, SETUP_USER_IDS: value });
    assert.equal(parsed.users.has(OWNER), true, value);
  }
  assert.equal(readSetupConfig({}), null);
  assert.equal(isSetupCommand(command('!setup'), BOT, readSetupConfig({})), false);
});

test('rejects incomplete or malformed setup configuration', () => {
  const message = /Set SETUP_GUILD_ID.*SETUP_USER_IDS/;
  assert.throws(() => readSetupConfig({ SETUP_GUILD_ID: GUILD }), message);
  assert.throws(() => readSetupConfig({ SETUP_USER_IDS: OWNER }), message);
  assert.throws(() => readSetupConfig({ SETUP_GUILD_ID: 'server-name', SETUP_USER_IDS: OWNER }), message);
  assert.throws(() => readSetupConfig({ SETUP_GUILD_ID: GUILD, SETUP_USER_IDS: `${OWNER}, invalid` }), message);
  assert.throws(() => readSetupConfig({ SETUP_GUILD_ID: GUILD, SETUP_USER_IDS: ',' }), message);
});

/** Discord's side: records every call and answers like the API. */
function mockDiscord({ post = () => Response.json({ id: 'new-message' }), history = [] } = {}) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const u = new URL(url);
    calls.push({ method: init.method, path: u.pathname + u.search, body: init.body, auth: init.headers.Authorization });
    if (init.method === 'POST' && init.body instanceof FormData) return post();
    if (init.method === 'POST') return Response.json({ id: 'reply' });
    if (init.method === 'GET') return Response.json(history);
    if (init.method === 'DELETE') return new Response(null, { status: 204 });
    throw new Error(`unexpected ${init.method} ${url}`);
  };
  return calls;
}

const roleMessage = (id, author = BOT, custom = 'bmt_verify') => ({
  id,
  author: { id: author },
  components: [{ type: 1, components: [{ type: 2, custom_id: custom }] }],
});

test('!setup posts the card with its banner, removes older role messages and the command', async () => {
  const calls = mockDiscord({
    history: [
      { id: 'new-message', author: { id: BOT }, components: [] },
      roleMessage('old-two-buttons'),
      roleMessage('old-v2', BOT, 'bmt_roles'),
      roleMessage('someone-elses', '111111111111111111'),
      { id: 'bot-chat', author: { id: BOT }, components: [] },
    ],
  });
  const result = await runSetup(command('!setup'), { token: 't', botId: BOT, log: () => {} });
  assert.deepEqual(result, { ok: true, id: 'new-message', removed: 2 });

  const post = calls[0];
  assert.equal(post.method, 'POST');
  assert.equal(post.path, `/api/v10/channels/${CHANNEL}/messages`);
  assert.equal(post.auth, 'Bot t');
  const payload = JSON.parse(post.body.get('payload_json'));
  assert.equal(payload.flags, 1 << 15);
  assert.equal(post.body.get('files[0]').name, 'roles-banner.gif');
  assert.ok(post.body.get('files[0]').size > 10_000);

  const deleted = calls.filter((c) => c.method === 'DELETE').map((c) => c.path.split('/').pop());
  assert.deepEqual(deleted, ['old-two-buttons', 'old-v2', '900000000000000001']);
});

test('a history failure is logged and setup still removes the command', async () => {
  const logs = [];
  const calls = [];
  globalThis.fetch = async (url, { method }) => {
    calls.push(method);
    if (method === 'POST') return Response.json({ id: 'new-message' });
    if (method === 'GET') return Response.json({ code: 50013 }, { status: 403 });
    return new Response(null, { status: 204 });
  };
  const result = await runSetup(command('!setup'), { token: 't', botId: BOT, log: (line) => logs.push(line) });
  assert.deepEqual(result, { ok: true, id: 'new-message', removed: 0 });
  assert.deepEqual(calls, ['POST', 'GET', 'DELETE']);
  assert.match(logs[0], /history.*Missing permission \(code 50013\)/);
});

test('setup logs failed deletions separately and counts only the cards removed', async () => {
  const logs = [];
  globalThis.fetch = async (url, { method }) => {
    if (method === 'POST') return Response.json({ id: 'new-message' });
    if (method === 'GET') return Response.json([roleMessage('old'), roleMessage('other')]);
    if (url.endsWith('/old')) return Response.json({ code: 10008 }, { status: 404 });
    if (url.endsWith('/other')) return new Response(null, { status: 204 });
    throw new TypeError('fetch failed', { cause: { code: 'ETIMEDOUT' } });
  };
  const result = await runSetup(command('!setup'), { token: 't', botId: BOT, log: (line) => logs.push(line) });
  assert.deepEqual(result, { ok: true, id: 'new-message', removed: 1 });
  assert.match(logs[0], /role message old.*Not found \(code 10008\)/);
  assert.match(logs[1], /command.*ETIMEDOUT/);
  assert.equal(logs.length, 3); // Two failures and the posting summary.
});

test('a failed post is explained in the channel and nothing is deleted', async () => {
  const calls = mockDiscord({ post: () => Response.json({ code: 50013, message: 'Missing Permissions' }, { status: 403 }) });
  const result = await runSetup(command('!setup'), { token: 't', botId: BOT, log: () => {} });
  assert.equal(result.ok, false);
  assert.match(result.reason, /Missing permission \(code 50013\).*Attach Files/);
  const reply = calls.find((c) => c.method === 'POST' && !(c.body instanceof FormData));
  const body = JSON.parse(reply.body);
  assert.match(body.content, /^Setup failed\. Missing permission/);
  assert.deepEqual(body.message_reference.message_id, '900000000000000001');
  assert.deepEqual(body.allowed_mentions, { parse: [] });
  assert.equal(calls.filter((c) => c.method === 'DELETE').length, 0);
});

test('falls back to canary.discord.com when discord.com cannot be reached, not when it answers', async () => {
  const hosts = [];
  globalThis.fetch = async (url) => {
    hosts.push(new URL(url).host);
    if (new URL(url).host === 'discord.com') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ETIMEDOUT' } });
    return Response.json({ id: 'x' });
  };
  const res = await discord('GET', '/users/@me', { token: 't' });
  assert.equal(res.ok, true);
  assert.deepEqual(hosts, ['discord.com', 'canary.discord.com']);

  hosts.length = 0;
  globalThis.fetch = async (url) => {
    hosts.push(new URL(url).host);
    return Response.json({ message: '401: Unauthorized', code: 0 }, { status: 401 });
  };
  const rejected = await discord('GET', '/users/@me', { token: 't' });
  assert.equal(rejected.status, 401);
  assert.deepEqual(hosts, ['discord.com']);

  globalThis.fetch = async () => {
    throw new TypeError('fetch failed');
  };
  await assert.rejects(discord('GET', '/users/@me', { token: 't' }), /Could not reach Discord/);
});
