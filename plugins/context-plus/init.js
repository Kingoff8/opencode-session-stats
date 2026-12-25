// Context+ plugin: the built-in Context plugin (compact usage popover, raw context dialog, and
// the unified Context tab) with session cost and current tokens per second added to the tab,
// plus a matching session.header trigger since overridden built-ins do not get the native ring.
// Based on OpenCode Desktop 2.6.4 built-in Context plugin (MIT).

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const indicator = require("./indicator");
const stats = require("./stats");

let _tab = null;
function loadTab() {
    return _tab || (_tab = require("./tab.js"));
}

function fmtCompact(value) {
    if (!Number.isFinite(value) || value <= 0) {
        return "0";
    }
    const trim = (v) => {
        let text = v.toFixed(1);
        if (text.indexOf(".") !== -1) {
            text = text.replace(/0+$/, "").replace(/\.$/, "");
        }
        return text;
    };
    if (value >= 1e6) {
        return trim(value / 1e6) + "M";
    }
    if (value >= 1e3) {
        return trim(value / 1e3) + "k";
    }
    return String(Math.round(value));
}

module.exports = plugin.defineWindow((ctx) => {
    const I18n = ctx.GetService("I18n");
    // Plugin-scoped redraw signal: avoids Contribution.Refresh()'s global plugin_host::EPOCH bump,
    // which otherwise invalidates every unrelated plugin surface and shell region on each hover.
    const changed = ctx.CreateSignal();
    let pendingHot = null;

    const env = {
        Sessions: ctx.GetService("Sessions"),
        Models: ctx.GetService("Models"),
        Server: ctx.GetService("Server"),
        Images: ctx.GetService("Images"),
        I18n,
        Theme: ctx.GetService("Theme"),
        Toast: ctx.GetService("Toast"),
        Commands: ctx.GetService("Commands"),
        Layout: ctx.GetService("Layout"),
        Popover: ctx.GetService("Popover"),
        Dialog: ctx.GetService("Dialog"),
        System: ctx.GetService("System"),
        state: null,
        refresh: () => {
            changed.Fire();
        },
    };

    // --- Session cost and current speed ------------------------------------------------------
    let disposed = false;
    let tickHandle = null;
    let modelsVersion = 0;
    let routedId = "";
    const live = { sessionId: "", startedAt: 0, lastDeltaAt: 0, chars: 0 };

    function currentRoutedId() {
        const session = env.Sessions.Routed();
        return session != null && typeof session.id === "string" ? session.id : "";
    }

    try {
        routedId = currentRoutedId();
    } catch (err) {
        routedId = "";
    }

    function resetLive() {
        live.sessionId = "";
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

    function scheduleTicker() {
        if (disposed || tickHandle != null) {
            return;
        }
        tickHandle = task.delay(0.25, () => {
            tickHandle = null;
            if (disposed) {
                return;
            }
            changed.Fire();
            const now = Date.now();
            const active = live.sessionId === routedId && live.lastDeltaAt > 0 && now - live.lastDeltaAt < 1500;
            if (active) {
                scheduleTicker();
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

    function sameRouted(data) {
        const sessionId = typeof data.sessionID === "string" ? data.sessionID : "";
        if (sessionId === "") {
            return false;
        }
        if (routedId === "") {
            routedId = currentRoutedId();
        }
        return sessionId === routedId;
    }

    function onFirstToken(event) {
        const data = event != null && event.data != null && typeof event.data === "object" ? event.data : null;
        if (data == null || !sameRouted(data)) {
            return;
        }
        const now = Date.now();
        resetLive();
        live.sessionId = routedId;
        live.startedAt = now;
        live.lastDeltaAt = now;
    }

    function onDelta(event) {
        const data = event != null && event.data != null && typeof event.data === "object" ? event.data : null;
        if (data == null || !sameRouted(data)) {
            return;
        }
        const now = Date.now();
        if (live.sessionId !== routedId) {
            resetLive();
            live.sessionId = routedId;
            live.startedAt = now;
        }
        if (live.startedAt === 0) {
            live.startedAt = now;
        }
        live.lastDeltaAt = now;
        const delta = typeof data.delta === "string" ? data.delta : "";
        live.chars += delta.length;
        if (live.chars > 0) {
            scheduleTicker();
        }
    }

    function onDone(event) {
        const data = event != null && event.data != null && typeof event.data === "object" ? event.data : null;
        if (data == null) {
            return;
        }
        const sessionId = typeof data.sessionID === "string" ? data.sessionID : "";
        if (sessionId !== "" && sessionId === routedId) {
            clearLive();
        }
    }

    function liveSpeed(sessionId) {
        if (live.sessionId !== sessionId || live.chars <= 0 || live.startedAt <= 0) {
            return null;
        }
        const now = Date.now();
        if (live.lastDeltaAt > 0 && now - live.lastDeltaAt > 1500) {
            return null;
        }
        const elapsed = now - live.startedAt;
        if (!(elapsed > 120)) {
            return null;
        }
        let estimate = live.chars / 4 / (elapsed / 1000);
        if (!Number.isFinite(estimate) || estimate <= 0) {
            return null;
        }
        if (estimate > 3000) {
            estimate = 3000;
        }
        return estimate;
    }

    env.statsFor = function (sessionId, directory) {
        const session = sessionId !== "" ? env.Sessions.Get(sessionId) : null;
        if (session == null) {
            return null;
        }
        const dir = typeof directory === "string" && directory !== "" ? directory : session.directory || "";
        const liveValue = liveSpeed(sessionId);
        const settled = liveValue == null ? stats.lastStepSpeed(env.Server, sessionId, session) : null;
        const speed = liveValue != null ? liveValue : settled;
        const costInfo = stats.sessionCost(env.Server, sessionId, session, dir, modelsVersion);
        return {
            speed: speed,
            live: liveValue != null,
            cost: costInfo.cost,
            estimated: costInfo.estimated,
            speedText: (speed == null ? "\u2014" : stats.formatSpeed(speed)) + " tok/s",
            costText: (costInfo.estimated ? "~" : "") + stats.formatCost(costInfo.cost),
        };
    };

    ctx.Disposing.Connect(() => {
        disposed = true;
        stopTicker();
        resetLive();
    });

    env.Sessions.RoutedChanged.Connect((session) => {
        routedId = session != null && typeof session.id === "string" ? session.id : "";
        resetLive();
        stopTicker();
        changed.Fire();
    });

    if (env.Models != null && env.Models.Changed != null) {
        env.Models.Changed.Connect(() => {
            modelsVersion += 1;
            env.Server.Invalidate("/api/model");
            changed.Fire();
        });
    }

    env.Server.OnEvent("session.step.first-token").Connect(onFirstToken);
    env.Server.OnEvent("session.text.delta").Connect(onDelta);
    env.Server.OnEvent("session.reasoning.delta").Connect(onDelta);
    env.Server.OnEvent("session.step.streamed").Connect(onDone);
    env.Server.OnEvent("session.step.ended").Connect(onDone);
    env.Server.OnEvent("session.execution.succeeded").Connect(onDone);
    env.Server.OnEvent("session.execution.failed").Connect(onDone);
    env.Server.OnEvent("session.execution.interrupted").Connect(onDone);

    function applyHot(target, saved) {
        if (typeof saved.selectedCat === "string") target.selectedCat = saved.selectedCat;
        if (saved.timeMode === "added" || saved.timeMode === "total" || saved.timeMode === "cache") {
            target.timeMode = saved.timeMode;
        }
    }

    function ensureTab() {
        const mod = loadTab();
        if (env.state === null) {
            env.state = mod.newState();
            if (pendingHot !== null) {
                applyHot(env.state, pendingHot);
                pendingHot = null;
            }
        }
        return mod;
    }

    ctx.BindHotState(
        () => {
            if (env.state !== null) {
                return { selectedCat: env.state.selectedCat, timeMode: env.state.timeMode };
            }
            return {
                selectedCat: pendingHot && typeof pendingHot.selectedCat === "string" ? pendingHot.selectedCat : null,
                timeMode:
                    pendingHot &&
                    (pendingHot.timeMode === "added" || pendingHot.timeMode === "total" || pendingHot.timeMode === "cache")
                        ? pendingHot.timeMode
                        : "added",
            };
        },
        (saved) => {
            if (saved && typeof saved === "object") {
                if (env.state !== null) {
                    applyHot(env.state, saved);
                } else {
                    pendingHot = saved;
                }
            }
        }
    );

    let popoverReg = null;
    let dialogReg = null;
    let panelReg = null;

    function register() {
        if (popoverReg != null) popoverReg.Withdraw();
        if (dialogReg != null) dialogReg.Withdraw();
        if (panelReg != null) panelReg.Withdraw();

        popoverReg = ctx.AddPopover({
            id: "usage",
            title: I18n.T("usage.view"),
            render: (view, props) => indicator.menu(env, view, props),
        });

        dialogReg = ctx.AddDialog({
            id: "raw",
            title: I18n.T("rawModal.title"),
            size: "x-large",
            render: (view) => ensureTab().rawDialog(env, view),
            onDismiss: () => {
                if (_tab !== null && env.state !== null) {
                    _tab.closeRawModal(env);
                }
            },
        });

        panelReg = ctx.AddPanel({
            id: "main",
            title: I18n.T("tab.title"),
            description: I18n.T("usage.view"),
            icon: "status",
            launcher: false,
            first: true,
            fallback: true,
            mobile: { title: I18n.T("tab.title"), order: 40, kind: "menu", icon: "status" },
            render: (view, props) => ensureTab().panel(env, view, props),
            label: (view, props) => indicator.label(env, view, props),
        });
    }

    // Session header slots live in a session-scoped region whose root element key the host
    // prefixes as js:<plugin>:slot:session.header:header:<sessionId>; popover anchors must use it.
    function headerAnchor(sessionId) {
        return "js:context:slot:session.header:header:" + sessionId;
    }

    // The session.header usage ring: overridden built-ins do not get the native shell trigger, so
    // the plugin draws the same ring, token count and cost button here and toggles the usage popover.
    ctx.AddSlot({
        id: "header",
        at: "session.header",
        order: 10,
        render(view, props) {
            const sessionId = props != null && typeof props.sessionId === "string" ? props.sessionId : "";
            if (sessionId === "") {
                return null;
            }
            const session = env.Sessions.Get(sessionId);
            if (session == null) {
                return null;
            }
            const usage = indicator.usage(env, session);
            const compact = props.compact === true;
            const percent = usage.percent != null ? usage.percent : 0;
            const total = usage.total != null ? fmtCompact(usage.total) : "\u2014";
            const costText = env.I18n.Number(usage.cost, { style: "currency" });
            const themeKey = `${env.Theme.Current().id}:${env.Theme.IsDark()}`;
            const localeId = I18n.Locale().id;
            return view.Memo(
                `context-header-trigger-${sessionId}`,
                `${sessionId}:${compact ? 1 : 0}:${percent}:${usage.total}:${usage.cost}:${usage.showCost ? 1 : 0}:${themeKey}:${localeId}`,
                () => {
                    const dot = () =>
                        ui.text("\u00b7", {
                            size: 13,
                            weight: "regular",
                            lineHeight: 20,
                            tracking: -0.04,
                            color: "text-faint",
                        });
                    const children = [
                        ui.progressCircle({
                            appearance: "indicator",
                            size: 16,
                            strokeWidth: 2,
                            percentage: percent,
                            overlay: "surface-press",
                        }),
                    ];
                    if (!compact) {
                        children.push(
                            ui.text(total, {
                                size: 13,
                                weight: "medium",
                                lineHeight: 20,
                                tracking: -0.04,
                                tabular: true,
                                noWrap: true,
                                color: "text-muted",
                            })
                        );
                        if (usage.showCost) {
                            children.push(dot());
                            children.push(
                                ui.text(costText, {
                                    size: 13,
                                    weight: "medium",
                                    lineHeight: 20,
                                    tracking: -0.04,
                                    tabular: true,
                                    noWrap: true,
                                    color: "text-muted",
                                })
                            );
                        }
                    }
                    const label = I18n.T("usage.toggle");
                    return ui.row(
                        {
                            key: "context-header-trigger",
                            role: "button",
                            label: label,
                            h: 28,
                            px: 6,
                            gap: 6,
                            align: "center",
                            radius: 6,
                            hover: "surface-hover",
                            hoverTransition: "instant",
                            onPress: () =>
                                env.Popover.Toggle({
                                    id: "usage",
                                    anchorKey: headerAnchor(sessionId),
                                    triggerKey: headerAnchor(sessionId),
                                    side: "bottom",
                                    align: "end",
                                    gap: 8,
                                }),
                        },
                        children
                    );
                }
            );
        },
    });

    register();
    I18n.Changed.Connect(() => {
        register();
    });
});
