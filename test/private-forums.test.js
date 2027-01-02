'use strict';

const assert = require('node:assert/strict');
const { test, afterEach } = require('node:test');
const { PrivateForums, OFFICIAL_ARTICLES_FORUM_ID } = require('../src/private-forums');

const GUILD = '900000000000000010';
const BOT = '900000000000000012';
const TICKETS = '900000000000000040';
const VIEW = 1024n;
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.DISCORD_API;
});

function fakeServer() {
  process.env.DISCORD_API = 'https://discord.test/api';
  const forum = (id) => ({ id, name: id, guild_id: GUILD, permission_overwrites: [] });
  const world = { forums: { [TICKETS]: forum(TICKETS), [OFFICIAL_ARTICLES_FORUM_ID]: forum(OFFICIAL_ARTICLES_FORUM_ID) }, puts: [], refuse: null };
  const roles = [
    { id: GUILD, name: '@everyone', permissions: '8192' },
    { id: 'mods', name: 'Moderator', permissions: String(1n << 40n) },
    { id: 'creators', name: 'Creator', permissions: '1024' },
    { id: 'other-bot', name: 'Other bot', permissions: '8', managed: true },
  ];
  globalThis.fetch = async (input, { method, body }) => {
    const path = new URL(String(input)).pathname.replace('/api', '');
    if (path === '/users/@me') return Response.json({ id: BOT });
    if (path === `/guilds/${GUILD}/roles`) return Response.json(roles);
    const [, id, overwrite] = /^\/channels\/(\d+)(?:\/permissions\/(.+))?$/.exec(path);
    if (method === 'GET') return Response.json(world.forums[id]);
    if (world.refuse === overwrite) return Response.json({ code: 50013 }, { status: 403 });
    world.puts.push(`${id} ${overwrite}`);
    const list = world.forums[id].permission_overwrites;
    world.forums[id].permission_overwrites = [...list.filter((o) => o.id !== overwrite), { id: overwrite, ...JSON.parse(body) }];
    return new Response(null, { status: 204 });
  };
  return world;
}

const setUp = (log = () => {}) => new PrivateForums({ token: 't', ticketsForumId: TICKETS, log, sleep: async () => {} });
const seen = (world, id, by) => world.forums[id].permission_overwrites.find((o) => o.id === by);

test('a forum is opened to the bot and the moderating roles before it is closed to everyone', async () => {
  const world = fakeServer();
  world.forums[TICKETS].permission_overwrites = [{ id: GUILD, type: 0, allow: '1088', deny: '2048' }];
  const logs = [];
  const forums = setUp((line) => logs.push(line));
  forums.addOfficial();
  await forums.run();

  assert.deepEqual(world.puts.slice(0, 3), [`${TICKETS} ${BOT}`, `${TICKETS} mods`, `${TICKETS} ${GUILD}`]);
  assert.equal(world.puts.length, 6, 'both forums');
  assert.deepEqual(seen(world, TICKETS, GUILD), { id: GUILD, type: 0, allow: '64', deny: '3072' }, 'the rest of the setting is kept');
  assert.deepEqual(seen(world, TICKETS, 'mods'), { id: 'mods', type: 0, allow: '1024', deny: '0' });
  assert.ok(BigInt(seen(world, TICKETS, BOT).allow) & VIEW);
  assert.match(logs[0], /open to: Moderator\.$/);
});

test('a private forum is left as it is', async () => {
  const world = fakeServer();
  await setUp().run();
  world.puts.length = 0;
  await setUp().run();
  assert.deepEqual(world.puts, []);
});

test('a refusal is logged, tried again and never closes the forum on the bot', async () => {
  const world = fakeServer();
  const logs = [];
  world.refuse = BOT;
  const forums = setUp((line) => logs.push(line));
  await forums.run();
  assert.match(logs[0], /could not set up 900000000000000040\. Missing permission/);
  assert.deepEqual(world.puts, []);
  world.refuse = null;
  await forums.run();
  assert.equal(world.puts.length, 3);
});
