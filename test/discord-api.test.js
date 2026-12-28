'use strict';

const assert = require('node:assert/strict');
const { test, beforeEach, afterEach } = require('node:test');
const { botToken, explain } = require('../src/discord-api');

let originalToken;
beforeEach(() => {
  originalToken = process.env.DISCORD_BOT_TOKEN;
});
afterEach(() => {
  if (originalToken === undefined) delete process.env.DISCORD_BOT_TOKEN;
  else process.env.DISCORD_BOT_TOKEN = originalToken;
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
