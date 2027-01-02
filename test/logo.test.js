'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { isOfficialBot, updateLogo, LOGO, OFFICIAL_GUILD_ID } = require('../src/logo');

const png = () => new Response(Buffer.from('png'), { headers: { 'content-type': 'image/png' } });

async function run(t, answer) {
  const calls = [];
  const logs = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, method: init.method, body: init.body && JSON.parse(init.body), auth: init.headers.Authorization });
    return answer(url);
  });
  await updateLogo({ token: 'test-token', log: (line) => logs.push(line) });
  return { calls, logs };
}

test('only a bot in the buymeatokens server is the official one', () => {
  assert.equal(isOfficialBot({ guilds: [{ id: OFFICIAL_GUILD_ID, unavailable: true }] }), true);
  assert.equal(isOfficialBot({ guilds: [{ id: '1' }] }), false);
  assert.equal(isOfficialBot({}), false);
});

test("sets the site's logo as avatar and app icon, without sending the token to the site", async (t) => {
  const { calls } = await run(t, (url) => (url === LOGO ? png() : Response.json({})));
  const image = `data:image/png;base64,${Buffer.from('png').toString('base64')}`;
  assert.equal(calls[0].auth, undefined);
  assert.deepEqual(calls.slice(1).map((c) => [c.method, new URL(c.url).pathname, c.body]), [
    ['PATCH', '/api/v10/users/@me', { avatar: image }],
    ['PATCH', '/api/v10/applications/@me', { icon: image }],
  ]);
});

test('logo download failures log the network cause or the original message', async (t) => {
  const refused = await run(t, () => {
    throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
  });
  assert.deepEqual(refused.logs, ['Logo: ECONNREFUSED']);
  t.mock.restoreAll();
  const timeout = await run(t, () => { throw new Error('request timed out'); });
  assert.deepEqual(timeout.logs, ['Logo: request timed out']);
});

test('a refused change or a missing logo is logged and never thrown', async (t) => {
  const refused = await run(t, (url) => (url === LOGO ? png() : Response.json({ retry_after: 9 }, { status: 429 })));
  assert.match(refused.logs[0], /could not update the avatar. Rate limited/);
  t.mock.restoreAll();
  const missing = await run(t, () => new Response('', { status: 404 }));
  assert.equal(missing.calls.length, 1);
  assert.match(missing.logs[0], /no PNG \(HTTP 404\)/);
});
