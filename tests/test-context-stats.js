// Unit tests for the Context+ cost and speed helpers (plugins/context-plus/stats.js).
// Run with: node tests/test-context-stats.js

const assert = require("assert");
const stats = require("../plugins/context-plus/stats.js");

function mockServer(resources) {
    const calls = [];
    return {
        calls,
        EncodeUri(value) {
            return encodeURIComponent(value);
        },
        Resource(path, version) {
            calls.push({ path, version });
            const data = resources[path];
            return data === undefined ? { json: null } : { json: data };
        },
    };
}

const model = {
    providerID: "opencode-go",
    id: "go-model",
    cost: [
        {
            input: 3,
            output: 15,
            cache: { read: 0.3, write: 3.75 },
        },
        {
            input: 6,
            output: 22.5,
            cache: { read: 0.6, write: 7.5 },
            tier: { type: "context", size: 200000 },
        },
    ],
};

// 1. formatSpeed and formatCost.
assert.strictEqual(stats.formatSpeed(0), "0");
assert.strictEqual(stats.formatSpeed(5.26), "5.3");
assert.strictEqual(stats.formatSpeed(187.4), "187");
assert.strictEqual(stats.formatCost(0), "$0.00");
assert.strictEqual(stats.formatCost(0.0042), "$0.0042");
assert.strictEqual(stats.formatCost(0.026), "$0.026");
assert.strictEqual(stats.formatCost(0.42), "$0.420");
assert.strictEqual(stats.formatCost(12.5), "$12.50");

// 2. Paid session: server cost wins and no message pages are read.
{
    const server = mockServer({});
    const result = stats.sessionCost(server, "s1", { cost: 0.42, messagesVersion: 3 }, "/tmp", 1);
    assert.deepStrictEqual(result, { cost: 0.42, estimated: false });
    assert.strictEqual(server.calls.length, 0);
}

// 3. OpenCode Go: server reports $0, cost is estimated from catalog prices and message usage.
{
    const messagePage = {
        data: [
            {
                type: "assistant",
                cost: 0,
                model: { providerID: "opencode-go", id: "go-model" },
                tokens: {
                    input: 1000,
                    output: 500,
                    reasoning: 200,
                    cache: { read: 50000, write: 4000 },
                },
                time: { created: 1000, firstToken: 1600, streamed: 4200 },
            },
            {
                type: "user",
                tokens: { input: 999, output: 999 },
            },
        ],
    };
    const catalog = { data: [model] };
    const server = mockServer({
        "/api/session/s1/message?limit=100&order=desc": messagePage,
        "/api/model?location%5Bdirectory%5D=%2Ftmp": catalog,
    });
    const session = { cost: 0, messagesVersion: 7, directory: "/tmp" };
    const result = stats.sessionCost(server, "s1", session, "/tmp", 2);
    // input 1000 * 3 + output (500 + 200) * 15 + read 50000 * 0.3 + write 4000 * 3.75
    // = 3000 + 10500 + 15000 + 15000 = 43500 / 1e6 = 0.0435
    assert.strictEqual(result.estimated, true);
    assert(Math.abs(result.cost - 0.0435) < 1e-12, "estimated cost: " + result.cost);
    assert.strictEqual(server.calls[0].version, 7, "message page uses the session messages version");
}

// 4. Context tier pricing kicks in above 200k context tokens.
{
    const messagePage = {
        data: [
            {
                type: "assistant",
                cost: 0,
                model: { providerID: "opencode-go", id: "go-model" },
                tokens: { input: 10000, output: 0, reasoning: 0, cache: { read: 200000, write: 0 } },
                time: { created: 1000, firstToken: 1200, streamed: 2200 },
            },
        ],
    };
    const server = mockServer({
        "/api/session/s2/message?limit=100&order=desc": messagePage,
        "/api/model?location%5Bdirectory%5D=%2Ftmp": { data: [model] },
    });
    const result = stats.sessionCost(server, "s2", { cost: 0, messagesVersion: 1 }, "/tmp", 0);
    // context 210000 > 200000 -> tier: input 10000 * 6 + read 200000 * 0.6 = 60000 + 120000 = 180000
    assert.strictEqual(result.estimated, true);
    assert(Math.abs(result.cost - 0.18) < 1e-12, "tiered cost: " + result.cost);
}

// 5. Settled step speed: output + reasoning over firstToken -> streamed.
{
    const page = {
        data: [
            {
                type: "assistant",
                tokens: { input: 100, output: 500, reasoning: 200, cache: { read: 0, write: 0 } },
                time: { created: 1000, firstToken: 1600, streamed: 4200 },
            },
            {
                type: "assistant",
                tokens: { input: 100, output: 1100, reasoning: 0, cache: { read: 0, write: 0 } },
                time: { created: 10000, firstToken: 11000, streamed: 14000 },
            },
        ],
    };
    // Message pages arrive newest first, so index 0 is the latest step.
    const latest = stats.computeSpeeds(page.data);
    assert(Math.abs(latest.last - 700 / 2.6) < 1e-9, "last speed: " + latest.last);
    assert(Math.abs(latest.average - (700 + 1100) / (2.6 + 3)) < 1e-9, "average speed: " + latest.average);
}

// 6. Hidden reasoning falls back to created -> streamed.
{
    const page = {
        data: [
            {
                type: "assistant",
                content: [{ type: "reasoning", text: "short" }],
                tokens: { input: 100, output: 40, reasoning: 5000, cache: { read: 0, write: 0 } },
                time: { created: 1000, firstToken: 1100, streamed: 3000 },
            },
        ],
    };
    const speeds = stats.computeSpeeds(page.data);
    assert(Math.abs(speeds.last - 5040 / 2) < 1e-9, "fallback speed: " + speeds.last);
}

// 7. lastStepSpeed reads one page and returns null when no step has timing.
{
    const server = mockServer({
        "/api/session/s3/message?limit=100&order=desc": {
            data: [
                {
                    type: "assistant",
                    tokens: { input: 10, output: 50, reasoning: 0, cache: { read: 0, write: 0 } },
                    time: { created: 1000, firstToken: 1100, streamed: 2100 },
                },
            ],
        },
    });
    assert.strictEqual(stats.lastStepSpeed(server, "s3", { messagesVersion: 4 }), 50);
    const empty = mockServer({});
    assert.strictEqual(stats.lastStepSpeed(empty, "s4", { messagesVersion: 1 }), null);
}

// 8. A session without any usage or catalog match reports zero and no estimate flag.
{
    const server = mockServer({
        "/api/session/s5/message?limit=100&order=desc": {
            data: [{ type: "assistant", cost: 0, model: { providerID: "x", id: "y" }, tokens: { input: 0, output: 0 } }],
        },
    });
    assert.deepStrictEqual(stats.sessionCost(server, "s5", { cost: 0, messagesVersion: 1 }, "/tmp", 0), {
        cost: 0,
        estimated: false,
    });
}

console.log("CONTEXT+ TESTS PASSED");
