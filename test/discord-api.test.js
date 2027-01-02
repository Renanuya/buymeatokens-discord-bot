'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { join } = require('node:path');
const { test, beforeEach, afterEach } = require('node:test');
const { botToken, readApiBases, discord, explain } = require('../src/discord-api');

let originalToken;
let originalApi;
let realFetch;
beforeEach(() => {
  originalToken = process.env.DISCORD_BOT_TOKEN;
  originalApi = process.env.DISCORD_API;
  realFetch = globalThis.fetch;
});
afterEach(() => {
  if (originalToken === undefined) delete process.env.DISCORD_BOT_TOKEN;
  else process.env.DISCORD_BOT_TOKEN = originalToken;
  if (originalApi === undefined) delete process.env.DISCORD_API;
  else process.env.DISCORD_API = originalApi;
  globalThis.fetch = realFetch;
});

const TOKEN = 'fictional-test-token';
const examples = [
  ['plain token', TOKEN],
  ['surrounding whitespace', `  ${TOKEN}  `],
  ['double quotes', `"${TOKEN}"`],
  ['single quotes', `'${TOKEN}'`],
  ['Bot prefix', `Bot ${TOKEN}`],
];

for (const [label, value] of examples) {
  test(`botToken accepts ${label}`, () => {
    process.env.DISCORD_BOT_TOKEN = value;
    assert.equal(botToken(), TOKEN);
  });
}

test('botToken returns null for an empty or absent token', () => {
  for (const value of ['', '  ', '""']) {
    process.env.DISCORD_BOT_TOKEN = value;
    assert.equal(botToken(), null);
  }
  delete process.env.DISCORD_BOT_TOKEN;
  assert.equal(botToken(), null);
});

test('explain reports a refused message and includes the error code and details', () => {
  const data = { code: 50035, errors: { content: 'Invalid length' } };
  const message = explain(400, data);
  assert.match(message, /refused the message/);
  assert.match(message, /code 50035/);
  assert.ok(message.includes(JSON.stringify(data.errors)));
});

test('explain advises checking the bot token for an unauthorized request', () => {
  assert.match(explain(401, {}), /DISCORD_BOT_TOKEN.*Developer Portal/);
});

test('explain identifies missing permissions and missing resources', () => {
  assert.match(explain(403, { code: 50013 }), /Missing permission.*code 50013.*Send Messages/);
  assert.match(explain(404, { code: 10003 }), /Not found.*code 10003.*channel/);
});

test('explain rounds the rate limit delay up and falls back to five seconds', () => {
  assert.match(explain(429, { retry_after: 1.25 }), /try again in 2 s/);
  assert.match(explain(429, {}), /try again in 5 s/);
});

test('explain reports an unhandled HTTP error and its Discord code', () => {
  assert.equal(explain(500, { code: 12345, message: 'Server error' }),
    'Discord answered HTTP 500 (code 12345): Server error');
  assert.equal(explain(500, { message: 'Server error' }),
    'Discord answered HTTP 500: Server error');
});

const defaultBases = ['https://discord.com/api/v10', 'https://canary.discord.com/api/v10'];

test('readApiBases uses the default addresses when DISCORD_API is unset or blank', () => {
  for (const env of [{}, { DISCORD_API: '' }, { DISCORD_API: '   ' }, { DISCORD_API: ' \t\r\n  '}]) {
    assert.deepEqual(readApiBases(env), defaultBases);
  }
});

test('readApiBases trims DISCORD_API and trailing slashes on valid http(s) addresses', () => {
  const cases = [
    ['https://proxy.example.test/api/v10', 'https://proxy.example.test/api/v10'],
    ['https://proxy.example.test/api/v10/', 'https://proxy.example.test/api/v10'],
    ['  https://proxy.example.test/api/v10///\r\n', 'https://proxy.example.test/api/v10'],
    ['http://127.0.0.1:8080/api/v10/', 'http://127.0.0.1:8080/api/v10'],
    ['HTTPS://PROXY.example.test/api/v10/', 'https://proxy.example.test/api/v10'],
    ['https://proxy.example.test', 'https://proxy.example.test'],
  ];
  for (const [value, expected] of cases) {
    assert.deepEqual(readApiBases({ DISCORD_API: value }), [expected], value);
  }
});

test('readApiBases rejects addresses without an http or https scheme', () => {
  for (const value of ['discord.com/api/v10', 'ftp://discord.com/api/v10', 'ws://discord.com/api/v10', 'file:///tmp/api', 'http://', '/api/v10', 'not a url']) {
    assert.throws(() => readApiBases({ DISCORD_API: value }), /^Error: DISCORD_API must be a valid http: or https: address/);
  }
});

test('discord requests default bases when DISCORD_API is whitespace only', async () => {
  process.env.DISCORD_API = '   ';
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(url);
    return new Response('{}', { status: 200 });
  };
  const answer = await discord('GET', '/users/@me', { token: 'fictional-test-token' });
  assert.equal(answer.ok, true);
  assert.deepEqual(urls, ['https://discord.com/api/v10/users/@me']);
});

test('discord fails with a message naming DISCORD_API before requesting a malformed address', async () => {
  process.env.DISCORD_API = ' discord.com/api/v10 ';
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    throw new TypeError('Invalid URL');
  };
  await assert.rejects(discord('GET', '/users/@me', { token: 'fictional-test-token' }), /DISCORD_API must be a valid http: or https: address/);
  assert.equal(called, false);
});

const root = join(__dirname, '..');
const startup = `
  const api = require('./src/discord-api');
  api.loadEnv = () => {};
  api.botToken = () => 'synthetic';
  globalThis.fetch = () => { throw new Error('Unexpected network request'); };
  globalThis.WebSocket = class { constructor() { throw new Error('Unexpected WebSocket'); } };
  const { Gateway } = require('./src/gateway');
  Gateway.prototype.start = () => console.log('Stub gateway started');
  require('./src/index');
`;

function startBot(apiAddress) {
  return spawnSync(process.execPath, ['-e', startup], {
    cwd: root,
    env: apiAddress === undefined ? {} : { DISCORD_API: apiAddress },
    encoding: 'utf8',
    timeout: 3000,
  });
}

test('bot stops at startup with a DISCORD_API error for malformed addresses', () => {
  for (const value of ['discord.com/api/v10', 'ftp://discord.com/api/v10', 'http://']) {
    const result = startBot(value);
    assert.equal(result.status, 1, value);
    assert.equal(result.stdout, '', value);
    assert.match(result.stderr, /^DISCORD_API must be a valid http: or https: address/, value);
    assert.doesNotMatch(result.stderr, /Invalid URL/, value);
  }
});

test('bot starts with blank or valid DISCORD_API addresses', () => {
  for (const value of [undefined, '', '   ', 'https://proxy.example.test/api/v10', 'https://proxy.example.test/api/v10/', '  https://proxy.example.test/api/v10/ \r\n']) {
    const result = startBot(value);
    assert.equal(result.status, 0, `${value}: ${result.stderr}`);
    assert.match(result.stdout, /Stub gateway started/);
    assert.equal(result.stderr, '');
  }
});
