'use strict';

// Announces new "good first issue" issues of the buymeatokens repositories in a text channel, once each.
//
// There is no database: the channel is the record. The bot first posts an introduction that links to every open issue,
// so the ones that exist by then need no message each. After that it posts only what is new, and issues that appear
// together share a message. On start it reads its own messages back to the introduction.

const { Feed, RetryLater, DiscordError, plain } = require('./feed');

const REPOS = [
  { name: 'Renanuya/buymeatokens-oss', title: 'Website' },
  { name: 'Renanuya/buymeatokens-discord-bot', title: 'Discord bot' },
];
const LABEL = 'good first issue';
const INTERVAL_MS = 10 * 60_000;
const INTRO_TITLE = '## Good first issues';
/** Issue links as the bot writes them. Brackets in a title are escaped, so a title can't pass for one. */
const ISSUE_LINK = /\[#\d+\]\(https:\/\/github\.com\/([\w.-]+\/[\w.-]+\/issues\/\d+)\)/g;
/** Discord allows 4000 characters of text in a card. */
const LIST_MAX = 3500;
const TITLE_MAX = 150;
const TEXT_CHANNELS = new Set([0, 5]);
const IS_COMPONENTS_V2 = 1 << 15;

/** Null when the feed is off. Throws when it is configured but can't work. */
function readIssueFeedConfig(env) {
  const channelId = (env.ISSUES_CHANNEL_ID ?? '').trim();
  if (!channelId) return null;
  if (!/^\d{17,20}$/.test(channelId)) throw new Error('ISSUES_CHANNEL_ID must be a Discord channel ID.');
  return { channelId, githubToken: (env.GITHUB_TOKEN ?? '').trim() || undefined };
}

const text = (content) => ({ type: 10, content });
const divider = { type: 14, divider: true, spacing: 1 };
const openIssues = (repo) =>
  `https://github.com/${repo}/issues?q=${encodeURIComponent(`is:issue is:open no:assignee label:"${LABEL}"`)}`;
const buttons = {
  type: 1,
  components: REPOS.map(({ name, title }) => ({ type: 2, style: 5, label: `All open: ${title}`, url: openIssues(name) })),
};
const card = (...components) => ({
  flags: IS_COMPONENTS_V2,
  components: [{ type: 17, components }],
  allowed_mentions: { parse: [] },
});

const intro = () =>
  card(
    text(INTRO_TITLE),
    text('Small, well-described tasks for your first pull request to buymeatokens. New ones appear in this channel.'),
    divider,
    text(
      '1. Pick an issue and comment on it that you want to work on it.\n' +
        '2. Open a pull request that links to the issue.\n' +
        '3. Stuck? Ask on the issue or here on Discord.',
    ),
    buttons,
  );

const key = (repo, number) => `${repo}/issues/${number}`.toLowerCase();
const textsOf = (message) => (message.components?.[0]?.components ?? []).filter((part) => part.type === 10).map((part) => part.content);

/** Groups of issues whose lines fit in one card. */
function batches(issues) {
  const groups = [];
  let size = Infinity;
  for (const issue of issues) {
    issue.line = `- [#${issue.number}](https://github.com/${issue.repo.name}/issues/${issue.number}) ${plain(issue.title.slice(0, TITLE_MAX))}`;
    if (size + issue.line.length + 1 > LIST_MAX) {
      groups.push([]);
      size = 0;
    }
    groups.at(-1).push(issue);
    size += issue.line.length + 1;
  }
  return groups;
}

function announcement(issues) {
  const lists = REPOS.map((repo) => ({ repo, lines: issues.filter((issue) => issue.repo === repo).map((issue) => issue.line) }));
  return card(
    text(issues.length === 1 ? '## New good first issue' : `## ${issues.length} new good first issues`),
    ...lists.filter(({ lines }) => lines.length).map(({ repo, lines }) => text(`**${repo.title}**\n${lines.join('\n')}`)),
    buttons,
  );
}

class IssueFeed extends Feed {
  /**
   * @param {object} options
   * @param {string} options.token The bot token.
   * @param {string} options.channelId The text channel that gets the messages.
   * @param {string} [options.githubToken] Optional: the repositories are public.
   * now, sleep and log are injectable for tests.
   */
  constructor(options) {
    super({
      name: 'Good first issues',
      permissions: 'Missing permission in the issues channel. The bot needs View Channel, Send Messages and Read Message History.',
      intervalMs: INTERVAL_MS,
      ...options,
    });
    this.channelId = options.channelId;
    /** Keys of the issues already announced; null when the channel must be read (again) first. */
    this.posted = null;
    /** Keys of the issues that were open before the introduction; its links cover them. Set by the first pass. */
    this.backlog = null;
  }

  async pass() {
    const issues = await this.openIssues();
    if (!this.posted) {
      const { posted, introducedAt } = await this.loadPosted();
      const since = Date.parse(introducedAt ?? (await this.send(intro())).timestamp);
      this.posted = posted;
      this.backlog ??= new Set(issues.filter((issue) => Date.parse(issue.created_at) <= since).map((issue) => issue.key));
    }
    // Someone is already working on an assigned issue. It is announced if it becomes free again.
    const fresh = issues.filter((issue) => !issue.assignees?.length && !this.posted.has(issue.key) && !this.backlog.has(issue.key));
    for (const batch of batches(fresh)) {
      const numbers = batch.map((issue) => issue.key).join(', ');
      try {
        await this.send(announcement(batch));
      } catch (error) {
        // One message Discord refuses must not hold back the others.
        if (!(error instanceof DiscordError && error.status === 400)) throw error;
        this.log(`${this.name}: could not post ${numbers}. ${error.message}`);
        continue;
      }
      for (const issue of batch) this.posted.add(issue.key);
      this.log(`${this.name}: posted ${numbers}.`);
    }
  }

  /** Sends a message once. When its outcome is unknown, the channel is read again before anything else is sent. */
  async send(message) {
    try {
      return await this.api('POST', `/channels/${this.channelId}/messages`, message);
    } catch (error) {
      if (!(error instanceof DiscordError && error.status === 400)) this.posted = null;
      throw error;
    }
  }

  /** The open good first issues of every repository, oldest first. */
  async openIssues() {
    const found = [];
    for (const repo of REPOS) {
      for (let page = 1; ; page++) {
        const res = await this.github(
          `/repos/${repo.name}/issues?state=open&labels=${encodeURIComponent(LABEL)}&sort=created&direction=asc&per_page=100&page=${page}`,
        );
        const items = res.ok ? await res.json().catch(() => null) : null;
        if (!Array.isArray(items)) throw new RetryLater(`GitHub gave no usable list of issues for ${repo.name}.`);
        // GitHub lists pull requests as issues too.
        found.push(...items.filter((item) => !item.pull_request).map((item) => ({ ...item, repo, key: key(repo.name, item.number) })));
        if (items.length < 100) break;
      }
    }
    return found;
  }

  /** The issues the bot has announced and when it introduced the channel, read from its own messages, newest first. */
  async loadPosted() {
    const me = await this.api('GET', '/users/@me');
    const channel = await this.api('GET', `/channels/${this.channelId}`);
    if (!TEXT_CHANNELS.has(channel.type)) throw new Error('ISSUES_CHANNEL_ID is not a text channel.');

    const posted = new Set();
    for (let before = ''; ; ) {
      const page = await this.api('GET', `/channels/${this.channelId}/messages?limit=100${before}`);
      for (const message of page) {
        if (message.author?.id !== me.id) continue;
        const texts = textsOf(message);
        if (texts[0] === INTRO_TITLE) return { posted, introducedAt: message.timestamp };
        for (const [, path] of texts.join('\n').matchAll(ISSUE_LINK)) posted.add(path.toLowerCase());
      }
      if (page.length < 100) return { posted, introducedAt: null };
      before = `&before=${page.at(-1).id}`;
    }
  }
}

module.exports = { IssueFeed, readIssueFeedConfig };
