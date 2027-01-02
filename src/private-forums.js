'use strict';

// Hides the team's forums from everyone but the moderators: the tickets forum and, on the official server, the forum
// where buymeatokens.com posts articles waiting for review. A forum that is already private is left as it is, so the
// people who manage the server can change who sees it.

const { Feed } = require('./feed');

/** DISCORD_ARTICLES_FORUM_ID in buymeatokens-oss. */
const OFFICIAL_ARTICLES_FORUM_ID = '1588914578668916878';
const VIEW_CHANNEL = 1n << 10n;
/** View Channel, Send Messages (Create Posts), Send Messages in Threads, Read Message History, Embed Links, Add Reactions. */
const BOT_ACCESS = VIEW_CHANNEL | (1n << 11n) | (1n << 38n) | (1n << 16n) | (1n << 14n) | (1n << 6n);
/** A role with any of these moderates: Administrator, Manage Server, Manage Messages, Kick, Ban or Time Out Members. */
const MODERATES = (1n << 3n) | (1n << 5n) | (1n << 13n) | (1n << 1n) | (1n << 2n) | (1n << 40n);
const ROLE = 0;
const MEMBER = 1;
const RETRY_MS = 10 * 60_000;

/** Whether @everyone, whose role has the server's ID, can't see the channel. */
const isPrivate = (channel) =>
  Boolean(channel.permission_overwrites?.some(({ id, deny }) => id === channel.guild_id && BigInt(deny) & VIEW_CHANNEL));

class PrivateForums extends Feed {
  /**
   * @param {object} options
   * @param {string} options.token The bot token.
   * @param {string} [options.ticketsForumId] The moderators' forum.
   * sleep and log are injectable for tests.
   */
  constructor(options) {
    super({
      name: 'Private forums',
      permissions:
        'Missing permission. The bot needs View Channel and Manage Permissions in the forum, and each permission it gives itself there: Create Posts, Send Messages in Posts, Read Message History, Embed Links and Add Reactions.',
      intervalMs: RETRY_MS,
      ...options,
    });
    this.forums = options.ticketsForumId ? [options.ticketsForumId] : [];
  }

  start() {
    if (this.forums.length) super.start();
  }

  /** The official server's articles forum needs no setting. */
  addOfficial() {
    this.forums.push(OFFICIAL_ARTICLES_FORUM_ID);
  }

  /** Runs until every forum is private. One that fails doesn't hold back the others. */
  async pass() {
    const failed = [];
    for (const forum of this.forums) {
      try {
        await this.hide(forum);
      } catch (error) {
        failed.push(forum);
        this.log(`${this.name}: could not set up ${forum}. ${error.message}`);
      }
    }
    this.forums = failed;
    if (!this.forums.length) this.stop();
  }

  async hide(forumId) {
    const forum = await this.api('GET', `/channels/${forumId}`);
    if (isPrivate(forum)) return;
    const me = await this.api('GET', '/users/@me');
    const roles = await this.api('GET', `/guilds/${forum.guild_id}/roles`);
    // Roles of other bots are managed. People with Administrator see every channel anyway.
    const moderators = roles.filter((role) => role.id !== forum.guild_id && !role.managed && BigInt(role.permissions) & MODERATES);
    // @everyone comes last: the bot must not lose sight of the forum, and a run that stops halfway is repeated.
    await this.allow(forum, me.id, MEMBER, BOT_ACCESS);
    for (const role of moderators) await this.allow(forum, role.id, ROLE, VIEW_CHANNEL);
    await this.allow(forum, forum.guild_id, ROLE, 0n, VIEW_CHANNEL);
    const names = moderators.map((role) => role.name).join(', ') || 'no role';
    this.log(`${this.name}: ${forum.name} is now private. Besides administrators it is open to: ${names}.`);
  }

  /** Adds to what the channel already sets for this role or member; the request replaces all of it. */
  allow(forum, id, type, allow, deny = 0n) {
    const now = forum.permission_overwrites?.find((overwrite) => overwrite.id === id);
    const allowed = (BigInt(now?.allow ?? 0) | allow) & ~deny;
    return this.api('PUT', `/channels/${forum.id}/permissions/${id}`, {
      type,
      allow: String(allowed),
      deny: String((BigInt(now?.deny ?? 0) | deny) & ~allow),
    });
  }
}

module.exports = { PrivateForums, isPrivate, OFFICIAL_ARTICLES_FORUM_ID };
