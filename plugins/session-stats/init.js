// Session stats: tokens per second, session cost and cache hit, in a pill above the composer
// and at the end of the session header. While a reply streams, speed comes from text/reasoning
// delta events (characters / 4 as a token estimate); once a step settles, speed uses the exact
// output + reasoning token count and firstToken -> streamed timing of the session's messages.
// OpenCode Go reports $0 per request, so when the server's session cost is zero the cost is
// estimated from the model catalog prices (/api/model) and the usage of the session's messages.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const UNIT = "tok/s";
const MAX_SPEED = 3000;
const MESSAGE_LIMIT = 100;
const MAX_COST_PAGES = 6;
const TICK_SECONDS = 0.25;
const LIVE_STALE_MS = 1500;
const LIVE_MIN_MS = 120;
const EM_DASH = "\u2014";
const MIDDLE_DOT = "\u00b7";
const DRAG_GROUP = "session-stats-position";
const DRAG_DATA = "session-stats-widget";
const POSITION_STORE = "position";
const WIDGET_KEY = "session-stats-widget";
const POSITIONS = ["left", "center", "right"];

function normalizePosition(value) {
    return value === "center" || value === "right" ? value : "left";
}

const SETTING_KEYS = ["top", "bottom", "speed", "cost", "cache", "hover"];

function normalizeSettings(value) {
    const source = value != null && typeof value === "object" ? value : {};
    const out = {};
    for (const key of SETTING_KEYS) {
        out[key] = source[key] !== false;
    }
    return out;
}

function num(value) {
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function timeOf(message, field) {
    if (message == null || typeof message.time !== "object" || message.time === null) {
        return null;
    }
    const value = message.time[field];
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function formatSpeed(speed) {
    if (!Number.isFinite(speed) || speed <= 0) {
        return "0";
    }
    if (speed < 10) {
        return speed.toFixed(1);
    }
    return String(Math.round(speed));
}

function formatCost(cost) {
    if (!Number.isFinite(cost) || cost <= 0) {
        return "$0.00";
    }
    if (cost < 0.01) {
        return "$" + cost.toFixed(4);
    }
    if (cost < 1) {
        return "$" + cost.toFixed(3);
    }
    return "$" + cost.toFixed(2);
}

function trimFixed(value, digits) {
    let text = value.toFixed(digits);
    if (text.indexOf(".") !== -1) {
        text = text.replace(/0+$/, "");
        text = text.replace(/\.$/, "");
    }
    return text;
}

function formatTokens(value) {
    if (!Number.isFinite(value) || value <= 0) {
        return "0";
    }
    if (value >= 1e9) {
        return trimFixed(value / 1e9, 1) + "B";
    }
    if (value >= 1e6) {
        return trimFixed(value / 1e6, 1) + "M";
    }
    if (value >= 1e3) {
        return trimFixed(value / 1e3, 1) + "K";
    }
    return String(Math.round(value));
}

function speedText(speed) {
    return (speed == null ? EM_DASH : formatSpeed(speed)) + " " + UNIT;
}

// Whether the visible reasoning text is shorter than the reported reasoning tokens: it was
// summarized, so token timing over the visible part alone would overstate the speed.
function hiddenReasoning(message, reasoning) {
    if (reasoning <= 0 || !Array.isArray(message.content)) {
        return false;
    }
    let visible = 0;
    for (const part of message.content) {
        if (part != null && part.type === "reasoning" && typeof part.text === "string") {
            visible += part.text.length;
        }
    }
    return visible < reasoning;
}

// Token counts of an assistant step or a finished compaction, in the shape the catalog pricing
// formula and the token totals use. Null when the message carries no tokens at all.
function rawUsageOf(message) {
    if (message == null || typeof message !== "object") {
        return null;
    }
    const assistant = message.type === "assistant";
    const compaction = message.type === "compaction" && message.status === "completed";
    if (!assistant && !compaction) {
        return null;
    }
    const tokens = message.tokens;
    if (tokens == null || typeof tokens !== "object") {
        return null;
    }
    const cache = tokens.cache != null && typeof tokens.cache === "object" ? tokens.cache : {};
    const raw = {
        input: num(tokens.input),
        output: num(tokens.output),
        reasoning: num(tokens.reasoning),
        cache: { read: num(cache.read), write: num(cache.write) },
    };
    if (raw.input + raw.output + raw.reasoning + raw.cache.read + raw.cache.write <= 0) {
        return null;
    }
    return raw;
}

// Generated tokens of an assistant step (text + reasoning), for the speed numbers.
function usageOf(message) {
    if (message == null || typeof message !== "object" || message.type !== "assistant") {
        return null;
    }
    const raw = rawUsageOf(message);
    if (raw == null) {
        return null;
    }
    const tokens = raw.output + raw.reasoning;
    if (!(tokens > 0)) {
        return null;
    }
    return { tokens: tokens, output: raw.output, reasoning: raw.reasoning };
}

function tooFast(tokens, ms) {
    return tokens > (ms / 1000) * MAX_SPEED;
}

// Seconds a completed step spent generating: firstToken -> streamed, or created -> streamed when
// the first-token mark is missing or the timing looks wrong (hidden reasoning, impossible speed).
function stepSeconds(message, usage) {
    const created = timeOf(message, "created");
    const first = timeOf(message, "firstToken");
    const streamed = timeOf(message, "streamed");
    if (streamed == null) {
        return null;
    }
    const start = first != null ? first : created;
    if (start == null) {
        return null;
    }
    let ms = streamed - start;
    if (ms <= 0 || tooFast(usage.tokens, ms) || (usage.reasoning > 0 && hiddenReasoning(message, usage.reasoning))) {
        if (created == null) {
            return null;
        }
        ms = streamed - created;
    }
    if (!(ms > 50)) {
        return null;
    }
    return ms / 1000;
}

// Model catalog price tiers of the model a message ran with, matched the way the session runner
// matches a model reference: provider and model id first, then the base model id.
function priceTiers(catalog, ref) {
    if (catalog == null || ref == null || typeof ref !== "object") {
        return null;
    }
    const providerId = typeof ref.providerID === "string" ? ref.providerID : "";
    const modelId = typeof ref.id === "string" ? ref.id : "";
    if (providerId === "" || modelId === "") {
        return null;
    }
    let fallback = null;
    for (const entry of catalog) {
        if (entry == null || typeof entry !== "object" || entry.providerID !== providerId) {
            continue;
        }
        if (entry.id === modelId) {
            return Array.isArray(entry.cost) ? entry.cost : null;
        }
        if (fallback == null && entry.modelID === modelId && Array.isArray(entry.cost)) {
            fallback = entry.cost;
        }
    }
    return fallback;
}

// The server's cost formula (SessionUsage.calculateCost): USD per million tokens, the largest
// context tier the prompt exceeds chosen when present, else the tier without a context size.
function calculateCost(tiers, usage) {
    if (!Array.isArray(tiers) || tiers.length === 0) {
        return 0;
    }
    const input = usage.input;
    const output = usage.output + usage.reasoning;
    const read = usage.cache.read;
    const write = usage.cache.write;
    const context = input + read + write;
    let base = null;
    let tiered = null;
    let tierSize = -1;
    for (const entry of tiers) {
        if (entry == null || typeof entry !== "object") {
            continue;
        }
        const tier = entry.tier;
        if (tier != null && typeof tier === "object" && tier.type === "context" && typeof tier.size === "number") {
            if (context > tier.size && tier.size > tierSize) {
                tierSize = tier.size;
                tiered = entry;
            }
        } else if (entry.tier == null && base == null) {
            base = entry;
        }
    }
    const chosen = tiered != null ? tiered : base;
    if (chosen == null) {
        return 0;
    }
    const cache = chosen.cache != null && typeof chosen.cache === "object" ? chosen.cache : {};
    const value =
        (input * num(chosen.input) +
            output * num(chosen.output) +
            read * num(cache.read) +
            write * num(cache.write)) /
        1000000;
    return Number.isFinite(value) && value > 0 ? value : 0;
}

function cachePercentText(input, read, write) {
    const total = input + read + write;
    if (!(total > 0)) {
        return null;
    }
    return ((read / total) * 100).toFixed(2) + "%";
}

function messagesVersionOf(session) {
    if (typeof session.messagesVersion === "number") {
        return session.messagesVersion;
    }
    if (typeof session.version === "number") {
        return session.version;
    }
    return 0;
}

module.exports = plugin.defineWindow((ctx) => {
    const I18n = ctx.GetService("I18n");
    const Sessions = ctx.GetService("Sessions");
    const Models = ctx.GetService("Models");
    const Server = ctx.GetService("Server");
    const Store = ctx.GetService("Store");
    const Popover = ctx.GetService("Popover");
    const Layout = ctx.GetService("Layout");
    const changed = ctx.CreateSignal();

    let disposed = false;
    let tickHandle = null;
    let routedId = "";
    let modelsVersion = 0;
    const live = { sessionId: "", messageId: "", startedAt: 0, lastDeltaAt: 0, chars: 0 };

    // Where the widget sits above the composer: the left lane, the middle, or the right lane.
    // Saved as plain text so the choice survives restarts and is shared by every window.
    const positionStore = Store.Value(POSITION_STORE, "left");
    let position = normalizePosition(positionStore.Get());
    let dragging = false;
    let hoverZone = "";

    positionStore.Changed.Connect((value) => {
        const next = normalizePosition(value);
        if (next === position) {
            return;
        }
        position = next;
        changed.Fire();
    });

    function setPosition(next) {
        const value = normalizePosition(next);
        if (value === position) {
            return;
        }
        position = value;
        positionStore.Set(value);
        changed.Fire();
    }

    // Visibility, content and hover settings, shared by every window and saved in the app database.
    const settingsStore = Store.Value("settings", normalizeSettings(null));
    let settings = normalizeSettings(settingsStore.Get());

    settingsStore.Changed.Connect((value) => {
        settings = normalizeSettings(value);
        changed.Fire();
    });

    function updateSetting(key, value) {
        const next = Object.assign({}, settings);
        next[key] = value === true;
        settings = normalizeSettings(next);
        settingsStore.Set(next);
        changed.Fire();
    }

    function settingsKey() {
        return (
            (settings.top ? "1" : "0") +
            (settings.bottom ? "1" : "0") +
            (settings.speed ? "1" : "0") +
            (settings.cost ? "1" : "0") +
            (settings.cache ? "1" : "0") +
            (settings.hover ? "1" : "0")
        );
    }

    function popoverAlign() {
        return position === "right" ? "end" : position === "center" ? "center" : "start";
    }

    // Hover popover: rests on a widget for a moment, then opens the details popover anchored to it.
    // Moving into the popover keeps it open; leaving it, clicking the scrim, or its auto-close timer
    // closes it. A click pins it open until clicked again or closed.
    let hoverOpenTimer = null;
    let hoverCloseTimer = null;
    let hoverPinned = false;
    let hoverCard = false;
    let hoverSuppress = false;
    let hoverKind = "";

    function clearHoverOpenTimer() {
        if (hoverOpenTimer != null) {
            task.cancel(hoverOpenTimer);
            hoverOpenTimer = null;
        }
    }

    function clearHoverCloseTimer() {
        if (hoverCloseTimer != null) {
            task.cancel(hoverCloseTimer);
            hoverCloseTimer = null;
        }
    }

    // Session header slots live in a session-scoped region whose root element key the host
    // prefixes as js:<plugin>:slot:session.header:header:<sessionId>; popover anchors must use it.
    function headerAnchor(sessionId) {
        return "js:session-stats:slot:session.header:header:" + sessionId;
    }

    function openStatsPopover(kind, sessionId, directory, triggerKey, gap) {
        const header = kind === "header";
        const anchor = header ? headerAnchor(sessionId) : WIDGET_KEY;
        Popover.Open({
            id: "stats",
            anchorKey: anchor,
            triggerKey: header ? anchor : triggerKey,
            side: header ? "bottom" : "top",
            align: header ? "end" : popoverAlign(),
            gap: gap,
            data: { sessionId: sessionId, directory: directory },
        });
    }

    function openHoverPopover(kind, sessionId, directory) {
        if (!settings.hover || disposed) {
            return;
        }
        clearHoverOpenTimer();
        if (Popover.IsOpen("stats")) {
            return;
        }
        hoverKind = kind;
        hoverPinned = false;
        hoverCard = false;
        hoverSuppress = false;
        openStatsPopover(kind, sessionId, directory, kind === "header" ? headerAnchor(sessionId) : WIDGET_KEY, 8);
        clearHoverCloseTimer();
        hoverCloseTimer = task.delay(5, () => {
            hoverCloseTimer = null;
            if (disposed) {
                return;
            }
            if (!hoverCard && !hoverPinned) {
                closeStatsPopover(true);
            }
        });
    }

    function closeStatsPopover(suppress) {
        clearHoverOpenTimer();
        clearHoverCloseTimer();
        hoverCard = false;
        hoverPinned = false;
        if (hoverKind !== "") {
            hoverKind = "";
        }
        hoverSuppress = suppress === true;
        if (Popover.IsOpen("stats")) {
            Popover.Close();
        }
    }

    function scheduleCardClose() {
        clearHoverCloseTimer();
        hoverCloseTimer = task.delay(0.3, () => {
            hoverCloseTimer = null;
            if (disposed) {
                return;
            }
            if (!hoverCard && !hoverPinned) {
                closeStatsPopover(false);
            }
        });
    }

    function onTriggerHover(kind, event, sessionId, directory) {
        if (event == null) {
            return;
        }
        if (event.entered === true) {
            if (!settings.hover || dragging || hoverSuppress || Popover.IsOpen("stats")) {
                return;
            }
            clearHoverOpenTimer();
            hoverOpenTimer = task.delay(0.55, () => {
                hoverOpenTimer = null;
                if (disposed || dragging) {
                    return;
                }
                openHoverPopover(kind, sessionId, directory);
            });
        } else {
            clearHoverOpenTimer();
            if (!Popover.IsOpen("stats")) {
                hoverSuppress = false;
            }
        }
    }

    function onCardHover(event) {
        if (event == null) {
            return;
        }
        if (event.entered === true) {
            hoverCard = true;
            clearHoverOpenTimer();
            clearHoverCloseTimer();
        } else {
            hoverCard = false;
            if (!hoverPinned) {
                scheduleCardClose();
            }
        }
    }

    function togglePinnedPopover(kind, sessionId, directory) {
        clearHoverOpenTimer();
        clearHoverCloseTimer();
        if (Popover.IsOpen("stats")) {
            if (hoverKind !== "click") {
                hoverPinned = true;
                hoverKind = "click";
                return;
            }
            hoverPinned = false;
            hoverKind = "";
            hoverSuppress = true;
            Popover.Close();
            return;
        }
        hoverSuppress = false;
        hoverCard = false;
        hoverPinned = true;
        hoverKind = "click";
        openStatsPopover(
            kind,
            sessionId,
            directory,
            kind === "header" ? headerAnchor(sessionId) : "session-stats-details",
            kind === "header" ? 8 : 6
        );
    }

    function openSettingsPage() {
        clearHoverOpenTimer();
        clearHoverCloseTimer();
        hoverCard = false;
        hoverPinned = false;
        hoverKind = "";
        hoverSuppress = false;
        if (Popover.IsOpen("stats")) {
            Popover.Close();
        }
        Layout.OpenSettings("settings");
    }

    function onDragStart() {
        clearHoverOpenTimer();
        dragging = true;
        hoverZone = "";
        changed.Fire();
    }

    function onDragEnd() {
        dragging = false;
        hoverZone = "";
        changed.Fire();
    }

    function onZoneOver(zone) {
        if (hoverZone === zone) {
            return;
        }
        hoverZone = zone;
        changed.Fire();
    }

    function onZoneDrop(zone, event) {
        if (event != null && event.data != null && event.data !== DRAG_DATA) {
            return;
        }
        dragging = false;
        hoverZone = "";
        setPosition(zone);
        changed.Fire();
    }

    function currentRoutedId() {
        const session = Sessions.Routed();
        return session != null && typeof session.id === "string" ? session.id : "";
    }

    try {
        routedId = currentRoutedId();
    } catch (err) {
        routedId = "";
    }

    function resetLive() {
        live.sessionId = "";
        live.messageId = "";
        live.startedAt = 0;
        live.lastDeltaAt = 0;
        live.chars = 0;
    }

    function stopTicker() {
        if (tickHandle != null) {
            task.cancel(tickHandle);
            tickHandle = null;
        }
    }

    function scheduleTick() {
        if (disposed || tickHandle != null) {
            return;
        }
        tickHandle = task.delay(TICK_SECONDS, () => {
            tickHandle = null;
            if (disposed) {
                return;
            }
            changed.Fire();
            const now = Date.now();
            const active =
                live.sessionId !== "" &&
                live.sessionId === routedId &&
                live.lastDeltaAt > 0 &&
                now - live.lastDeltaAt < LIVE_STALE_MS;
            if (active) {
                scheduleTick();
            }
        });
    }

    function clearLive() {
        const had = live.sessionId !== "";
        resetLive();
        stopTicker();
        if (had) {
            changed.Fire();
        }
    }

    function eventData(event) {
        return event != null && event.data != null && typeof event.data === "object" ? event.data : null;
    }

    function eventSession(data) {
        return typeof data.sessionID === "string" ? data.sessionID : "";
    }

    function sameRouted(data) {
        const sessionId = eventSession(data);
        if (sessionId === "") {
            return false;
        }
        if (routedId === "") {
            routedId = currentRoutedId();
        }
        return sessionId === routedId;
    }

    function onFirstToken(event) {
        const data = eventData(event);
        if (data == null || !sameRouted(data)) {
            return;
        }
        const now = Date.now();
        resetLive();
        live.sessionId = routedId;
        live.messageId = typeof data.assistantMessageID === "string" ? data.assistantMessageID : "";
        live.startedAt = now;
        live.lastDeltaAt = now;
    }

    function onDelta(event) {
        const data = eventData(event);
        if (data == null || !sameRouted(data)) {
            return;
        }
        const now = Date.now();
        const messageId = typeof data.assistantMessageID === "string" ? data.assistantMessageID : "";
        if (live.sessionId !== routedId || (messageId !== "" && live.messageId !== "" && messageId !== live.messageId)) {
            resetLive();
            live.sessionId = routedId;
            live.messageId = messageId;
            live.startedAt = now;
        }
        if (live.messageId === "" && messageId !== "") {
            live.messageId = messageId;
        }
        if (live.startedAt === 0) {
            live.startedAt = now;
        }
        live.lastDeltaAt = now;
        const delta = typeof data.delta === "string" ? data.delta : "";
        live.chars += delta.length;
        if (live.chars > 0) {
            scheduleTick();
        }
    }

    function onStepSettled(event) {
        const data = eventData(event);
        if (data == null) {
            return;
        }
        const sessionId = eventSession(data);
        if (sessionId !== "" && sessionId === routedId) {
            clearLive();
        }
    }

    function onExecutionEnded(event) {
        const data = eventData(event);
        if (data == null) {
            return;
        }
        const sessionId = eventSession(data);
        if (sessionId !== "" && sessionId === routedId) {
            clearLive();
        }
    }

    function liveSpeed(sessionId) {
        if (live.sessionId !== sessionId || live.chars <= 0 || live.startedAt <= 0) {
            return null;
        }
        const now = Date.now();
        if (live.lastDeltaAt > 0 && now - live.lastDeltaAt > LIVE_STALE_MS) {
            return null;
        }
        const elapsed = now - live.startedAt;
        if (!(elapsed > LIVE_MIN_MS)) {
            return null;
        }
        let estimate = live.chars / 4 / (elapsed / 1000);
        if (!Number.isFinite(estimate) || estimate <= 0) {
            return null;
        }
        if (estimate > MAX_SPEED) {
            estimate = MAX_SPEED;
        }
        return estimate;
    }

    // Newest message page, plus older pages up to MAX_COST_PAGES when the server's cost is zero
    // and the price has to be estimated across the session's history. Pages are Server.Resource
    // reads: cached, tracked, and refreshed as the session's messages change.
    function loadPages(sessionId, session, includeOlder) {
        const version = messagesVersionOf(session);
        let path = `/api/session/${sessionId}/message?limit=${MESSAGE_LIMIT}&order=desc`;
        let pageVersion = version;
        const maxPages = includeOlder ? MAX_COST_PAGES : 1;
        const pages = [];
        for (let page = 0; page < maxPages; page++) {
            let resource = null;
            try {
                resource = Server.Resource(path, pageVersion);
            } catch (err) {
                resource = null;
            }
            const json = resource != null ? resource.json : null;
            if (json == null || typeof json !== "object" || !Array.isArray(json.data)) {
                break;
            }
            pages.push(json.data);
            if (page + 1 >= maxPages) {
                break;
            }
            const cursor = json.cursor;
            const next =
                cursor != null && typeof cursor === "object" && typeof cursor.next === "string" && cursor.next !== ""
                    ? cursor.next
                    : null;
            if (next == null) {
                break;
            }
            path = `/api/session/${sessionId}/message?limit=${MESSAGE_LIMIT}&cursor=${Server.EncodeUri(next)}`;
            pageVersion = 0;
        }
        return pages;
    }

    function computeSpeeds(latestPage) {
        const result = { last: null, average: null, lastUsage: null };
        if (!Array.isArray(latestPage)) {
            return result;
        }
        let totalTokens = 0;
        let totalSeconds = 0;
        for (let i = latestPage.length - 1; i >= 0; i--) {
            const message = latestPage[i];
            if (message == null || typeof message !== "object" || message.type !== "assistant") {
                continue;
            }
            const raw = rawUsageOf(message);
            if (raw == null) {
                continue;
            }
            result.lastUsage = raw;
            const usage = usageOf(message);
            if (usage == null) {
                continue;
            }
            const seconds = stepSeconds(message, usage);
            if (seconds == null) {
                continue;
            }
            const speed = usage.tokens / seconds;
            if (!Number.isFinite(speed) || speed <= 0) {
                continue;
            }
            result.last = speed;
            totalTokens += usage.tokens;
            totalSeconds += seconds;
        }
        if (totalTokens > 0 && totalSeconds > 0) {
            result.average = totalTokens / totalSeconds;
        }
        return result;
    }

    function pagesHaveUsage(pages) {
        for (const page of pages) {
            for (const message of page) {
                if (rawUsageOf(message) != null) {
                    return true;
                }
            }
        }
        return false;
    }

    function modelCatalog(directory) {
        let path = "/api/model";
        if (typeof directory === "string" && directory !== "") {
            path = `/api/model?location%5Bdirectory%5D=${Server.EncodeUri(directory)}`;
        }
        let resource = null;
        try {
            resource = Server.Resource(path, modelsVersion);
        } catch (err) {
            resource = null;
        }
        const json = resource != null ? resource.json : null;
        if (json == null || typeof json !== "object" || !Array.isArray(json.data)) {
            return null;
        }
        return json.data;
    }

    // Sum of the session's step costs: what a step reported itself, or the catalog price of its
    // tokens when the provider reported zero (OpenCode Go bills by subscription).
    function estimateCost(pages, catalog) {
        let total = 0;
        for (const page of pages) {
            for (const message of page) {
                const raw = rawUsageOf(message);
                if (raw == null) {
                    continue;
                }
                const reported = num(message.cost);
                if (reported > 0) {
                    total += reported;
                    continue;
                }
                const tiers = priceTiers(catalog, message.model);
                if (tiers == null) {
                    continue;
                }
                total += calculateCost(tiers, raw);
            }
        }
        return total;
    }

    function directoryFor(directory, session) {
        if (typeof directory === "string" && directory !== "") {
            return directory;
        }
        return session != null && typeof session.directory === "string" ? session.directory : "";
    }

    // OpenCode's own cache hit numbers from the context usage endpoint the Context tab reads
    // (/api/experimental/session/:id/context/usage). The ratio matches the tab: cache read over
    // the session's input + cache read + cache write for the active epoch, two decimals; when the
    // session sums are empty, the last step's ratio rounded to a whole percent.
    function contextCacheText(sessionId, version) {
        let resource = null;
        try {
            resource = Server.Resource(`/api/experimental/session/${sessionId}/context/usage?topItems=1`, version);
        } catch (err) {
            resource = null;
        }
        const json = resource != null ? resource.json : null;
        if (json == null || typeof json !== "object") {
            return null;
        }
        const info = json.data != null && typeof json.data === "object" ? json.data : json;
        const cache = info.cache != null && typeof info.cache === "object" ? info.cache : null;
        if (cache == null) {
            return null;
        }
        const session = cache.session != null && typeof cache.session === "object" ? cache.session : null;
        if (session != null) {
            const text = cachePercentText(num(session.input), num(session.cacheRead), num(session.cacheWrite));
            if (text != null) {
                return text;
            }
        }
        const last = cache.last != null && typeof cache.last === "object" ? cache.last : null;
        if (last != null) {
            const input = num(last.input);
            const read = num(last.cacheRead);
            const write = num(last.cacheWrite);
            const total = input + read + write;
            if (total > 0) {
                return Math.round((read / total) * 100) + "%";
            }
        }
        return null;
    }

    function statsFor(sessionId, directory) {
        const session = Sessions.Get(sessionId);
        if (session == null) {
            return null;
        }
        const dir = directoryFor(directory, session);
        const serverCost = num(session.cost);
        const pages = loadPages(sessionId, session, !(serverCost > 0));
        const computed = computeSpeeds(pages.length > 0 ? pages[0] : []);
        const current = liveSpeed(sessionId);
        const isLive = current != null;
        const speed = isLive ? current : computed.last;

        let cost = serverCost;
        let estimated = false;
        if (!(cost > 0) && pagesHaveUsage(pages)) {
            const catalog = modelCatalog(dir);
            if (catalog != null) {
                const estimate = estimateCost(pages, catalog);
                if (Number.isFinite(estimate) && estimate > 0) {
                    cost = estimate;
                    estimated = true;
                }
            }
        }

        let tokens = null;
        let cacheHit = null;
        const usage = session.usage;
        if (usage != null && typeof usage === "object") {
            const input = num(usage.input);
            const read = num(usage.cacheRead);
            const write = num(usage.cacheWrite);
            tokens = { input: input + read + write, output: num(usage.output) + num(usage.reasoning) };
            cacheHit = cachePercentText(input, read, write);
        } else if (computed.lastUsage != null) {
            const raw = computed.lastUsage;
            tokens = { input: raw.input + raw.cache.read + raw.cache.write, output: raw.output + raw.reasoning };
            cacheHit = cachePercentText(raw.input, raw.cache.read, raw.cache.write);
        }
        // Prefer the server's own session cache hit numbers so the pill agrees with the Context tab.
        const contextCache = contextCacheText(sessionId, messagesVersionOf(session));
        if (contextCache != null) {
            cacheHit = contextCache;
        }

        return {
            cost: cost,
            estimated: estimated,
            speed: speed,
            live: isLive,
            last: computed.last,
            average: computed.average,
            tokens: tokens,
            cacheHit: cacheHit,
        };
    }

    function costValue(stats) {
        return (stats.estimated ? "~" : "") + formatCost(stats.cost);
    }

    function cacheText(stats) {
        if (stats.cacheHit == null) {
            return null;
        }
        return I18n.T("cache.short", { value: stats.cacheHit });
    }

    function pillParts(stats) {
        const parts = [];
        if (settings.speed) {
            parts.push(speedText(stats.speed));
        }
        if (settings.cost) {
            parts.push(costValue(stats));
        }
        const cache = settings.cache ? cacheText(stats) : null;
        if (cache != null) {
            parts.push(cache);
        }
        if (parts.length === 0) {
            parts.push(EM_DASH);
        }
        return parts;
    }

    function pillLabel(stats) {
        return pillParts(stats).join(" " + MIDDLE_DOT + " ");
    }

    function statsTitle(stats) {
        if (settings.speed && settings.cost && settings.cache && stats.cacheHit != null) {
            return I18n.T("pill.titleCache", {
                speed: speedText(stats.speed),
                cost: costValue(stats),
                cache: stats.cacheHit,
            });
        }
        return I18n.T("title") + ": " + pillLabel(stats);
    }

    function menuLine(key, name, value, color) {
        return ui.row({ key: key, w: "full", h: 26, px: 8, gap: 16, align: "center", justify: "between" }, [
            ui.text(name, {
                size: 12,
                weight: "regular",
                lineHeight: 18,
                tracking: -0.02,
                color: "text-muted",
                truncate: true,
                shrink: true,
                minW: 0,
            }),
            ui.text(value, {
                size: 12,
                weight: "medium",
                lineHeight: 18,
                tracking: -0.02,
                tabular: true,
                noWrap: true,
                shrink: false,
                color: color,
            }),
        ]);
    }

    Sessions.RoutedChanged.Connect((session) => {
        routedId = session != null && typeof session.id === "string" ? session.id : "";
        resetLive();
        stopTicker();
        changed.Fire();
    });

    if (Models != null && Models.Changed != null) {
        Models.Changed.Connect(() => {
            modelsVersion += 1;
            Server.Invalidate("/api/model");
            changed.Fire();
        });
    }

    Server.OnEvent("session.step.first-token").Connect(onFirstToken);
    Server.OnEvent("session.text.delta").Connect(onDelta);
    Server.OnEvent("session.reasoning.delta").Connect(onDelta);
    Server.OnEvent("session.step.streamed").Connect(onStepSettled);
    Server.OnEvent("session.step.ended").Connect(onStepSettled);
    Server.OnEvent("session.execution.succeeded").Connect(onExecutionEnded);
    Server.OnEvent("session.execution.failed").Connect(onExecutionEnded);
    Server.OnEvent("session.execution.interrupted").Connect(onExecutionEnded);

    ctx.Disposing.Connect(() => {
        disposed = true;
        stopTicker();
        resetLive();
    });

    function panelBody(stats) {
        const speed = speedText(stats.speed);
        const qualifier = stats.live
            ? I18n.T("speed.live")
            : stats.last != null
              ? I18n.T("speed.last")
              : "";
        const speedRow = qualifier !== "" ? speed + " " + MIDDLE_DOT + " " + qualifier : speed;
        const average = stats.average != null ? formatSpeed(stats.average) + " " + UNIT : EM_DASH;
        const cost = costValue(stats);
        const cache = stats.cacheHit != null ? stats.cacheHit : EM_DASH;
        const tokens =
            stats.tokens != null
                ? I18n.T("tokens.value", {
                      input: formatTokens(stats.tokens.input),
                      output: formatTokens(stats.tokens.output),
                  })
                : EM_DASH;
        const rows = [
            ui.row({ key: "stats-heading", w: "full", gap: 6, align: "center", pb: 2 }, [
                ui.icon("bolt", { size: 14, color: stats.live ? "status-success" : "text-interactive" }),
                ui.text(I18n.T("title"), {
                    size: 12,
                    weight: "semibold",
                    lineHeight: 18,
                    color: "text-strong",
                }),
            ]),
        ];
        if (settings.speed) {
            rows.push(menuLine("stats-speed", I18n.T("speed"), speedRow, stats.live ? "status-success" : "text-chrome"));
            rows.push(menuLine("stats-average", I18n.T("average"), average, "text-chrome"));
            rows.push(ui.box({ key: "stats-divider", w: "full", py: 2 }, [ui.box({ w: "full", h: 1, fill: "border-weak" })]));
        }
        if (settings.cost) {
            rows.push(
                menuLine(
                    "stats-cost",
                    I18n.T(stats.estimated ? "cost.estimated" : "cost"),
                    cost,
                    stats.cost > 0 ? "text-chrome" : "text-faint"
                )
            );
        }
        if (settings.cache) {
            rows.push(menuLine("stats-cache", I18n.T("cache"), cache, stats.cacheHit != null ? "text-chrome" : "text-faint"));
        }
        rows.push(menuLine("stats-tokens", I18n.T("tokens"), tokens, "text-chrome"));
        if (settings.speed) {
            rows.push(
                ui.text(I18n.T("hint"), {
                    key: "stats-hint",
                    size: 11,
                    lineHeight: 15,
                    color: "text-faint",
                    wrap: true,
                    pt: 2,
                })
            );
        }
        if (stats.estimated && settings.cost) {
            rows.push(
                ui.text(I18n.T("hint.cost"), {
                    key: "stats-hint-cost",
                    size: 11,
                    lineHeight: 15,
                    color: "text-faint",
                    wrap: true,
                    pt: 2,
                })
            );
        }
        rows.push(ui.box({ key: "stats-divider-settings", w: "full", py: 2 }, [ui.box({ w: "full", h: 1, fill: "border-weak" })]));
        rows.push(
            ui.row(
                {
                    key: "stats-settings-link",
                    role: "button",
                    label: I18n.T("settings.open"),
                    w: "full",
                    h: 28,
                    px: 8,
                    gap: 6,
                    align: "center",
                    radius: 4,
                    hover: "surface-hover",
                    hoverTransition: "instant",
                    onPress: () => openSettingsPage(),
                },
                [
                    ui.icon("settings-gear", { size: 14, color: "text-muted" }),
                    ui.text(I18n.T("settings.open"), {
                        size: 12,
                        weight: "medium",
                        lineHeight: 18,
                        color: "text-chrome",
                    }),
                ]
            )
        );
        return ui.col(
            {
                key: "stats-popover",
                w: 300,
                pad: 6,
                gap: 2,
                radius: 10,
                fill: "bg-base",
                border: "border-weak",
                borderWidth: 1,
                shadow: "floating",
                onHover: (event) => onCardHover(event),
            },
            rows
        );
    }

    ctx.AddPopover({
        id: "stats",
        title: I18n.T("title"),
        render(view, props) {
            const data = props != null && props.data != null && typeof props.data === "object" ? props.data : {};
            const sessionId = typeof data.sessionId === "string" ? data.sessionId : "";
            const directory = typeof data.directory === "string" ? data.directory : "";
            return view.Memo("stats-popover", `${changed.Version()}:${I18n.Locale().id}:${sessionId}`, () => {
                if (sessionId === "") {
                    return null;
                }
                const stats = statsFor(sessionId, directory);
                if (stats == null) {
                    return null;
                }
                return panelBody(stats);
            });
        },
    });

    function laneWidget(stats, sessionId, directory, label) {
        const pillProps = {
            key: WIDGET_KEY,
            text: label,
            icon: "bolt",
            // Same color rules as the header chip: accent while idle, success while a reply streams.
            // The native pill colors only its icon; text stays neutral, so the header chip uses
            // the same neutral text color and does not tint numbers green on its own.
            tone: stats.live ? "success" : "accent",
        };
        return ui.dragItem(
            {
                key: "stats-drag",
                group: DRAG_GROUP,
                data: DRAG_DATA,
                label: label,
                onDragStart: onDragStart,
                onDragEnd: onDragEnd,
            },
            [ui.pill(pillProps)]
        );
    }

    // Opens the details popover. It sits beside the draggable pill because the pill itself must
    // stay free of press handlers for the drag gesture to start on it.
    function detailsButton(sessionId, directory) {
        return ui.row(
            {
                key: "session-stats-details",
                role: "button",
                label: I18n.T("details.label"),
                h: 32,
                w: 22,
                radius: 8,
                align: "center",
                justify: "center",
                hover: "surface-hover",
                hoverTransition: "instant",
                onPress: () => togglePinnedPopover("dock", sessionId, directory),
            },
            [ui.icon("chevron-down", { size: 14, color: "text-faint" })]
        );
    }

    ctx.AddSettingsPage({
        id: "settings",
        title: I18n.T("settings.title"),
        description: I18n.T("settings.description"),
        icon: "sliders",
        entries: [
            {
                id: "session-stats-top",
                title: I18n.T("settings.top.title"),
                description: I18n.T("settings.top.desc"),
                keywords: "widget header top hide show",
            },
            {
                id: "session-stats-bottom",
                title: I18n.T("settings.bottom.title"),
                description: I18n.T("settings.bottom.desc"),
                keywords: "widget composer bottom hide show",
            },
            {
                id: "session-stats-speed",
                title: I18n.T("settings.speed.title"),
                description: I18n.T("settings.speed.desc"),
                keywords: "speed tok/s tokens per second",
            },
            {
                id: "session-stats-cost",
                title: I18n.T("settings.cost.title"),
                description: I18n.T("settings.cost.desc"),
                keywords: "cost price spend dollars",
            },
            {
                id: "session-stats-cache",
                title: I18n.T("settings.cache.title"),
                description: I18n.T("settings.cache.desc"),
                keywords: "cache hit prompt cache",
            },
            {
                id: "session-stats-hover",
                title: I18n.T("settings.hover.title"),
                description: I18n.T("settings.hover.desc"),
                keywords: "hover popup tooltip details",
            },
            {
                id: "session-stats-position",
                title: I18n.T("settings.position.title"),
                description: I18n.T("settings.position.desc"),
                keywords: "position place left center right move drag",
            },
        ],
        render(view, props) {
            return view.Memo(
                "session-stats-settings",
                `${changed.Version()}:${I18n.Locale().id}:${settingsKey()}:${position}`,
                () => {
                    const toggleRow = (id, key, titleKey, descKey) =>
                        ui.settingsRow(
                            {
                                id: id,
                                title: I18n.T(titleKey),
                                description: I18n.T(descKey),
                            },
                            ui.switch({
                                key: id + "-switch",
                                label: I18n.T(titleKey),
                                checked: settings[key] === true,
                                onChange: (event) => updateSetting(key, event != null && event.checked === true),
                            })
                        );
                    const widgetRows = [
                        toggleRow("session-stats-top", "top", "settings.top.title", "settings.top.desc"),
                        toggleRow("session-stats-bottom", "bottom", "settings.bottom.title", "settings.bottom.desc"),
                    ];
                    const contentRows = [
                        toggleRow("session-stats-speed", "speed", "settings.speed.title", "settings.speed.desc"),
                        toggleRow("session-stats-cost", "cost", "settings.cost.title", "settings.cost.desc"),
                        toggleRow("session-stats-cache", "cache", "settings.cache.title", "settings.cache.desc"),
                        toggleRow("session-stats-hover", "hover", "settings.hover.title", "settings.hover.desc"),
                    ];
                    const positionRow = ui.settingsRow(
                        {
                            id: "session-stats-position",
                            title: I18n.T("settings.position.title"),
                            description: I18n.T("settings.position.desc"),
                        },
                        ui.segmented({
                            key: "session-stats-position-seg",
                            value: position,
                            showLabels: true,
                            items: [
                                { id: "left", label: I18n.T("settings.position.left") },
                                { id: "center", label: I18n.T("settings.position.center") },
                                { id: "right", label: I18n.T("settings.position.right") },
                            ],
                            onChange: (event) => {
                                if (event != null && typeof event.value === "string") {
                                    setPosition(event.value);
                                }
                            },
                        })
                    );
                    return ui.col({ key: "session-stats-settings", w: "full", gap: 20 }, [
                        ui.settingsList({ key: "session-stats-settings-widgets", title: I18n.T("settings.widgets") }, widgetRows),
                        ui.settingsList({ key: "session-stats-settings-content", title: I18n.T("settings.content") }, contentRows),
                        ui.settingsList({ key: "session-stats-settings-position", title: I18n.T("settings.position.title") }, [
                            positionRow,
                        ]),
                    ]);
                }
            );
        },
    });

    // The widget above the composer: three equal drop lanes across the composer dock width, with
    // the draggable pill resting at the start of the left lane, in the middle, or at the end of
    // the right lane.
    ctx.AddSlot({
        id: "dock",
        at: "composer.before",
        order: 5,
        render(view, props) {
            const sessionId = props != null && typeof props.sessionId === "string" ? props.sessionId : "";
            if (sessionId === "" || props.draft === true || !settings.bottom) {
                return null;
            }
            const directory = props.directory;
            const stats = statsFor(sessionId, directory);
            if (stats == null) {
                return null;
            }
            const label = pillLabel(stats);
            return view.Memo(
                `stats-dock-${sessionId}`,
                `${changed.Version()}:${I18n.Locale().id}:${sessionId}:${position}:${settingsKey()}:${dragging ? 1 : 0}:${hoverZone}:${label}`,
                () => {
                    const lanes = [];
                    for (const lane of POSITIONS) {
                        const laneProps = {
                            key: `stats-lane-${lane}`,
                            group: DRAG_GROUP,
                            w: "full",
                            grow: 1,
                            h: 34,
                            px: 2,
                            align: lane === "left" ? "start" : lane === "center" ? "center" : "end",
                            justify: "center",
                            radius: 8,
                            onDragOver: () => onZoneOver(lane),
                            onDrop: (event) => onZoneDrop(lane, event),
                        };
                        if (dragging) {
                            laneProps.fill = hoverZone === lane ? "accent-subtle" : "bg-weak";
                        }
                        const children =
                            position === lane
                                ? [
                                      ui.row(
                                          {
                                              key: "stats-widget-group",
                                              gap: 2,
                                              align: "center",
                                              shrink: true,
                                              onHover: (event) => onTriggerHover("dock", event, sessionId, directory),
                                          },
                                          [
                                              laneWidget(stats, sessionId, directory, label),
                                              detailsButton(sessionId, directory),
                                          ]
                                      ),
                                  ]
                                : [];
                        lanes.push(ui.dropZone(laneProps, children));
                    }
                    return ui.row({ key: "stats-dock", w: "full", h: 34, gap: 0, align: "center" }, lanes);
                }
            );
        },
    });

    ctx.AddSlot({
        id: "header",
        at: "session.header",
        order: 5,
        render(view, props) {
            const sessionId = props != null && typeof props.sessionId === "string" ? props.sessionId : "";
            if (sessionId === "" || props.compact === true || !settings.top) {
                return null;
            }
            const directory = props.directory;
            const stats = statsFor(sessionId, directory);
            if (stats == null) {
                return null;
            }
            const speed = speedText(stats.speed);
            const cost = costValue(stats);
            const cache = cacheText(stats);
            const title = statsTitle(stats);
            return view.Memo(
                `stats-header-${sessionId}`,
                `${changed.Version()}:${I18n.Locale().id}:${settingsKey()}:${stats.live ? 1 : 0}:${stats.estimated ? 1 : 0}:${speed}:${cost}:${cache == null ? "-" : cache}`,
                () => {
                    // The native pill colors only its bolt (accent while idle, success while live) and
                    // draws its label in one neutral color. The header chip follows the same rules so
                    // both widgets always look alike: one text color, no green numbers on one side only.
                    const ink = "text-chrome";
                    const dot = () =>
                        ui.text(MIDDLE_DOT, {
                            size: 13,
                            weight: "regular",
                            lineHeight: 20,
                            tracking: -0.04,
                            color: ink,
                        });
                    const children = [
                        // text-interactive is the same soft blue the native pill's accent tone paints
                        // its bolt with (p.accent), so the two widgets match in the idle state too.
                        ui.icon("bolt", { size: 14, color: stats.live ? "status-success" : "text-interactive" }),
                    ];
                    if (settings.speed) {
                        children.push(
                            ui.text(speed, {
                                size: 13,
                                weight: "medium",
                                lineHeight: 20,
                                tracking: -0.04,
                                tabular: true,
                                noWrap: true,
                                color: ink,
                            })
                        );
                    }
                    if (settings.cost) {
                        if (children.length > 1) {
                            children.push(dot());
                        }
                        children.push(
                            ui.text(cost, {
                                size: 13,
                                weight: "medium",
                                lineHeight: 20,
                                tracking: -0.04,
                                tabular: true,
                                noWrap: true,
                                color: ink,
                            })
                        );
                    }
                    if (settings.cache && cache != null) {
                        if (children.length > 1) {
                            children.push(dot());
                        }
                        children.push(
                            ui.text(cache, {
                                size: 13,
                                weight: "medium",
                                lineHeight: 20,
                                tracking: -0.04,
                                tabular: true,
                                noWrap: true,
                                color: ink,
                            })
                        );
                    }
                    if (children.length === 1) {
                        children.push(
                            ui.text(EM_DASH, {
                                size: 13,
                                weight: "medium",
                                lineHeight: 20,
                                color: ink,
                            })
                        );
                    }
                    return ui.row(
                        {
                            key: "session-stats-header",
                            role: "button",
                            label: title,
                            h: 28,
                            px: 6,
                            gap: 6,
                            align: "center",
                            radius: 6,
                            hover: "surface-hover",
                            hoverTransition: "instant",
                            onHover: (event) => onTriggerHover("header", event, sessionId, directory),
                            onPress: () => togglePinnedPopover("header", sessionId, directory),
                        },
                        children
                    );
                }
            );
        },
    });
});
