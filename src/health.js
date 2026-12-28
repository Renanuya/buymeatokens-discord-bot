'use strict';

function healthHandler(gateway) {
  return (req, res) => {
    const path = req.url.split('?', 1)[0];
    if (path !== '/healthz' || (req.method !== 'GET' && req.method !== 'HEAD')) {
      res.writeHead(404).end();
      return;
    }

    const { state, readySince } = gateway;
    const body = JSON.stringify({ state, readySince });
    res.writeHead(state === 'ready' ? 200 : 503, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  };
}

module.exports = { healthHandler };
