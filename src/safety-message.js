'use strict';

// The "Safety & Help" card: how to report something and how to reach the moderators. The bot keeps one in its channel:
// it posts the card when there is none and edits its own when the text here has changed.

const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { Feed } = require('./feed');

const BANNER = 'safety-banner.png';
const REPORT_GUIDE = 'safety-report.gif';
const MESSAGE_GUIDE = 'safety-message.gif';
const FILES = [BANNER, REPORT_GUIDE, MESSAGE_GUIDE];
const REPORT_TITLE = '### Report a message or member';
const IS_COMPONENTS_V2 = 1 << 15;
const RETRY_MS = 10 * 60_000;

/** Null when the card is off. Throws when it is configured but can't work. */
function readSafetyConfig(env) {
  const channelId = (env.SAFETY_CHANNEL_ID ?? '').trim();
  if (!channelId) return null;
  if (!/^\d{17,20}$/.test(channelId)) throw new Error('SAFETY_CHANNEL_ID must be a Discord channel ID.');
  if (!(env.TICKETS_FORUM_CHANNEL_ID ?? '').trim()) throw new Error('SAFETY_CHANNEL_ID needs TICKETS_FORUM_CHANNEL_ID: the card tells members to message the bot.');
  return { channelId };
}

const text = (content) => ({ type: 10, content });
const picture = (file, description) => ({ type: 12, items: [{ media: { url: `attachment://${file}` }, description }] });
const divider = { type: 14, divider: true, spacing: 1 };

const safetyPayload = (botId) => ({
  flags: IS_COMPONENTS_V2,
  components: [
    {
      type: 17,
      components: [
        picture(BANNER, 'buymeatokens Safety & Help.'),
        text('We want this server to be safe for everyone. If something is wrong, there are two ways to tell the moderators directly.'),
        divider,
        text(
          `${REPORT_TITLE}\nRight-click a message or a username, hover over **Apps** and choose **Report message** or **Report user**, ` +
            'then submit. On a phone, press and hold the message.',
        ),
        picture(REPORT_GUIDE, 'Right-clicking a message, choosing Apps and Report message, and submitting the form.'),
        divider,
        text(
          `### Reach a moderator\nNeed help from a moderator? Click <@${botId}> and send it a message. ` +
            'Our moderators will answer you in the same chat.',
        ),
        picture(MESSAGE_GUIDE, 'Clicking BMT, sending it a message and getting an answer from the moderators.'),
        text('-# Only the moderators see reports and messages to the bot.'),
      ],
    },
  ],
  attachments: FILES.map((filename, id) => ({ id, filename })),
  allowed_mentions: { parse: [] },
});

/** The message as multipart form data: the payload plus the pictures it shows. */
function safetyForm(botId) {
  const form = new FormData();
  form.append('payload_json', JSON.stringify(safetyPayload(botId)));
  for (const [i, file] of FILES.entries()) {
    const type = file.endsWith('.gif') ? 'image/gif' : 'image/png';
    form.append(`files[${i}]`, new Blob([readFileSync(join(__dirname, '..', 'assets', file))], { type }), file);
  }
  return form;
}

/** What the card says: its texts and the descriptions of its pictures. */
const wordsOf = (message) =>
  (message.components?.[0]?.components ?? []).map((part) => part.content ?? part.items?.[0]?.description).filter(Boolean);

class SafetyMessage extends Feed {
  /**
   * @param {object} options
   * @param {string} options.token The bot token.
   * @param {string} options.channelId The channel that shows the card.
   * sleep and log are injectable for tests.
   */
  constructor(options) {
    super({
      name: 'Safety card',
      permissions: 'Missing permission in the safety channel. The bot needs View Channel, Send Messages, Attach Files and Read Message History.',
      intervalMs: RETRY_MS,
      ...options,
    });
    this.channelId = options.channelId;
  }

  /** Runs until it has worked once; the card only changes with a new version of the bot. */
  async pass() {
    const me = await this.api('GET', '/users/@me');
    const messages = `/channels/${this.channelId}/messages`;
    const recent = await this.api('GET', `${messages}?limit=100`);
    const old = recent.find((message) => message.author?.id === me.id && wordsOf(message).some((part) => part.startsWith(REPORT_TITLE)));
    if (!old) {
      await this.api('POST', messages, safetyForm(me.id));
      this.log(`${this.name}: posted.`);
    } else if (wordsOf(old).join('\n') !== wordsOf(safetyPayload(me.id)).join('\n')) {
      await this.api('PATCH', `${messages}/${old.id}`, safetyForm(me.id));
      this.log(`${this.name}: updated.`);
    }
    this.stop();
  }
}

module.exports = { SafetyMessage, readSafetyConfig, safetyPayload };
