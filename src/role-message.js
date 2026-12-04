'use strict';

// The role message in the buymeatokens Discord: one Components V2 card in the style of the Welcome card, with the
// banner, how to qualify for each role and one button that checks both. buymeatokens.com answers the button.
// `!setup` (src/setup-command.js) posts it.

const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const BANNER = 'roles-banner.png';
/** Answered by buymeatokens.com (src/lib/discord-roles.ts): checks both roles in one GitHub sign-in. */
const BUTTON = 'bmt_roles';
/** Every button a role message has ever carried; older role messages are recognised and replaced by these. */
const ROLE_BUTTONS = new Set([BUTTON, 'bmt_verify', 'bmt_verify_creator']);
const IS_COMPONENTS_V2 = 1 << 15;

const text = (content) => ({ type: 10, content });
const divider = { type: 14, divider: true, spacing: 1 };

const card = {
  type: 17,
  components: [
    { type: 12, items: [{ media: { url: `attachment://${BANNER}` }, description: 'buymeatokens Roles.' }] },
    text(
      'Two roles show what you do here. One button checks both with your GitHub account and gives you every role ' +
        'you qualify for.',
    ),
    divider,
    text('**Creator**\nYou have a page on buymeatokens. Create yours at buymeatokens.com with your GitHub account.'),
    text(
      '**Contributor**\nYou have a merged pull request in buymeatokens-oss. Pick an issue, open a pull request and ' +
        'come back once it is merged.',
    ),
    divider,
    {
      type: 1,
      components: [
        { type: 2, style: 1, label: 'Get your roles', custom_id: BUTTON },
        { type: 2, style: 5, label: 'Create your page', url: 'https://buymeatokens.com' },
        { type: 2, style: 5, label: 'Find a first issue', url: 'https://github.com/Renanuya/buymeatokens-oss/contribute' },
      ],
    },
    text(
      '-# Verification checks your GitHub account and pull-request history. The private reply disappears 10 seconds ' +
        'after you open the verification link.',
    ),
  ],
};

const payload = {
  flags: IS_COMPONENTS_V2,
  components: [card],
  attachments: [{ id: 0, filename: BANNER }],
  allowed_mentions: { parse: [] },
};

/** The message as multipart form data: the payload plus the banner it shows. */
function roleMessageForm() {
  const form = new FormData();
  form.append('payload_json', JSON.stringify(payload));
  form.append('files[0]', new Blob([readFileSync(join(__dirname, '..', 'assets', BANNER))], { type: 'image/png' }), BANNER);
  return form;
}

/** Whether a message is a role message: it carries one of the role buttons. */
function isRoleMessage(message) {
  const walk = (components = []) => components.some((c) => ROLE_BUTTONS.has(c.custom_id) || walk(c.components));
  return walk(message.components);
}

module.exports = { payload, roleMessageForm, isRoleMessage, BUTTON, ROLE_BUTTONS };
