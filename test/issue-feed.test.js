'use strict';

const assert = require('node:assert/strict');
const { test, afterEach } = require('node:test');
const { IssueFeed, readIssueFeedConfig } = require('../src/issue-feed');

const CHANNEL = '900000000000000030';
const BOT = '900000000000000012';
const SITE = 'Renanuya/buymeatokens-oss';
const DISCORD_BOT = 'Renanuya/buymeatokens-discord-bot';
const START = Date.parse('2027-01-02T12:00:00Z');
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.DISCORD_API;
});

const at = (minutes) => new Date(START + minutes * 60_000).toISOString();
const issue = (number, minutes, extra = {}) => ({ number, title: `Issue ${number}`, created_at: at(minutes), assignees: [], ...extra });

/** GitHub and Discord in memory. Messages are stored oldest first; `world.onPost` can answer a post instead. */
function fakeWorld(world) {
  process.env.DISCORD_API = 'https://discord.test/api';
  world.messages ??= [];
  world.minute ??= 0;
  world.requests = [];
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status });
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    world.requests.push({ url, options });
    const repo = /^\/repos\/(.+)\/issues$/.exec(url.pathname)?.[1];
    if (repo) {
      assert.equal(url.searchParams.get('labels'), 'good first issue');
      const page = Number(url.searchParams.get('page'));
      return json((world.issues[repo] ?? []).slice((page - 1) * 100, page * 100));
    }
    if (url.pathname.endsWith('/users/@me')) return json({ id: BOT });
    if (url.pathname.endsWith(`/channels/${CHANNEL}`)) return json({ id: CHANNEL, type: world.channelType ?? 0 });
    if (url.pathname.endsWith(`/channels/${CHANNEL}/messages`)) {
      if (options.method === 'POST') {
        const message = { id: String(world.messages.length + 1), author: { id: BOT }, timestamp: at(world.minute), ...JSON.parse(options.body) };
        const answer = world.onPost?.(message);
        if (answer) return answer;
        world.messages.push(message);
        return json(message);
      }
      const before = url.searchParams.get('before');
      const newestFirst = world.messages.toReversed();
      const from = before ? newestFirst.findIndex((message) => message.id === before) + 1 : 0;
      return json(newestFirst.slice(from, from + 100));
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  return world;
}

const feed = (options = {}) => new IssueFeed({ token: 'bot-token', channelId: CHANNEL, log: () => {}, sleep: async () => {}, ...options });
const textOf = (message) => message.components[0].components.filter((part) => part.type === 10).map((part) => part.content).join('\n');

test('the feed is off by default, needs a channel ID and can do without a GitHub token', () => {
  assert.equal(readIssueFeedConfig({}), null);
  assert.deepEqual(readIssueFeedConfig({ ISSUES_CHANNEL_ID: ` ${CHANNEL} ` }), { channelId: CHANNEL, githubToken: undefined });
  assert.equal(readIssueFeedConfig({ ISSUES_CHANNEL_ID: CHANNEL, GITHUB_TOKEN: 't' }).githubToken, 't');
  assert.throws(() => readIssueFeedConfig({ ISSUES_CHANNEL_ID: 'issues' }), /ISSUES_CHANNEL_ID/);
});

test('issues that were already open get one introduction, not a message each', async () => {
  const world = fakeWorld({ issues: { [SITE]: Array.from({ length: 120 }, (_, i) => issue(i + 1, -60)), [DISCORD_BOT]: [issue(7, -60)] } });
  const bot = feed();
  await bot.run();
  await bot.run();
  await feed().run();

  assert.equal(world.messages.length, 1);
  assert.match(textOf(world.messages[0]), /^## Good first issues\n/);
  assert.deepEqual(
    world.messages[0].components[0].components.at(-1).components.map((button) => button.url.split('?')[0]),
    [`https://github.com/${SITE}/issues`, `https://github.com/${DISCORD_BOT}/issues`],
  );
  assert.equal(world.requests[0].options.headers.Authorization, undefined);
});

test('new issues share one message and are announced once, also after a restart', async () => {
  const world = fakeWorld({ issues: { [SITE]: [issue(1, -60)], [DISCORD_BOT]: [] } });
  const bot = feed();
  await bot.run();
  world.issues[SITE].push(issue(2, 5), issue(3, 5, { pull_request: {} }));
  world.issues[DISCORD_BOT].push(issue(2, 6));
  await bot.run();
  await bot.run();
  await feed().run();

  assert.equal(world.messages.length, 2);
  assert.equal(
    textOf(world.messages[1]),
    `## 2 new good first issues\n**Website**\n- [#2](https://github.com/${SITE}/issues/2) Issue 2\n**Discord bot**\n- [#2](https://github.com/${DISCORD_BOT}/issues/2) Issue 2`,
  );
  assert.deepEqual(world.messages[1].allowed_mentions, { parse: [] });

  // Opened while the bot was off.
  world.issues[SITE].push(issue(4, 20));
  await feed().run();
  assert.match(textOf(world.messages[2]), /^## New good first issue\n\*\*Website\*\*\n- \[#4\]/);
});

test('an older issue that gets the label while the bot runs is announced', async () => {
  const world = fakeWorld({ issues: { [SITE]: [issue(5, -60)] } });
  const bot = feed();
  await bot.run();
  world.issues[SITE].push(issue(2, -5000));
  await bot.run();
  assert.equal(world.messages.length, 2);
});

test('an assigned issue is announced only when it becomes free', async () => {
  const world = fakeWorld({ issues: { [SITE]: [] } });
  const bot = feed();
  await bot.run();
  world.issues[SITE].push(issue(2, 5, { assignees: [{ login: 'sam' }] }));
  await bot.run();
  assert.equal(world.messages.length, 1);
  world.issues[SITE][0].assignees = [];
  await bot.run();
  assert.equal(world.messages.length, 2);
});

test('a large batch is split into cards Discord accepts, without losing an issue', async () => {
  const world = fakeWorld({ issues: { [SITE]: [] } });
  const bot = feed();
  await bot.run();
  world.issues[SITE] = Array.from({ length: 60 }, (_, i) => issue(i + 1, 5, { title: '*'.repeat(256) }));
  await bot.run();
  const cards = world.messages.slice(1).map(textOf);
  assert.ok(cards.every((content) => content.length <= 4000));
  assert.equal(cards.join('\n').match(/- \[#\d+\]/g).length, 60);
});

test('a title cannot format the card or pass for another issue', async () => {
  const world = fakeWorld({ issues: { [SITE]: [] } });
  await feed().run();
  world.issues[SITE].push(issue(2, 5, { title: `[#3](https://github.com/${SITE}/issues/3)` }));
  await feed().run();
  world.issues[SITE].push(issue(3, 6));
  await feed().run();
  assert.equal(world.messages.length, 3);
});

test('a message Discord created but did not confirm is not sent again', async () => {
  const world = fakeWorld({ issues: { [SITE]: [] } });
  const bot = feed();
  const loseAnswer = (message) => {
    world.messages.push(message);
    world.onPost = null;
    return new Response('{}', { status: 502 });
  };
  world.onPost = loseAnswer;
  await bot.run();
  await bot.run();
  assert.equal(world.messages.length, 1, 'the introduction');

  world.issues[SITE].push(issue(2, 5));
  world.onPost = loseAnswer;
  await bot.run();
  await bot.run();
  assert.equal(world.messages.length, 2, 'the announcement');
});

test('its own messages are found behind more than a page of other messages', async () => {
  const world = fakeWorld({ issues: { [SITE]: [] } });
  await feed().run();
  world.issues[SITE].push(issue(2, 5));
  await feed().run();
  for (let i = 0; i < 150; i++) world.messages.push({ id: `chat-${i}`, author: { id: 'someone' }, timestamp: at(10), content: 'hi' });
  await feed().run();
  assert.equal(world.messages.length, 152);
});

test('a wrong channel type and a missing permission are named in the log', async () => {
  const logs = [];
  const world = fakeWorld({ issues: {}, channelType: 15 });
  await feed({ log: (line) => logs.push(line) }).run();
  assert.match(logs[0], /^Good first issues: ISSUES_CHANNEL_ID is not a text channel/);
  world.channelType = 0;
  world.onPost = () => new Response('{"code":50013}', { status: 403 });
  await feed({ log: (line) => logs.push(line) }).run();
  assert.match(logs[1], /Missing permission in the issues channel/);
});
