'use strict';

// Members reach the moderators by sending the bot a direct message, and get the answer in the same chat.
//
// There is no database: each conversation is a post in the moderators' private forum, and its first message names
// the member. A moderator answers by replying to the bot or mentioning it in the post; anything else said there
// stays between the moderators. Both need no privileged intent: Discord always sends the text of direct messages and of
// messages that mention the bot. A check mark on a message means it was delivered.

const { Feed, DiscordError, plain } = require('./feed');
const { isPrivate } = require('./private-forums');

/** A normal message and a reply. Everything else in a chat is a notice such as a pin. */
const MESSAGE_TYPES = new Set([0, 19]);
const IS_COMPONENTS_V2 = 1 << 15;
const FORUM = 15;
/** Tells a conversation from a report (buymeatokens.com posts those in the same forum), which also names a member. */
const TITLE = '## Message to the moderators';
const WEEK_MINUTES = 10_080;
/** Discord allows 2000 characters in a message; this leaves room for the label. */
const CHUNK = 1900;
/** Messages of one chat waiting to be passed on. A flood beyond that is dropped. */
const MAX_WAITING = 20;
const DELIVERED = encodeURIComponent('✅');
const NO_MENTIONS = { parse: [] };

/** Null when modmail is off. Throws when it is configured but can't work. */
function readModmailConfig(env) {
  const forumId = (env.TICKETS_FORUM_CHANNEL_ID ?? '').trim();
  if (!forumId) return null;
  if (!/^\d{17,20}$/.test(forumId)) throw new Error('TICKETS_FORUM_CHANNEL_ID must be a Discord channel ID.');
  return { forumId };
}

const text = (content) => ({ type: 10, content });
const starter = (user) => ({
  flags: IS_COMPONENTS_V2,
  components: [
    {
      type: 17,
      components: [
        text(TITLE),
        text(`**From:** <@${user.id}> (${plain(user.username)})`),
        text('-# To answer, reply to the bot or mention it here. Everything else you write here stays between you.'),
      ],
    },
  ],
  allowed_mentions: NO_MENTIONS,
});
const memberOf = (message) => {
  const [title, from] = (message.components?.[0]?.components ?? []).map((part) => part.content);
  return title === TITLE ? /<@(\d+)>/.exec(from)?.[1] : undefined;
};

/** Lines as message texts Discord accepts. Only a line that is too long by itself is cut, never inside an emoji. */
function chunks(lines) {
  const out = [];
  for (const line of lines.flatMap((l) => l.match(/[\s\S]{1,1900}(?![\uDC00-\uDFFF])/g) ?? [])) {
    if (out.length && out.at(-1).length + line.length < CHUNK) out[out.length - 1] += `\n${line}`;
    else out.push(line);
  }
  return out;
}

const filesOf = (message) => [
  ...(message.attachments ?? []).map((file) => file.url),
  ...(message.sticker_items ?? []).map((sticker) => `Sticker: ${plain(sticker.name)}`),
];

class Modmail extends Feed {
  /**
   * @param {object} options
   * @param {string} options.token The bot token.
   * @param {string} options.forumId The moderators' forum. Nothing is posted there while @everyone can see it.
   * sleep and log are injectable for tests.
   */
  constructor(options) {
    super({
      name: 'Modmail',
      permissions:
        'Missing permission in the tickets forum. The bot needs View Channel, Create Posts, Send Messages in Posts, Read Message History, Embed Links and Add Reactions.',
      ...options,
    });
    this.forumId = options.forumId;
    /** Chat → its messages in progress, so each chat keeps its order and two quick messages don't open two posts. */
    this.waiting = new Map();
  }

  /** Handles a MESSAGE_CREATE and resolves when it is done. Never throws. */
  async onMessage(message, botId) {
    if (!botId || message.author?.bot || message.webhook_id || !MESSAGE_TYPES.has(message.type)) return;
    if (!message.guild_id) await this.inOrder(message.author.id, () => this.fromMember(message, botId));
    else if (message.mentions?.some((user) => user.id === botId)) {
      await this.inOrder(message.channel_id, () => this.fromModerator(message, botId));
    }
  }

  async inOrder(chat, task) {
    const queue = this.waiting.get(chat) ?? { last: Promise.resolve(), size: 0 };
    if (queue.size >= MAX_WAITING) {
      this.log(`${this.name}: too many messages at once in one chat; dropped one.`);
      return;
    }
    this.waiting.set(chat, queue);
    queue.size += 1;
    queue.last = queue.last.then(task).catch((error) => this.log(`${this.name}: ${error.message}`));
    await queue.last;
    queue.size -= 1;
    if (!queue.size) this.waiting.delete(chat);
  }

  async fromMember(message, botId) {
    const files = filesOf(message);
    if (!message.content && !files.length) return;
    let isNew = false;
    try {
      let thread = await this.findThread(message.author.id, botId);
      if (!thread) {
        thread = await this.openThread(message.author);
        isNew = true;
      }
      // An embed holds the longest message whole and can't ping anyone.
      if (message.content) {
        await this.say(thread, { embeds: [{ author: { name: message.author.username }, description: message.content }] });
      }
      for (const content of chunks(files)) await this.say(thread, { content });
    } catch (error) {
      await this.say(message.channel_id, { content: 'Your message could not be delivered to the moderators. Please try again later.' });
      throw error;
    }
    if (isNew) await this.say(message.channel_id, { content: 'The moderators have your message. They will answer you here.' });
    else await this.confirm(message);
  }

  async fromModerator(message, botId) {
    const thread = await this.api('GET', `/channels/${message.channel_id}`);
    if (thread.parent_id !== this.forumId) return;
    // The first message of a post has the post's ID.
    const first = await this.api('GET', `/channels/${thread.id}/messages/${thread.id}`).catch((error) => {
      if (error instanceof DiscordError && error.status === 404) return null;
      throw error;
    });
    const member = first?.author?.id === botId ? memberOf(first) : null;
    if (!member) return;

    const answer = (message.content ?? '').replace(new RegExp(`<@!?${botId}>`, 'g'), '').trim();
    const lines = [...(answer ? [answer] : []), ...filesOf(message)];
    if (!lines.length) return;
    try {
      const chat = await this.api('POST', '/users/@me/channels', { recipient_id: member });
      for (const [i, content] of chunks(lines).entries()) await this.say(chat.id, { content: i ? content : `**Moderators:** ${content}` });
    } catch (error) {
      const refused = error instanceof DiscordError && error.status === 403;
      const reason = refused ? 'The member has left the server or doesn’t accept direct messages.' : 'Please try again.';
      await this.say(message.channel_id, { content: `Not delivered. ${reason}`, message_reference: { message_id: message.id, fail_if_not_exists: false } });
      if (!refused) throw error;
      return;
    }
    await this.confirm(message);
  }

  say(channel, body) {
    return this.api('POST', `/channels/${channel}/messages`, { ...body, allowed_mentions: NO_MENTIONS });
  }

  /** The message has arrived by now, so a missing check mark is only logged. */
  async confirm(message) {
    await this.api('PUT', `/channels/${message.channel_id}/messages/${message.id}/reactions/${DELIVERED}/@me`).catch((error) =>
      this.log(`${this.name}: no check mark added. ${error.message}`),
    );
  }

  /** The member's open conversation. One that was closed, locked or quiet for a week is left alone. */
  async findThread(userId, botId) {
    const forum = await this.api('GET', `/channels/${this.forumId}`);
    if (forum.type !== FORUM) throw new Error('TICKETS_FORUM_CHANNEL_ID is not a forum channel.');
    if (!isPrivate(forum)) throw new Error('The tickets forum is not private, so nothing is posted there.');
    const { threads } = await this.api('GET', `/guilds/${forum.guild_id}/threads/active`);
    return threads.find(
      (thread) =>
        thread.parent_id === this.forumId &&
        thread.owner_id === botId &&
        !thread.thread_metadata?.locked &&
        thread.name.endsWith(` ${userId}`),
    )?.id;
  }

  async openThread(user) {
    const thread = await this.api('POST', `/channels/${this.forumId}/threads`, {
      name: `${user.username} ${user.id}`,
      auto_archive_duration: WEEK_MINUTES,
      message: starter(user),
    });
    this.log(`${this.name}: opened a conversation.`);
    return thread.id;
  }
}

module.exports = { Modmail, readModmailConfig };
