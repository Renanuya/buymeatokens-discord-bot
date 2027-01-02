# Changelog

## Unreleased

- The custom status changes every 30 seconds. `STATUS_TEXT` takes several texts separated by `|`.
- The official bot takes its avatar and app icon from the logo on buymeatokens.com when it starts. Self-hosted bots keep their own.
- Optional project showcase: posts each repository with a buymeatokens badge in its README to a forum channel, once.
- Optional issue messages: announces new good first issues of the buymeatokens repositories in a text channel.

## 2.0.0

- First public source release of the buymeatokens Discord bot under AGPL v3.0.
- Runs in presence-only mode with just a bot token. Role-card setup uses an explicit server ID and user allowlist.
- Includes the role banner in the Docker image and documents the separate role verification service.
