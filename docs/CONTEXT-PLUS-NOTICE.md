# Context+

`plugins/context-plus` is a modified copy of the built-in Context plugin shipped with OpenCode Desktop 2.6.4 (`packages/desktop/plugins/context` in the OpenCode repository).

Original code: Copyright (c) 2025 opencode, MIT License (see the repository root `LICENSE`).

Changes made for this repository:

- `stats.js` added: session cost estimation from the model catalog and settled step speed, shared with the new UI rows.
- `init.js` updated: tracks live token speed from `session.text.delta` and `session.reasoning.delta` events, watches the model catalog, exposes `env.statsFor(sessionId, directory)`, and adds a `session.header` trigger (ring, token count, cost) because overridden built-in plugins do not receive the native header trigger.
- `tab.js` updated: adds a Cost and Speed row under the context header.
- `locales/en.json` and `locales/ru.json`: added the `sessionStats.cost` and `sessionStats.speed` keys.
- `plugin.toml`: renamed the display name to Context+, version 1.0.0, contract 1.22; the id stays `context` so the plugin overrides the built-in one.

The plugin is installed into `<config>/plugins-override/context` so OpenCode Desktop uses it in place of the built-in Context plugin. Removing that folder returns the built-in plugin.
