'use strict';

/** The optional health endpoint is disabled when PORT is blank. */
function readHealthPort(env) {
  const raw = (env.PORT ?? '').trim();
  if (!raw) return null;

  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be a number from 1 to 65535.');
  }
  return port;
}

module.exports = { readHealthPort };
