'use strict';

// Gives every repository whose README carries a buymeatokens badge its own post in a forum channel, once.
//
// There is no database: the forum is the record. On its first run the bot reads its own posts there and remembers
// which repositories they are about, so a restart never posts a repository twice. A post whose outcome is unknown
// (Discord timed out or answered 5xx) is never sent again blindly: the forum is read again first.

const { discord, explain, USER_AGENT } = require('./discord-api');

const SITE = 'https://buymeatokens.com';
const GITHUB = 'https://api.github.com';
const SEARCH = '"buymeatokens.com/api/badge" filename:README';
const SITE_HOSTS = new Set(['buymeatokens.com', 'www.buymeatokens.com']);
const PROFILE_PATH = /^\/([a-z0-9][a-z0-9-]*)\/?$/i;
const BADGE_PATH = /^\/api\/badge\/([a-z0-9][a-z0-9-]*)(?:\.svg)?$/i;
const REPO_ID = /^GitHub repository ID (\d+)$/;
const REPO_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)$/i;
const TIMEOUT_MS = 10_000;
const DEFAULT_INTERVAL_MINUTES = 30;
/** GitHub serves at most 1000 search results. */
const SEARCH_PAGES_MAX = 10;
const DISCORD_RETRIES = 3;
const GUILD_FORUM = 15;
const IS_COMPONENTS_V2 = 1 << 15;

/** Null when the showcase is off. Throws when it is configured but can't work. */
function readShowcaseConfig(env) {
  const forumId = (env.SHOWCASE_FORUM_CHANNEL_ID ?? '').trim();
  if (!forumId) return null;
  if (!/^\d{17,20}$/.test(forumId)) throw new Error('SHOWCASE_FORUM_CHANNEL_ID must be a Discord channel ID.');
  const githubToken = (env.GITHUB_TOKEN ?? '').trim();
  if (!githubToken) throw new Error('The showcase needs GITHUB_TOKEN: GitHub code search refuses anonymous requests.');
  const minutes = (env.SHOWCASE_INTERVAL_MINUTES ?? '').trim() ? Number(env.SHOWCASE_INTERVAL_MINUTES) : DEFAULT_INTERVAL_MINUTES;
  if (!(minutes >= 5 && minutes <= 1440)) throw new Error('SHOWCASE_INTERVAL_MINUTES must be between 5 and 1440.');
  return { forumId, githubToken, intervalMs: minutes * 60_000 };
}

/** A rate limit or a temporary failure: the run stops and nothing is asked again before `at`. */
class RetryLater extends Error {
  constructor(message, at = 0) {
    super(message);
    this.at = at;
  }
}

/** Discord's answer to a call that failed, with its HTTP status. */
class DiscordError extends Error {
  constructor(status, data) {
    super(
      status === 403
        ? 'Missing permission in the showcase forum. The bot needs View Channel, Send Messages, Embed Links and Read Message History.'
        : explain(status, data),
    );
    this.status = status;
  }
}

/** Repository text is shown as plain text: no masked links, formatting, headings or small print from a description. */
const plain = (text) => text.replace(/[\\`*_~|>[\]()]/g, '\\$&').replace(/^(\s*-?)#/gm, '$1\\#');

/** "https://github.com/Owner/Repo" -> "owner/repo". Posts are also remembered by GitHub's repository ID. */
const repoKey = (url) => String(url ?? '').match(REPO_URL)?.[1].toLowerCase() ?? null;

/**
 * The repository ID line and the address in one of the bot's posts. It is a card; the bot's first posts were embeds.
 * Only the card's last text is the bot's own: the ones above it hold the repository's words.
 */
function postedRepo(message) {
  const embed = message.embeds?.[0];
  if (embed) return { line: embed.footer?.text, url: embed.url };
  const parts = message.components?.[0]?.components ?? [];
  return {
    line: parts.findLast((part) => part.type === 10)?.content.replace(/^-# /, ''),
    url: parts.find((part) => part.type === 1)?.components[0]?.url,
  };
}

/** A tag's attribute as written in GitHub's rendered HTML, or null. */
const attr = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`, 'i'))?.[1].replace(/&amp;/g, '&') ?? null;

/** The pathname of an https buymeatokens.com URL, or null for anything else. */
function sitePath(url) {
  try {
    const parsed = new URL(url ?? '');
    return parsed.protocol === 'https:' && SITE_HOSTS.has(parsed.hostname) ? parsed.pathname : null;
  } catch {
    return null;
  }
}

/**
 * The creators whose badge a rendered README really shows: a badge image inside a link to that same creator's page.
 * A bare URL or a code example is text in the rendered HTML, not an image in a link, so it doesn't count. GitHub
 * serves images through its proxy and keeps the original address in `data-canonical-src`.
 */
function badgeCreators(html) {
  const creators = new Set();
  for (const [, link, inside] of html.matchAll(/<a(\s[^>]*)>([\s\S]*?)<\/a>/gi)) {
    const profile = sitePath(attr(link, 'href'))?.match(PROFILE_PATH)?.[1].toLowerCase();
    if (!profile) continue;
    for (const [image] of inside.matchAll(/<img\s[^>]*>/gi)) {
      const badge = sitePath(attr(image, 'data-canonical-src') ?? attr(image, 'src'))?.match(BADGE_PATH)?.[1].toLowerCase();
      if (badge === profile) creators.add(profile);
    }
  }
  return creators;
}

class Showcase {
  /**
   * @param {object} options
   * @param {string} options.token The bot token.
   * @param {string} options.forumId The forum channel that gets the posts.
   * @param {string} options.githubToken Any GitHub token; no permissions needed.
   * @param {number} [options.intervalMs] Time between runs.
   * now, sleep and log are injectable for tests.
   */
  constructor(options) {
    this.token = options.token;
    this.forumId = options.forumId;
    this.githubToken = options.githubToken;
    this.intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MINUTES * 60_000;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.log = options.log ?? ((...args) => console.log(new Date().toISOString(), ...args));
    /** GitHub IDs ("id:1") and names ("owner/repo") of the repositories that already have a post; null when the forum must be read (again) first. */
    this.posted = null;
    /** The API base Discord last answered from. Posts go there only, once. */
    this.base = undefined;
    /** Usernames whose buymeatokens page was seen to exist. */
    this.creators = new Set();
    this.notBefore = 0;
    this.running = false;
    this.timer = null;
  }

  start() {
    this.run();
    this.timer = setInterval(() => this.run(), this.intervalMs);
  }

  stop() {
    clearInterval(this.timer);
  }

  /** One pass: search, verify, post what is new. Never throws; a failure is logged and the next run tries again. */
  async run() {
    if (this.running || this.now() < this.notBefore) return;
    this.running = true;
    try {
      this.posted ??= await this.loadPosted();
      for (const repo of await this.searchRepos()) {
        const keys = [`id:${repo.id}`, repo.full_name.toLowerCase()];
        if (keys.some((key) => this.posted.has(key))) continue;
        const creator = await this.creatorOf(repo.full_name);
        if (!creator) continue;
        try {
          await this.api('POST', `/channels/${this.forumId}/threads`, this.post(repo, creator));
        } catch (error) {
          // One post Discord refuses (a forum that requires a tag, say) must not hold back the others.
          if (error instanceof DiscordError && error.status === 400) {
            this.log(`Showcase: could not post ${repo.full_name}. ${error.message}`);
            continue;
          }
          // Anything else may have created the post all the same. Forget what we know, so the next run reads the
          // forum before it posts anything; if that read fails, nothing is posted.
          this.posted = null;
          throw error;
        }
        for (const key of keys) this.posted.add(key);
        this.log(`Showcase: posted ${repo.full_name} (${creator}).`);
      }
    } catch (error) {
      if (error instanceof RetryLater) this.notBefore = error.at;
      this.log(`Showcase: ${error.message} Trying again ${error.at > this.now() ? `after ${new Date(error.at).toISOString()}` : 'on the next run'}.`);
    } finally {
      this.running = false;
    }
  }

  /**
   * A Discord call that waits out rate limits and throws DiscordError on any other failure. Only reads fall back to
   * the second API base; a write is sent once, to the base that answered last, so a lost answer is never replayed.
   */
  async api(method, path, body) {
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await discord(method, path, { token: this.token, body, base: method === 'GET' ? undefined : this.base });
      } catch (error) {
        throw new RetryLater(error.message);
      }
      this.base = res.base;
      if (res.ok) return res.data;
      if (res.status === 429 && attempt < DISCORD_RETRIES) {
        await this.sleep(Math.ceil((Number(res.data.retry_after) || 5) * 1000));
        continue;
      }
      if (res.status >= 500) throw new RetryLater(explain(res.status, res.data));
      throw new DiscordError(res.status, res.data);
    }
  }

  /**
   * The repositories the bot has already posted, read from the forum's open and archived posts.
   * shortcut: one call per existing post on each start, fine for hundreds; keep a state file if the forum outgrows it.
   */
  async loadPosted() {
    const me = await this.api('GET', '/users/@me');
    const forum = await this.api('GET', `/channels/${this.forumId}`);
    if (forum.type !== GUILD_FORUM) throw new Error('SHOWCASE_FORUM_CHANNEL_ID is not a forum channel.');

    const active = await this.api('GET', `/guilds/${forum.guild_id}/threads/active`);
    const threads = (active.threads ?? []).filter((thread) => thread.parent_id === this.forumId);
    for (let before = ''; ; ) {
      const page = await this.api('GET', `/channels/${this.forumId}/threads/archived/public?limit=100${before}`);
      threads.push(...(page.threads ?? []));
      const last = page.threads?.at(-1)?.thread_metadata?.archive_timestamp;
      if (!page.has_more || !last) break;
      before = `&before=${encodeURIComponent(last)}`;
    }

    const posted = new Set();
    for (const thread of threads) {
      if (thread.owner_id !== me.id) continue;
      let starter;
      try {
        // A forum post's first message has the post's own ID.
        starter = await this.api('GET', `/channels/${thread.id}/messages/${thread.id}`);
      } catch (error) {
        if (error instanceof DiscordError && error.status === 404) continue;
        throw error;
      }
      const { line, url } = postedRepo(starter);
      const id = line?.match(REPO_ID)?.[1];
      if (id) posted.add(`id:${id}`);
      const key = repoKey(url);
      if (key) posted.add(key);
    }
    return posted;
  }

  async github(path, accept = 'application/vnd.github+json') {
    let res;
    try {
      res = await fetch(`${GITHUB}${path}`, {
        headers: { Accept: accept, Authorization: `Bearer ${this.githubToken}`, 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new RetryLater(`GitHub could not be reached (${error.cause?.code ?? error.name}).`);
    }
    if (res.ok || res.status === 404) return res;
    const retryAfter = Number(res.headers.get('retry-after'));
    const reset = Number(res.headers.get('x-ratelimit-reset'));
    const limited = res.status === 429 || retryAfter > 0 || res.headers.get('x-ratelimit-remaining') === '0';
    const at = retryAfter > 0 ? this.now() + retryAfter * 1000 : limited && reset > 0 ? reset * 1000 : 0;
    throw new RetryLater(limited ? 'GitHub rate limit reached.' : `GitHub answered HTTP ${res.status}.`, at);
  }

  /** Public repositories with the badge in a README, each once. */
  async searchRepos() {
    const repos = new Map();
    for (let page = 1; page <= SEARCH_PAGES_MAX; page++) {
      const res = await this.github(`/search/code?q=${encodeURIComponent(SEARCH)}&per_page=100&page=${page}`);
      const data = res.ok ? await res.json().catch(() => null) : null;
      if (!Array.isArray(data?.items)) throw new RetryLater('GitHub search gave no usable answer.');
      for (const { repository } of data.items) {
        if (repository?.id && repository.full_name && !repository.private) repos.set(repository.id, repository);
      }
      if (data.items.length < 100) break;
    }
    return [...repos.values()];
  }

  /** The first creator with a linked badge in the rendered README who has a buymeatokens page; null when there is none. */
  async creatorOf(fullName) {
    const res = await this.github(`/repos/${fullName}/readme`, 'application/vnd.github.html+json');
    if (!res.ok) return null;
    for (const name of badgeCreators(await res.text())) {
      if (this.creators.has(name)) return name;
      let page;
      try {
        page = await fetch(`${SITE}/${name}`, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      } catch (error) {
        throw new RetryLater(`buymeatokens.com could not be reached (${error.cause?.code ?? error.name}).`);
      }
      if (page.ok) {
        this.creators.add(name);
        return name;
      }
      if (page.status !== 404) throw new RetryLater(`buymeatokens.com answered HTTP ${page.status}.`);
    }
    return null;
  }

  /** The forum post: the project name as its title, and a card like the bot's role card with the description and both links. */
  post(repo, creator) {
    return {
      name: repo.name.slice(0, 100),
      message: {
        flags: IS_COMPONENTS_V2,
        components: [
          {
            type: 17,
            components: [
              { type: 10, content: `## ${plain(repo.name.slice(0, 256))}` },
              { type: 10, content: plain(repo.description?.trim() || 'No description yet.').slice(0, 2000) },
              { type: 14, divider: true, spacing: 1 },
              // How the post is recognized later, also after the repository is renamed or moved. See postedRepo.
              { type: 10, content: `-# GitHub repository ID ${repo.id}` },
              {
                type: 1,
                components: [
                  { type: 2, style: 5, label: 'Repository', url: repo.html_url },
                  { type: 2, style: 5, label: 'Support the creator', url: `${SITE}/${creator}` },
                ],
              },
            ],
          },
        ],
        allowed_mentions: { parse: [] },
      },
    };
  }
}

module.exports = { Showcase, readShowcaseConfig, plain, repoKey, badgeCreators };
