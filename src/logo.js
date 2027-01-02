'use strict';

// Gives the official bot the site's current logo as its avatar and app icon, once per start. The picture is read from
// the site, which draws it from its single logo source, so no copy is kept here.

const { discord, explain, USER_AGENT } = require('./discord-api');

const LOGO = 'https://buymeatokens.com/images/logo.png';
/** The buymeatokens community server. Only the official bot is in it; a self-hosted bot keeps its own avatar. */
const OFFICIAL_GUILD_ID = '1575540719676817499';
const TIMEOUT_MS = 10_000;

/** Whether a READY event is the official bot's. */
const isOfficialBot = (ready) => Boolean(ready.guilds?.some((guild) => guild.id === OFFICIAL_GUILD_ID));

/** Never throws: a logo that can't be set is logged, and the bot keeps the one it has until the next start. */
async function updateLogo({ token, log = console.log }) {
  try {
    const res = await fetch(LOGO, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok || !res.headers.get('content-type')?.startsWith('image/png')) {
      throw new Error(`${LOGO} gave no PNG (HTTP ${res.status}).`);
    }
    const image = `data:image/png;base64,${Buffer.from(await res.arrayBuffer()).toString('base64')}`;
    for (const [what, path, body] of [
      ['avatar', '/users/@me', { avatar: image }],
      ['app icon', '/applications/@me', { icon: image }],
    ]) {
      const { ok, status, data } = await discord('PATCH', path, { token, body });
      log(ok ? `Logo: updated the ${what}.` : `Logo: could not update the ${what}. ${explain(status, data)}`);
    }
  } catch (error) {
    log(`Logo: ${error.cause?.code ?? error.message}`);
  }
}

module.exports = { isOfficialBot, updateLogo, LOGO, OFFICIAL_GUILD_ID };
