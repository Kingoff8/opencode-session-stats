// Session cost and tokens per second for the Context tab. Shared by the Context+ plugin's
// init.js (live speed and session cost) and tab.js (rendering). Cost comes from the server when
// non-zero; for OpenCode Go, which reports $0 per request, it is estimated from the model catalog
// prices (/api/model) and the session's message usage. Speed is the live token estimate from
// text/reasoning deltas, or the settled output + reasoning tokens over firstToken -> streamed.

const MESSAGE_LIMIT = 100;
const MAX_COST_PAGES = 6;
const MAX_SPEED = 3000;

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

function messagesVersionOf(session) {
    if (typeof session.messagesVersion === "number") {
        return session.messagesVersion;
    }
    if (typeof session.version === "number") {
        return session.version;
    }
    return 0;
}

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
    const tooFast = usage.tokens > (ms / 1000) * MAX_SPEED;
    if (ms <= 0 || tooFast || (usage.reasoning > 0 && hiddenReasoning(message, usage.reasoning))) {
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

function loadPages(Server, sessionId, session, includeOlder) {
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
    const result = { last: null, average: null };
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

function modelCatalog(Server, directory, modelsVersion) {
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

function sessionCost(Server, sessionId, session, directory, modelsVersion) {
    const serverCost = num(session.cost);
    if (serverCost > 0) {
        return { cost: serverCost, estimated: false };
    }
    const pages = loadPages(Server, sessionId, session, true);
    if (!pagesHaveUsage(pages)) {
        return { cost: 0, estimated: false };
    }
    const catalog = modelCatalog(Server, directory, modelsVersion);
    if (catalog == null) {
        return { cost: 0, estimated: false };
    }
    const estimate = estimateCost(pages, catalog);
    if (Number.isFinite(estimate) && estimate > 0) {
        return { cost: estimate, estimated: true };
    }
    return { cost: 0, estimated: false };
}

function lastStepSpeed(Server, sessionId, session) {
    const pages = loadPages(Server, sessionId, session, false);
    return computeSpeeds(pages.length > 0 ? pages[0] : []).last;
}

module.exports = {
    formatSpeed,
    formatCost,
    sessionCost,
    lastStepSpeed,
    messagesVersionOf,
    computeSpeeds,
};
