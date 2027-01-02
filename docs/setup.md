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

## Showcase projects in a forum

The bot can give every public repository with a buymeatokens badge in its README its own post in a forum channel. The post's title is the project name. Its embed has the repository's description, a link to the repository and a link to the creator's buymeatokens page.

1. Copy the forum channel's ID into `SHOWCASE_FORUM_CHANNEL_ID`. The buymeatokens community forum is `1575550725532942366`.
2. Create a [GitHub token](https://github.com/settings/personal-access-tokens) and copy it into `GITHUB_TOKEN`. A fine-grained token with no permissions is enough. GitHub code search refuses requests without one.
3. Give the bot **View Channel**, **Send Messages**, **Embed Links** and **Read Message History** in the forum. In a forum, **Send Messages** is shown as **Create Posts**.
4. Restart the bot. It checks on start and then every 30 minutes. Set `SHOWCASE_INTERVAL_MINUTES` to change that (5 to 1440).

How it decides:

- **Detection:** GitHub code search finds READMEs that contain `buymeatokens.com/api/badge`. The index covers default branches and can take a while to notice a new README. It leaves out most forks.
- **Verification:** the bot reads the README as GitHub renders it and looks for a badge image that links to the same creator's page, for example `[![Buy me AI tokens](https://buymeatokens.com/api/badge/sam)](https://buymeatokens.com/sam)`. A bare badge address, a badge inside a code example, an image without a link and a badge that links to another creator's page don't count. It then checks that `buymeatokens.com/<username>` exists. A repository that fails either check is skipped and checked again on later runs.
- **No duplicates:** the forum is the record. On start the bot reads its own posts there, open and archived, and never posts a repository it finds among them. Each post's footer carries the repository's GitHub ID, so a renamed or moved repository is still recognized. Deleting a post lets the repository be posted again after the next restart.
- **Unconfirmed posts:** a post is sent once, to one Discord API address. If Discord times out or answers with a server error, the post may exist anyway, so the bot reads the forum again before it posts anything else. While the forum can't be read, nothing is posted.
- **Limits and errors:** on a GitHub rate limit the bot waits until GitHub's reset time. On a temporary GitHub, Discord or buymeatokens.com error it stops the run and tries again on the next one. Discord rate limits are waited out.

A forum that requires a tag on every post refuses the bot's posts. Turn that requirement off for the showcase forum.

## Announce good first issues

The bot can post new issues labelled `good first issue` from `buymeatokens-oss` and `buymeatokens-discord-bot` to a text channel.

1. Create a text channel and copy its ID into `ISSUES_CHANNEL_ID`.
2. Give the bot **View Channel**, **Send Messages** and **Read Message History** there. To keep the channel easy to read, turn **Send Messages** off for everyone else.
3. Restart the bot. It checks on start and then every 10 minutes. `GITHUB_TOKEN` is used when it is set but isn't required.

How it decides:

- **Existing issues:** the first message introduces the channel and links to all open issues. Issues opened before it don't get a message of their own. Pin it if you like.
- **New issues:** issues that appear between two checks share one message, or a few when they don't fit in one. An older issue that gets the label while the bot is running counts as new; one labelled while the bot is off does not.
- **Assigned issues:** an issue someone is already working on is left out until it becomes free.
- **No duplicates:** the channel is the record. On start the bot reads its own messages back to the introduction. If you delete the introduction, the bot posts a new one after the next restart.

## Run with Docker

Create `.env` from the repository example. Set `PORT=8080` if you want the optional health endpoint on the host. Use a whole-number port from 1 to 65535, or leave it blank to disable the endpoint.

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
- **No showcase posts appear.** Check the logs for lines starting with `Showcase:`. They name a missing permission, a rejected GitHub token or a rate limit. A repository shows up only after GitHub's code search has indexed its README.
- **No issue messages appear.** Check the logs for lines starting with `Good first issues:`.
- **Uptime monitoring.** Use `GET /healthz` for JSON or `HEAD /healthz` for headers only. Both ignore query strings and return `200` when the Gateway is ready or `503` otherwise.
- **Health returns `503`.** The Gateway has no ready session. Check the process logs for the reconnect reason. With `PORT=8080`, use `curl http://127.0.0.1:8080/healthz` to inspect its state.
- **Discord API address.** `DISCORD_API` optionally sets another Discord API address (for example a proxy, such as `https://discord.com/api/v10`) for the setup command, showcase and issue announcements. It must be a valid `http:` or `https:` address, or the bot stops at startup with an error naming `DISCORD_API`. Blank or unset, the bot tries `discord.com` then `canary.discord.com`; with a value set, only that address is used. It does not affect the Gateway connection. The bot token is sent to this address, so use only a trusted one.

