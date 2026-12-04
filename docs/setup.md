# Set up the buymeatokens Discord bot

## Install the bot on a server

1. Create an app in the [Discord Developer Portal](https://discord.com/developers/applications). Open **Bot** and copy its token to `DISCORD_BOT_TOKEN` in your local `.env` file.
2. Under **Installation**, enable **Guild Install**, include the `bot` scope and use the installation link to add the app to a server you manage. The [Discord bot guide](https://docs.discord.com/developers/quick-start/getting-started) shows the portal screens.
3. Run `npm start` from the repository. Presence-only mode needs no privileged intents or channel permissions.

To list the bot separately in the server's member list, edit its role in **Server Settings → Roles** and enable **Display role members separately from online members**. Move it above the other displayed roles to place it near the top.

## Post the role card

1. Enable **Developer Mode** under **User Settings → Advanced**. Right-click the server and copy its ID into `SETUP_GUILD_ID`. Copy the user IDs of the people who can post the card into `SETUP_USER_IDS`, separated by commas.
2. Give the bot **View Channel**, **Send Messages**, **Attach Files** and **Read Message History** in the target channel. Give it **Manage Messages** if you want it to remove the command message after posting.
3. Restart the bot and mention it with `setup` in the target channel. To use `!setup`, enable **Message Content Intent** in the application's **Bot** tab and restart again.

The bot posts the new card before removing its older role cards from the 50 most recent messages. It recognizes the current and legacy role buttons and only deletes matching cards it authored. If older cards sit outside that window, remove them from the channel manually.

## Role verification

The card's **Get your roles** button sends the custom ID `bmt_roles` to your Discord application's Interactions Endpoint. The official app points to `https://buymeatokens.com/api/discord/interactions`. The site checks for a buymeatokens creator page and merged contributions to `buymeatokens-oss` after the member signs in with GitHub.

For a self-hosted verification flow, set the **Interactions Endpoint URL** in your own Discord application to your HTTPS handler. The [site's handler source](https://github.com/Renanuya/buymeatokens-oss/blob/main/src/lib/discord-roles.ts) is the reference implementation. It uses the app's public key, bot token, GitHub OAuth configuration and community server and role IDs. For a fork of that handler, update the IDs for your server. Your bot needs **Manage Roles**, with its role above the roles it grants. [Discord's interaction docs](https://docs.discord.com/developers/interactions/receiving-and-responding) describe endpoint setup.

## Run with Docker

Create `.env` from the repository example. Set `PORT=8080` if you want the optional health endpoint on the host.

```sh
docker build -t buymeatokens-discord-bot .
docker run -d --name buymeatokens-discord-bot --restart unless-stopped \
  --env-file .env -p 127.0.0.1:8080:8080 buymeatokens-discord-bot
docker logs -f buymeatokens-discord-bot
```

For presence without health monitoring, omit the port mapping. The image runs as the non-root `node` user and includes the PNG banner used by the role card.

## Run with systemd

Clone the repository to `/opt/buymeatokens-discord-bot`, use a Node.js 22+ executable at `/usr/bin/node`, and create a service account named `discordbot`. Keep the project and its `.env` readable by that account and restrict write access to the deployment owner.

Create `/etc/systemd/system/buymeatokens-discord-bot.service` with the following content and adjust the paths for your server.

```ini
[Unit]
Description=buymeatokens Discord bot
After=network-online.target
Wants=network-online.target

[Service]
User=discordbot
WorkingDirectory=/opt/buymeatokens-discord-bot
ExecStart=/usr/bin/node src/index.js
Restart=on-failure
RestartSec=10

[Install]
WantedBy=multi-user.target
```

Run `sudo systemctl daemon-reload`, then `sudo systemctl enable --now buymeatokens-discord-bot`. Read the logs with `journalctl -u buymeatokens-discord-bot -f`.

## Health and troubleshooting

- **The bot is offline.** Check that the app is installed on the server and that the token belongs to that app. Use one active instance per token. The Gateway resumes existing sessions when possible, spaces out new identifies, backs off on failures and checks the remaining session-start budget.
- **The bot ignores `!setup`.** Check the server and author IDs. If Message Content Intent is off, mention the bot with `setup` instead. Check its channel permissions if either command returns an error.
- **The card posts but the button fails.** Check that your application's Interactions Endpoint answers `bmt_roles` for the configured server. For the official community bot, the site's handler runs independently of the Gateway process, so already-posted buttons continue to work when the Gateway process is offline.
- **Health returns `503`.** The Gateway has no ready session. Check the process logs for the reconnect reason. With `PORT=8080`, use `curl http://127.0.0.1:8080/healthz` to inspect its state.
