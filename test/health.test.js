'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { test } = require('node:test');
const { healthHandler } = require('../src/health');

test('health probes track gateway state and ignore query strings', async t => {
  const gateway = { state: 'connecting', readySince: null };
  const server = http.createServer(healthHandler(gateway));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;

  for (const state of ['connecting', 'ready']) {
    gateway.state = state;
    gateway.readySince = state === 'ready' ? 123 : null;
    for (const path of ['/healthz', '/healthz?probe=1']) {
      const get = await fetch(base + path);
      const head = await fetch(base + path, { method: 'HEAD' });
      assert.equal(get.status, state === 'ready' ? 200 : 503);
      assert.equal(head.status, get.status);
      assert.deepEqual(await get.json(), gateway);
      assert.equal(await head.text(), '');
      for (const header of ['content-type', 'cache-control', 'content-length']) {
        assert.equal(head.headers.get(header), get.headers.get(header));
      }
    }
  }

  assert.equal((await fetch(base + '/healthz/extra')).status, 404);
  assert.equal((await fetch(base + '/healthz', { method: 'POST' })).status, 404);
});
