'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { join } = require('node:path');
const { test } = require('node:test');
const { readHealthPort } = require('../src/health-config');

const root = join(__dirname, '..');
const startup = `
  const api = require('./src/discord-api');
  api.loadEnv = () => {};
  api.botToken = () => 'synthetic';
  globalThis.fetch = () => { throw new Error('Unexpected network request'); };
  globalThis.WebSocket = class { constructor() { throw new Error('Unexpected WebSocket'); } };
  const { Gateway } = require('./src/gateway');
  Gateway.prototype.start = () => console.log('Stub gateway started');
  require('node:http').createServer = () => ({
    listen(port, callback) {
      console.log('Stub health port:', port);
      callback();
    },
  });
  require('./src/index');
`;

function start(port) {
  return spawnSync(process.execPath, ['-e', startup], {
    cwd: root,
    env: port === undefined ? {} : { PORT: port },
    encoding: 'utf8',
    timeout: 3000,
  });
}

test('invalid health port is explained before the gateway starts', () => {
  for (const port of ['abc', '0', '99999', '80.5']) {
    const result = start(port);
    assert.equal(result.status, 1, port);
    assert.equal(result.stdout, '', port);
    assert.equal(result.stderr.trim(), 'PORT must be a number from 1 to 65535.', port);
  }
});

test('health endpoint starts only when a valid port is configured', () => {
  const enabled = start('8080');
  assert.equal(enabled.status, 0);
  assert.match(enabled.stdout, /Stub gateway started/);
  assert.match(enabled.stdout, /Stub health port: 8080/);
  assert.equal(enabled.stderr, '');

  for (const port of [undefined, '']) {
    const disabled = start(port);
    assert.equal(disabled.status, 0);
    assert.match(disabled.stdout, /Stub gateway started/);
    assert.doesNotMatch(disabled.stdout, /Stub health port/);
    assert.equal(disabled.stderr, '');
  }
});

test('readHealthPort returns a port or null and rejects invalid values', () => {
  for (const env of [{}, { PORT: '' }, { PORT: '  ' }]) {
    assert.equal(readHealthPort(env), null);
  }
  for (const [value, expected] of [['1', 1], ['8080', 8080], ['65535', 65535]]) {
    assert.equal(readHealthPort({ PORT: value }), expected);
  }
  for (const value of ['abc', '0', '-1', '65536', '99999', '80.5', 'Infinity']) {
    assert.throws(() => readHealthPort({ PORT: value }), /^Error: PORT must be a number from 1 to 65535\.$/);
  }
});
