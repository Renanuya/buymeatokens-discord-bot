// One-off: swaps the picture of the role card that is already in Discord for the GIF, without updating or restarting the
// bot. Texts and buttons stay exactly as they are. Run it where the bot's .env is, or inside the bot's container:
//   node -e "fetch('<raw address of this file>').then(r=>r.text()).then(eval)" [message link]
// Without a link it looks for the card in the roles channel. The token goes to Discord only and is never printed.
(async () => {
  const { existsSync } = require('node:fs');
  const GIF = 'https://raw.githubusercontent.com/Renanuya/buymeatokens-discord-bot/8ff687abdc1e2946fada7aab717aa98f362c2d5c/assets/roles-banner.gif';
  const ROLES_CHANNEL = '1578252118987382865';
  const NAME = 'roles-banner.gif';

  if (existsSync('.env')) process.loadEnvFile('.env');
  const token = (process.env.DISCORD_BOT_TOKEN ?? '').trim().replace(/^['"]|['"]$/g, '').replace(/^Bot\s+/i, '');
  if (!token) throw new Error('DISCORD_BOT_TOKEN bulunamadı. Komutu botun .env dosyasının olduğu klasörde çalıştır.');
  const own = (process.env.DISCORD_API ?? '').trim().replace(/\/+$/, '');
  const apis = own ? [own] : ['https://discord.com/api/v10', 'https://canary.discord.com/api/v10'];

  // Reading and editing can both be repeated safely, so the second address is tried when the first can't be reached.
  async function discord(method, path, body) {
    let unreachable;
    for (const api of apis) {
      let res;
      try {
        res = await fetch(api + path, {
          method,
          body,
          headers: { Authorization: `Bot ${token}`, 'User-Agent': 'DiscordBot (https://github.com/Renanuya/buymeatokens-discord-bot, 2.0.0)' },
          signal: AbortSignal.timeout(120_000),
        });
      } catch (error) {
        unreachable = error.cause?.code ?? error.name;
        continue;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`Discord HTTP ${res.status} (kod ${data.code ?? '-'}): ${data.message ?? ''} ${JSON.stringify(data.errors ?? '')}`);
      return data;
    }
    throw new Error(`Discord'a ulaşılamadı (${unreachable}).`);
  }

  const parts = (list = []) => list.flatMap((part) => [part, ...parts(part.components)]);
  const gallery = (message) => parts(message.components).find((part) => part.type === 12);
  const isCard = (message) => gallery(message) && parts(message.components).some((part) => part.custom_id === 'bmt_roles');

  const link = process.argv.slice(1).find((arg) => arg.includes('/channels/'));
  const [, channel, id] = /\/channels\/\d+\/(\d+)\/(\d+)/.exec(link ?? '') ?? [];
  if (link && !id) throw new Error('Mesaj bağlantısı eksik. Kartta "Mesaj Bağlantısını Kopyala" ile al.');
  const me = await discord('GET', '/users/@me');
  const found = id ? [await discord('GET', `/channels/${channel}/messages/${id}`)] : await discord('GET', `/channels/${ROLES_CHANNEL}/messages?limit=100`);
  const card = found.find((message) => message.author.id === me.id && isCard(message));
  if (!card) throw new Error(id ? 'Bu mesaj botun Roles kartı değil.' : 'Kart roller kanalında bulunamadı. Komutun sonuna kartın mesaj bağlantısını ekle.');

  const res = await fetch(GIF, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`GIF indirilemedi (HTTP ${res.status}).`);
  const picture = await res.blob();

  const item = gallery(card).items[0];
  gallery(card).items = [{ media: { url: `attachment://${NAME}` }, ...(item.description && { description: item.description }) }];
  const form = new FormData();
  form.append('payload_json', JSON.stringify({ components: card.components, attachments: [{ id: 0, filename: NAME }], allowed_mentions: { parse: [] } }));
  form.append('files[0]', new Blob([picture], { type: 'image/gif' }), NAME);
  await discord('PATCH', `/channels/${card.channel_id}/messages/${card.id}`, form);
  console.log('Tamam, Roles kartının görseli değişti.');
})().catch((error) => {
  console.error(`Olmadı: ${error.message}`);
  process.exitCode = 1;
});
