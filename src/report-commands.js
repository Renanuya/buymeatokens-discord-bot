'use strict';

// "Report message" and "Report user" in the Apps menu of the official server. The bot only registers them, once per
// start: Discord sends a use of them to the app's Interactions Endpoint, and buymeatokens.com answers
// (src/lib/discord-reports.ts in buymeatokens-oss). A self-hosted bot has no such endpoint and registers nothing.

const { discord, explain } = require('./discord-api');
const { OFFICIAL_GUILD_ID } = require('./logo');

const COMMANDS = [
  { type: 3, name: 'Report message' },
  { type: 2, name: 'Report user' },
];

/** Creating a command that exists updates it, so this can run on every start. Never throws. */
async function registerReportCommands({ token, applicationId, log = console.log }) {
  for (const command of COMMANDS) {
    try {
      const { ok, status, data } = await discord('POST', `/applications/${applicationId}/guilds/${OFFICIAL_GUILD_ID}/commands`, {
        token,
        body: command,
      });
      log(ok ? `Reports: "${command.name}" is in the Apps menu.` : `Reports: could not add "${command.name}". ${explain(status, data)}`);
    } catch (error) {
      log(`Reports: could not add "${command.name}". ${error.message}`);
    }
  }
}

module.exports = { registerReportCommands, COMMANDS };
