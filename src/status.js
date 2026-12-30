'use strict';

/** The status the bot had before it rotated. A copied .env.example still sets it, so it means the default list too. */
const OLD_DEFAULT = 'Verifying roles · buymeatokens.com';
const DEFAULT_STATUSES = [
  OLD_DEFAULT,
  'Get your roles with one button',
  'Create your page · buymeatokens.com',
  '1M tokens is always $1',
  "We don't take a cut of your tips",
  'Add the badge to your README',
  'Find a first issue on GitHub',
];

/** The custom statuses to rotate through: STATUS_TEXT split at "|", the default list when unset, none when blank. */
function readStatusTexts(env) {
  const raw = env.STATUS_TEXT;
  if (raw === undefined || raw.trim() === OLD_DEFAULT) return DEFAULT_STATUSES;
  return raw.split('|').map((text) => text.trim()).filter(Boolean);
}

module.exports = { readStatusTexts, DEFAULT_STATUSES };
