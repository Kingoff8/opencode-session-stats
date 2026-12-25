# Session stats 1.4.1 — 25.12.2026

- Both widgets now use the same colors: the bolt icon is accent blue while idle and green while a reply streams, and the label text uses one neutral color everywhere.
- The header chip no longer turns its speed numbers green on its own, and cost and cache use the same full-strength text color as speed, so the header chip and the bottom pill look identical in every state.

# Session stats 1.4.0 for OpenCode Desktop — 25.12.2026

- Settings page: Session stats in the settings sidebar, with switches for the top header widget, the bottom widget above the composer, tokens per second, cost, cache hit and details on hover, plus a position control (left, center, right) for the bottom widget.
- Hover popups: resting the pointer on the bottom widget or on the header stats chip opens the details popup; moving into the popup keeps it open, leaving it closes it; a click pins it open.
- The details popup has a Session stats settings link that closes the popup and opens the settings page.
- Context+ 1.0.0: overrides the built-in Context plugin and adds a Cost and Speed row to the Context tab, live during a reply, plus its own usage ring trigger in the session header (ring, token count, cost) that opens the same usage popup.
- Session stats locale keys for the settings page and popup link in English and Russian.

# Session stats 1.3.2 — 24.12.2026

- Russian locale shows the cache label before the value: `кэш 98.74%`; English shows `cache 98.74%`.

# Session stats 1.3.1 — 24.12.2026

- English locale shows the cache label before the value: `cache 98.74%`.

# Session stats 1.3.0 — 24.12.2026

- Bottom widget replaced the composer pill builder with the `composer.before` slot: three drop lanes (left, center, right), drag and drop with persistence in the `position` store.
- Details moved to its own popover opened from the chevron button next to the pill.

# Session stats 1.2.0 — 23.12.2026

- Cache hit now uses the Context usage endpoint calculation (`cache.session.cacheRead` over input, cache read and cache write), so the widget matches the Context tab to two decimals. Falls back to the last step percentage when the endpoint is unavailable.

# Session stats 1.1.0 — 23.12.2026

- Session cost estimate for OpenCode Go, which reports $0 per request: sums message costs, or estimates from the model catalog prices (`/api/model`) with context tier pricing; shown with the `~` prefix and explained in the popup.
- Cache hit percentage in the pill, header chip and details popup.
- Russian locale.

# Session stats 1.0.0 — 22.12.2026

- Bottom pill above the composer with tokens per second and session cost.
- Header chip with the same numbers.
- Details popup with live and settled speed, average speed, cost and last step tokens.
- Live speed from text and reasoning deltas; settled speed from message timing (`firstToken` to `streamed`).
