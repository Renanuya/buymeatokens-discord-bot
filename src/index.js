'use strict';

const http = require('node:http');
const { healthHandler } = require('./health');
const { loadEnv, botToken, readApiBases } = require('./discord-api');
const { Gateway, MESSAGE_CONTENT } = require('./gateway');
const { isSetupCommand, runSetup, readSetupConfig } = require('./setup-command');
const { Showcase, readShowcaseConfig } = require('./showcase');
const { IssueFeed, readIssueFeedConfig } = require('./issue-feed');
const { readHealthPort } = require('./health-config');
const { readStatusTexts } = require('./status');
const { isOfficialBot, updateLogo } = require('./logo');

loadEnv();
const token = botToken();
if (!token) {
  console.error('DISCORD_BOT_TOKEN is not set. Put it in the environment or in a .env file next to package.json.');
  process.exit(1);
}
if (typeof globalThis.WebSocket !== 'function') {
  console.error(`Node ${process.versions.node} has no built-in WebSocket. Use Node 22 or newer.`);
  process.exit(1);
}

const GUILD_MESSAGES = 1 << 9;
let setup;
let showcase;
let issueFeed;
let healthPort;
try {
  readApiBases(process.env);
  healthPort = readHealthPort(process.env);
  setup = readSetupConfig(process.env);
  const config = readShowcaseConfig(process.env);
  if (config) showcase = new Showcase({ token, ...config });
  const issueConfig = readIssueFeedConfig(process.env);
  if (issueConfig) issueFeed = new IssueFeed({ token, ...issueConfig });
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
let setupRunning = false;
let logoUpdated = false;

const gateway = new Gateway({
  token,
  statusTexts: readStatusTexts(process.env),
  intents: setup ? GUILD_MESSAGES | MESSAGE_CONTENT : 0,
  onDispatch: async (type, data) => {
    if (type === 'READY' && !logoUpdated && isOfficialBot(data)) {
      logoUpdated = true;
      await updateLogo({ token, log: gateway.log });
      return;
    }
    if (type !== 'MESSAGE_CREATE' || setupRunning || !isSetupCommand(data, gateway.userId, setup)) return;
    setupRunning = true;
    try {
      await runSetup(data, { token, botId: gateway.userId, log: gateway.log });
    } finally {
      setupRunning = false;
    }
  },
});
console.log(setup ? `Starting with setup enabled for ${setup.users.size} user(s).` : 'Starting in presence-only mode.');
gateway.start();
if (showcase) {
  console.log('Showcasing badge repositories in the forum channel.');
  showcase.start();
}
if (issueFeed) {
  console.log('Announcing new good first issues.');
  issueFeed.start();
}

// For uptime checks: 200 while online, 503 while connecting.
if (healthPort !== null) {
  const healthServer = http.createServer(healthHandler(gateway));

  healthServer.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      console.error(`Port ${healthPort} is already in use. Change PORT or stop the other program.`);
    } else if (error.code === 'EACCES') {
      console.error(`Cannot use port ${healthPort}. Change PORT to a port the bot is allowed to use.`);
    } else {
      console.error(`Health server error: ${error.message}`);
    }
    process.exit(1);
  });

  healthServer.listen(healthPort, () => {
    console.log(`Health check on :${healthPort}/healthz`);
  });
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    gateway.stop();
    showcase?.stop();
    issueFeed?.stop();
    setTimeout(() => process.exit(0), 500).unref();
  });
}
process.on('unhandledRejection', (error) => console.error('Unexpected error:', error));
