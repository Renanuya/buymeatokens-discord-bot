'use strict';

const assert = require('node:assert/strict');
const { test, afterEach } = require('node:test');
const { Showcase, readShowcaseConfig, plain, repoKey, badgeCreators } = require('../src/showcase');

const FORUM = '900000000000000020';
const GUILD = '900000000000000010';
const BOT = '900000000000000012';
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.DISCORD_API;
});

let nextId = 1;
const repo = (fullName, extra = {}) => ({
  id: nextId++,
  full_name: fullName,
  name: fullName.split('/')[1],
  html_url: `https://github.com/${fullName}`,
  description: `${fullName} description`,
  private: false,
  ...extra,
});
/** A linked badge the way GitHub renders it: the image goes through GitHub's proxy and keeps its source address. */
const badge = (user, page = user) =>
  `<p><a href="https://buymeatokens.com/${page}?ref=badge" rel="nofollow"><img src="https://camo.githubusercontent.com/0a1b/68747470" alt="Buy me AI tokens" data-canonical-src="https://buymeatokens.com/api/badge/${user}?style=flat&amp;theme=iris" style="max-width: 100%;"></a></p>`;

/**
 * A stand-in for GitHub, buymeatokens.com and Discord. `world` holds the search results, READMEs, creator pages and
 * forum posts; `calls` records every request. An entry in `world.fail` (keyed by URL fragment) answers instead, once.
 */
function fakeWorld(world) {
  if (!world.bothBases) process.env.DISCORD_API = 'https://discord.test/api';
  const calls = [];
  const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers });
  world.threads ??= [];
  world.fail ??= {};
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input);
    const method = options.method ?? 'GET';
    calls.push(`${method} ${url}`);
    for (const [fragment, answers] of Object.entries(world.fail)) {
      if (url.includes(fragment) && answers.length) return answers.shift()();
    }
    if (url.startsWith('https://api.github.com/search/code')) return json({ items: world.search.map((repository) => ({ repository })) });
    const readme = /^https:\/\/api\.github\.com\/repos\/(.+)\/readme$/.exec(url);
    if (readme) return readme[1] in world.readmes ? new Response(world.readmes[readme[1]]) : json({}, 404);
    if (url.startsWith('https://buymeatokens.com/')) return new Response('', { status: world.creators.includes(url.split('/').pop()) ? 200 : 404 });
    if (url.endsWith('/users/@me')) return json({ id: BOT });
    if (url.endsWith(`/channels/${FORUM}`)) return json({ id: FORUM, type: world.channelType ?? 15, guild_id: GUILD });
    if (url.endsWith(`/guilds/${GUILD}/threads/active`)) return json({ threads: world.threads.filter((t) => !t.archived) });
    if (url.includes(`/channels/${FORUM}/threads/archived/public`)) return json({ threads: world.threads.filter((t) => t.archived), has_more: false });
    if (method === 'POST' && url.endsWith(`/channels/${FORUM}/threads`)) {
      const body = JSON.parse(options.body);
      const id = String(900000000000001000n + BigInt(world.threads.length));
      world.threads.push({ id, parent_id: FORUM, owner_id: BOT, name: body.name, message: body.message });
      return json({ id }, 201);
    }
    const message = /\/channels\/(\d+)\/messages\/\1$/.exec(url);
    if (message) {
      const thread = world.threads.find((t) => t.id === message[1]);
      return thread?.message ? json(thread.message) : json({ code: 10008 }, 404);
    }
    throw new Error(`Unexpected request: ${method} ${url}`);
  };
  return calls;
}

const showcase = (options = {}) => new Showcase({ token: 'bot-token', forumId: FORUM, githubToken: 'gh-token', log: () => {}, sleep: async () => {}, ...options });
const posts = (calls) => calls.filter((call) => call.startsWith('POST'));

test('the showcase is off by default and needs a forum channel, a GitHub token and a sane interval', () => {
  assert.equal(readShowcaseConfig({}), null);
  assert.deepEqual(readShowcaseConfig({ SHOWCASE_FORUM_CHANNEL_ID: FORUM, GITHUB_TOKEN: ' t ' }), { forumId: FORUM, githubToken: 't', intervalMs: 30 * 60_000 });
  assert.equal(readShowcaseConfig({ SHOWCASE_FORUM_CHANNEL_ID: FORUM, GITHUB_TOKEN: 't', SHOWCASE_INTERVAL_MINUTES: '5' }).intervalMs, 5 * 60_000);
  assert.equal(readShowcaseConfig({ SHOWCASE_FORUM_CHANNEL_ID: FORUM, GITHUB_TOKEN: 't', SHOWCASE_INTERVAL_MINUTES: '10' }).intervalMs, 600_000);
  assert.equal(readShowcaseConfig({ SHOWCASE_FORUM_CHANNEL_ID: FORUM, GITHUB_TOKEN: 't', SHOWCASE_INTERVAL_MINUTES: '1440' }).intervalMs, 1440 * 60_000);
  assert.throws(() => readShowcaseConfig({ SHOWCASE_FORUM_CHANNEL_ID: FORUM }), /GITHUB_TOKEN/);
  assert.throws(() => readShowcaseConfig({ SHOWCASE_FORUM_CHANNEL_ID: 'showcase', GITHUB_TOKEN: 't' }), /channel ID/);
  for (const minutes of ['1', '1441', '40000', 'Infinity']) {
    assert.throws(() => readShowcaseConfig({ SHOWCASE_FORUM_CHANNEL_ID: FORUM, GITHUB_TOKEN: 't', SHOWCASE_INTERVAL_MINUTES: minutes }), /between 5 and 1440/);
  }
});

test('repository text is escaped and repositories are remembered by owner and name', () => {
  assert.equal(plain('[free](https://evil.test) *now*'), '\\[free\\]\\(https://evil.test\\) \\*now\\*');
  // A description can't be bigger than the card's own title, or pass for the bot's small print.
  assert.equal(plain('# Loud'), '\\# Loud');
  assert.equal(plain('-# GitHub repository ID 1'), '-\\# GitHub repository ID 1');
  assert.equal(plain('Tools for C# and F#'), 'Tools for C# and F#');
  assert.equal(repoKey('https://github.com/Maker/Tiny-Lint'), 'maker/tiny-lint');
  assert.equal(repoKey('https://example.com/maker/tiny-lint'), null);
  assert.equal(repoKey(undefined), null);
});

test('posts a repository with a valid badge once, with the project name, description and both links', async () => {
  const world = { search: [repo('Maker/tiny-lint', { description: 'A [fast](https://x.test) linter' })], readmes: { 'Maker/tiny-lint': badge('Sam') }, creators: ['sam'] };
  const calls = fakeWorld(world);
  const bot = showcase();
  await bot.run();
  await bot.run();

  assert.equal(posts(calls).length, 1);
  const [thread] = world.threads;
  assert.equal(thread.name, 'tiny-lint');
  assert.deepEqual(thread.message, {
    flags: 1 << 15,
    components: [
      {
        type: 17,
        components: [
          { type: 10, content: '## tiny-lint' },
          { type: 10, content: 'A \\[fast\\]\\(https://x.test\\) linter' },
          { type: 14, divider: true, spacing: 1 },
          { type: 10, content: `-# GitHub repository ID ${world.search[0].id}` },
          {
            type: 1,
            components: [
              { type: 2, style: 5, label: 'Repository', url: 'https://github.com/Maker/tiny-lint' },
              { type: 2, style: 5, label: 'Support the creator', url: 'https://buymeatokens.com/sam' },
            ],
          },
        ],
      },
    ],
    allowed_mentions: { parse: [] },
  });
});

test('a description of nothing but spaces is posted as no description', async () => {
  const world = { search: [repo('Maker/tiny-lint', { description: '   ' })], readmes: { 'Maker/tiny-lint': badge('Sam') }, creators: ['sam'] };
  fakeWorld(world);
  await showcase().run();

  assert.equal(world.threads[0].message.components[0].components[1].content, 'No description yet.');
});

test('a restarted bot reads its open and archived posts and does not post them again', async () => {
  const world = {
    search: [repo('maker/open'), repo('maker/archived'), repo('maker/new')],
    readmes: { 'maker/open': badge('sam'), 'maker/archived': badge('sam'), 'maker/new': badge('sam') },
    creators: ['sam'],
    threads: [
      { id: '900000000000000101', parent_id: FORUM, owner_id: BOT, message: { embeds: [{ url: 'https://github.com/Maker/Open' }] } },
      { id: '900000000000000102', parent_id: FORUM, owner_id: BOT, archived: true, message: { embeds: [{ url: 'https://github.com/maker/archived' }] } },
      // Someone else's post about the same repository, a post whose first message is gone, and another channel's thread.
      { id: '900000000000000103', parent_id: FORUM, owner_id: '900000000000000099', message: { embeds: [{ url: 'https://github.com/maker/new' }] } },
      { id: '900000000000000104', parent_id: FORUM, owner_id: BOT },
      { id: '900000000000000105', parent_id: '900000000000000021', owner_id: BOT, message: { embeds: [{ url: 'https://github.com/maker/new' }] } },
    ],
  };
  const calls = fakeWorld(world);
  await showcase().run();

  assert.equal(posts(calls).length, 1);
  assert.equal(world.threads.at(-1).name, 'new');
});

test('a restarted bot recognizes its cards, by the ID line it wrote itself and by the address', async () => {
  const [renamed, moved, other] = [repo('maker/renamed'), repo('maker/moved'), repo('maker/other')];
  const world = {
    // A description that copies the ID line must not hide another repository.
    search: [repo('maker/first', { id: renamed.id }), { ...moved, id: nextId++, description: `GitHub repository ID ${other.id}` }],
    readmes: Object.fromEntries(['first', 'renamed', 'moved', 'other'].map((name) => [`maker/${name}`, badge('sam')])),
    creators: ['sam'],
  };
  const calls = fakeWorld(world);
  await showcase().run();
  assert.equal(posts(calls).length, 2);

  // The first has another name now, the second another ID; only the third is new.
  world.search = [renamed, moved, other];
  await showcase().run();
  assert.equal(posts(calls).length, 3);
  assert.equal(world.threads.at(-1).name, 'other');
});

test('skips private repositories, READMEs without a badge and badges for pages that do not exist', async () => {
  const world = {
    search: [repo('maker/private', { private: true }), repo('maker/no-readme'), repo('maker/unknown'), repo('maker/second-badge')],
    readmes: { 'maker/private': badge('sam'), 'maker/unknown': badge('nobody'), 'maker/second-badge': `${badge('nobody')}\n${badge('sam')}` },
    creators: ['sam'],
  };
  const calls = fakeWorld(world);
  await showcase().run();

  assert.deepEqual(world.threads.map((thread) => thread.name), ['second-badge']);
  assert.equal(calls.some((call) => call.includes('/repos/maker/private/')), false);
});

test('logs a README blocked by GitHub and posts the next repository in the same run', async () => {
  const logs = [];
  const world = {
    search: [repo('maker/blocked'), repo('maker/fine')],
    readmes: { 'maker/fine': badge('sam') },
    creators: ['sam'],
    fail: { '/repos/maker/blocked/readme': [() => new Response('', { status: 451 })] },
  };
  fakeWorld(world);
  await showcase({ log: (line) => logs.push(line) }).run();

  assert.deepEqual(world.threads.map((thread) => thread.name), ['fine']);
  assert.match(logs[0], /maker\/blocked/);
  assert.match(logs[0], /451/);
});

test('stops before the next README on authentication errors, rate limits and GitHub failures', async () => {
  for (const [status, headers] of [[401], [429], [451, { 'retry-after': '60' }], [503]]) {
    const world = {
      search: [repo('maker/first'), repo('maker/second')],
      readmes: { 'maker/second': badge('sam') },
      creators: ['sam'],
      fail: { '/repos/maker/first/readme': [() => new Response('', { status, headers })] },
    };
    const calls = fakeWorld(world);
    await showcase().run();

    assert.ok(calls.some((call) => call.endsWith('/repos/maker/first/readme')));
    assert.equal(calls.some((call) => call.endsWith('/repos/maker/second/readme')), false, `HTTP ${status}`);
    assert.equal(posts(calls).length, 0);
  }
});

test('waits for a GitHub rate limit to reset, then carries on', async () => {
  let now = 1_000_000;
  const reset = 2_000;
  const world = {
    search: [repo('maker/tiny-lint')],
    readmes: { 'maker/tiny-lint': badge('sam') },
    creators: ['sam'],
    fail: { '/search/code': [() => new Response('{}', { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) } })] },
  };
  const calls = fakeWorld(world);
  const bot = showcase({ now: () => now });
  await bot.run();
  assert.equal(bot.notBefore, reset * 1000);
  assert.equal(world.threads.length, 0);

  const before = calls.length;
  await bot.run();
  assert.equal(calls.length, before, 'asks nothing while rate limited');

  now = reset * 1000;
  await bot.run();
  assert.equal(world.threads.length, 1);
});

test('honors Retry-After and retries temporary failures on the next run', async () => {
  let now = 5_000;
  const world = {
    search: [repo('maker/tiny-lint')],
    readmes: { 'maker/tiny-lint': badge('sam') },
    creators: ['sam'],
    fail: {
      '/search/code': [() => new Response('{}', { status: 429, headers: { 'retry-after': '60' } }), () => new Response('', { status: 502 }), () => { throw new TypeError('fetch failed'); }],
      'buymeatokens.com/sam': [() => new Response('', { status: 503 })],
    },
  };
  fakeWorld(world);
  const bot = showcase({ now: () => now });
  await bot.run();
  assert.equal(bot.notBefore, 65_000);
  now = 65_000;
  await bot.run(); // 502
  await bot.run(); // network failure
  await bot.run(); // buymeatokens.com is down: not treated as "no such creator"
  assert.equal(world.threads.length, 0);
  await bot.run();
  assert.equal(world.threads.length, 1);
});

test('waits out a Discord rate limit and keeps going after a post Discord refuses', async () => {
  const slept = [];
  const world = {
    search: [repo('maker/refused'), repo('maker/fine')],
    readmes: { 'maker/refused': badge('sam'), 'maker/fine': badge('sam') },
    creators: ['sam'],
    fail: {
      [`/channels/${FORUM}/threads`]: [
        () => new Response(JSON.stringify({ retry_after: 1.2 }), { status: 429 }),
        () => new Response(JSON.stringify({ code: 40067, message: 'A tag is required' }), { status: 400 }),
      ],
    },
  };
  fakeWorld(world);
  // The archived-posts listing shares the URL fragment, so it is read before the failures are armed.
  const armed = world.fail[`/channels/${FORUM}/threads`];
  world.fail = {};
  const bot = showcase({ sleep: async (ms) => slept.push(ms) });
  bot.posted = await bot.loadPosted();
  world.fail[`/channels/${FORUM}/threads`] = armed;
  await bot.run();

  assert.deepEqual(slept, [1200]);
  assert.deepEqual(world.threads.map((thread) => thread.name), ['fine']);
});

test('reports a channel that is not a forum and a missing permission without posting', async () => {
  const logs = [];
  const world = { search: [repo('maker/tiny-lint')], readmes: { 'maker/tiny-lint': badge('sam') }, creators: ['sam'], channelType: 0 };
  const calls = fakeWorld(world);
  await showcase({ log: (line) => logs.push(line) }).run();
  assert.match(logs[0], /not a forum channel/);

  world.channelType = 15;
  world.fail = { [`/channels/${FORUM}/threads`]: [() => new Response(JSON.stringify({ code: 50013 }), { status: 403 })] };
  await showcase({ log: (line) => logs.push(line) }).run();
  assert.match(logs[1], /Embed Links/);
  assert.equal(posts(calls).length, 0);
});

test('a post Discord created but never confirmed is not sent to the second API base or posted again', async () => {
  const world = { search: [repo('maker/tiny-lint')], readmes: { 'maker/tiny-lint': badge('sam') }, creators: ['sam'], bothBases: true };
  const calls = fakeWorld(world);
  const answer = globalThis.fetch;
  let lose = true;
  globalThis.fetch = async (input, options = {}) => {
    const res = await answer(input, options);
    if (options.method === 'POST' && lose) {
      lose = false;
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    }
    return res;
  };
  const bot = showcase();
  await bot.run();

  assert.deepEqual(posts(calls), [`POST https://discord.com/api/v10/channels/${FORUM}/threads`]);
  assert.equal(world.threads.length, 1, 'Discord created the post');
  assert.equal(bot.posted, null, 'the forum is read again before anything else is posted');

  await bot.run();
  await bot.run();
  assert.equal(posts(calls).length, 1);
  assert.equal(world.threads.length, 1);

  // And a restarted bot finds it too.
  await showcase().run();
  assert.equal(posts(calls).length, 1);
});

test('after an unconfirmed post nothing is posted until the forum can be read again', async () => {
  const world = { search: [repo('maker/first'), repo('maker/second')], readmes: { 'maker/first': badge('sam'), 'maker/second': badge('sam') }, creators: ['sam'] };
  const calls = fakeWorld(world);
  const answer = globalThis.fetch;
  let mode = 'ok';
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input);
    // Discord creates the post and then answers 502.
    if (options.method === 'POST' && mode === 'ok') {
      await answer(input, options);
      mode = 'forum-down';
      return new Response('{}', { status: 502 });
    }
    if (mode === 'forum-down' && url.includes('/threads/archived/public')) return new Response('{}', { status: 503 });
    return answer(input, options);
  };
  const bot = showcase();
  await bot.run();
  assert.equal(world.threads.length, 1);

  await bot.run();
  await bot.run();
  assert.equal(posts(calls).length, 1, 'no post while the forum cannot be read');

  mode = 'recovered';
  await bot.run();
  assert.deepEqual(world.threads.map((thread) => thread.name), ['first', 'second']);
  assert.equal(posts(calls).length, 2);
});

test('a renamed or moved repository is recognized by its GitHub ID', async () => {
  const original = repo('maker/old-name');
  const world = { search: [original], readmes: { 'maker/old-name': badge('sam'), 'newowner/new-name': badge('sam') }, creators: ['sam'] };
  const calls = fakeWorld(world);
  await showcase().run();
  world.search = [{ ...original, full_name: 'newowner/new-name', name: 'new-name', html_url: 'https://github.com/newowner/new-name' }];
  await showcase().run();
  assert.equal(posts(calls).length, 1);
});

test('only a badge image that links to the same creator counts as a badge', () => {
  const found = (html) => [...badgeCreators(html)];
  // Rendered by GitHub: proxied image with its source address, a direct image, and a <picture> inside the link.
  assert.deepEqual(found(badge('Sam')), ['sam']);
  assert.deepEqual(found('<a href="https://buymeatokens.com/sam"><img src="https://buymeatokens.com/api/badge/sam.svg" alt=""></a>'), ['sam']);
  assert.deepEqual(found('<a href="https://www.buymeatokens.com/sam/"><picture><source srcset="x"><img alt="" src="https://buymeatokens.com/api/badge/sam"></picture></a>'), ['sam']);
  assert.deepEqual(found(`${badge('nobody', 'other')}${badge('sam')}`), ['sam']);

  // A plain URL and a code example are text, not an image in a link.
  assert.deepEqual(found('<p>Add https://buymeatokens.com/api/badge/sam to your README.</p>'), []);
  assert.deepEqual(found('<pre><code>[![Buy me AI tokens](https://buymeatokens.com/api/badge/sam)](https://buymeatokens.com/sam)</code></pre>'), []);
  assert.deepEqual(found('<pre><code>&lt;a href="https://buymeatokens.com/sam"&gt;&lt;img src="https://buymeatokens.com/api/badge/sam"&gt;&lt;/a&gt;</code></pre>'), []);
  // The badge of one creator linking to another page, an unlinked image, a link without the image, other hosts.
  assert.deepEqual(found(badge('sam', 'mallory')), []);
  assert.deepEqual(found('<img src="https://buymeatokens.com/api/badge/sam">'), []);
  assert.deepEqual(found('<a href="https://buymeatokens.com/sam">Support me</a>'), []);
  assert.deepEqual(found('<a href="https://evil.test/sam"><img src="https://buymeatokens.com/api/badge/sam"></a>'), []);
  assert.deepEqual(found('<a href="https://buymeatokens.com/sam"><img src="https://evil.test/api/badge/sam" data-canonical-src="https://evil.test/api/badge/sam"></a>'), []);
  assert.deepEqual(found('<a href="https://buymeatokens.com/sam"><img src="https://camo.githubusercontent.com/x" data-canonical-src="https://buymeatokens.com/api/badge/alex"></a>'), []);
  assert.deepEqual(found('<a href="http://buymeatokens.com/sam"><img src="http://buymeatokens.com/api/badge/sam"></a>'), []);
});

test('a README that only mentions the badge address is not posted', async () => {
  const world = {
    search: [repo('maker/docs-only'), repo('maker/mismatch'), repo('maker/real')],
    readmes: {
      'maker/docs-only': '<pre><code>[![Buy me AI tokens](https://buymeatokens.com/api/badge/sam)](https://buymeatokens.com/sam)</code></pre>',
      'maker/mismatch': badge('sam', 'mallory'),
      'maker/real': badge('sam'),
    },
    creators: ['sam', 'mallory'],
  };
  const calls = fakeWorld(world);
  await showcase().run();
  assert.deepEqual(world.threads.map((thread) => thread.name), ['real']);
  assert.equal(calls.some((call) => call.includes('buymeatokens.com/mallory')), false);
});
