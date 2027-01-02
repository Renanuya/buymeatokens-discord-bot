'use strict';

const assert = require('node:assert/strict');
const { test, afterEach } = require('node:test');
const { SafetyMessage, readSafetyConfig, safetyPayload } = require('../src/safety-message');
const { registerReportCommands } = require('../src/report-commands');
const { OFFICIAL_GUILD_ID } = require('../src/logo');

const CHANNEL = '900000000000000070';
const MODS = '900000000000000040';
const BOT = '900000000000000012';
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.DISCORD_API;
});

function fakeChannel(messages = []) {
  process.env.DISCORD_API = 'https://discord.test/api';
  const writes = [];
  globalThis.fetch = async (input, { method, body }) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith('/users/@me')) return Response.json({ id: BOT });
    if (method === 'GET') return Response.json(messages);
    writes.push({ method, path });
    const { attachments, components } = JSON.parse(body.get('payload_json'));
    const files = attachments.map(({ id }) => body.get(`files[${id}]`));
    assert.deepEqual(files.map(({ name }) => name), ['safety-banner.png', 'safety-report.gif', 'safety-message.gif']);
    assert.ok(files.every(({ size }) => size > 10_000));
    assert.ok(files.reduce((sum, { size }) => sum + size, 0) < 5_000_000, 'small enough to upload quickly');
    const shown = components[0].components.filter(({ type }) => type === 12).map(({ items }) => items[0].media.url);
    assert.deepEqual(shown, files.map(({ name }) => `attachment://${name}`));
    const message = { id: 'card', author: { id: BOT }, ...JSON.parse(body.get('payload_json')) };
    messages.splice(0, messages.length, message, ...messages.filter(({ id }) => id !== 'card'));
    return Response.json(message);
  };
  return writes;
}

const run = () => new SafetyMessage({ token: 't', channelId: CHANNEL, log: () => {} }).run();

test('the card is off by default and needs the tickets forum', () => {
  assert.equal(readSafetyConfig({}), null);
  assert.deepEqual(readSafetyConfig({ SAFETY_CHANNEL_ID: CHANNEL, TICKETS_FORUM_CHANNEL_ID: MODS }), { channelId: CHANNEL });
  assert.throws(() => readSafetyConfig({ SAFETY_CHANNEL_ID: 'safety', TICKETS_FORUM_CHANNEL_ID: MODS }), /SAFETY_CHANNEL_ID/);
  assert.throws(() => readSafetyConfig({ SAFETY_CHANNEL_ID: CHANNEL }), /TICKETS_FORUM_CHANNEL_ID/);
});

test('the card is posted once and edited when its text changes', async () => {
  const messages = [{ id: 'chat', author: { id: 'someone' }, components: safetyPayload(BOT).components }];
  const writes = fakeChannel(messages);
  await run();
  await run();
  assert.deepEqual(writes, [{ method: 'POST', path: `/api/channels/${CHANNEL}/messages` }]);

  messages[0].components[0].components[1].content = 'An older text.';
  await run();
  await run();
  assert.deepEqual(writes.slice(1), [{ method: 'PATCH', path: `/api/channels/${CHANNEL}/messages/card` }]);
});

test('the report commands are registered on the official server, and a refusal is only logged', async () => {
  process.env.DISCORD_API = 'https://discord.test/api';
  const calls = [];
  const logs = [];
  globalThis.fetch = async (url, { method, body }) => {
    calls.push({ method, path: new URL(url).pathname, body: JSON.parse(body) });
    return calls.length === 1 ? Response.json({ code: 50001 }, { status: 403 }) : Response.json({ id: '1' });
  };
  await registerReportCommands({ token: 't', applicationId: '42', log: (line) => logs.push(line) });
  const path = `/api/applications/42/guilds/${OFFICIAL_GUILD_ID}/commands`;
  // The site answers these exact names (src/lib/discord-reports.ts in buymeatokens-oss).
  assert.deepEqual(calls, [
    { method: 'POST', path, body: { type: 3, name: 'Report message' } },
    { method: 'POST', path, body: { type: 2, name: 'Report user' } },
  ]);
  assert.match(logs[0], /could not add "Report message"/);
  assert.match(logs[1], /"Report user" is in the Apps menu/);
});
