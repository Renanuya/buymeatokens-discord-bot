'use strict';

// `!setup`: posts the role message in the channel where it is typed, deletes the older role messages the bot posted
// there, and deletes the command. Only the configured users can run it in the configured server.
// Mentioning the bot with "setup" also works when the Message Content Intent is off.

const { discord, explain } = require('./discord-api');
const { roleMessageForm, isRoleMessage } = require('./role-message');

const SNOWFLAKE = /^[1-9]\d{14,19}$/;

/** A missing configuration enables presence only. A partial or malformed one fails at startup. */
function readSetupConfig(env) {
  const guildId = (env.SETUP_GUILD_ID ?? '').trim();
  const userIds = (env.SETUP_USER_IDS ?? '').trim();
  if (!guildId && !userIds) return null;

  const users = new Set(userIds.split(/[\s,]+/).filter(Boolean));
  if (!SNOWFLAKE.test(guildId) || users.size === 0 || [...users].some((id) => !SNOWFLAKE.test(id))) {
    throw new Error('Set SETUP_GUILD_ID to a Discord server ID and SETUP_USER_IDS to one or more Discord user IDs, or leave both blank.');
  }
  return { guildId, users };
}

/** Whether a MESSAGE_CREATE is an allowed `!setup`. */
function isSetupCommand(message, botId, setup) {
  if (!setup || message?.guild_id !== setup.guildId || message.author?.bot || !setup.users.has(message.author?.id)) return false;
  const content = (message.content ?? '').trim();
  if (/^!setup$/i.test(content)) return true;
  return Boolean(botId) && new RegExp(`^<@!?${botId}>\\s*setup$`, 'i').test(content);
}

/**
 * Runs the command. Every step is a separate request, so a missing optional permission (deleting the command needs
 * Manage Messages) never stops the role message itself. Failures are answered in the channel, because the person who
 * typed the command can't see the server's logs.
 */
async function runSetup(message, { token, botId, log = console.log }) {
  const channel = message.channel_id;
  const posted = await discord('POST', `/channels/${channel}/messages`, { token, body: roleMessageForm() });
  if (!posted.ok) {
    const reason = explain(posted.status, posted.data);
    log(`!setup failed: ${reason}`);
    await discord('POST', `/channels/${channel}/messages`, {
      token,
      body: {
        content: `Setup failed. ${reason}`,
        message_reference: { message_id: message.id, fail_if_not_exists: false },
        allowed_mentions: { parse: [] },
      },
    }).catch(() => {});
    return { ok: false, reason };
  }

  // The new card is live. A failed cleanup step must not prevent the next one.
  async function cleanup(method, path, action) {
    try {
      const res = await discord(method, path, { token });
      if (res.ok) return res;
      log(`!setup: could not ${action}. ${explain(res.status, res.data)}`);
    } catch (error) {
      log(`!setup: could not ${action}. ${error.message}`);
    }
    return null;
  }

  // Remove older role cards from the bot among the recent messages in this channel.
  let removed = 0;
  const messages = `/channels/${channel}/messages`;
  const recent = await cleanup('GET', `${messages}?limit=50`, 'read channel history');
  for (const old of recent?.data ?? []) {
    if (old.id === posted.data.id || old.author?.id !== botId || !isRoleMessage(old)) continue;
    if (await cleanup('DELETE', `${messages}/${old.id}`, `remove role message ${old.id}`)) removed += 1;
  }
  await cleanup('DELETE', `${messages}/${message.id}`, 'remove the setup command');

  log(`!setup: posted the role message ${posted.data.id} in ${channel}, removed ${removed} older one(s).`);
  return { ok: true, id: posted.data.id, removed };
}

module.exports = { isSetupCommand, runSetup, readSetupConfig };
