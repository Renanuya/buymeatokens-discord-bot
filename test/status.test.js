'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readStatusTexts, DEFAULT_STATUSES, MODMAIL_STATUS } = require('../src/status');

test('uses the default list when unset or still set to the old single default', () => {
  assert.deepEqual(readStatusTexts({}), DEFAULT_STATUSES);
  assert.deepEqual(readStatusTexts({ STATUS_TEXT: 'Verifying roles · buymeatokens.com' }), DEFAULT_STATUSES);
  assert.deepEqual(readStatusTexts({ TICKETS_FORUM_CHANNEL_ID: '900000000000000040' }), [...DEFAULT_STATUSES, MODMAIL_STATUS]);
  // Discord's limit for a custom status.
  assert.ok(DEFAULT_STATUSES.every((text) => text.length <= 128));
});

test('splits STATUS_TEXT at bars and shows nothing when it is blank', () => {
  assert.deepEqual(readStatusTexts({ STATUS_TEXT: 'one | two|' }), ['one', 'two']);
  assert.deepEqual(readStatusTexts({ STATUS_TEXT: ' ' }), []);
});
