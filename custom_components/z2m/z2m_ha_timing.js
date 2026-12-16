/**
 * Zigbee2MQTT external extension for the Home Assistant `z2m` integration:
 * response-time and delivery statistics.
 *
 * What it measures (per device, keyed by IEEE address)
 *
 *   rt     Round trips. Every ZCL request the adapter sends and that a device answers
 *          is timed from the call to the reply (queue wait and adapter retries
 *          included). A rejection is a failure, bucketed as timeout / no_route /
 *          no_ack / expired / busy / other. A request that expects no reply counts
 *          as `unconfirmed` only. `queue_ms` is the time spent waiting in the
 *          adapter's queue before the first radio attempt; `retried` counts requests
 *          the adapter had to resend.
 *   rx     Frames heard from the device: count, last link quality, `transport`
 *          (coordinator radio timestamp to host receipt, in ms above a drift-tracked
 *          baseline) and `proc` (receipt to Zigbee2MQTT publishing that device's
 *          state; a `debounce` setting or a busy Zigbee2MQTT shows up here).
 *          `rx.n` counts every frame heard from the device, not only reports.
 *   route  The relay list the coordinator last saw for the device (`srcRtgInd`),
 *          how often it changed, and how often the adapter ran route discovery.
 *   bridge Node event-loop delay, the all-device `transport` histogram, clock state.
 *
 * Time bases. Durations use the monotonic clock (`performance.now()`); only the
 * timestamps in the published window (`boot`, `t0`, `t1`, `sent_at`, `last_at`, `at`)
 * use the wall clock. Both are injectable (`options`, 11th constructor argument,
 * undefined in production because Zigbee2MQTT passes ten arguments).
 *
 * How it stays out of the way (this code sits in the send path of a live network)
 *
 *   - Hooks are installed as OWN properties on the adapter instance (the prototype
 *     is never touched). Each wrapper calls the original with the original `this`
 *     and arguments and returns the ORIGINAL return value (the same promise
 *     object); the result is only observed through `then(onOk, onErr)` handlers
 *     that cannot throw. An exception in the statistics code is counted and
 *     logged, never propagated.
 *   - `stop()` restores exactly what was there (the saved own-property descriptor,
 *     or deletes the property when there was none), but only when the property is
 *     still our wrapper. If something wrapped over us, our wrapper stays in the
 *     chain as a pure passthrough.
 *   - A marker on the adapter makes a newer copy of this extension retire an older
 *     copy's hooks first, so hooks never stack.
 *   - Everything is feature-detected. On another adapter, or when a method or the
 *     `znp` object has an unexpected shape, that capability is switched off and
 *     reported in `caps`. `start()` never throws.
 *   - No per-message MQTT publishing: aggregation is in memory, one window per
 *     minute. Memory is bounded (fixed histograms, at most MAX_DEVICES devices,
 *     maps pruned against the live device list).
 *
 * Radio clock. `incomingMsg.timestamp` is a 32-bit microsecond counter that wraps
 * about every 71.6 minutes and runs about 29 ppm away from the host. Each frame's
 * counter step is compared with the host step (that unwraps it and detects a
 * coordinator reboot); the delay `host - radio` is kept as one minimum per 10 s bin
 * for the last 30 minutes. The drift is the Theil-Sen (median pairwise) slope of
 * those minima; the baseline is the lowest drift-corrected minimum of the last five
 * minutes, so late frames can never raise it and a new low lowers it at once.
 * `transport` is the delay above that baseline. It is only reported once the clock
 * has `locked` (30 samples over at least 3 minutes).
 *
 * Routes. `relays` are IEEE addresses ordered as the coordinator reports them
 * (route-record order: the first entry is the router nearest the device, `hops` =
 * relays.length + 1). A relay whose network address matches no known device is
 * `null`.
 *
 * Messages (relative to the Zigbee2MQTT base topic)
 *
 *   bridge/z2m_timing              window push, every 60 s, not retained
 *   bridge/request/z2m_timing      {transaction, action: "probe"|"config"|"flush", ...}
 *   bridge/response/z2m_timing     {transaction, ...}, always answered
 *
 * The payload is documented in README.md ("Response times").
 */
import { monitorEventLoopDelay, performance } from "node:perf_hooks";

const VERSION = "1";
const WINDOW_TOPIC = "bridge/z2m_timing";
const REQUEST_TOPIC = "bridge/request/z2m_timing";
const RESPONSE_TOPIC = "bridge/response/z2m_timing";
const MARK = Symbol.for("z2m_ha_timing.hooks");

/** Histogram upper bounds in ms; index `BOUNDS.length` is "over the last bound". */
export const BOUNDS = Object.freeze([5, 10, 20, 35, 50, 75, 100, 150, 200, 300, 500, 750, 1000, 1500, 2000, 3000, 5000, 10000]);
const NB = BOUNDS.length + 1;

const WINDOW_MS = 60_000;
const ROUTE_RESEND_WINDOWS = 10;
const MAX_DEVICES = 1024;
const MAX_RELAYS = 32;
const PROC_STALE_MS = 10_000;
const DEFAULT_CONFIG = Object.freeze({ background: true, interval: 300 });
const MIN_INTERVAL_S = 60;
const MAX_INTERVAL_S = 3600;
const START_DELAY_MS = 45_000;
const PROBE_GAP_MS = 200;
const PROBE_MAX = 5;
const PROBE_QUEUE_MAX = 4;
const LOOP_RESOLUTION_MS = 10;
const FAULT_LOG_LIMIT = 3;

const CLOCK = Object.freeze({
    BIN_MS: 10_000,
    HISTORY_MS: 30 * 60_000,
    RECENT_MS: 5 * 60_000,
    MIN_SAMPLES: 30,
    MIN_SPAN_MS: 180_000,
    MIN_FIT_SPAN_MS: 120_000,
    MIN_PAIR_MS: 60_000,
    RESET_GAP_MS: 30 * 60_000,
    TOLERANCE_MS: 15_000,
    STALE_BACK_MS: 5_000,
});
const WRAP_MS = 4294967.296; // 2^32 microseconds, in ms

const round1 = (x) => Math.round(x * 10) / 10;

/** Index of the histogram bucket for a duration in ms. */
export function bucketIndex(ms) {
    for (let i = 0; i < BOUNDS.length; i++) {
        if (ms <= BOUNDS[i]) return i;
    }
    return BOUNDS.length;
}

function newCounts() {
    return new Array(NB).fill(0);
}

function sparse(counts) {
    const out = {};
    for (let i = 0; i < counts.length; i++) {
        if (counts[i] > 0) out[String(i)] = counts[i];
    }
    return out;
}

class Hist {
    n = 0;
    max = 0;
    counts = newCounts();
    add(ms) {
        if (!Number.isFinite(ms)) return;
        const v = ms < 0 ? 0 : ms;
        this.counts[bucketIndex(v)]++;
        this.n++;
        if (v > this.max) this.max = v;
    }
    json() {
        return this.n === 0 ? null : { h: sparse(this.counts), max: round1(this.max) };
    }
}

/**
 * Bucket a rejected send into a short reason, or `null` when the failure is not the
 * device's (the adapter refusing to send during a touchlink).
 */
export function classifyError(error) {
    const text = `${error?.message ?? error ?? ""}`;
    if (/Inter-PAN mode/i.test(text)) return null;
    if (/NWK_NO_ROUTE|NO_ROUTE/i.test(text)) return "no_route";
    if (/MAC_NO_ACK/i.test(text)) return "no_ack";
    if (/MAC_TRANSACTION_EXPIRED|TRANSACTION_EXPIRED/i.test(text)) return "expired";
    if (/BUFFER_FULL|MAC_NO_RESOURCES|MAC_CHANNEL_ACCESS_FAILURE|CHANNEL_ACCESS_FAILURE/i.test(text)) return "busy";
    if (/^Timeout|'TIMEOUT'|\btimed? ?out\b/i.test(text) || error?.code === "TIMEOUT") return "timeout";
    return "other";
}

/**
 * Tracks the offset between the coordinator's 32-bit microsecond radio timestamp and
 * the host clock, so a frame's host receipt time can be expressed as "milliseconds
 * above the quickest delivery seen recently". See the file header for the method.
 *
 * `observe(ts, h)` takes the radio counter (uint32 µs) and the host monotonic time
 * (ms). It returns the transport delay in ms once `locked`, else `null`.
 */
export class RadioClock {
    #lastTs = null;
    #lastH = null;
    #radio = 0;
    #t0 = 0;
    #firstH = 0;
    #samples = 0;
    #bins = [];
    #drift = null;
    #locked = false;
    #relearns = 0;
    #slopes = new Float64Array(16384);

    get state() {
        return this.#locked ? "locked" : "learning";
    }
    /** Drift of the host clock against the radio clock in ppm, or `null` before it is known. */
    get driftPpm() {
        return this.#drift === null ? null : this.#drift * 1e6;
    }
    get relearns() {
        return this.#relearns;
    }

    #restart() {
        this.#lastTs = null;
        this.#lastH = null;
        this.#radio = 0;
        this.#samples = 0;
        this.#bins = [];
        this.#drift = null;
        this.#locked = false;
    }

    observe(ts, h) {
        if (!Number.isFinite(ts) || ts < 0 || ts > 0xffffffff || !Number.isFinite(h)) return null;
        if (this.#lastH !== null) {
            const gap = h - this.#lastH;
            if (gap < 0) return null;
            if (gap > CLOCK.RESET_GAP_MS) {
                this.#relearns++;
                this.#restart();
            } else {
                const step = ((ts - this.#lastTs) >>> 0) / 1000;
                if (Math.abs(gap - step) > CLOCK.TOLERANCE_MS + gap * 0.0005) {
                    // A frame that arrives a hair "before" the previous one is a stale
                    // or reordered frame; anything else is a coordinator restart.
                    if (WRAP_MS - step < CLOCK.STALE_BACK_MS) return null;
                    this.#relearns++;
                    this.#restart();
                } else {
                    this.#radio += step;
                }
            }
        }
        if (this.#lastH === null) {
            this.#t0 = h;
            this.#firstH = h;
        }
        this.#lastTs = ts;
        this.#lastH = h;
        this.#samples++;

        const d = h - this.#radio;
        this.#addSample(d, h);
        if (!this.#locked && this.#drift !== null && this.#samples >= CLOCK.MIN_SAMPLES && h - this.#firstH >= CLOCK.MIN_SPAN_MS) {
            this.#locked = true;
        }
        if (!this.#locked) return null;

        const b = this.#drift;
        let base = Infinity;
        // The last five minutes of bins; after a quiet spell, at least the six newest.
        for (let i = this.#bins.length - 1, used = 0; i >= 0; i--, used++) {
            const bin = this.#bins[i];
            if (bin.h < h - CLOCK.RECENT_MS && used >= 6) break;
            const v = bin.d + b * (h - bin.h);
            if (v < base) base = v;
        }
        const transport = d - base;
        return transport > 0 ? transport : 0;
    }

    #addSample(d, h) {
        const idx = Math.floor((h - this.#t0) / CLOCK.BIN_MS);
        const bins = this.#bins;
        const last = bins[bins.length - 1];
        const b = this.#drift ?? 0;
        if (last === undefined || last.idx !== idx) {
            bins.push({ idx, h, d, key: d, start: h });
            while (bins.length > 1 && bins[0].h < h - CLOCK.HISTORY_MS) bins.shift();
            this.#fit();
        } else {
            const key = d - b * (h - last.start);
            if (key < last.key) {
                last.h = h;
                last.d = d;
                last.key = key;
            }
        }
    }

    /** Theil-Sen slope over the bin minima (only pairs at least a minute apart). */
    #fit() {
        const bins = this.#bins;
        if (bins.length < 6) return;
        if (bins[bins.length - 1].h - bins[0].h < CLOCK.MIN_FIT_SPAN_MS) return;
        const needed = (bins.length * (bins.length - 1)) / 2;
        if (this.#slopes.length < needed) this.#slopes = new Float64Array(needed);
        const slopes = this.#slopes;
        let count = 0;
        for (let i = 0; i < bins.length; i++) {
            for (let j = i + 1; j < bins.length; j++) {
                const dh = bins[j].h - bins[i].h;
                if (dh >= CLOCK.MIN_PAIR_MS) slopes[count++] = (bins[j].d - bins[i].d) / dh;
            }
        }
        if (count === 0) return;
        const used = slopes.subarray(0, count).sort();
        const mid = count >> 1;
        this.#drift = count % 2 === 1 ? used[mid] : (used[mid - 1] + used[mid]) / 2;
    }
}

function newRt() {
    return { n: 0, h: newCounts(), max: null, last: null, lastAt: null, fail: 0, errors: {}, retried: 0, probes: 0, unconfirmed: 0, queueMax: null };
}

function newRx() {
    return { n: 0, lqi: null, transport: new Hist(), proc: new Hist() };
}

function rtJson(rt) {
    return {
        n: rt.n,
        h: sparse(rt.h),
        max: rt.max === null ? null : round1(rt.max),
        last: rt.last === null ? null : round1(rt.last),
        last_at: rt.lastAt,
        fail: rt.fail,
        errors: { ...rt.errors },
        retried: rt.retried,
        probes: rt.probes,
        unconfirmed: rt.unconfirmed,
        queue_max: rt.queueMax === null ? null : round1(rt.queueMax),
    };
}

/** Is this inbound frame one that normally makes Zigbee2MQTT publish a state? */
function isReportFrame(payload) {
    const data = payload.data;
    if (!data || data.length < 3) return false;
    if (payload.clusterid === 0x0019 || payload.clusterid === 0x0021) return false; // OTA, Green Power
    const frameControl = data[0];
    const type = frameControl & 0x03;
    const cmdIndex = frameControl & 0x04 ? 4 : 2;
    if (data.length <= cmdIndex) return false;
    if (type === 0) return data[cmdIndex] === 0x0a; // report attributes
    return type === 1; // cluster-specific command (button press, scene recall, ...)
}

function isBasicRead(frame) {
    return frame?.cluster?.ID === 0 && (frame.command?.name === "read" || frame.command?.ID === 0);
}

function isObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

export default class Z2MHomeAssistantTiming {
    #zigbee;
    #mqtt;
    #eventBus;
    #settings;
    #logger;
    #prefix;
    #requestTopic;

    #now;
    #wall;
    #setTimeout;
    #clearTimeout;
    #makeLoopMonitor;
    #windowMs;
    #startDelayMs;
    #probeGapMs;

    #started = false;
    #stopped = false;
    #boot = 0;
    #config = { ...DEFAULT_CONFIG };
    #caps = { adapter: null, round_trips: false, attempts: false, radio_clock: false, routes: false, probe: true };
    #adapter = null;
    #hooks = [];
    #token = null;
    #znp = null;
    #frames = new WeakMap();
    #claim = null;

    #win = null;
    #windowIndex = 0;
    #windowTimer = null;
    #clock = new RadioClock();
    #clockMissing = false;
    #loop = null;
    #routes = new Map();
    #pending = new Map();
    #last = new Map();
    #faults = 0;
    #faultsThisWindow = 0;

    #probeTimer = null;
    #probeTail = Promise.resolve();
    #probeBusy = false;
    #onDemand = 0;

    constructor(zigbee, mqtt, state, publishEntityState, eventBus, enableDisableExtension, restartCallback, addExtension, settings, logger, options = {}) {
        this.#zigbee = zigbee;
        this.#mqtt = mqtt;
        this.#eventBus = eventBus;
        this.#settings = settings;
        this.#logger = logger;
        const base = settings.get().mqtt.base_topic;
        this.#prefix = `${base}/`;
        this.#requestTopic = `${base}/${REQUEST_TOPIC}`;

        const o = options ?? {};
        this.#now = o.now ?? (() => performance.now());
        this.#wall = o.wall ?? (() => Date.now());
        this.#setTimeout = o.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
        this.#clearTimeout = o.clearTimeout ?? ((timer) => clearTimeout(timer));
        this.#makeLoopMonitor = o.loopMonitor ?? (() => monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS }));
        this.#windowMs = o.windowMs ?? WINDOW_MS;
        this.#startDelayMs = o.startDelayMs ?? START_DELAY_MS;
        this.#probeGapMs = o.probeGapMs ?? PROBE_GAP_MS;
    }

    async start() {
        if (this.#started) return;
        this.#started = true;
        this.#stopped = false;
        try {
            this.#boot = this.#wall();
            this.#win = this.#newWindow(this.#boot);
            this.#eventBus.onMQTTMessage(this, this.#onMQTTMessage);
            this.#eventBus.onMQTTMessagePublished(this, this.#onPublished);
            if (typeof this.#eventBus.onEntityRemoved === "function") this.#eventBus.onEntityRemoved(this, this.#onRemoved);
            if (typeof this.#eventBus.onDeviceLeave === "function") this.#eventBus.onDeviceLeave(this, this.#onRemoved);
            this.#startLoopMonitor();
            this.#probeCapability();
            this.#installHooks();
            this.#armWindow();
            this.#armProbe(this.#startDelayMs);
            this.#logger.info(
                `z2m_ha_timing v${VERSION} listening on ${this.#requestTopic}; adapter ${this.#caps.adapter ?? "unknown"}, ` +
                    `round trips ${this.#caps.round_trips}, attempts ${this.#caps.attempts}, radio clock ${this.#caps.radio_clock}, routes ${this.#caps.routes}`,
            );
        } catch (error) {
            this.#fault(error);
            this.#logger.warning(`z2m_ha_timing: started with reduced features: ${error?.message ?? error}`);
        }
    }

    async stop() {
        this.#stopped = true;
        this.#started = false;
        try {
            this.#clearTimers();
            this.#eventBus.removeListeners(this);
            this.#uninstallHooks();
            this.#stopLoopMonitor();
        } catch (error) {
            this.#fault(error);
        }
        this.#claim = null;
        this.#pending.clear();
        this.#routes.clear();
        this.#last.clear();
    }

    /** Called by a newer copy of this extension on the same adapter: drop hooks and timers only. */
    #retire() {
        this.#stopped = true;
        this.#clearTimers();
        this.#uninstallHooks();
        this.#stopLoopMonitor();
    }

    #clearTimers() {
        if (this.#windowTimer !== null) this.#clearTimeout(this.#windowTimer);
        if (this.#probeTimer !== null) this.#clearTimeout(this.#probeTimer);
        this.#windowTimer = null;
        this.#probeTimer = null;
    }

    #fault(error) {
        this.#faults++;
        this.#faultsThisWindow++;
        if (this.#faults <= FAULT_LOG_LIMIT) {
            try {
                this.#logger.warning(`z2m_ha_timing: statistics fault (ignored): ${error?.stack ?? error}`);
            } catch {
                // logging must never fail either
            }
        }
    }

    // ------------------------------------------------------------------ hooks

    #findAdapter() {
        for (const device of this.#zigbee.devicesIterator()) {
            const adapter = device?.zh?.endpoints?.[0]?.constructor?.adapter;
            if (adapter && typeof adapter === "object") return adapter;
        }
        return null;
    }

    #probeCapability() {
        for (const device of this.#zigbee.devicesIterator()) {
            if (device?.zh?.type === "Coordinator") continue;
            this.#caps.probe = typeof device?.zh?.ping === "function";
            break;
        }
    }

    #installHooks() {
        let adapter = null;
        try {
            adapter = this.#findAdapter();
        } catch (error) {
            this.#fault(error);
        }
        if (adapter === null) {
            this.#logger.warning("z2m_ha_timing: no adapter found yet; round-trip and radio statistics are off");
            return;
        }
        this.#adapter = adapter;
        this.#caps.adapter = adapter.constructor?.name ?? "unknown";

        const prior = adapter[MARK];
        if (prior && typeof prior.retire === "function") {
            try {
                prior.retire();
            } catch (error) {
                this.#fault(error);
            }
        }
        this.#token = { retire: () => this.#retire() };
        try {
            Object.defineProperty(adapter, MARK, { value: this.#token, writable: true, configurable: true, enumerable: false });
        } catch (error) {
            this.#fault(error);
        }

        const self = this;
        this.#caps.round_trips = this.#hook(adapter, "sendZclFrameToEndpoint", (original, entry) => {
            return function sendZclFrameToEndpoint(...args) {
                if (!entry.active) return original.apply(this, args);
                let rec = null;
                try {
                    rec = self.#beginRoundTrip(args);
                } catch (error) {
                    self.#fault(error);
                }
                let result;
                try {
                    result = original.apply(this, args);
                } catch (error) {
                    self.#abandon(rec);
                    throw error;
                }
                if (rec !== null) {
                    try {
                        if (result !== null && typeof result === "object" && typeof result.then === "function") {
                            result.then(
                                (value) => self.#finishRoundTrip(rec, value, undefined, false),
                                (error) => self.#finishRoundTrip(rec, undefined, error, true),
                            );
                        } else {
                            self.#finishRoundTrip(rec, result, undefined, false);
                        }
                    } catch (error) {
                        self.#fault(error);
                    }
                }
                return result;
            };
        });

        // Attempt counting needs the ZStack adapter's internal recursion; the method
        // name only exists there, so anything else keeps the outer timing only.
        if (this.#caps.adapter === "ZStackAdapter") {
            this.#caps.attempts = this.#hook(adapter, "sendZclFrameToEndpointInternal", (original, entry) => {
                return function sendZclFrameToEndpointInternal(...args) {
                    if (entry.active) {
                        try {
                            self.#attempt(args[4]);
                        } catch (error) {
                            self.#fault(error);
                        }
                    }
                    return original.apply(this, args);
                };
            });
        }

        const discovery = this.#hook(adapter, "discoverRoute", (original, entry) => {
            return function discoverRoute(...args) {
                if (entry.active) {
                    try {
                        self.#discovery(args[0]);
                    } catch (error) {
                        self.#fault(error);
                    }
                }
                return original.apply(this, args);
            };
        });

        const znp = adapter.znp;
        if (znp && typeof znp.on === "function" && (typeof znp.removeListener === "function" || typeof znp.off === "function")) {
            try {
                znp.on("received", this.#onZnp);
                this.#znp = znp;
                this.#caps.radio_clock = true;
                this.#caps.routes = true;
            } catch (error) {
                this.#fault(error);
            }
        } else {
            this.#caps.routes = discovery;
        }
    }

    /** Install one wrapper as an own property; returns whether it was installed. */
    #hook(adapter, name, build) {
        try {
            const original = adapter[name];
            if (typeof original !== "function") return false;
            const entry = { name, wrapper: null, desc: Object.getOwnPropertyDescriptor(adapter, name), active: true };
            entry.wrapper = build(original, entry);
            Object.defineProperty(adapter, name, {
                value: entry.wrapper,
                writable: true,
                configurable: true,
                enumerable: entry.desc ? entry.desc.enumerable === true : false,
            });
            this.#hooks.push(entry);
            return true;
        } catch (error) {
            this.#fault(error);
            return false;
        }
    }

    #uninstallHooks() {
        const adapter = this.#adapter;
        for (let i = this.#hooks.length - 1; i >= 0; i--) {
            const entry = this.#hooks[i];
            entry.active = false;
            try {
                if (adapter && adapter[entry.name] === entry.wrapper) {
                    if (entry.desc) Object.defineProperty(adapter, entry.name, entry.desc);
                    else delete adapter[entry.name];
                }
            } catch (error) {
                this.#fault(error);
            }
        }
        this.#hooks = [];
        try {
            if (this.#znp) {
                if (typeof this.#znp.removeListener === "function") this.#znp.removeListener("received", this.#onZnp);
                else this.#znp.off("received", this.#onZnp);
            }
        } catch (error) {
            this.#fault(error);
        }
        this.#znp = null;
        try {
            if (adapter && this.#token !== null && adapter[MARK] === this.#token) delete adapter[MARK];
        } catch (error) {
            this.#fault(error);
        }
        this.#token = null;
        this.#caps.round_trips = false;
        this.#caps.attempts = false;
        this.#caps.radio_clock = false;
        this.#caps.routes = false;
    }

    // ------------------------------------------------------------------ round trips

    #dev(ieee) {
        const devices = this.#win.devices;
        let d = devices.get(ieee);
        if (d === undefined) {
            if (devices.size >= MAX_DEVICES) return null;
            d = { rt: null, rx: null, routeN: null };
            devices.set(ieee, d);
        }
        return d;
    }

    #lastFor(ieee) {
        let l = this.#last.get(ieee);
        if (l === undefined) {
            l = { okAt: -Infinity, probeAt: -Infinity };
            this.#last.set(ieee, l);
        }
        return l;
    }

    #beginRoundTrip(args) {
        const ieee = args[0];
        const frame = args[3];
        if (typeof ieee !== "string" || frame === null || typeof frame !== "object") return null;
        const rec = { ieee, frame, start: this.#now(), calls: 0, firstAt: null, probe: false, result: null, prev: this.#frames.get(frame) };
        this.#frames.set(frame, rec);
        const claim = this.#claim;
        if (claim !== null && claim.rec === null && claim.ieee === ieee && isBasicRead(frame)) {
            rec.probe = true;
            claim.rec = rec;
        }
        return rec;
    }

    #attempt(frame) {
        if (frame === null || typeof frame !== "object") return;
        const rec = this.#frames.get(frame);
        if (rec === undefined) return;
        rec.calls++;
        if (rec.firstAt === null) rec.firstAt = this.#now();
    }

    #release(rec) {
        if (this.#frames.get(rec.frame) === rec) {
            if (rec.prev) this.#frames.set(rec.frame, rec.prev);
            else this.#frames.delete(rec.frame);
        }
    }

    #abandon(rec) {
        try {
            if (rec) this.#release(rec);
        } catch (error) {
            this.#fault(error);
        }
    }

    #finishRoundTrip(rec, value, error, failed) {
        try {
            this.#release(rec);
            const ms = this.#now() - rec.start;
            const queue = rec.firstAt === null ? null : rec.firstAt - rec.start;
            const retried = rec.calls > 1;
            let outcome;
            if (failed) {
                const bucket = classifyError(error);
                outcome = { kind: bucket === null ? "ignored" : "fail", bucket, message: `${error?.message ?? error}`.slice(0, 200), ms, queue, retried };
            } else if (value === undefined || value === null) {
                outcome = { kind: "unconfirmed", ms, queue, retried };
            } else {
                outcome = { kind: "ok", ms, queue, retried };
            }
            rec.result = outcome;
            this.#record(rec.ieee, outcome, rec.probe);
        } catch (e) {
            this.#fault(e);
        }
    }

    #record(ieee, outcome, probe) {
        if (this.#stopped || outcome.kind === "ignored") return;
        const dev = this.#dev(ieee);
        if (dev === null) return;
        const rt = (dev.rt ??= newRt());
        const at = this.#wall();
        if (probe) rt.probes++;
        if (outcome.kind === "unconfirmed") {
            rt.unconfirmed++;
            return;
        }
        if (outcome.retried) rt.retried++;
        if (outcome.queue !== null && (rt.queueMax === null || outcome.queue > rt.queueMax)) rt.queueMax = outcome.queue;
        if (outcome.kind === "fail") {
            rt.fail++;
            rt.errors[outcome.bucket] = (rt.errors[outcome.bucket] ?? 0) + 1;
            return;
        }
        rt.n++;
        rt.h[bucketIndex(outcome.ms)]++;
        if (rt.max === null || outcome.ms > rt.max) rt.max = outcome.ms;
        rt.last = outcome.ms;
        rt.lastAt = at;
        this.#lastFor(ieee).okAt = this.#now();
    }

    #discovery(nwk) {
        if (this.#stopped || typeof nwk !== "number") return;
        const ieee = this.#ieeeOf(nwk);
        if (ieee === null) return;
        const dev = this.#dev(ieee);
        if (dev === null) return;
        (dev.routeN ??= { changes: 0, discoveries: 0 }).discoveries++;
    }

    // ------------------------------------------------------------------ radio side

    #lookup(nwk) {
        if (typeof nwk !== "number") return undefined;
        const device = this.#zigbee.deviceByNetworkAddress(nwk);
        return device ?? undefined;
    }

    #ieeeOf(nwk) {
        const device = this.#lookup(nwk);
        return device && typeof device.ieeeAddr === "string" && device.zh?.type !== "Coordinator" ? device.ieeeAddr : null;
    }

    #onZnp = (obj) => {
        try {
            if (this.#stopped) return;
            const name = obj?.command?.name;
            if (name === "incomingMsg") this.#onIncoming(obj.payload);
            else if (name === "srcRtgInd") this.#onRoute(obj.payload);
        } catch (error) {
            this.#fault(error);
        }
    };

    #onIncoming(p) {
        if (!isObject(p)) return;
        const h = this.#now();
        let transport = null;
        if (typeof p.timestamp === "number") {
            this.#clockMissing = false;
            transport = this.#clock.observe(p.timestamp, h);
        } else {
            this.#clockMissing = true;
        }
        if (transport !== null) this.#win.transport.add(transport);
        const device = this.#lookup(p.srcaddr);
        if (!device || device.zh?.type === "Coordinator" || typeof device.ieeeAddr !== "string") return;
        const ieee = device.ieeeAddr;
        const dev = this.#dev(ieee);
        if (dev === null) return;
        const rx = (dev.rx ??= newRx());
        rx.n++;
        if (typeof p.linkquality === "number") rx.lqi = p.linkquality;
        if (transport !== null) rx.transport.add(transport);
        const first = this.#pending.get(ieee);
        if ((first === undefined || h - first > PROC_STALE_MS) && isReportFrame(p)) this.#pending.set(ieee, h);
    }

    #onRoute(p) {
        if (!isObject(p) || !Array.isArray(p.relaylist)) return;
        const device = this.#lookup(p.dstaddr);
        if (!device || device.zh?.type === "Coordinator" || typeof device.ieeeAddr !== "string") return;
        const ieee = device.ieeeAddr;
        const list = p.relaylist.slice(0, MAX_RELAYS);
        const key = list.join(",");
        const relays = list.map((nwk) => this.#ieeeOf(nwk));
        const prev = this.#routes.get(ieee);
        const at = this.#wall();
        if (prev === undefined) {
            this.#routes.set(ieee, { key, relays, hops: relays.length + 1, at, dirty: true, sentIndex: -Infinity });
            return;
        }
        if (prev.key !== key) {
            const dev = this.#dev(ieee);
            if (dev !== null) (dev.routeN ??= { changes: 0, discoveries: 0 }).changes++;
            prev.dirty = true;
        }
        prev.key = key;
        prev.relays = relays;
        prev.hops = relays.length + 1;
        prev.at = at;
    }

    #onPublished = (data) => {
        if (this.#pending.size === 0 || this.#stopped) return;
        try {
            const topic = data?.topic;
            if (typeof topic !== "string" || !topic.startsWith(this.#prefix)) return;
            const name = topic.slice(this.#prefix.length);
            if (name.startsWith("bridge/") || name.endsWith("/availability") || name.endsWith("/set") || name.endsWith("/get")) return;
            const entity = this.#zigbee.resolveEntity(name);
            if (!entity || entity.isGroup?.() || typeof entity.ieeeAddr !== "string") return;
            const first = this.#pending.get(entity.ieeeAddr);
            if (first === undefined) return;
            this.#pending.delete(entity.ieeeAddr);
            const proc = this.#now() - first;
            if (proc > PROC_STALE_MS) return;
            const dev = this.#dev(entity.ieeeAddr);
            if (dev !== null) (dev.rx ??= newRx()).proc.add(proc);
        } catch (error) {
            this.#fault(error);
        }
    };

    #onRemoved = (data) => {
        try {
            const id = data?.id ?? data?.ieeeAddr;
            if (typeof id !== "string") return;
            this.#routes.delete(id);
            this.#pending.delete(id);
            this.#last.delete(id);
            this.#win?.devices.delete(id);
        } catch (error) {
            this.#fault(error);
        }
    };

    // ------------------------------------------------------------------ windows

    #newWindow(t0) {
        return { t0, devices: new Map(), transport: new Hist() };
    }

    #startLoopMonitor() {
        try {
            this.#loop = this.#makeLoopMonitor();
            this.#loop.enable();
        } catch (error) {
            this.#loop = null;
            this.#fault(error);
        }
    }

    #stopLoopMonitor() {
        try {
            this.#loop?.disable();
        } catch (error) {
            this.#fault(error);
        }
        this.#loop = null;
    }

    #loopLag() {
        const loop = this.#loop;
        if (loop === null) return null;
        try {
            const ms = (ns) => Math.max(0, round1(ns / 1e6 - LOOP_RESOLUTION_MS));
            const out = { p50: ms(loop.percentile(50)), p99: ms(loop.percentile(99)), max: ms(loop.max) };
            loop.reset();
            return Number.isFinite(out.p50) && Number.isFinite(out.p99) && Number.isFinite(out.max) ? out : null;
        } catch (error) {
            this.#fault(error);
            return null;
        }
    }

    #armWindow() {
        if (this.#stopped) return;
        this.#windowTimer = this.#setTimeout(() => {
            this.#windowTimer = null;
            this.#closeWindow();
            this.#armWindow();
        }, this.#windowMs);
        this.#windowTimer?.unref?.();
    }

    #clockState() {
        if (!this.#caps.radio_clock || this.#clockMissing) return "unavailable";
        return this.#clock.state;
    }

    #closeWindow() {
        try {
            const t1 = this.#wall();
            const win = this.#win;
            this.#win = this.#newWindow(t1);
            this.#windowIndex++;
            const live = this.#liveDevices();
            const payload = this.#buildWindow(win, t1, live);
            this.#housekeeping(live, t1);
            void this.#publishWindow(payload);
        } catch (error) {
            this.#fault(error);
        }
    }

    #liveDevices() {
        const live = new Set();
        try {
            for (const device of this.#zigbee.devicesIterator()) {
                if (typeof device?.ieeeAddr === "string") live.add(device.ieeeAddr);
            }
        } catch (error) {
            this.#fault(error);
        }
        return live;
    }

    #buildWindow(win, t1, live) {
        const devices = {};
        const known = (ieee) => live.size === 0 || live.has(ieee);
        const index = this.#windowIndex;
        for (const [ieee, d] of win.devices) {
            if (!known(ieee)) continue;
            const out = {};
            const active = d.rt !== null || d.rx !== null || d.routeN !== null;
            if (d.rt !== null) out.rt = rtJson(d.rt);
            if (d.rx !== null) {
                const rx = d.rx;
                out.rx = { n: rx.n, lqi: rx.lqi, transport: rx.transport.json(), proc: rx.proc.json() };
            }
            const route = this.#routes.get(ieee);
            if (d.routeN !== null || (route !== undefined && (route.dirty || (active && index - route.sentIndex >= ROUTE_RESEND_WINDOWS)))) {
                out.route = {
                    relays: route ? [...route.relays] : null,
                    hops: route ? route.hops : null,
                    changes: d.routeN?.changes ?? 0,
                    discoveries: d.routeN?.discoveries ?? 0,
                    at: route ? route.at : null,
                };
                if (route) {
                    route.dirty = false;
                    route.sentIndex = index;
                }
            }
            devices[ieee] = out;
        }
        // A route learned for a device that had no other traffic still has to be sent.
        for (const [ieee, route] of this.#routes) {
            if (devices[ieee] !== undefined || !route.dirty || !known(ieee)) continue;
            devices[ieee] = { route: { relays: [...route.relays], hops: route.hops, changes: 0, discoveries: 0, at: route.at } };
            route.dirty = false;
            route.sentIndex = index;
        }
        const drift = this.#clock.driftPpm;
        const bridge = {
            loop_lag_ms: this.#loopLag(),
            transport: { n: win.transport.n, h: sparse(win.transport.counts), max: win.transport.n ? round1(win.transport.max) : null },
            clock: { state: this.#clockState(), drift_ppm: drift === null ? null : round1(drift) },
        };
        if (this.#faultsThisWindow > 0) {
            bridge.faults = this.#faultsThisWindow;
            this.#faultsThisWindow = 0;
        }
        return {
            v: 1,
            boot: this.#boot,
            t0: win.t0,
            t1,
            sent_at: 0,
            config: { ...this.#config },
            caps: { ...this.#caps },
            bounds: BOUNDS,
            bridge,
            devices,
        };
    }

    #housekeeping(live, t1) {
        const now = this.#now();
        for (const [ieee, first] of this.#pending) {
            if (now - first > PROC_STALE_MS || (live.size > 0 && !live.has(ieee))) this.#pending.delete(ieee);
        }
        if (live.size === 0) return;
        for (const map of [this.#routes, this.#last]) {
            for (const ieee of map.keys()) {
                if (!live.has(ieee)) map.delete(ieee);
            }
        }
    }

    async #publishWindow(payload) {
        try {
            payload.sent_at = this.#wall();
            await this.#mqtt.publish(WINDOW_TOPIC, JSON.stringify(payload), { skipLog: true, clientOptions: { retain: false, qos: 0 } });
        } catch (error) {
            this.#logger.warning(`z2m_ha_timing: could not publish a window: ${error?.message ?? error}`);
        }
    }

    // ------------------------------------------------------------------ requests

    #onMQTTMessage = async (data) => {
        if (data?.topic !== this.#requestTopic) return;
        let request;
        try {
            request = JSON.parse(data.message);
        } catch {
            this.#logger.warning(`z2m_ha_timing: ignoring a request that is not JSON: ${`${data.message}`.slice(0, 80)}`);
            return;
        }
        if (!isObject(request)) {
            this.#logger.warning("z2m_ha_timing: ignoring a request that is not a JSON object");
            return;
        }
        let reply;
        try {
            reply = await this.#handleRequest(request);
        } catch (error) {
            reply = { error: `${error?.message ?? error}` };
        }
        try {
            await this.#mqtt.publish(RESPONSE_TOPIC, JSON.stringify({ transaction: request.transaction, ...reply }));
        } catch (error) {
            this.#logger.warning(`z2m_ha_timing: could not answer a request: ${error?.message ?? error}`);
        }
    };

    async #handleRequest(request) {
        switch (request.action) {
            case "probe":
                return await this.#requestProbe(request);
            case "config":
                return this.#requestConfig(request);
            case "flush":
                if (this.#stopped) return { error: "the timing extension is stopping" };
                this.#closeWindow();
                return { flushed: true };
            default:
                return { error: `unknown action '${request.action}'` };
        }
    }

    #requestConfig(request) {
        const next = { ...this.#config };
        if (request.background !== undefined) {
            if (typeof request.background !== "boolean") return { error: "background must be true or false" };
            next.background = request.background;
        }
        if (request.interval !== undefined) {
            if (typeof request.interval !== "number" || !Number.isFinite(request.interval)) return { error: "interval must be a number of seconds" };
            next.interval = Math.min(MAX_INTERVAL_S, Math.max(MIN_INTERVAL_S, Math.round(request.interval)));
        }
        this.#config = next;
        if (next.background) this.#armProbe(this.#probeSpacing());
        else this.#disarmProbe();
        return { config: { ...next } };
    }

    // ------------------------------------------------------------------ probing

    /** Why this device cannot be probed, or `null` when it can. */
    #refusal(device) {
        const zh = device.zh;
        if (zh?.type === "Coordinator") return `${device.name} is the coordinator and cannot be probed`;
        if (zh?.type !== "Router" || zh?.powerSource === "Battery") return `${device.name} is battery powered and sleeps; it cannot be probed`;
        if (device.options?.disabled) return `${device.name} is disabled`;
        if (!device.interviewed) return `${device.name} has not been interviewed`;
        if (typeof zh.ping !== "function") return `${device.name} cannot be probed on this adapter`;
        return null;
    }

    #eligible(device) {
        return device?.zh?.type === "Router" && this.#refusal(device) === null;
    }

    async #requestProbe(request) {
        const ieee = request.ieeeAddr;
        if (typeof ieee !== "string" || !/^0x[0-9a-f]{16}$/i.test(ieee)) return { error: `'${ieee}' is not an ieee address` };
        const device = this.#zigbee.resolveEntity({ ieeeAddr: ieee });
        if (!device || device.isGroup?.()) return { ieeeAddr: ieee, error: `${ieee} is not a known device` };
        const base = { ieeeAddr: ieee, name: device.name, type: device.zh?.type };
        const refusal = this.#refusal(device);
        if (refusal !== null) return { ...base, error: refusal };
        let count = request.count === undefined ? 3 : request.count;
        if (!Number.isInteger(count) || count < 1 || count > PROBE_MAX) return { ...base, error: `count must be a whole number from 1 to ${PROBE_MAX}` };
        if (this.#onDemand >= PROBE_QUEUE_MAX) return { ...base, error: "too many probes are already waiting; try again in a moment" };
        this.#onDemand++;
        try {
            const results = await this.#exclusive(() => this.#probe(device, count));
            return { ...base, results };
        } finally {
            this.#onDemand--;
        }
    }

    /** Run `fn` after every earlier probe has finished (one probe outstanding at a time). */
    async #exclusive(fn) {
        const before = this.#probeTail;
        let release;
        this.#probeTail = new Promise((resolve) => {
            release = resolve;
        });
        await before;
        try {
            return await fn();
        } finally {
            release();
        }
    }

    #sleep(ms) {
        return new Promise((resolve) => {
            const timer = this.#setTimeout(resolve, ms);
            timer?.unref?.();
        });
    }

    async #probe(device, count) {
        const results = [];
        for (let i = 0; i < count; i++) {
            if (i > 0) await this.#sleep(this.#probeGapMs);
            results.push(await this.#pingOnce(device));
        }
        return results;
    }

    async #pingOnce(device) {
        const ieee = device.ieeeAddr;
        const claim = { ieee, rec: null };
        this.#claim = claim;
        const started = this.#now();
        let failure = null;
        try {
            await device.zh.ping();
        } catch (error) {
            failure = error;
        }
        const elapsed = this.#now() - started;
        if (this.#claim === claim) this.#claim = null;
        this.#lastFor(ieee).probeAt = this.#now();

        let outcome = claim.rec?.result ?? null;
        if (outcome === null) {
            // The send hook did not see this ping (hooking is off or stopped): time it here.
            if (failure === null) {
                outcome = { kind: "ok", ms: elapsed, queue: null, retried: false };
            } else {
                const bucket = classifyError(failure);
                outcome = { kind: bucket === null ? "ignored" : "fail", bucket, message: `${failure?.message ?? failure}`.slice(0, 200), ms: elapsed, queue: null, retried: false };
            }
            this.#record(ieee, outcome, true);
        }
        if (outcome.kind === "ok") {
            return { ok: true, ms: round1(outcome.ms), queue_ms: outcome.queue === null ? null : round1(outcome.queue), retried: outcome.retried };
        }
        return { ok: false, error: outcome.bucket ?? "other", message: outcome.message ?? "the device sent no reply" };
    }

    #probeSpacing() {
        let eligible = 0;
        try {
            for (const device of this.#zigbee.devicesIterator()) {
                if (this.#eligible(device)) eligible++;
            }
        } catch (error) {
            this.#fault(error);
        }
        if (eligible === 0) return 60_000;
        return Math.max(2_000, (this.#config.interval * 1000) / eligible);
    }

    /** The router that has gone longest without a successful round trip or probe, if it is due. */
    #nextProbeTarget() {
        const now = this.#now();
        const due = this.#config.interval * 1000;
        let best = null;
        let bestAge = -Infinity;
        for (const device of this.#zigbee.devicesIterator()) {
            if (!this.#eligible(device)) continue;
            const l = this.#last.get(device.ieeeAddr);
            const age = l === undefined ? Infinity : now - Math.max(l.okAt, l.probeAt);
            if (age >= due && age > bestAge) {
                best = device;
                bestAge = age;
            }
        }
        return best;
    }

    #disarmProbe() {
        if (this.#probeTimer !== null) this.#clearTimeout(this.#probeTimer);
        this.#probeTimer = null;
    }

    /** One self-rescheduling timer (never an interval), so a slow probe can never queue behind itself. */
    #armProbe(delayMs) {
        this.#disarmProbe();
        if (this.#stopped || !this.#config.background || !this.#caps.probe) return;
        this.#probeTimer = this.#setTimeout(() => {
            this.#probeTimer = null;
            void this.#probeTick();
        }, delayMs);
        this.#probeTimer?.unref?.();
    }

    async #probeTick() {
        try {
            if (this.#stopped || !this.#config.background) return;
            if (!this.#probeBusy && this.#onDemand === 0) {
                const target = this.#nextProbeTarget();
                if (target !== null) {
                    this.#probeBusy = true;
                    try {
                        await this.#exclusive(() => this.#probe(target, 1));
                    } finally {
                        this.#probeBusy = false;
                    }
                }
            }
        } catch (error) {
            this.#fault(error);
        }
        if (!this.#stopped) this.#armProbe(this.#probeSpacing());
    }
}
