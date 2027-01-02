<img src="https://raw.githubusercontent.com/Renanuya/buymeatokens-oss/main/.github/assets/logo.svg" width="72" height="72" alt="buymeatokens logo">

# buymeatokens-discord-bot

**The Discord bot behind the buymeatokens community.**

Keep the bot online and publish the card that lets community members verify their Creator and Contributor roles.
Built with Node.js and the Discord Gateway, with zero runtime dependencies.

[Website](https://buymeatokens.com) · [Discord](https://discord.gg/CbaChQphmW) · [Platform source](https://github.com/Renanuya/buymeatokens-oss) · [Setup guide](docs/setup.md) · [Contributing](CONTRIBUTING.md)

[![CI](https://github.com/Renanuya/buymeatokens-discord-bot/actions/workflows/ci.yml/badge.svg)](https://github.com/Renanuya/buymeatokens-discord-bot/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-1c1c1e)](LICENSE)
[![Node.js 22+](https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white)](.nvmrc)
[![Buy me AI tokens](https://buymeatokens.com/api/badge/berk?style=flat)](https://buymeatokens.com/berk?ref=badge)

## How it works

1. The bot connects to the Discord Gateway, rotates its custom statuses and resumes its session after a disconnect when Discord allows it.
2. An authorized user runs `!setup` or mentions the bot with `setup`. The bot posts the role card and removes its older cards from the channel's 50 most recent messages.
3. **Get your roles** opens the site's verification flow. The [buymeatokens interaction handler](https://github.com/Renanuya/buymeatokens-oss/blob/main/src/app/api/discord/interactions/route.ts) receives the click and checks GitHub eligibility for both roles.

The public bot can run in presence-only mode with your own Discord application. To use the button with that application, you also need a compatible [Interactions Endpoint](docs/setup.md#role-verification).

## Quick start

Install **Node.js 22 or newer** and create a Discord application with a bot in a test server. See the [Discord setup steps](docs/setup.md#install-the-bot-on-a-server) for your first installation.

```sh
git clone https://github.com/Renanuya/buymeatokens-discord-bot.git
cd buymeatokens-discord-bot
npm ci
cp .env.example .env
```

On PowerShell, use `Copy-Item .env.example .env`. Enter your test bot token in `.env`, then run `npm start`. Look for `Online as …` in the logs.

| Variable | Purpose |
| --- | --- |
| `DISCORD_BOT_TOKEN` | Required. The bot token from your app's Bot tab in the Discord Developer Portal. |
| `STATUS_TEXT` | Custom statuses separated by a vertical bar; they take turns every 30 seconds. Leave it unset for the [default list](src/status.js), or empty for no custom status. |
| `SETUP_GUILD_ID` | Discord server ID where the setup command is allowed. |
| `SETUP_USER_IDS` | Comma-separated Discord user IDs allowed to run setup. Set both setup variables to enable the command. |
| `SHOWCASE_FORUM_CHANNEL_ID` | Forum channel that gets a post for each repository with a buymeatokens badge in its README. Leave empty to turn the [showcase](docs/setup.md#showcase-projects-in-a-forum) off. |
| `GITHUB_TOKEN` | Required by the showcase. A GitHub token with no permissions, used to search READMEs. |
| `SHOWCASE_INTERVAL_MINUTES` | Minutes between showcase checks (5 to 1440). Defaults to `30`. |
| `ISSUES_CHANNEL_ID` | Text channel that [announces new good first issues](docs/setup.md#announce-good-first-issues) of the buymeatokens repositories. Leave empty to turn it off. |
| `TICKETS_FORUM_CHANNEL_ID` | Private forum where [direct messages to the bot](docs/setup.md#let-members-message-the-moderators) arrive and moderators answer them. Leave empty to turn it off. |
| `SAFETY_CHANNEL_ID` | Text channel that shows the [Safety & Help card](docs/setup.md#safety--help-card). Needs `TICKETS_FORUM_CHANNEL_ID`. Leave empty to turn it off. |
| `PORT` | Optional whole-number port from 1 to 65535 for `GET /healthz`. Leave unset or blank to disable. Returns `200` when connected and `503` while waiting or reconnecting. |
| `DISCORD_API` | Optional Discord API address (for example a proxy) for its REST calls, e.g. `https://discord.com/api/v10`. Must be a valid `http:` or `https:` address; invalid values stop startup with an error naming `DISCORD_API`. Blank or unset tries `discord.com` then `canary.discord.com`; set uses only that address. It does not affect the Gateway connection. The bot token is sent to this address, so use only a trusted one. |

See the [setup guide](docs/setup.md) for command permissions, Docker, systemd and troubleshooting.

## Contributing

Run `npm test` to exercise the Gateway, command authorization and card publishing without Discord credentials. See [CONTRIBUTING.md](CONTRIBUTING.md) for the workflow and [SECURITY.md](SECURITY.md) for private vulnerability reports.

## License

The bot is licensed under [GNU AGPL v3.0](LICENSE), matching [buymeatokens-oss](https://github.com/Renanuya/buymeatokens-oss). See the project's [name and logo policy](https://github.com/Renanuya/buymeatokens-oss/blob/main/TRADEMARKS.md) for branding use.
