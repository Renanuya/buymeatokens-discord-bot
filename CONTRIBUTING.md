# Contributing to buymeatokens-discord-bot

Use [GitHub Issues](https://github.com/Renanuya/buymeatokens-discord-bot/issues) for bugs and feature requests or join the [buymeatokens Discord](https://discord.gg/CbaChQphmW) for questions. File security reports through the channel in [SECURITY.md](SECURITY.md). By participating, you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

## Develop locally

```sh
npm ci
npm run lint
npm test
```

Tests use in-process Discord REST and Gateway doubles. For a manual check, follow [the setup guide](docs/setup.md) with a test application and a server you manage. Keep tokens in `.env`.

| Path | Purpose |
| --- | --- |
| `src/index.js` | Startup, configuration and health endpoint. |
| `src/gateway.js` | Gateway session lifecycle, heartbeats and reconnects. |
| `src/setup-command.js` | Setup authorization and posting, replacement and cleanup. |
| `src/role-message.js` | Discord Components V2 card and its banner attachment. |
| `src/showcase.js` | Forum posts for repositories with a buymeatokens badge in their README. |
| `src/issue-feed.js` | Channel messages for new good first issues. |
| `src/modmail.js` | Direct messages to the moderators and their answers. |
| `src/private-forums.js` | Hides the team's forums from everyone but the moderators. |
| `src/safety-message.js` | The Safety & Help card and its pictures. |
| `src/report-commands.js` | Registers the report commands on the official server. |
| `src/feed.js` | What the features above share: timer, GitHub and Discord calls, rate limits. |
| `test/` | Node.js tests for the Gateway and each feature. |

The role card's banner is `assets/roles-banner.gif`. Discord accepts files up to 10 MiB. The Safety & Help card's banner is `assets/safety-banner.png`, with its HTML source next to it. Render the 566 × 155 CSS-pixel layout at roughly 2.83× when updating it.

The Safety & Help card's GIFs come from `assets/guides.html`: open it with `#report` or `#message`, call `seek(ms)` every 50 ms up to `duration`, capture the 560 × 400 page at 1.5× and join the frames with ffmpeg at 20 frames a second.

## Open a pull request

1. Fork the repository and branch from `main`. Small fixes can go straight to a pull request. Open an issue first for a new feature or a change to how the bot interacts with Discord.
2. Keep the change focused. Include a regression test for changed behavior and update [the example configuration](.env.example) and [setup guide](docs/setup.md) when needed.
3. Run `npm run lint` and `npm test`. For card or permission changes, describe what you verified in a test server, with a screenshot if the card changed. For a Docker change, build the image and check that it can load the banner.
4. Write the pull request in English and explain the user impact. Mention GitHub or Discord configuration needed to verify the change.

Contributions are licensed under the repository's [AGPL v3.0 license](LICENSE).
