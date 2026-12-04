'use strict';

const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { payload, BUTTON } = require('../src/role-message');

const walk = (components) => components.flatMap((c) => [c, ...walk(c.components ?? [])]);

test('the role message is one V2 card within Discord limits, with the button buymeatokens.com answers', () => {
  assert.equal(payload.flags, 1 << 15);
  assert.equal(payload.components.length, 1);
  assert.equal(payload.components[0].type, 17);
  assert.equal(payload.components[0].accent_color, undefined);
  assert.deepEqual(payload.allowed_mentions, { parse: [] });

  const all = walk(payload.components);
  const texts = all.filter((c) => c.type === 10).map((c) => c.content);
  assert.ok(texts.join('').length <= 4000);
  assert.ok(all.length <= 40);

  const buttons = all.filter((c) => c.type === 2);
  assert.equal(BUTTON, 'bmt_roles');
  assert.deepEqual(buttons.filter((b) => b.custom_id).map((b) => b.custom_id), ['bmt_roles']);
  for (const button of buttons) {
    assert.ok(button.label.length <= 80);
    if (button.url) assert.ok(button.url.startsWith('https://') && button.url.length <= 512);
  }

  const gallery = all.find((c) => c.type === 12);
  assert.equal(gallery.items[0].media.url, `attachment://${payload.attachments[0].filename}`);
  assert.ok(existsSync(join(__dirname, '..', 'assets', payload.attachments[0].filename)));
  assert.ok(texts.every((t) => !/[\u{1F300}-\u{1FAFF}]/u.test(t)), 'no emoji');
});
