'use strict';

const assert = require('node:assert/strict');
const { test, afterEach } = require('node:test');
const { Modmail, readModmailConfig } = require('../src/modmail');

const GUILD = '900000000000000010';
const BOT = '900000000000000012';
const MODS = '900000000000000040';
const SAM = '900000000000000050';
const ADA = '900000000000000051';
const MODERATOR = '900000000000000060';
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.DISCORD_API;
});

/** Discord in memory: channels with messages, threads and check marks. `world.fail` can answer a call instead. */
function fakeDiscord() {
  process.env.DISCORD_API = 'https://discord.test/api';
  const world = { messages: [], threads: [], confirmed: [], fail: null, everyoneDenied: '1024' };
  let next = 1;
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status });
  globalThis.fetch = async (input, { method, body: raw }) => {
    const path = new URL(String(input)).pathname.replace('/api', '');
    const body = raw ? JSON.parse(raw) : null;
    const failed = world.fail?.(method, path);
    if (failed) return json({ code: 0 }, failed);
    let match;
    if (path === `/channels/${MODS}`) {
      return json({ id: MODS, type: 15, guild_id: GUILD, permission_overwrites: [{ id: GUILD, deny: world.everyoneDenied }] });
    }
    if (path === `/guilds/${GUILD}/threads/active`) return json({ threads: world.threads.filter((thread) => !thread.archived) });
    if (path === '/users/@me/channels') return json({ id: `dm-${body.recipient_id}` });
    if ((match = /^\/channels\/([^/]+)\/threads$/.exec(path))) {
      assert.deepEqual(body.message.allowed_mentions, { parse: [] });
      const thread = { id: `t${next++}`, parent_id: match[1], owner_id: BOT, name: body.name };
      world.threads.push(thread);
      world.messages.push({ id: thread.id, channel: thread.id, author: { id: BOT }, ...body.message });
      return json(thread);
    }
    if ((match = /^\/channels\/[^/]+\/messages\/([^/]+)\/reactions\//.exec(path))) {
      world.confirmed.push(match[1]);
      return new Response(null, { status: 204 });
    }
    if ((match = /^\/channels\/([^/]+)\/messages$/.exec(path)) && method === 'POST') {
      assert.deepEqual(body.allowed_mentions, { parse: [] });
      const message = { id: `m${next++}`, channel: match[1], author: { id: BOT }, ...body };
      world.messages.push(message);
      return json(message);
    }
    if ((match = /^\/channels\/[^/]+\/messages\/([^/]+)$/.exec(path))) {
      const message = world.messages.find(({ id }) => id === match[1]);
      return message ? json(message) : json({ code: 10008 }, 404);
    }
    if ((match = /^\/channels\/([^/]+)$/.exec(path))) return json(world.threads.find(({ id }) => id === match[1]) ?? { id: match[1] });
    throw new Error(`Unexpected request: ${method} ${path}`);
  };
  world.in = (channel) => world.messages.filter((message) => message.channel === channel);
  return world;
}

const modmail = (log = () => {}) => new Modmail({ token: 't', forumId: MODS, log, sleep: async () => {} });
const dm = (content, user = SAM, extra = {}) => ({
  id: `dm-message-${content}`,
  type: 0,
  channel_id: `dm-${user}`,
  author: { id: user, username: user === SAM ? 'sam' : 'ada' },
  content,
  ...extra,
});
const inThread = (thread, content, extra = {}) => ({
  id: `mod-message-${content}`,
  type: 0,
  guild_id: GUILD,
  channel_id: thread,
  author: { id: MODERATOR, username: 'mod' },
  mentions: [{ id: BOT }],
  content,
  ...extra,
});

test('modmail is off by default and needs a channel ID', () => {
  assert.equal(readModmailConfig({}), null);
  assert.deepEqual(readModmailConfig({ TICKETS_FORUM_CHANNEL_ID: ` ${MODS} ` }), { forumId: MODS });
  assert.throws(() => readModmailConfig({ TICKETS_FORUM_CHANNEL_ID: 'mods' }), /TICKETS_FORUM_CHANNEL_ID/);
});

test('a member gets one thread, also for two quick messages and after a restart', async () => {
  const world = fakeDiscord();
  const bot = modmail();
  await Promise.all([bot.onMessage(dm('one'), BOT), bot.onMessage(dm('two'), BOT)]);
  await modmail().onMessage(dm('three'), BOT);

  assert.equal(world.threads.length, 1);
  assert.equal(world.threads[0].name, `sam ${SAM}`);
  assert.deepEqual(world.in(world.threads[0].id).slice(1).map((message) => message.embeds[0].description), ['one', 'two', 'three']);
  assert.equal(world.in(`dm-${SAM}`).length, 1, 'one written confirmation');
  assert.deepEqual(world.confirmed, ['dm-message-two', 'dm-message-three']);
  assert.equal(bot.waiting.size, 0);
});

test('members have separate threads, and a closed one is not used again', async () => {
  const world = fakeDiscord();
  const bot = modmail();
  await bot.onMessage(dm('hi'), BOT);
  await bot.onMessage(dm('hi', ADA), BOT);
  assert.equal(world.threads.length, 2);
  world.threads[0].archived = true;
  await bot.onMessage(dm('again'), BOT);
  assert.equal(world.threads.length, 3);
});

test('a moderator’s answer reaches the right member without the mention, and is confirmed', async () => {
  const world = fakeDiscord();
  const bot = modmail();
  await bot.onMessage(dm('hi'), BOT);
  await bot.onMessage(dm('hi', ADA), BOT);
  await bot.onMessage(inThread(world.threads[1].id, `<@${BOT}> hello Ada`, { id: 'answer' }), BOT);
  assert.equal(world.in(`dm-${ADA}`).at(-1).content, '**Moderators:** hello Ada');
  assert.equal(world.in(`dm-${SAM}`).length, 1);
  assert.deepEqual(world.confirmed, ['answer']);
});

test('what moderators say to each other, mentions elsewhere and bots are never passed on', async () => {
  const world = fakeDiscord();
  const bot = modmail();
  await bot.onMessage(dm('hi'), BOT);
  const before = world.messages.length;
  const thread = world.threads[0].id;
  await bot.onMessage(inThread(thread, 'ban them?', { mentions: [] }), BOT);
  await bot.onMessage(inThread(thread, 'I am a bot', { author: { id: '1', bot: true } }), BOT);
  await bot.onMessage(inThread('900000000000000099', 'hello bot'), BOT);
  // A report in the same forum names a member too, and anyone could start a post that looks like a conversation.
  const named = (title) => [{ components: [{ content: title }, { content: `<@${SAM}>` }] }];
  for (const [id, owner, title] of [['report', BOT, '## Reported message'], ['fake', MODERATOR, '## Message to the moderators']]) {
    world.messages.push({ id, channel: id, author: { id: owner }, components: named(title) });
    world.threads.push({ id, parent_id: MODS, owner_id: owner, name: 'x' });
    await bot.onMessage(inThread(id, 'not modmail'), BOT);
  }
  await bot.onMessage(dm('', SAM, { type: 6 }), BOT);
  assert.equal(world.messages.length, before + 2);
});

test('files and long answers are split into messages Discord accepts', async () => {
  const world = fakeDiscord();
  const bot = modmail();
  const url = (i) => `https://cdn.discordapp.com/${i}/${'x'.repeat(300)}`;
  await bot.onMessage(dm('', SAM, { attachments: Array.from({ length: 10 }, (_, i) => ({ url: url(i) })) }), BOT);
  const thread = world.threads[0].id;
  const sent = world.in(thread).slice(1).map((message) => message.content);
  assert.deepEqual(sent.join('\n').split('\n'), Array.from({ length: 10 }, (_, i) => url(i)));

  await bot.onMessage(inThread(thread, '😀'.repeat(2000)), BOT);
  const answers = world.in(`dm-${SAM}`).slice(1).map((message) => message.content);
  assert.equal(answers.join(''), `**Moderators:** ${'😀'.repeat(2000)}`);
  for (const content of [...sent, ...answers]) {
    assert.ok(content.length <= 2000);
    assert.ok(content.isWellFormed());
  }
});

test('a failed delivery is told to the member and to the moderator', async () => {
  const world = fakeDiscord();
  const logs = [];
  const bot = modmail((line) => logs.push(line));
  world.fail = (method, path) => method === 'POST' && path === `/channels/${MODS}/threads` && 403;
  await bot.onMessage(dm('secret'), BOT);
  assert.match(world.in(`dm-${SAM}`)[0].content, /could not be delivered/);
  assert.match(logs[0], /^Modmail: Missing permission/);
  assert.doesNotMatch(logs.join(), /secret/);

  world.fail = null;
  await bot.onMessage(dm('hi'), BOT);
  world.fail = (method, path) => path === `/channels/dm-${SAM}/messages` && 403;
  await bot.onMessage(inThread(world.threads[0].id, 'hello'), BOT);
  assert.match(world.in(world.threads[0].id).at(-1).content, /^Not delivered\. The member has left/);
  assert.deepEqual(world.confirmed, []);
});

test('a flood in one chat is cut off', async () => {
  const world = fakeDiscord();
  const bot = modmail();
  await Promise.all(Array.from({ length: 50 }, (_, i) => bot.onMessage(dm(`n${i}`), BOT)));
  assert.equal(world.in(world.threads[0].id).length, 21, 'the first message and 20 passed on');
});

test('nothing is posted while everyone can see the forum', async () => {
  const world = fakeDiscord();
  world.everyoneDenied = '0';
  await modmail().onMessage(dm('hi'), BOT);
  assert.equal(world.threads.length, 0);
  assert.match(world.in(`dm-${SAM}`)[0].content, /could not be delivered/);
});
