/**
 * Tests for the Zigbee2MQTT timing extension (custom_components/z2m/z2m_ha_timing.js).
 *
 * The extension sits in the send path of a live Zigbee network, so the first group
 * of tests is about what it must NEVER do: change the result, timing or error of a
 * send, double-wrap, leave a hook behind, or throw out of start(). The rest checks
 * what it measures, against fakes of the Zigbee2MQTT objects it touches and a
 * hand-driven clock (no real sleeping anywhere).
 *
 * Run: node tests/timing.test.mjs
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import Timing, { BOUNDS, RadioClock, UnpiReader, ZS_NEVER, ZS_WANT_ALLOWED, bucketIndex, classifyError, cobsEncode, cobsMuxFrame, crc16x25, isZsSrsp, parseCapsReply, parseDupStats, parseExtConfirm, parseTopologyPage, zsCapsFrame } from "../custom_components/z2m/z2m_ha_timing.js";

const unhandled = [];
process.on("unhandledRejection", (reason) => unhandled.push(reason));

let failures = 0;
async function test(name, fn) {
    try {
        await fn();
        console.log(`ok    ${name}`);
    } catch (error) {
        failures++;
        console.log(`FAIL  ${name}\n${error?.stack ?? error}`);
    }
}

const flush = async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
};

/* ------------------------------------------------------------------ fakes */

class FakeClock {
    now = 1000;
    epoch = 1_797_390_000_000;
    timers = [];
    seq = 0;
    wall = () => this.epoch + this.now;
    monotonic = () => this.now;
    setTimeout = (fn, ms) => {
        const timer = { id: ++this.seq, at: this.now + ms, fn, unref: () => timer };
        this.timers.push(timer);
        return timer;
    };
    clearTimeout = (timer) => {
        const i = this.timers.indexOf(timer);
        if (i >= 0) this.timers.splice(i, 1);
    };
    sleep(ms) {
        return new Promise((resolve) => this.setTimeout(resolve, ms));
    }
    async advance(ms) {
        const end = this.now + ms;
        for (;;) {
            let next = null;
            for (const t of this.timers) {
                if (t.at <= end && (next === null || t.at < next.at || (t.at === next.at && t.id < next.id))) next = t;
            }
            if (next === null) break;
            this.timers.splice(this.timers.indexOf(next), 1);
            this.now = Math.max(this.now, next.at);
            next.fn();
            await flush();
        }
        this.now = end;
        await flush();
    }
    /** Advance in small steps until `promise` settles. */
    async until(promise, stepMs = 50, maxMs = 120_000) {
        let done = false;
        let value;
        let error;
        promise.then(
            (v) => ((done = true), (value = v)),
            (e) => ((done = true), (error = e)),
        );
        for (let spent = 0; !done && spent <= maxMs; spent += stepMs) await this.advance(stepMs);
        assert.ok(done, "the promise never settled");
        if (error) throw error;
        return value;
    }
}

class FakeBus {
    listeners = new Map();
    on(event, key, cb) {
        const name = key.constructor.name;
        if (!this.listeners.has(name)) this.listeners.set(name, []);
        this.listeners.get(name).push({ event, cb });
    }
    onMQTTMessage(key, cb) {
        this.on("message", key, cb);
    }
    onMQTTMessagePublished(key, cb) {
        this.on("published", key, cb);
    }
    onEntityRemoved(key, cb) {
        this.on("removed", key, cb);
    }
    onDeviceLeave(key, cb) {
        this.on("leave", key, cb);
    }
    removeListeners(key) {
        this.listeners.delete(key.constructor.name);
    }
    async emit(event, data) {
        const all = [...this.listeners.values()].flat().filter((l) => l.event === event);
        await Promise.all(all.map((l) => l.cb(data)));
    }
    count() {
        return [...this.listeners.values()].flat().length;
    }
}

/**
 * A ZStack-shaped adapter: `sendZclFrameToEndpoint` queues, then calls
 * `sendZclFrameToEndpointInternal` through `this`, which may recurse for a retry,
 * exactly like the real one. What each internal call does is scripted.
 */
function makeAdapterClass(clock, name = "ZStackAdapter") {
    const cls = class {
        znp = new EventEmitter();
        script = [];
        calls = [];
        queueMs = 0;
        discovered = [];
        sendZclFrameToEndpoint(ieee, nwk, ep, frame, timeout, disableResponse, disableRecovery, srcEp, profileId) {
            const run = async () => {
                if (this.queueMs > 0) await clock.sleep(this.queueMs);
                return this.sendZclFrameToEndpointInternal(ieee, nwk, ep, 1, frame, timeout, disableResponse, disableRecovery, 0, 0, false, false, false, undefined);
            };
            const promise = run();
            this.lastPromise = promise;
            return promise;
        }
        async sendZclFrameToEndpointInternal(ieee, nwk, ep, srcEp, frame, timeout, disableResponse, disableRecovery, responseAttempt, dataRequestAttempt) {
            this.calls.push({ ieee, responseAttempt });
            const step = this.script.shift() ?? { delay: 1, value: { data: 1 } };
            await clock.sleep(step.delay ?? 0);
            if (step.error) throw step.error;
            if (step.retry) {
                return this.sendZclFrameToEndpointInternal(ieee, nwk, ep, srcEp, frame, timeout, disableResponse, disableRecovery, responseAttempt + 1, dataRequestAttempt, false, false, false, undefined);
            }
            return step.value;
        }
        async discoverRoute(nwk, waitSettled) {
            this.discovered.push(nwk);
        }
    };
    Object.defineProperty(cls, "name", { value: name });
    return cls;
}

function makeDevice(adapter, { ieee, nwk, name, type = "Router", powerSource = "Mains (single phase)", interviewed = true, disabled = false }) {
    class FakeEndpoint {
        static adapter = adapter;
    }
    const device = {
        ieeeAddr: ieee,
        name,
        interviewed,
        options: { disabled },
        isGroup: () => false,
        zh: { type, powerSource, networkAddress: nwk, endpoints: [new FakeEndpoint()], ping: async () => {} },
    };
    return device;
}

const READ = { cluster: { ID: 0 }, command: { ID: 0, name: "read" } };
const TOGGLE = { cluster: { ID: 6 }, command: { ID: 2, name: "toggle" } };

const IEEE = {
    coordinator: "0x00124b0000000001",
    plug: "0x00158d00000000a1",
    sensor: "0x00158d00000000b2",
    relay: "0x00158d00000000c3",
    bulb: "0x00158d00000000d4",
};

/** One UNPI frame: 0xFE, length, cmd0, cmd1, data, checksum (XOR of everything after the 0xFE). */
function unpi(cmd0, cmd1, data) {
    const frame = Buffer.alloc(data.length + 5);
    frame[0] = 0xfe;
    frame[1] = data.length;
    frame[2] = cmd0;
    frame[3] = cmd1;
    Buffer.from(data).copy(frame, 4);
    let fcs = 0;
    for (let i = 1; i < frame.length - 1; i++) fcs ^= frame[i];
    frame[frame.length - 1] = fcs;
    return frame;
}

/**
 * AF_INCOMING_MSG as this firmware sends it: the usual fields, then `trailer` extra
 * bytes after the payload (3 = macsrc uint16 LE + radius; any other count is
 * written as zeros, which is what a firmware with another layout would look like).
 */
function incomingFrame({ nwk, ts = 1, lqi = 100, data = [0x18, 1, 0x0a, 0, 0], cluster = 6, macsrc = nwk, radius = 30, broadcast = 0, trailer = 3, srcEp = 1, groupid = 0 }) {
    const d = Buffer.alloc(17 + data.length + trailer);
    d.writeUInt16LE(groupid, 0);
    d.writeUInt16LE(cluster, 2);
    d.writeUInt16LE(nwk, 4);
    d[6] = srcEp;
    d[7] = 1;
    d[8] = broadcast;
    d[9] = lqi;
    d.writeUInt32LE(ts >>> 0, 11);
    d[16] = data.length;
    Buffer.from(data).copy(d, 17);
    if (trailer === 3) {
        d.writeUInt16LE(macsrc, 17 + data.length);
        d[19 + data.length] = radius;
    }
    return unpi(0x44, 0x81, d);
}

function srcRtgFrame(nwk, relays) {
    const d = Buffer.alloc(3 + 2 * relays.length);
    d.writeUInt16LE(nwk, 0);
    d[2] = relays.length;
    relays.forEach((relay, i) => d.writeUInt16LE(relay, 3 + 2 * i));
    return unpi(0x45, 0xc4, d);
}

/** A whole fake Zigbee2MQTT around one extension instance. */
function world({ adapterName = "ZStackAdapter", withAdapter = true, extra = {}, devices, raw = false } = {}) {
    const clock = new FakeClock();
    const Adapter = makeAdapterClass(clock, adapterName);
    const adapter = new Adapter();
    // `raw`: the adapter's znp has the byte-stream transport the extension reads; otherwise
    // only the parsed `received` events exist (what an older Zigbee2MQTT offers).
    if (raw) adapter.znp.transport = new EventEmitter();
    const list = devices ?? [
        makeDevice(adapter, { ieee: IEEE.coordinator, nwk: 0, name: "Coordinator", type: "Coordinator" }),
        makeDevice(adapter, { ieee: IEEE.plug, nwk: 0x1111, name: "Kitchen plug" }),
        makeDevice(adapter, { ieee: IEEE.sensor, nwk: 0x2222, name: "Hall sensor", type: "EndDevice", powerSource: "Battery" }),
        makeDevice(adapter, { ieee: IEEE.relay, nwk: 0x3333, name: "Stairs relay" }),
        makeDevice(adapter, { ieee: IEEE.bulb, nwk: 0x4444, name: "Lounge bulb" }),
    ];
    const by = (name) => list.find((d) => d.name === name);
    const zigbee = {
        devicesIterator: function* () {
            if (withAdapter) yield* list;
        },
        deviceByNetworkAddress: (nwk) => list.find((d) => d.zh.networkAddress === nwk),
        resolveEntity: (key) => (typeof key === "string" ? list.find((d) => d.name === key) : list.find((d) => d.ieeeAddr === key?.ieeeAddr)),
    };
    const bus = new FakeBus();
    const published = [];
    const mqtt = {
        publish: async (topic, payload, options) => {
            published.push({ topic, payload, options, at: clock.now });
        },
    };
    const logs = [];
    const logger = {};
    for (const level of ["info", "warning", "debug", "error"]) logger[level] = (message) => logs.push(`${level}: ${message}`);
    const settings = { get: () => ({ mqtt: { base_topic: "zigbee2mqtt" } }) };
    const loop = {
        enable() {},
        disable() {},
        reset() {},
        percentile: (p) => (p === 50 ? 10.4e6 : 13.1e6),
        max: 22e6,
    };
    const create = (options = {}) =>
        new Timing(zigbee, mqtt, {}, () => {}, bus, () => {}, () => {}, () => {}, settings, logger, {
            now: clock.monotonic,
            wall: clock.wall,
            setTimeout: clock.setTimeout,
            clearTimeout: clock.clearTimeout,
            loopMonitor: () => loop,
            startDelayMs: 1e9, // background probing is off unless a test asks for it
            probeGapMs: 200,
            ...extra,
            ...options,
        });
    const w = {
        clock,
        adapter,
        Adapter,
        list,
        by,
        zigbee,
        bus,
        mqtt,
        published,
        logs,
        create,
        ext: create(),
        windows: () => published.filter((p) => p.topic === "bridge/z2m_timing").map((p) => JSON.parse(p.payload)),
        responses: () => published.filter((p) => p.topic === "bridge/response/z2m_timing").map((p) => JSON.parse(p.payload)),
        request: async (body) => bus.emit("message", { topic: "zigbee2mqtt/bridge/request/z2m_timing", message: typeof body === "string" ? body : JSON.stringify(body) }),
        /** Send one frame through the adapter and let the clock run until it settles. */
        send: async (device, script, { frame = TOGGLE, disableResponse = false, queueMs = 0 } = {}) => {
            adapter.script.push(...script);
            adapter.queueMs = queueMs;
            const promise = adapter.sendZclFrameToEndpoint(device.ieeeAddr, device.zh.networkAddress, 1, frame, 10000, disableResponse, false);
            try {
                return await clock.until(promise, 5, 60_000);
            } finally {
                adapter.queueMs = 0;
            }
        },
        /** One frame heard from `nwk`: on the raw stream (`raw`) or as herdsman's parsed event. */
        report: (nwk, { ts = 1, lqi = 100, data = [0x18, 1, 0x0a, 0, 0], macsrc = nwk, radius = 30, broadcast = 0, trailer = 3, cluster = 6, srcEp = 1, groupid = 0 } = {}) =>
            raw
                ? adapter.znp.transport.emit("data", incomingFrame({ nwk, ts, lqi, data, macsrc, radius, broadcast, trailer, cluster, srcEp, groupid }))
                : adapter.znp.emit("received", { command: { name: "incomingMsg" }, payload: { srcaddr: nwk, linkquality: lqi, timestamp: ts, clusterid: cluster, srcendpoint: srcEp, groupid, wasbroadcast: broadcast, data: Buffer.from(data) } }),
        route: (nwk, relays) =>
            raw
                ? adapter.znp.transport.emit("data", srcRtgFrame(nwk, relays))
                : adapter.znp.emit("received", { command: { name: "srcRtgInd" }, payload: { dstaddr: nwk, relaycount: relays.length, relaylist: relays } }),
    };
    return w;
}

const plugRound = (w, ms) => w.send(w.by("Kitchen plug"), [{ delay: ms, value: { data: 1 } }]);

/** Run a test once with herdsman's parsed events and once with the raw byte stream: same measurements. */
async function eachMode(name, fn) {
    await test(`${name} [parsed events]`, () => fn(false));
    await test(`${name} [raw stream]`, () => fn(true));
}

/** Let a window pass and return the newest one. */
const lastWindow = async (w) => {
    await w.clock.advance(60_000);
    return w.windows().at(-1);
};

/* ------------------------------------------------------------------ pure helpers */

await test("histogram bucket edges: a value on a bound belongs to that bound's bucket", () => {
    assert.equal(bucketIndex(0), 0);
    assert.equal(bucketIndex(5), 0);
    assert.equal(bucketIndex(5.01), 1);
    assert.equal(bucketIndex(10000), BOUNDS.length - 1);
    assert.equal(bucketIndex(10000.1), BOUNDS.length);
});

await test("errors are bucketed from the messages the adapter really throws", () => {
    assert.equal(classifyError(new Error("Timeout - 0x1 - 1 - 4 - 6 - 2 after 10000ms")), "timeout");
    assert.equal(classifyError(new Error("Data request failed with error: 'TIMEOUT'")), "timeout");
    assert.equal(classifyError(new Error("Data request failed with error: 'MAC_NO_ACK' (0xe9)")), "no_ack");
    assert.equal(classifyError(new Error("Data request failed with error: 'NWK_NO_ROUTE' (0xcd)")), "no_route");
    assert.equal(classifyError(new Error("Data request failed with error: 'MAC_TRANSACTION_EXPIRED' (0xf0)")), "expired");
    assert.equal(classifyError(new Error("Data request failed with error: 'MAC_CHANNEL_ACCESS_FAILURE' (0xe1)")), "busy");
    assert.equal(classifyError(new Error("Data request failed with error: 'BUFFER_FULL' (0x11)")), "busy");
    assert.equal(classifyError(new Error("something else entirely")), "other");
    assert.equal(classifyError(new Error("Cannot send messages while in Inter-PAN mode")), null);
});

/* ------------------------------------------------------------------ radio clock */

function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
const median = (xs) => {
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
};

/**
 * Frames at about `fps` per second for `seconds`. The radio counter runs `ppm` slow
 * against the host; each frame is delayed by 0.15 ms plus an exponential tail
 * (mean 2 ms) on its way to the host, which is what the clock has to see through.
 */
function simulate(clock, { from = 0, seconds, fps = 2, ppm = 29, startTs = 777_000, seed = 1, stall = null, restartAt = null, rebootTs = 5000 }) {
    const rnd = mulberry32(seed);
    const out = [];
    let prevH = -Infinity;
    const dt = 1000 / fps;
    for (let e = from; e < from + seconds * 1000; e += dt * (0.5 + rnd())) {
        let delay = 0.15 + -2 * Math.log(1 - rnd());
        if (stall && e >= stall.at && e < stall.at + stall.ms) delay = stall.at + stall.ms - e + delay;
        const radioMs = restartAt !== null && e >= restartAt ? e - restartAt : e;
        const base = restartAt !== null && e >= restartAt ? rebootTs : startTs;
        const ts = (base + Math.round((radioMs * 1000) / (1 + ppm * 1e-6))) >>> 0;
        // The host handles frames in arrival order, so its clock never steps back.
        const h = Math.max(e + 50_000 + delay, prevH + 0.01);
        prevH = h;
        out.push({ h, ts, noise: delay - 0.15, stalled: !!(stall && e >= stall.at && e < stall.at + stall.ms) });
    }
    return out;
}

await test("radio clock: learns, locks after 3 minutes, tracks 29 ppm drift, error under half a millisecond", () => {
    const frames = simulate(null, { seconds: 600 });
    const clock = new RadioClock();
    const early = [];
    const locked = [];
    for (const f of frames) {
        const t = clock.observe(f.ts, f.h);
        if (f.h < 50_000 + 170_000) early.push(t);
        else if (f.h > 50_000 + 300_000) locked.push({ t, noise: f.noise });
    }
    assert.ok(early.every((t) => t === null), "nothing is reported before the clock has locked");
    assert.equal(clock.state, "locked");
    assert.ok(Math.abs(clock.driftPpm - 29) < 1.5, `drift ${clock.driftPpm}`);
    assert.ok(locked.every(({ t }) => t !== null && t >= 0));
    const err = median(locked.map((x) => x.t)) - median(locked.map((x) => x.noise));
    assert.ok(Math.abs(err) < 0.5, `baseline error ${err} ms`);
});

await test("radio clock: the 32-bit counter wrapping mid-run does not disturb it", () => {
    const frames = simulate(null, { seconds: 600, startTs: 4294967296 - 150_000_000 }); // wraps 150 s in
    const clock = new RadioClock();
    const locked = [];
    for (const f of frames) {
        const t = clock.observe(f.ts, f.h);
        if (f.h > 50_000 + 300_000 && t !== null) locked.push({ t, noise: f.noise });
    }
    assert.equal(clock.state, "locked");
    assert.equal(clock.relearns, 0, "a wrap is not a reboot");
    assert.ok(locked.length > 500);
    assert.ok(Math.abs(median(locked.map((x) => x.t)) - median(locked.map((x) => x.noise))) < 0.5);
});

await test("radio clock: a 2.4 s stall shows up as lateness and never drags the baseline", () => {
    const stall = { at: 420_000, ms: 2400 };
    const frames = simulate(null, { seconds: 700, stall });
    const clock = new RadioClock();
    const during = [];
    const after = [];
    for (const f of frames) {
        const t = clock.observe(f.ts, f.h);
        if (f.stalled && t !== null) during.push(t);
        if (f.h > 50_000 + stall.at + stall.ms + 1000 && t !== null) after.push({ t, noise: f.noise });
    }
    assert.ok(during.length >= 3, "frames were stuck behind the stall");
    assert.ok(Math.max(...during) > 1500, `the stall is visible (${Math.max(...during)} ms)`);
    assert.ok(Math.abs(median(after.map((x) => x.t)) - median(after.map((x) => x.noise))) < 0.5, "baseline unmoved after the stall");
    assert.equal(clock.relearns, 0);
});

await test("radio clock: a coordinator reboot is noticed, relearned, and accurate again", () => {
    const restartAt = 400_000;
    const frames = simulate(null, { seconds: 1000, restartAt });
    const clock = new RadioClock();
    let afterReboot = null;
    const relocked = [];
    for (const f of frames) {
        const t = clock.observe(f.ts, f.h);
        if (f.h > 50_000 + restartAt && afterReboot === null) {
            afterReboot = clock.state;
            assert.equal(t, null, "no transport is reported on the first frame after a reboot");
        }
        if (f.h > 50_000 + restartAt + 300_000 && t !== null) relocked.push({ t, noise: f.noise });
    }
    assert.equal(afterReboot, "learning");
    assert.equal(clock.relearns, 1);
    assert.equal(clock.state, "locked");
    assert.ok(relocked.length > 300);
    assert.ok(Math.abs(median(relocked.map((x) => x.t)) - median(relocked.map((x) => x.noise))) < 0.5);
});

await test("radio clock: a quiet 20 minutes is survived, 40 minutes is a fresh start", () => {
    const gapped = (gapMinutes) => {
        const a = simulate(null, { seconds: 400 });
        const lateStart = 400_000 + gapMinutes * 60_000;
        const b = simulate(null, { from: lateStart, seconds: 400 });
        return [...a, ...b];
    };
    const run = (frames) => {
        const clock = new RadioClock();
        const tail = [];
        for (const f of frames) {
            const t = clock.observe(f.ts, f.h);
            if (f.h > 50_000 + 400_000 && t !== null) tail.push({ t, noise: f.noise });
        }
        return { clock, tail };
    };
    const short = run(gapped(20));
    assert.equal(short.clock.relearns, 0);
    assert.ok(short.tail.length > 300);
    assert.ok(Math.abs(median(short.tail.map((x) => x.t)) - median(short.tail.map((x) => x.noise))) < 0.5);
    const long = run(gapped(40));
    assert.equal(long.clock.relearns, 1);
});

await test("radio clock: ignores garbage and a single reordered frame", () => {
    const clock = new RadioClock();
    assert.equal(clock.observe(undefined, 1), null);
    assert.equal(clock.observe(-5, 1), null);
    assert.equal(clock.observe(2 ** 32, 1), null);
    for (let i = 0; i < 20; i++) clock.observe(1_000_000 + i * 500_000, 100_000 + i * 500);
    clock.observe(1_000_000 + 19 * 500_000 - 2000, 100_000 + 19 * 500 + 1); // 2 ms "in the past"
    assert.equal(clock.relearns, 0);
});

/* ------------------------------------------------------------------ safety of the hooks */

await test("a send passes through untouched: same promise object, same value", async () => {
    const w = world();
    await w.ext.start();
    const value = { data: "reply" };
    const promise = w.adapter.sendZclFrameToEndpoint(IEEE.plug, 0x1111, 1, TOGGLE, 10000, false, false);
    assert.equal(promise, w.adapter.lastPromise, "the very promise the adapter made");
    w.adapter.script.push();
    await w.clock.until(promise, 5);
    assert.deepEqual(await promise, { data: 1 });
    void value;
    await w.ext.stop();
    assert.deepEqual(unhandled, []);
});

await test("a failed send rejects with the original error object and no stray rejection", async () => {
    const w = world();
    await w.ext.start();
    const boom = new Error("Timeout - 0x00158d00000000a1 - 1 - 3 - 6 - 2 after 10000ms");
    await assert.rejects(w.send(w.by("Kitchen plug"), [{ delay: 30, error: boom }]), (e) => e === boom);
    assert.deepEqual(unhandled, []);
    await w.ext.stop();
});

await test("a fault in the statistics code never reaches the send, and is counted", async () => {
    let explode = false;
    const w = world({ extra: {} });
    const ext = w.create({
        now: () => {
            if (explode) throw new Error("stats exploded");
            return w.clock.now;
        },
    });
    await ext.start();
    explode = true;
    const result = await w.send(w.by("Kitchen plug"), [{ delay: 20, value: { data: 7 } }]);
    assert.deepEqual(result, { data: 7 });
    explode = false;
    await assert.rejects(w.send(w.by("Kitchen plug"), [{ delay: 20, error: new Error("nope") }]), /nope/);
    w.report(0x1111);
    explode = true;
    w.report(0x1111); // the znp listener must swallow it as well
    w.adapter.znp.emit("received", { command: { name: "incomingMsg" }, payload: null });
    explode = false;
    await w.clock.advance(60_000);
    assert.ok(w.logs.some((l) => l.includes("statistics fault")));
    assert.ok(w.windows()[0].bridge.faults >= 1);
    assert.deepEqual(unhandled, []);
    await ext.stop();
});

await test("a synchronous throw from the adapter propagates unchanged", async () => {
    const w = world();
    const boom = new Error("sync");
    w.Adapter.prototype.sendZclFrameToEndpoint = function () {
        throw boom;
    };
    await w.ext.start();
    assert.throws(() => w.adapter.sendZclFrameToEndpoint(IEEE.plug, 0x1111, 1, TOGGLE, 1, false, false), (e) => e === boom);
    await w.ext.stop();
});

await test("start, stop, start does not stack wrappers, and stop restores what was there", async () => {
    const w = world();
    const proto = w.Adapter.prototype;
    const before = {
        send: proto.sendZclFrameToEndpoint,
        internal: proto.sendZclFrameToEndpointInternal,
        discover: proto.discoverRoute,
    };
    assert.equal(Object.getOwnPropertyDescriptor(w.adapter, "sendZclFrameToEndpoint"), undefined);
    await w.ext.start();
    assert.notEqual(w.adapter.sendZclFrameToEndpoint, before.send);
    assert.equal(w.adapter.znp.listenerCount("received"), 1);
    await w.ext.stop();
    assert.equal(Object.getOwnPropertyDescriptor(w.adapter, "sendZclFrameToEndpoint"), undefined, "no own property left behind");
    assert.equal(w.adapter.sendZclFrameToEndpoint, before.send);
    assert.equal(w.adapter.sendZclFrameToEndpointInternal, before.internal);
    assert.equal(w.adapter.discoverRoute, before.discover);
    assert.equal(w.adapter.znp.listenerCount("received"), 0);
    assert.equal(w.bus.count(), 0);
    assert.equal(w.clock.timers.length, 0);

    await w.ext.start();
    await w.ext.start(); // a second start() on a running instance is a no-op
    await plugRound(w, 40);
    assert.equal(w.adapter.calls.length, 1, "the adapter ran the request once");
    await w.clock.advance(60_000);
    assert.equal(w.windows().at(-1).devices[IEEE.plug].rt.n, 1, "and it was counted once");
    await w.ext.stop();
});

await test("a newer copy retires the old copy's hooks instead of stacking on them", async () => {
    const w = world();
    const a = w.create();
    await a.start();
    const bBus = new FakeBus(); // a second Zigbee2MQTT instance of the class, never told to stop the first
    const b = new Timing(w.zigbee, w.mqtt, {}, () => {}, bBus, () => {}, () => {}, () => {}, { get: () => ({ mqtt: { base_topic: "zigbee2mqtt" } }) }, w.logger ?? { info() {}, warning() {}, debug() {}, error() {} }, {
        now: w.clock.monotonic,
        wall: w.clock.wall,
        setTimeout: w.clock.setTimeout,
        clearTimeout: w.clock.clearTimeout,
        loopMonitor: () => ({ enable() {}, disable() {}, reset() {}, percentile: () => 0, max: 0 }),
    });
    await b.start();
    assert.equal(w.adapter.znp.listenerCount("received"), 1, "only the newer copy listens");
    await plugRound(w, 40);
    assert.equal(w.adapter.calls.length, 1);
    await b.stop();
    assert.equal(Object.getOwnPropertyDescriptor(w.adapter, "sendZclFrameToEndpoint"), undefined);
    await a.stop();
    assert.equal(Object.getOwnPropertyDescriptor(w.adapter, "sendZclFrameToEndpoint"), undefined);
});

await test("a foreign wrapper that was there first is restored exactly", async () => {
    const w = world();
    const proto = w.Adapter.prototype.sendZclFrameToEndpoint;
    const foreign = function (...args) {
        return proto.apply(this, args);
    };
    Object.defineProperty(w.adapter, "sendZclFrameToEndpoint", { value: foreign, writable: true, configurable: true, enumerable: true });
    const desc = Object.getOwnPropertyDescriptor(w.adapter, "sendZclFrameToEndpoint");
    await w.ext.start();
    await plugRound(w, 30);
    await w.ext.stop();
    assert.deepEqual(Object.getOwnPropertyDescriptor(w.adapter, "sendZclFrameToEndpoint"), desc);
});

await test("if something wrapped over us, stop() leaves their wrapper alone and ours turns into a passthrough", async () => {
    const w = world();
    await w.ext.start();
    const ours = w.adapter.sendZclFrameToEndpoint;
    let theirCalls = 0;
    const theirs = function (...args) {
        theirCalls++;
        return ours.apply(this, args);
    };
    w.adapter.sendZclFrameToEndpoint = theirs;
    await w.ext.stop();
    assert.equal(w.adapter.sendZclFrameToEndpoint, theirs, "their wrapper is untouched");
    const result = await w.send(w.by("Kitchen plug"), [{ delay: 10, value: { data: 9 } }]);
    assert.deepEqual(result, { data: 9 });
    assert.equal(theirCalls, 1);
    assert.equal(w.windows().length, 0, "nothing is recorded or published after stop");
});

await test("another adapter, or missing methods, only switch features off in caps", async () => {
    const w = world({ adapterName: "EmberAdapter" });
    delete w.Adapter.prototype.sendZclFrameToEndpointInternal;
    delete w.Adapter.prototype.discoverRoute;
    w.adapter.znp = undefined;
    w.Adapter.prototype.sendZclFrameToEndpoint = function () {
        this.lastPromise = (async () => {
            await w.clock.sleep(55);
            return { data: 1 };
        })();
        return this.lastPromise;
    };
    await w.ext.start();
    await plugRound(w, 55);
    await w.clock.advance(60_000);
    const [window] = w.windows();
    assert.deepEqual(window.caps, { adapter: "EmberAdapter", round_trips: true, attempts: false, radio_clock: false, routes: false, hops: false, seq: false, wake: false, probe: true, zs: "off", zs_have: 0, zs_features: null, zs_nodes: null });
    assert.equal(window.devices[IEEE.plug].rt.n, 1);
    assert.equal(window.devices[IEEE.plug].rt.queue_max, null);
    assert.equal(window.bridge.clock.state, "unavailable");
    await w.ext.stop();
});

await test("with no adapter to hook (no devices yet) start() still succeeds and answers requests", async () => {
    const w = world({ withAdapter: false });
    await assert.doesNotReject(w.ext.start());
    await w.request({ transaction: "x1", action: "flush" });
    assert.deepEqual(w.responses().at(-1), { transaction: "x1", flushed: true });
    assert.equal(w.windows()[0].caps.round_trips, false);
    await w.ext.stop();
});

await test("a ZStack adapter whose znp object has an unexpected shape loses only the radio features", async () => {
    const w = world();
    w.adapter.znp = { on: "not a function" };
    await assert.doesNotReject(w.ext.start());
    await plugRound(w, 30);
    await w.clock.advance(60_000);
    const [window] = w.windows();
    assert.equal(window.caps.round_trips, true);
    assert.equal(window.caps.radio_clock, false);
    await w.ext.stop();
});

/* ------------------------------------------------------------------ what gets measured */

await eachMode("a full window: round trips, failures, retries, queue wait, rx, proc, routes, bridge", async (raw) => {
    const w = world({ raw });
    await w.ext.start();
    const plug = w.by("Kitchen plug");
    const sensor = w.by("Hall sensor");

    await w.send(plug, [{ delay: 40, value: { data: 1 } }]);
    // 25 ms in the queue, then a retry: 25 + 10 + 30 = 65 ms round trip.
    await w.send(plug, [{ delay: 10, retry: true }, { delay: 30, value: { data: 1 } }], { queueMs: 25 });
    await assert.rejects(w.send(plug, [{ delay: 100, error: new Error("Timeout - 0x00158d00000000a1 - 1 - 3 - 6 - 2 after 10000ms") }]));
    await w.send(plug, [{ delay: 5, value: undefined }], { disableResponse: true });

    await w.adapter.discoverRoute(0x1111, true);
    await w.adapter.discoverRoute(0x9999, true); // not a device we know: ignored

    w.report(0x2222, { lqi: 90 });
    w.report(0x2222, { lqi: 120 });
    w.report(0x2222, { data: [0x18, 1, 0x01, 0, 0] }); // a read response: heard, but not a report
    w.route(0x2222, [0x3333]);
    await w.clock.advance(20);
    await w.bus.emit("published", { topic: "zigbee2mqtt/Hall sensor", payload: "{}" });
    await w.bus.emit("published", { topic: "zigbee2mqtt/Hall sensor/availability", payload: "online" });

    await w.clock.advance(60_000);
    const windows = w.windows();
    assert.equal(windows.length, 1);
    const [win] = windows;
    assert.equal(win.v, 1);
    assert.deepEqual(win.bounds, [...BOUNDS]);
    assert.ok(win.t1 - win.t0 >= 59_000 && win.t1 - win.t0 <= 61_000);
    assert.ok(win.sent_at >= win.t1);
    assert.equal(win.boot, w.clock.epoch + 1000);
    assert.deepEqual(win.config, { background: true, interval: 300, zs_telemetry: false, topo_interval: 300 });
    assert.deepEqual(win.caps, { adapter: "ZStackAdapter", round_trips: true, attempts: true, radio_clock: true, routes: true, hops: raw, seq: raw, wake: false, probe: true, zs: "off", zs_have: 0, zs_features: null, zs_nodes: null });
    assert.deepEqual(win.bridge.loop_lag_ms, { p50: 0.4, p99: 3.1, max: 12 });
    assert.deepEqual(win.bridge.clock.state, "learning");
    assert.deepEqual(win.bridge.transport, { n: 0, h: {}, max: null }, "no transport before the clock locks");

    const rt = win.devices[IEEE.plug].rt;
    assert.equal(rt.n, 2);
    assert.deepEqual(rt.h, { 4: 1, 5: 1 });
    assert.equal(rt.max, 65);
    assert.equal(rt.last, 65);
    assert.equal(rt.fail, 1);
    assert.deepEqual(rt.errors, { timeout: 1 });
    assert.equal(rt.retried, 1);
    assert.equal(rt.unconfirmed, 1);
    assert.equal(rt.queue_max, 25);
    assert.equal(rt.probes, 0);
    assert.ok(rt.last_at > w.clock.epoch);
    assert.deepEqual(win.devices[IEEE.plug].route, { relays: null, hops: null, changes: 0, discoveries: 1, at: null });

    const rx = win.devices[IEEE.sensor].rx;
    assert.equal(rx.n, 3, "every frame heard counts");
    assert.equal(rx.lqi, 100, "the last link quality, from the last frame");
    assert.equal(rx.transport, null);
    assert.deepEqual(rx.proc, { h: { 2: 1 }, max: 20 });
    assert.deepEqual(win.devices[IEEE.sensor].route, { relays: [IEEE.relay], hops: 2, changes: 0, discoveries: 0, at: win.devices[IEEE.sensor].route.at });
    assert.ok(win.devices[IEEE.sensor].route.at > w.clock.epoch);
    assert.equal(win.devices[IEEE.coordinator], undefined);
    assert.equal(w.published[0].options.clientOptions.retain, false);

    // An unchanged route is not repeated; a changed one is, with the change counted.
    w.report(0x2222);
    await w.clock.advance(60_000);
    assert.equal(w.windows()[1].devices[IEEE.sensor].route, undefined);
    w.route(0x2222, []);
    w.report(0x2222);
    await w.clock.advance(60_000);
    assert.deepEqual(w.windows()[2].devices[IEEE.sensor].route.relays, []);
    assert.equal(w.windows()[2].devices[IEEE.sensor].route.changes, 1);
    assert.equal(w.windows()[2].devices[IEEE.sensor].route.hops, 1);
    await w.ext.stop();
});

await eachMode("routes are re-sent at least every ten windows, and unknown relays are null", async (raw) => {
    const w = world({ raw });
    await w.ext.start();
    w.route(0x2222, [0x7777, 0x3333]);
    w.report(0x2222);
    await w.clock.advance(60_000);
    assert.deepEqual(w.windows()[0].devices[IEEE.sensor].route.relays, [null, IEEE.relay]);
    const seen = [];
    for (let i = 1; i <= 12; i++) {
        w.report(0x2222);
        await w.clock.advance(60_000);
        seen.push(w.windows()[i].devices[IEEE.sensor].route !== undefined);
    }
    assert.deepEqual(seen, [false, false, false, false, false, false, false, false, false, true, false, false]);
    await w.ext.stop();
});

await eachMode("a route learned for a quiet device is still sent once", async (raw) => {
    const w = world({ raw });
    await w.ext.start();
    w.route(0x4444, []);
    await w.clock.advance(60_000);
    assert.deepEqual(w.windows()[0].devices[IEEE.bulb].route.relays, []);
    assert.equal(w.windows()[0].devices[IEEE.bulb].rx, undefined);
    await w.ext.stop();
});

await test("devices that are gone, and windows with nothing in them, are handled", async () => {
    const w = world();
    await w.ext.start();
    await plugRound(w, 20);
    w.list.splice(w.list.indexOf(w.by("Kitchen plug")), 1); // removed from the network mid-window
    await w.clock.advance(60_000);
    assert.deepEqual(w.windows()[0].devices, {});
    await w.clock.advance(60_000);
    assert.equal(w.windows().length, 2, "an empty window is still published as a heartbeat");
    assert.equal(w.windows()[1].bridge.loop_lag_ms.p99, 3.1);
    await w.ext.stop();
});

await eachMode("the radio clock goes live end to end: transport is reported, drift is published", async (raw) => {
    const w = world({ raw });
    await w.ext.start();
    const rnd = mulberry32(7);
    // 2.5 minutes of silence handling is not needed: 5 minutes of traffic at ~4 frames/s.
    for (let step = 0; step < 1200; step++) {
        const delay = 0.15 + -2 * Math.log(1 - rnd());
        const ts = (123456 + Math.round((w.clock.now * 1000) / (1 + 29e-6))) >>> 0;
        w.clock.now += delay; // the host sees the frame `delay` late
        w.report(0x1111, { ts });
        w.clock.now -= delay;
        await w.clock.advance(250);
    }
    const windows = w.windows();
    const last = windows.at(-1);
    assert.equal(last.bridge.clock.state, "locked");
    assert.ok(Math.abs(last.bridge.clock.drift_ppm - 29) < 2);
    assert.ok(last.bridge.transport.n > 100);
    assert.ok(last.bridge.transport.max < 50);
    assert.ok(last.devices[IEEE.plug].rx.transport.max < 50);
    assert.equal(windows[0].bridge.clock.state, "learning");
    await w.ext.stop();
});

/* ------------------------------------------------------------------ the raw radio stream: hops and last relay */

await test("unpi reader: split chunks, several frames per chunk, garbage first; the chunk is never modified", () => {
    const frames = [];
    const reader = new UnpiReader((cmd0, cmd1, data, fresh) => frames.push({ cmd0, cmd1, data: [...data], fresh }));
    const a = unpi(0x44, 0x81, [1, 2, 3]);
    const b = unpi(0x45, 0xc4, [9]);
    const c = unpi(0x61, 0x02, []);
    for (const byte of Buffer.concat([a, b, c])) reader.push(Buffer.from([byte]));
    assert.deepEqual(
        frames.map((f) => [f.cmd0, f.cmd1, f.data, f.fresh]),
        [
            [0x44, 0x81, [1, 2, 3], true],
            [0x45, 0xc4, [9], true],
            [0x61, 0x02, [], true],
        ],
    );
    assert.equal(reader.pending, 0);

    frames.length = 0;
    const chunk = Buffer.concat([Buffer.from([0x00, 0x11, 0x22]), a, b, c.subarray(0, 3)]);
    const copy = Buffer.from(chunk);
    reader.push(chunk);
    assert.equal(frames.length, 2);
    assert.deepEqual(chunk, copy, "the chunk Zigbee2MQTT also reads is untouched");
    assert.equal(reader.pending, 3, "the unfinished frame is waited for");
    reader.push(c.subarray(3));
    assert.equal(frames.length, 3);
    assert.equal(reader.pending, 0);
    reader.push("not bytes");
    reader.push(null);
    assert.equal(frames.length, 3);
});

await test("unpi reader: a wrong checksum is dropped; a real frame hidden inside it is found, and marked as not fresh", () => {
    const frames = [];
    const reader = new UnpiReader((cmd0, cmd1, data, fresh) => frames.push({ cmd0, data: [...data], fresh }));
    const real = unpi(0x44, 0x81, [7, 7, 7, 7]);
    // A false start byte whose length (20) claims the real frame, then padding up to its end with a wrong checksum.
    reader.push(Buffer.concat([Buffer.from([0xfe, 20, 0x00, 0x00]), real]));
    assert.equal(frames.length, 0, "the false frame is still waited for");
    reader.push(Buffer.alloc(12));
    assert.deepEqual(frames, [{ cmd0: 0x44, data: [7, 7, 7, 7], fresh: false }], "found only now, so it was received earlier");
    reader.push(real);
    assert.equal(frames.length, 2);
    assert.equal(frames[1].fresh, true);
    assert.equal(reader.pending, 0);
});

await test("unpi reader: a stream that never makes sense never makes it hold more than one frame", () => {
    let delivered = 0;
    const reader = new UnpiReader(() => delivered++);
    const rnd = mulberry32(3);
    let worst = 0;
    for (let i = 0; i < 4000; i++) {
        const chunk = Buffer.alloc(1 + Math.floor(rnd() * 300));
        for (let j = 0; j < chunk.length; j++) chunk[j] = rnd() < 0.3 ? 0xfe : Math.floor(rnd() * 256);
        reader.push(chunk);
        worst = Math.max(worst, reader.pending);
    }
    assert.ok(worst < 260, `held ${worst} bytes`);
    reader.push(Buffer.alloc(300)); // runs out whatever half-frame is waiting
    const before = delivered;
    reader.push(unpi(0x44, 0x81, [1, 2, 3]));
    assert.equal(delivered, before + 1, "and the next real frame is read");
});

await test("hops: a direct frame is 1 hop and teaches the exact initial radius; relayed frames count down from it", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    w.report(0x2222, { radius: 20 }); // sent by the device itself: direct, initial radius 20
    w.report(0x2222, { macsrc: 0x3333, radius: 19 });
    w.report(0x2222, { macsrc: 0x3333, radius: 17 });
    w.report(0x2222, { radius: 20 });
    const win = await lastWindow(w);
    const rx = win.devices[IEEE.sensor].rx;
    assert.equal(win.caps.hops, true);
    assert.equal(rx.n, 4);
    assert.deepEqual(rx.hops, { 1: 2, 2: 1, 4: 1 });
    assert.equal(rx.hops_assumed, false);
    assert.equal(rx.hops_basis, "direct");
    assert.deepEqual(rx.via, { self: 2, [IEEE.relay]: 2 });
    await w.ext.stop();
});

await test("hops: until a direct frame is seen the initial radius is a guess of 30, flagged as assumed", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    w.report(0x2222, { macsrc: 0x3333, radius: 29 });
    w.report(0x2222, { macsrc: 0x3333, radius: 27 });
    let rx = (await lastWindow(w)).devices[IEEE.sensor].rx;
    assert.deepEqual(rx.hops, { 2: 1, 4: 1 });
    assert.equal(rx.hops_assumed, true);

    w.report(0x2222, { radius: 30 });
    w.report(0x2222, { macsrc: 0x3333, radius: 28 });
    rx = (await lastWindow(w)).devices[IEEE.sensor].rx;
    assert.deepEqual(rx.hops, { 1: 1, 3: 1 });
    assert.equal(rx.hops_assumed, false, "a window of exact counts is not assumed");
    await w.ext.stop();
});

await test("hops: the route record's relay count fixes the guess for a device that does not start at 30", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    w.route(0x2222, [0x3333, 0x4444]); // two relays
    w.report(0x2222, { macsrc: 0x3333, radius: 18 }); // the highest radius seen: initial radius 18 + 2
    w.report(0x2222, { macsrc: 0x3333, radius: 17 });
    const rx = (await lastWindow(w)).devices[IEEE.sensor].rx;
    assert.deepEqual(rx.hops, { 3: 1, 4: 1 }, "a plain guess of 30 would have said 13 and 14");
    assert.equal(rx.hops_assumed, true);
    await w.ext.stop();
});

await test("hops: a route record one relay off from the path a frame took does not shift the guess of 30", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    w.route(0x2222, [0x3333, 0x4444, 0x5555]); // the record says three relays ...
    w.report(0x2222, { macsrc: 0x3333, radius: 28 }); // ... but this frame came back through two
    w.report(0x2222, { macsrc: 0x3333, radius: 27 });
    w.route(0x2222, [0x3333]); // and a shorter record later changes nothing either
    w.report(0x2222, { macsrc: 0x3333, radius: 27 });
    const rx = (await lastWindow(w)).devices[IEEE.sensor].rx;
    assert.deepEqual(rx.hops, { 3: 1, 4: 2 }, "30 - radius + 1, whatever the record said at the time");
    assert.equal(rx.hops_assumed, true);
    await w.ext.stop();
});

await test("hops: a relayed frame with more radius than the learned initial radius means that changed", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    w.report(0x2222, { radius: 30 });
    w.report(0x2222, { macsrc: 0x3333, radius: 31 });
    const rx = (await lastWindow(w)).devices[IEEE.sensor].rx;
    assert.deepEqual(rx.hops, { 1: 1, 2: 1 });
    assert.equal(rx.hops_assumed, true);
    await w.ext.stop();
});

/** What a device sends when its route is asked for: a route record and, right behind it on the same path, a frame. */
const recorded = async (w, relays, radius) => {
    w.route(0x2222, relays);
    await w.clock.advance(20);
    w.report(0x2222, { macsrc: relays.at(-1), radius });
};

await test("hops: three route records that bear out the 30 end the guess, and the counts stay where they were", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    await recorded(w, [0x4444, 0x3333], 28); // 28 left after 2 relays: started at 30
    await recorded(w, [0x3333], 29);
    let rx = (await lastWindow(w)).devices[IEEE.sensor].rx;
    assert.deepEqual(rx.hops, { 2: 1, 3: 1 });
    assert.equal(rx.hops_assumed, true, "two witnesses are not enough");
    assert.equal(rx.hops_basis, "assumed");
    assert.deepEqual(rx.hops_votes, [2, 0]);

    await recorded(w, [0x4444, 0x3333], 28);
    w.report(0x2222, { macsrc: 0x3333, radius: 27 }); // no record of its own: counted from the confirmed 30
    rx = (await lastWindow(w)).devices[IEEE.sensor].rx;
    assert.deepEqual(rx.hops, { 3: 1, 4: 1 }, "30 - radius + 1, as before it was confirmed");
    assert.equal(rx.hops_assumed, false);
    assert.equal(rx.hops_basis, "route");
    assert.deepEqual(rx.hops_votes, [3, 0]);
    await w.ext.stop();
});

await test("hops: route records one relay off the path never confirm the 30 and never move the count", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    for (let i = 0; i < 6; i++) await recorded(w, [0x4444, 0x3333], 29); // 29 + 2 relays would be a start of 31
    const rx = (await lastWindow(w)).devices[IEEE.sensor].rx;
    assert.deepEqual(rx.hops, { 2: 6 }, "30 - 29 + 1, whatever the records said");
    assert.equal(rx.hops_assumed, true);
    assert.equal(rx.hops_basis, "assumed");
    assert.deepEqual(rx.hops_votes, [0, 6]);
    await w.ext.stop();
});

await test("hops: a record is a witness only for a frame right behind it through its last relay, and only once", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    w.report(0x2222, { macsrc: 0x3333, radius: 29 }); // ahead of any record
    w.route(0x2222, [0x3333]);
    await w.clock.advance(2001);
    w.report(0x2222, { macsrc: 0x3333, radius: 29 }); // too long after it to be the frame it was sent for
    w.route(0x2222, [0x3333, 0x4444]);
    w.report(0x2222, { macsrc: 0x3333, radius: 28 }); // handed over by another relay than the record's last
    assert.deepEqual((await lastWindow(w)).devices[IEEE.sensor].rx.hops_votes, [0, 0]);

    w.route(0x2222, [0x3333]);
    for (let i = 0; i < 5; i++) w.report(0x2222, { macsrc: 0x3333, radius: 29 });
    const rx = (await lastWindow(w)).devices[IEEE.sensor].rx;
    assert.deepEqual(rx.hops_votes, [1, 0], "five frames behind one record are one witness");
    assert.equal(rx.hops_assumed, true);
    await w.ext.stop();
});

await test("hops: witnesses that disagree hold the confirmation back until 30 leads three to one", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    for (let i = 0; i < 3; i++) await recorded(w, [0x3333], 29);
    for (let i = 0; i < 2; i++) await recorded(w, [0x4444, 0x3333], 29);
    let rx = (await lastWindow(w)).devices[IEEE.sensor].rx;
    assert.deepEqual(rx.hops_votes, [3, 2]);
    assert.equal(rx.hops_basis, "assumed");

    for (let i = 0; i < 3; i++) await recorded(w, [0x3333], 29);
    rx = (await lastWindow(w)).devices[IEEE.sensor].rx;
    assert.deepEqual(rx.hops_votes, [6, 2]);
    assert.equal(rx.hops_basis, "route");
    await w.ext.stop();
});

await test("hops: a relayed frame with 30 or more left takes the confirmation back", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    for (let i = 0; i < 3; i++) await recorded(w, [0x3333], 29);
    assert.equal((await lastWindow(w)).devices[IEEE.sensor].rx.hops_basis, "route");
    w.report(0x2222, { macsrc: 0x3333, radius: 30 }); // a relay cannot hand over what the device started with
    const rx = (await lastWindow(w)).devices[IEEE.sensor].rx;
    assert.deepEqual(rx.hops, { 2: 1 }, "it must have started at 31 or more");
    assert.equal(rx.hops_assumed, true);
    assert.equal(rx.hops_basis, "assumed");
    await w.ext.stop();
});

await test("hops: broadcast frames still count as heard but are not used for hops or the last relay", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    w.report(0x2222, { macsrc: 0x3333, radius: 5, broadcast: 1 });
    let rx = (await lastWindow(w)).devices[IEEE.sensor].rx;
    assert.equal(rx.n, 1);
    assert.equal(rx.hops, undefined);
    assert.equal(rx.via, undefined);
    w.report(0x2222, { radius: 30 });
    w.report(0x2222, { macsrc: 0x3333, radius: 5, broadcast: 1 });
    rx = (await lastWindow(w)).devices[IEEE.sensor].rx;
    assert.equal(rx.n, 2);
    assert.deepEqual(rx.hops, { 1: 1 });
    assert.deepEqual(rx.via, { self: 1 });
    await w.ext.stop();
});

await test("via: unknown routers and the coordinator are 'unknown'; only the six busiest relays are named", async () => {
    const w = world({ raw: true });
    for (let i = 0; i < 9; i++) w.list.push(makeDevice(w.adapter, { ieee: `0x00158d00000000e${i}`, nwk: 0x5000 + i, name: `Router ${i}` }));
    await w.ext.start();
    w.report(0x2222, { radius: 30 });
    w.report(0x2222, { radius: 30 });
    for (let i = 0; i < 9; i++) {
        for (let k = 0; k <= i; k++) w.report(0x2222, { macsrc: 0x5000 + i, radius: 29 }); // router i: i + 1 frames
    }
    w.report(0x2222, { macsrc: 0x7777, radius: 29 }); // not a device we know
    w.report(0x2222, { macsrc: 0x0000, radius: 29 }); // the coordinator itself
    const rx = (await lastWindow(w)).devices[IEEE.sensor].rx;
    const named = Object.keys(rx.via).filter((key) => key.startsWith("0x"));
    assert.deepEqual(named.sort(), [3, 4, 5, 6, 7, 8].map((i) => `0x00158d00000000e${i}`));
    assert.equal(rx.via["0x00158d00000000e8"], 9);
    assert.equal(rx.via.self, 2);
    assert.equal(rx.via.unknown, 2 + (1 + 2 + 3), "unknown nodes, the coordinator, and the three quietest routers folded in");
    const total = (counts) => Object.values(counts).reduce((a, b) => a + b, 0);
    assert.equal(total(rx.via), total(rx.hops), "every counted frame has exactly one last relay");
    assert.equal(total(rx.via), rx.n);
    await w.ext.stop();
});

await test("via: a flood of different relays inside one window stays bounded and loses no frame", async () => {
    const w = world({ raw: true });
    for (let i = 0; i < 40; i++) w.list.push(makeDevice(w.adapter, { ieee: `0x00158d0000001${String(i).padStart(3, "0")}`, nwk: 0x6000 + i, name: `Flood ${i}` }));
    await w.ext.start();
    for (let i = 0; i < 40; i++) w.report(0x2222, { macsrc: 0x6000 + i, radius: 29 });
    const rx = (await lastWindow(w)).devices[IEEE.sensor].rx;
    const total = Object.values(rx.via).reduce((a, b) => a + b, 0);
    assert.equal(total, 40);
    assert.ok(Object.keys(rx.via).length <= 7 + 1, "six named relays and unknown");
    await w.ext.stop();
});

await test("hops are left out unless the stream is readable and every frame carried the extra bytes", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    w.report(0x2222);
    let win = await lastWindow(w);
    assert.equal(win.caps.hops, true);
    assert.ok(win.devices[IEEE.sensor].rx.hops);

    w.report(0x2222, { trailer: 0 }); // a frame without them: another firmware, so nothing can be trusted
    win = await lastWindow(w);
    assert.equal(win.caps.hops, false);
    assert.equal(win.devices[IEEE.sensor].rx.n, 1, "the frame is still heard");
    assert.equal(win.devices[IEEE.sensor].rx.hops, undefined);
    assert.equal(win.devices[IEEE.sensor].rx.via, undefined);
    w.report(0x2222);
    assert.equal((await lastWindow(w)).caps.hops, false, "and it stays off until Zigbee2MQTT restarts");
    await w.ext.stop();

    for (const trailer of [1, 2, 4]) {
        const other = world({ raw: true });
        await other.ext.start();
        other.report(0x2222, { trailer });
        const win2 = await lastWindow(other);
        assert.equal(win2.caps.hops, false, `${trailer} extra bytes are not the layout we know`);
        assert.equal(win2.devices[IEEE.sensor].rx.n, 1);
        await other.ext.stop();
    }

    const parsedOnly = world({ raw: false });
    await parsedOnly.ext.start();
    parsedOnly.report(0x2222);
    const win3 = await lastWindow(parsedOnly);
    assert.equal(win3.caps.hops, false, "herdsman's parsed event does not have them");
    assert.equal(win3.devices[IEEE.sensor].rx.hops, undefined);
    await parsedOnly.ext.stop();
});

await test("the raw stream: split frames, several per chunk, garbage and a bad checksum all come out right", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    const transport = w.adapter.znp.transport;
    const f1 = incomingFrame({ nwk: 0x2222, lqi: 10 });
    const f2 = incomingFrame({ nwk: 0x2222, lqi: 20 });
    const f3 = incomingFrame({ nwk: 0x1111, lqi: 30 });
    transport.emit("data", f1.subarray(0, 7));
    transport.emit("data", f1.subarray(7, 20));
    transport.emit("data", Buffer.concat([f1.subarray(20), f2, Buffer.from([0x00, 0x11])]));
    transport.emit("data", Buffer.concat([Buffer.from([0x00, 0x11]), f3]));
    const bad = Buffer.from(f2);
    bad[bad.length - 1] ^= 0xff;
    transport.emit("data", bad);
    transport.emit("data", srcRtgFrame(0x2222, [0x3333]));
    const win = await lastWindow(w);
    assert.equal(win.devices[IEEE.sensor].rx.n, 2, "two good frames; the corrupt one is not counted");
    assert.equal(win.devices[IEEE.sensor].rx.lqi, 20);
    assert.equal(win.devices[IEEE.plug].rx.n, 1);
    assert.equal(win.devices[IEEE.plug].rx.lqi, 30);
    assert.deepEqual(win.devices[IEEE.sensor].route.relays, [IEEE.relay]);
    assert.equal(win.bridge.faults, undefined);
    await w.ext.stop();
});

await test("the raw listener goes first, leaves the chunk alone, and is removed by stop() and by a newer copy", async () => {
    const w = world({ raw: true });
    const transport = w.adapter.znp.transport;
    const seen = [];
    const herdsman = (chunk) => seen.push(chunk);
    transport.on("data", herdsman);
    await w.ext.start();
    const listeners = transport.listeners("data");
    assert.equal(listeners.length, 2);
    assert.equal(listeners[1], herdsman, "ours runs before Zigbee2MQTT's own");
    const chunk = incomingFrame({ nwk: 0x2222 });
    const copy = Buffer.from(chunk);
    transport.emit("data", chunk);
    assert.equal(seen[0], chunk);
    assert.deepEqual(chunk, copy);
    assert.equal(w.adapter.znp.listenerCount("received"), 1);

    const second = w.create();
    await second.start();
    assert.equal(transport.listenerCount("data"), 2, "the old copy's reader is gone, the new one is in");
    assert.equal(w.adapter.znp.listenerCount("received"), 1);
    await second.stop();
    assert.deepEqual(transport.listeners("data"), [herdsman]);
    assert.equal(w.adapter.znp.listenerCount("received"), 0);
    await w.ext.stop(); // stopping the retired copy again takes nothing of anyone else's
    assert.deepEqual(transport.listeners("data"), [herdsman]);
});

await test("the parsed event is a fallback only: used while the stream is silent, ignored once it delivers", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    const parsed = (lqi) =>
        w.adapter.znp.emit("received", { command: { name: "incomingMsg" }, payload: { srcaddr: 0x2222, linkquality: lqi, timestamp: 1, clusterid: 6, data: Buffer.from([0x18, 1, 0x0a, 0, 0]) } });
    parsed(50); // nothing has been read from the stream yet
    let win = await lastWindow(w);
    assert.equal(win.devices[IEEE.sensor].rx.n, 1);
    assert.equal(win.caps.hops, false);

    w.report(0x2222, { lqi: 60 }); // the stream delivers ...
    parsed(60); // ... and herdsman's parse of the same frame is not a second frame
    win = await lastWindow(w);
    assert.equal(win.devices[IEEE.sensor].rx.n, 1);
    assert.equal(win.devices[IEEE.sensor].rx.lqi, 60);
    assert.equal(win.caps.hops, true);
    await w.ext.stop();
});

await test("one bad frame costs only that frame; faults are counted and never thrown", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    const lookup = w.zigbee.deviceByNetworkAddress;
    let calls = 0;
    w.zigbee.deviceByNetworkAddress = (nwk) => {
        if (calls++ === 0) throw new Error("boom");
        return lookup(nwk);
    };
    const transport = w.adapter.znp.transport;
    assert.doesNotThrow(() => transport.emit("data", Buffer.concat([incomingFrame({ nwk: 0x2222 }), incomingFrame({ nwk: 0x2222 })])));
    for (const junk of ["text", null, 42, {}, Buffer.alloc(0), Buffer.from([0xfe])]) assert.doesNotThrow(() => transport.emit("data", junk));
    const win = await lastWindow(w);
    assert.equal(win.devices[IEEE.sensor].rx.n, 1, "the second frame of the chunk is still counted");
    assert.equal(win.bridge.faults, 1);
    await w.ext.stop();
});

await test("a removed device's learned initial radius is forgotten with it", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    w.report(0x2222, { radius: 20 });
    await w.bus.emit("removed", { id: IEEE.sensor });
    w.report(0x2222, { macsrc: 0x3333, radius: 18 });
    const rx = (await lastWindow(w)).devices[IEEE.sensor].rx;
    assert.deepEqual(rx.hops, { 13: 1 }, "back to the guess of 30");
    assert.equal(rx.hops_assumed, true);
    await w.ext.stop();
});

/* ------------------------------------------------------------------ requests */

await test("config: applied, clamped, validated, and always answered", async () => {
    const w = world();
    await w.ext.start();
    await w.request({ transaction: "c1", action: "config", background: false, interval: 120 });
    assert.deepEqual(w.responses().at(-1), { transaction: "c1", config: { background: false, interval: 120, zs_telemetry: false, topo_interval: 300 } });
    await w.request({ transaction: "c2", action: "config", interval: 5 });
    assert.deepEqual(w.responses().at(-1).config.interval, 60);
    await w.request({ transaction: "c3", action: "config", background: "yes" });
    assert.equal(w.responses().at(-1).transaction, "c3");
    assert.match(w.responses().at(-1).error, /background/);
    await w.request({ transaction: "c4", action: "config", interval: "soon" });
    assert.match(w.responses().at(-1).error, /interval/);
    await w.clock.advance(60_000);
    assert.deepEqual(w.windows()[0].config, { background: false, interval: 60, zs_telemetry: false, topo_interval: 300 }, "the window echoes the live config");
    await w.ext.stop();
});

await test("flush publishes the window now, before it answers", async () => {
    const w = world();
    await w.ext.start();
    await plugRound(w, 33);
    await w.request({ transaction: "f1", action: "flush" });
    const order = w.published.map((p) => p.topic);
    assert.deepEqual(order, ["bridge/z2m_timing", "bridge/response/z2m_timing"]);
    assert.equal(w.windows()[0].devices[IEEE.plug].rt.n, 1);
    assert.deepEqual(w.responses()[0], { transaction: "f1", flushed: true });
    await w.ext.stop();
});

await test("unknown actions and bad addresses get an error reply; non-JSON is only logged", async () => {
    const w = world();
    await w.ext.start();
    await w.request({ transaction: "u1", action: "dance" });
    assert.deepEqual(w.responses().at(-1), { transaction: "u1", error: "unknown action 'dance'" });
    await w.request({ transaction: "u2", action: "probe", ieeeAddr: "kitchen" });
    assert.match(w.responses().at(-1).error, /not an ieee address/);
    await w.request({ transaction: "u3", action: "probe", ieeeAddr: "0x00158d00000000ff" });
    assert.match(w.responses().at(-1).error, /not a known device/);
    const before = w.responses().length;
    await w.request("not json {");
    await w.request("[1,2]");
    assert.equal(w.responses().length, before);
    assert.ok(w.logs.some((l) => l.includes("not JSON")));
    await w.bus.emit("message", { topic: "zigbee2mqtt/bridge/request/something_else", message: "{}" });
    assert.equal(w.responses().length, before);
    await w.ext.stop();
});

function pingVia(w, device, { delay = 40, fail = null, concurrency = null } = {}) {
    device.zh.ping = async () => {
        if (concurrency) {
            concurrency.now++;
            concurrency.max = Math.max(concurrency.max, concurrency.now);
            concurrency.log.push({ at: w.clock.now, ieee: device.ieeeAddr });
        }
        try {
            w.adapter.script.push(fail ? { delay, error: fail } : { delay, value: { data: 1 } });
            return await w.adapter.sendZclFrameToEndpoint(device.ieeeAddr, device.zh.networkAddress, 1, READ, 10000, false, true);
        } finally {
            if (concurrency) concurrency.now--;
        }
    };
}

await test("probe: pings one after another, reports timings, and counts them in the statistics once", async () => {
    const w = world();
    const plug = w.by("Kitchen plug");
    pingVia(w, plug, { delay: 40 });
    await w.ext.start();
    const asked = w.request({ transaction: "p1", action: "probe", ieeeAddr: IEEE.plug, count: 2 });
    await w.clock.until(asked, 20);
    const reply = w.responses().at(-1);
    assert.equal(reply.transaction, "p1");
    assert.equal(reply.name, "Kitchen plug");
    assert.equal(reply.type, "Router");
    assert.deepEqual(reply.results, [
        { ok: true, ms: 40, queue_ms: 0, retried: false },
        { ok: true, ms: 40, queue_ms: 0, retried: false },
    ]);
    const pings = w.adapter.calls.map((c) => c.ieee);
    assert.equal(pings.length, 2);
    await w.request({ transaction: "p2", action: "flush" });
    const rt = w.windows().at(-1).devices[IEEE.plug].rt;
    assert.equal(rt.n, 2);
    assert.equal(rt.probes, 2);
    await w.ext.stop();
});

await test("probe: at least 200 ms between pings, a failed ping is reported with its reason", async () => {
    const w = world();
    const plug = w.by("Kitchen plug");
    const log = { now: 0, max: 0, log: [] };
    pingVia(w, plug, { delay: 10, concurrency: log });
    await w.ext.start();
    const asked = w.request({ transaction: "p3", action: "probe", ieeeAddr: IEEE.plug, count: 3 });
    await w.clock.until(asked, 5);
    assert.ok(log.log[1].at - log.log[0].at >= 210 && log.log[2].at - log.log[1].at >= 210, JSON.stringify(log.log));
    // Now one that never answers.
    pingVia(w, plug, { delay: 10000, fail: new Error("Timeout - 0x00158d00000000a1 - 1 - 3 - 0 - 0 after 10000ms") });
    const failed = w.request({ transaction: "p4", action: "probe", ieeeAddr: IEEE.plug, count: 1 });
    await w.clock.until(failed, 500);
    const result = w.responses().at(-1).results[0];
    assert.equal(result.ok, false);
    assert.equal(result.error, "timeout");
    assert.match(result.message, /Timeout/);
    await w.request({ transaction: "p5", action: "flush" });
    assert.equal(w.windows().at(-1).devices[IEEE.plug].rt.errors.timeout, 1);
    assert.equal(w.windows().at(-1).devices[IEEE.plug].rt.probes, 4, "three good pings and the failed one");
    await w.ext.stop();
});

await test("probe: battery devices, the coordinator, disabled and un-interviewed devices are refused with a plain reason", async () => {
    const w = world();
    const never = () => assert.fail("a refused device must never be pinged");
    for (const d of w.list) d.zh.ping = never;
    w.by("Lounge bulb").options.disabled = true;
    await w.ext.start();
    const ask = async (id, ieee) => {
        await w.request({ transaction: id, action: "probe", ieeeAddr: ieee, count: 1 });
        return w.responses().at(-1);
    };
    assert.equal((await ask("r1", IEEE.sensor)).error, "Hall sensor is battery powered and sleeps; it cannot be probed");
    assert.match((await ask("r2", IEEE.coordinator)).error, /coordinator/);
    assert.equal((await ask("r3", IEEE.bulb)).error, "Lounge bulb is disabled");
    w.by("Stairs relay").interviewed = false;
    assert.equal((await ask("r4", IEEE.relay)).error, "Stairs relay has not been interviewed");
    // A mains device that reports itself as battery powered is refused too.
    w.by("Stairs relay").interviewed = true;
    w.by("Stairs relay").zh.powerSource = "Battery";
    assert.match((await ask("r5", IEEE.relay)).error, /battery powered/);
    assert.equal((await ask("r1", IEEE.sensor)).transaction, "r1");
    assert.equal(w.adapter.calls.length, 0);
    await w.ext.stop();
});

await test("probe: count is validated and a flood of probes is turned away", async () => {
    const w = world();
    pingVia(w, w.by("Kitchen plug"), { delay: 10 });
    await w.ext.start();
    await w.request({ transaction: "n1", action: "probe", ieeeAddr: IEEE.plug, count: 9 });
    assert.match(w.responses().at(-1).error, /count/);
    const first = [1, 2, 3, 4, 5, 6].map((i) => w.request({ transaction: `q${i}`, action: "probe", ieeeAddr: IEEE.plug, count: 1 }));
    await w.clock.until(Promise.all(first), 20);
    const replies = w.responses().filter((r) => r.transaction.startsWith("q"));
    assert.equal(replies.length, 6, "every request is answered");
    assert.equal(replies.filter((r) => /too many probes/.test(r.error ?? "")).length, 2);
    assert.equal(replies.filter((r) => r.results?.[0]?.ok).length, 4);
    await w.ext.stop();
});

/* ------------------------------------------------------------------ background probing */

function routers(w) {
    const conc = { now: 0, max: 0, log: [] };
    for (const name of ["Kitchen plug", "Stairs relay", "Lounge bulb"]) pingVia(w, w.by(name), { delay: 50, concurrency: conc });
    for (const d of w.list) if (d.zh.type !== "Router") d.zh.ping = () => assert.fail("only mains routers are probed");
    return conc;
}

await test("background probing: spread over the interval, one at a time, never battery devices", async () => {
    const w = world({ extra: { startDelayMs: 1000 } });
    const conc = routers(w);
    await w.ext.start();
    await w.clock.advance(1_000_000);
    assert.equal(conc.max, 1, "never two pings outstanding");
    const per = new Map();
    for (const { ieee, at } of conc.log) per.set(ieee, [...(per.get(ieee) ?? []), at]);
    assert.deepEqual([...per.keys()].sort(), [IEEE.plug, IEEE.relay, IEEE.bulb].sort());
    for (const times of per.values()) {
        for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= 299_000, `each device at most once per 300 s: ${times}`);
        assert.ok(times.length >= 3);
    }
    const firstThree = conc.log.slice(0, 3).map((x) => x.at);
    assert.ok(firstThree[1] - firstThree[0] >= 90_000 && firstThree[2] - firstThree[1] >= 90_000, `spread out: ${firstThree}`);
    await w.ext.stop();
});

await test("background probing: a recent organic round trip counts, so that device is skipped", async () => {
    const w = world({ extra: { startDelayMs: 1000 } });
    const conc = routers(w);
    await w.ext.start();
    await w.clock.advance(250_000); // every router probed once by now
    const plugProbesBefore = conc.log.filter((x) => x.ieee === IEEE.plug).length;
    await w.send(w.by("Kitchen plug"), [{ delay: 30, value: { data: 1 } }]); // real traffic at ~250 s
    const organicAt = w.clock.now;
    await w.clock.advance(600_000);
    const plugTimes = conc.log.filter((x) => x.ieee === IEEE.plug).map((x) => x.at);
    const next = plugTimes.find((t) => t > organicAt);
    assert.ok(next - organicAt >= 299_000, `next probe of the plug came ${(next - organicAt) / 1000} s after its last round trip`);
    assert.ok(plugProbesBefore >= 1);
    await w.ext.stop();
});

await test("background probing: paused while an on-demand probe runs, resumes afterwards", async () => {
    const w = world({ extra: { startDelayMs: 1000 } });
    const conc = routers(w);
    pingVia(w, w.by("Kitchen plug"), { delay: 3000, concurrency: conc });
    await w.ext.start();
    await w.clock.advance(500); // before the first background tick (1 s)
    const asked = w.request({ transaction: "d1", action: "probe", ieeeAddr: IEEE.plug, count: 3 });
    await w.clock.until(asked, 100);
    assert.equal(conc.max, 1, "background never overlapped the on-demand probe");
    const onDemandEnd = w.clock.now;
    assert.equal(conc.log.filter((x) => x.at < onDemandEnd).length, 3, "only the three requested pings ran meanwhile");
    await w.clock.advance(300_000);
    assert.ok(conc.log.some((x) => x.at > onDemandEnd), "background resumed");
    assert.equal(conc.max, 1);
    await w.ext.stop();
});

await test("probe: waited_ms reports how long a request stood behind a background probe", async () => {
    const w = world({ extra: { startDelayMs: 1000 } });
    const conc = { now: 0, max: 0, log: [] };
    for (const name of ["Kitchen plug", "Stairs relay", "Lounge bulb"]) pingVia(w, w.by(name), { delay: 3000, concurrency: conc });
    await w.ext.start();
    await w.clock.advance(1500); // the first background ping (3 s) left at 1 s
    assert.equal(conc.log.length, 1, "a background ping is in flight");
    const asked = w.request({ transaction: "wq1", action: "probe", ieeeAddr: IEEE.plug, count: 1 });
    await w.clock.until(asked, 100);
    const reply = w.responses().at(-1);
    assert.equal(reply.transaction, "wq1");
    assert.ok(reply.waited_ms >= 2400 && reply.waited_ms <= 2600, `waited ${reply.waited_ms} ms behind the background ping`);
    assert.equal(reply.results[0].ok, true);
    await w.ext.stop();
});

await test("background probing stays quiet for 15 s after a person's probe, so it never slips between their tests", async () => {
    const w = world({ extra: { startDelayMs: 1000 } });
    const conc = routers(w);
    await w.ext.start();
    const asked = w.request({ transaction: "qq1", action: "probe", ieeeAddr: IEEE.plug, count: 1 });
    await w.clock.until(asked, 10);
    const end = w.clock.now;
    assert.equal(conc.log.length, 1, "only the requested ping");
    await w.clock.advance(14_000);
    assert.equal(conc.log.length, 1, "the background tick due at 1 s was skipped");
    await w.clock.advance(300_000);
    assert.ok(conc.log.some((x) => x.at >= end + 15_000), "background resumed after the quiet spell");
    await w.ext.stop();
});

await test("background probing can be switched off and back on", async () => {
    const w = world({ extra: { startDelayMs: 1000 } });
    const conc = routers(w);
    await w.ext.start();
    await w.request({ transaction: "b1", action: "config", background: false });
    await w.clock.advance(900_000);
    assert.equal(conc.log.length, 0);
    await w.request({ transaction: "b2", action: "config", background: true });
    await w.clock.advance(900_000);
    assert.ok(conc.log.length >= 3);
    await w.ext.stop();
});

await test("stop() cancels every timer, and a probe still in flight finishes without effect", async () => {
    const w = world({ extra: { startDelayMs: 1000 } });
    const conc = routers(w);
    await w.ext.start();
    await w.clock.advance(1010); // the first background ping is now on the wire
    assert.equal(conc.now, 1);
    await w.ext.stop();
    assert.equal(w.clock.timers.filter((t) => t.at > w.clock.now + 100).length, 0, "no window or probe timer left");
    await w.clock.advance(5000);
    assert.equal(conc.now, 0);
    assert.equal(w.clock.timers.length, 0, "a finished probe does not re-arm anything");
    assert.equal(w.windows().length, 0);
    assert.deepEqual(unhandled, []);
});

/* ------------------------------------------------------------------ wake-up test */
//
// The test sits on a live network, so most of what follows is about what it must NOT
// do. Each hard limit in the contract (Addendum 2) has its own test below.

/** A ZCL frame: frame control, [manufacturer code], TSN, command, two payload bytes. */
function zcl({ tsn, cmd = 0x0a, fc = 0x18, manufacturer = null, body = [0, 0] }) {
    const head = manufacturer === null ? [fc] : [fc | 0x04, manufacturer & 0xff, manufacturer >> 8];
    return [...head, tsn, cmd, ...body];
}

/** Give a device a herdsman-shaped `read` that goes through the adapter's send path, like the real one. */
function readable(w, device) {
    const ask = { calls: [], delay: 466, fail: null, tsn: 0 };
    const endpoint = device.zh.endpoints[0];
    endpoint.inputClusters = [0];
    endpoint.read = async (cluster, attributes, options) => {
        ask.calls.push({ cluster, attributes, options, at: w.clock.now });
        w.adapter.script.push(ask.fail ? { delay: ask.delay, error: ask.fail } : { delay: ask.delay, value: { data: 1 } });
        const frame = { cluster: { ID: 0 }, command: { ID: 0, name: "read" }, header: { transactionSequenceNumber: ++ask.tsn }, payload: [{ attrId: 0 }] };
        return await w.adapter.sendZclFrameToEndpoint(device.ieeeAddr, device.zh.networkAddress, 1, frame, options.timeout, false, options.disableRecovery);
    };
    return ask;
}

const wakeArm = async (w, body = {}) => {
    await w.request({ transaction: "w1", action: "wake_probe", ieeeAddr: IEEE.sensor, ...body });
    return w.responses().at(-1);
};
const wakeEvents = (w, transaction = "w1") =>
    w.responses()
        .filter((r) => r.transaction === transaction)
        .map(({ transaction: _ignored, ...rest }) => rest);
const samples = (w) => wakeEvents(w).filter((e) => e.event === "sample");
const dones = (w) => wakeEvents(w).filter((e) => e.event === "done");
/** The sensor says something of its own (a temperature report on cluster 6 by default). */
const heard = async (w, over = {}) => {
    w.report(0x2222, { data: zcl({ tsn: 9 }), ...over });
    await flush(); // let the extension's microtask (the question) run before the clock moves
};
const snap = async (w) => {
    await w.request({ transaction: "f", action: "flush" });
    return w.windows().at(-1);
};

await eachMode("wake-up test: arming sends nothing; the device's own report gets ONE read with the safe options, kept apart from round trips", async (raw) => {
    const w = world({ raw });
    const ask = readable(w, w.by("Hall sensor"));
    await w.ext.start();
    const armed = await wakeArm(w);
    assert.deepEqual(armed, { transaction: "w1", event: "armed", ieeeAddr: IEEE.sensor, name: "Hall sensor", count: 3, wait_s: 600 });
    await w.clock.advance(30_000);
    assert.equal(ask.calls.length, 0, "armed, but nothing is sent");
    assert.equal(w.adapter.calls.length, 0);
    const t0 = w.clock.now;
    await heard(w);
    await flush();
    assert.equal(ask.calls.length, 1, "asked in direct reaction, before the clock moved");
    assert.equal(ask.calls[0].at, t0);
    assert.equal(ask.calls[0].cluster, "genBasic");
    assert.deepEqual(ask.calls[0].attributes, ["zclVersion"]);
    assert.deepEqual(ask.calls[0].options, { disableRecovery: true, sendPolicy: "immediate", timeout: 4000 });
    await w.clock.advance(1000);
    assert.deepEqual(wakeEvents(w).at(-1), { event: "sample", index: 1, ok: true, ms: 466, trigger: "0x0006/report" });
    assert.equal(w.adapter.calls.length, 1);
    assert.equal(w.adapter.calls[0].ieee, IEEE.sensor, "nothing is ever sent to another device");
    const win = await snap(w);
    const dev = win.devices[IEEE.sensor];
    assert.equal(dev.rt, undefined, "a wake-up answer is not a round trip, so it cannot raise a delivery flag");
    assert.equal(dev.rx.n, 1);
    assert.equal(dev.wake.n, 1);
    assert.equal(dev.wake.fail, 0);
    assert.equal(dev.wake.max, 466);
    assert.equal(dev.wake.last, 466);
    assert.equal(typeof dev.wake.last_at, "number");
    assert.equal(Object.values(dev.wake.h).reduce((a, b) => a + b, 0), 1);
    assert.equal(win.caps.wake, true);
    await w.ext.stop();
});

await test("wake-up test: only a fresh, unicast message FROM the armed device makes a question", async () => {
    const w = world({ raw: true });
    const ask = readable(w, w.by("Hall sensor"));
    await w.ext.start();
    await wakeArm(w);
    for (const nwk of [0x1111, 0x3333, 0x4444]) w.report(nwk, { data: zcl({ tsn: 3 }) }); // other devices
    await heard(w, { broadcast: 1 });
    await heard(w, { groupid: 0x0102 });
    await heard(w, { cluster: 0x0021 }); // Green Power
    await heard(w, { cluster: 0x0019 }); // OTA
    for (const cmd of [0x01, 0x04, 0x07, 0x09, 0x0b, 0x0d, 0x10, 0x12, 0x14, 0x16]) await heard(w, { data: zcl({ tsn: 5, cmd }) }); // global responses
    await heard(w, { data: zcl({ tsn: 5, fc: 0x1a }) }); // reserved frame types
    await heard(w, { data: zcl({ tsn: 5, fc: 0x1b }) });
    await heard(w, { data: [0x18, 1] }); // truncated
    await heard(w, { data: [] });
    await w.clock.advance(1000);
    assert.equal(ask.calls.length, 0);
    assert.equal(w.adapter.calls.length, 0);
    await w.clock.advance(120_000); // and time passing on its own never asks either
    assert.equal(ask.calls.length, 0);
    await heard(w, { data: zcl({ tsn: 6, fc: 0x19, cmd: 0x01 }), cluster: 0x0006 }); // a button press: cluster-specific
    await w.clock.advance(1000);
    assert.equal(ask.calls.length, 1, "and a real message does ask");
    assert.equal(samples(w)[0].trigger, "0x0006/command-0x01");
    await w.ext.stop();
});

await eachMode("wake-up test: at most 3 questions, at least 20 s apart, then it ends by itself", async (raw) => {
    const w = world({ raw });
    const ask = readable(w, w.by("Hall sensor"));
    await w.ext.start();
    await wakeArm(w);
    const t0 = w.clock.now;
    await heard(w);
    await w.clock.advance(10_000);
    await heard(w);
    await w.clock.advance(9_999); // t0 + 19.999 s
    await heard(w);
    await w.clock.advance(0);
    assert.equal(ask.calls.length, 1, "a message 1 ms too early is not a reason to ask");
    await w.clock.advance(1); // exactly 20 s after the first question
    await heard(w);
    await w.clock.advance(100);
    assert.equal(ask.calls.length, 2);
    assert.equal(ask.calls[1].at - ask.calls[0].at, 20_000);
    assert.equal(ask.calls[0].at, t0);
    await w.clock.advance(19_899); // 19.999 s after the second question
    await heard(w);
    await w.clock.advance(0);
    assert.equal(ask.calls.length, 2);
    await w.clock.advance(1);
    await heard(w);
    await w.clock.advance(1000);
    assert.equal(ask.calls.length, 3);
    assert.equal(dones(w).length, 1);
    assert.equal(dones(w)[0].reason, "complete");
    assert.deepEqual(dones(w)[0].results.map((r) => r.index), [1, 2, 3]);
    await heard(w);
    await w.clock.advance(60_000);
    await heard(w);
    await w.clock.advance(60_000);
    assert.equal(ask.calls.length, 3, "never a fourth question");
    assert.equal(dones(w).length, 1);
    assert.deepEqual([...new Set(w.adapter.calls.map((c) => c.ieee))], [IEEE.sensor]);
    await w.ext.stop();
});

await test("wake-up test: `count` is honoured", async () => {
    const w = world();
    const ask = readable(w, w.by("Hall sensor"));
    await w.ext.start();
    assert.equal((await wakeArm(w, { count: 1 })).count, 1);
    await heard(w);
    await w.clock.advance(1000);
    assert.equal(ask.calls.length, 1);
    assert.equal(dones(w)[0].reason, "complete");
    assert.equal(dones(w)[0].results.length, 1);
    await heard(w);
    await w.clock.advance(30_000);
    assert.equal(ask.calls.length, 1);
    await w.ext.stop();
});

await eachMode("wake-up test: the device's answer to our question never triggers another question", async (raw) => {
    const w = world({ raw });
    const ask = readable(w, w.by("Hall sensor"));
    await w.ext.start();
    await wakeArm(w);
    await heard(w);
    await w.clock.advance(1000);
    assert.equal(ask.calls.length, 1);
    await w.clock.advance(25_000); // well past the 20 s spacing
    // What a real answer looks like on the air: read response (0x01), default response
    // (0x0b), and a cluster frame carrying OUR sequence number (1).
    w.report(0x2222, { data: zcl({ tsn: 1, cmd: 0x01 }), cluster: 0 });
    w.report(0x2222, { data: zcl({ tsn: 1, cmd: 0x0b }), cluster: 0 });
    w.report(0x2222, { data: zcl({ tsn: 1, cmd: 0x00, fc: 0x19 }), cluster: 0 });
    await w.clock.advance(1000);
    assert.equal(ask.calls.length, 1);
    await heard(w);
    await w.clock.advance(1000);
    assert.equal(ask.calls.length, 2, "while the device's own message does");
    await w.ext.stop();
});

await test("wake-up test: one question in flight; a silent adapter is cut off after 6 s and its late answer is dropped", async () => {
    const w = world();
    const ask = readable(w, w.by("Hall sensor"));
    ask.delay = 100_000; // the adapter answers after 100 s
    await w.ext.start();
    await wakeArm(w, { wait_s: 900 });
    await heard(w);
    await w.clock.advance(5_999);
    assert.equal(samples(w).length, 0);
    await w.clock.advance(1);
    assert.equal(samples(w).length, 1);
    assert.equal(samples(w)[0].ok, false);
    assert.equal(samples(w)[0].error, "no_answer");
    assert.match(samples(w)[0].message, /Timeout/);
    await w.clock.advance(20_000); // 26 s: spacing allows another question, but the first read is still outstanding
    await heard(w);
    await w.clock.advance(1000);
    assert.equal(ask.calls.length, 1, "never two reads at once");
    await w.clock.advance(80_000); // the old read finally succeeds
    assert.equal(samples(w).length, 1, "a late answer adds nothing");
    ask.delay = 466;
    await heard(w);
    await w.clock.advance(1000);
    assert.equal(ask.calls.length, 2);
    assert.deepEqual(samples(w).map((s) => [s.index, s.ok]), [[1, false], [2, true]]);
    await snap(w);
    const mine = w.windows().map((x) => x.devices[IEEE.sensor]).filter(Boolean);
    assert.ok(mine.every((d) => d.rt === undefined));
    assert.equal(mine.reduce((a, d) => a + (d.wake?.n ?? 0), 0), 1);
    assert.equal(mine.reduce((a, d) => a + (d.wake?.fail ?? 0), 0), 1);
    await w.ext.stop();
});

await test("wake-up test: a failed question is not repeated; busy is told apart from silence; no answers end the test early", async () => {
    const w = world();
    const ask = readable(w, w.by("Hall sensor"));
    await w.ext.start();
    await wakeArm(w);
    ask.delay = 30;
    ask.fail = new Error("Data request failed with error: 'MAC_NO_ACK' (0xe9)");
    await heard(w);
    await w.clock.advance(1000);
    assert.equal(ask.calls.length, 1);
    assert.equal(w.adapter.calls.length, 1, "no retry, no second attempt");
    assert.equal(w.adapter.calls[0].responseAttempt, 0);
    assert.deepEqual(samples(w)[0], { event: "sample", index: 1, ok: false, error: "no_answer", message: "Data request failed with error: 'MAC_NO_ACK' (0xe9)", trigger: "0x0006/report" });
    await w.clock.advance(20_000);
    ask.fail = new Error("Data request failed with error: 'MAC_CHANNEL_ACCESS_FAILURE' (0xe1)");
    await heard(w);
    await w.clock.advance(1000);
    assert.equal(samples(w)[1].error, "other", "a busy radio is not the device's silence");
    await w.clock.advance(20_000);
    ask.fail = null;
    await heard(w);
    await w.clock.advance(1000);
    assert.equal(dones(w)[0].reason, "complete", "an answer or a non-silence in between resets the early stop");
    assert.deepEqual(dones(w)[0].results.map((r) => r.ok), [false, false, true]);
    const dev = (await snap(w)).devices[IEEE.sensor];
    assert.equal(dev.rt, undefined);
    assert.equal(dev.wake.fail, 2);
    assert.equal(dev.wake.n, 1);
    await w.ext.stop();
});

await test("wake-up test: three questions in a row without an answer end it as no_answer", async () => {
    const w = world();
    const ask = readable(w, w.by("Hall sensor"));
    ask.delay = 30;
    ask.fail = new Error("Timeout - 0x00158d00000000b2 - 1 - 0 - 0 - 0 after 4000ms");
    await w.ext.start();
    await wakeArm(w);
    for (let i = 0; i < 3; i++) {
        await heard(w);
        await w.clock.advance(20_000);
    }
    assert.equal(ask.calls.length, 3);
    assert.equal(dones(w).length, 1);
    assert.equal(dones(w)[0].reason, "no_answer");
    assert.deepEqual(dones(w)[0].results.map((r) => r.error), ["no_answer", "no_answer", "no_answer"]);
    await heard(w);
    await w.clock.advance(30_000);
    assert.equal(ask.calls.length, 3);
    await w.ext.stop();
});

await test("wake-up test: it ends at the deadline (default 600 s, `wait_s` otherwise) and then nothing is asked", async () => {
    const w = world();
    const ask = readable(w, w.by("Hall sensor"));
    await w.ext.start();
    await wakeArm(w, { wait_s: 60 });
    await w.clock.advance(59_999);
    assert.equal(dones(w).length, 0);
    await w.clock.advance(1);
    assert.deepEqual(dones(w), [{ event: "done", reason: "deadline", results: [] }]);
    await heard(w);
    await w.clock.advance(1000);
    assert.equal(ask.calls.length, 0);
    const again = await wakeArm(w, { transaction: "w2" });
    assert.equal(again.event, "armed");
    assert.equal(again.wait_s, 600);
    await w.clock.advance(599_999);
    assert.equal(dones(w).length, 1, "only the first test has ended");
    await w.clock.advance(1);
    assert.equal(w.responses().filter((r) => r.event === "done").length, 2);
    await w.ext.stop();
});

await test("wake-up test: cancel ends it, a question in flight is dropped, a new one waits for the adapter to settle", async () => {
    const w = world();
    const ask = readable(w, w.by("Hall sensor"));
    ask.delay = 3000;
    await w.ext.start();
    await wakeArm(w);
    await heard(w);
    await w.clock.advance(1000);
    await w.request({ transaction: "c1", action: "wake_cancel" });
    assert.deepEqual(w.responses().at(-1), { transaction: "c1", cancelled: true });
    assert.deepEqual(dones(w), [{ event: "done", reason: "cancelled", results: [] }]);
    await w.request({ transaction: "c2", action: "wake_cancel" });
    assert.deepEqual(w.responses().at(-1), { transaction: "c2", cancelled: false });
    assert.equal(dones(w).length, 1);
    assert.match((await wakeArm(w, { transaction: "w2" })).error, /has not finished yet/);
    await w.clock.advance(3000);
    assert.equal(samples(w).length, 0, "the answer that arrives after the cancel is dropped");
    await heard(w);
    await w.clock.advance(30_000);
    assert.equal(ask.calls.length, 1, "nothing is armed any more");
    assert.equal((await snap(w)).devices[IEEE.sensor].wake, undefined);
    assert.equal((await wakeArm(w, { transaction: "w3" })).event, "armed");
    await w.ext.stop();
});

await test("wake-up test: stop() ends it and leaves no timer or hook behind", async () => {
    const w = world();
    const ask = readable(w, w.by("Hall sensor"));
    ask.delay = 3000;
    await w.ext.start();
    await wakeArm(w);
    await heard(w);
    await w.clock.advance(500);
    await w.ext.stop();
    assert.deepEqual(dones(w), [{ event: "done", reason: "cancelled", results: [] }]);
    await w.clock.advance(10_000);
    assert.equal(samples(w).length, 0);
    assert.equal(w.clock.timers.length, 0);
    await heard(w);
    await w.clock.advance(30_000);
    assert.equal(ask.calls.length, 1);
    assert.equal(w.windows().length, 0);
    assert.deepEqual(unhandled, []);
});

await test("wake-up test: a newer copy of the extension retires the old copy's test", async () => {
    const w = world();
    const ask = readable(w, w.by("Hall sensor"));
    const a = w.create();
    await a.start();
    await wakeArm(w);
    const bBus = new FakeBus();
    const b = new Timing(w.zigbee, w.mqtt, {}, () => {}, bBus, () => {}, () => {}, () => {}, { get: () => ({ mqtt: { base_topic: "zigbee2mqtt" } }) }, { info() {}, warning() {}, debug() {}, error() {} }, {
        now: w.clock.monotonic,
        wall: w.clock.wall,
        setTimeout: w.clock.setTimeout,
        clearTimeout: w.clock.clearTimeout,
        loopMonitor: () => ({ enable() {}, disable() {}, reset() {}, percentile: () => 0, max: 0 }),
        startDelayMs: 1e9,
    });
    await b.start();
    assert.deepEqual(dones(w), [{ event: "done", reason: "cancelled", results: [] }]);
    await heard(w);
    await w.clock.advance(30_000);
    assert.equal(ask.calls.length, 0);
    await b.stop();
    await a.stop();
});

await test("wake-up test: the device leaving ends it (leave event, removal event, or gone from the device list)", async () => {
    for (const how of ["leave", "removed", "housekeeping"]) {
        const w = world();
        const ask = readable(w, w.by("Hall sensor"));
        await w.ext.start();
        await wakeArm(w);
        if (how === "leave") await w.bus.emit("leave", { ieeeAddr: IEEE.sensor });
        else if (how === "removed") await w.bus.emit("removed", { id: IEEE.sensor });
        else {
            w.list.splice(w.list.indexOf(w.by("Hall sensor")), 1);
            await w.clock.advance(60_000);
        }
        assert.deepEqual(dones(w), [{ event: "done", reason: "left", results: [] }], how);
        await heard(w);
        await w.clock.advance(1000);
        assert.equal(ask.calls.length, 0, how);
        await w.ext.stop();
    }
});

await test("wake-up test: only end devices, only one at a time, with plain refusals; nothing is sent for a refusal", async () => {
    const w = world();
    const ask = readable(w, w.by("Hall sensor"));
    const more = (name, ieee, nwk, opts = {}) => {
        const d = makeDevice(w.adapter, { ieee, nwk, name, type: "EndDevice", powerSource: "Battery", ...opts });
        w.list.push(d);
        return d;
    };
    readable(w, more("Second sensor", "0x00158d00000000e5", 0x5555));
    readable(w, more("Off sensor", "0x00158d00000000e6", 0x5556, { disabled: true }));
    readable(w, more("New sensor", "0x00158d00000000e7", 0x5557, { interviewed: false }));
    more("Mute sensor", "0x00158d00000000e8", 0x5558); // no `read` on its endpoint
    await w.ext.start();
    const refused = async (body) => {
        const reply = await wakeArm(w, body);
        assert.equal(reply.event, undefined, JSON.stringify(body));
        return reply.error;
    };
    assert.match(await refused({ ieeeAddr: IEEE.plug }), /Kitchen plug is mains powered and always awake \(Router\); use the normal probe instead/);
    assert.match(await refused({ ieeeAddr: IEEE.coordinator }), /coordinator/);
    assert.match(await refused({ ieeeAddr: "0x00158d00000000ff" }), /not a known device/);
    assert.match(await refused({ ieeeAddr: "nope" }), /not an ieee address/);
    assert.equal(await refused({ ieeeAddr: "0x00158d00000000e6" }), "Off sensor is disabled");
    assert.equal(await refused({ ieeeAddr: "0x00158d00000000e7" }), "New sensor has not been interviewed");
    assert.match(await refused({ ieeeAddr: "0x00158d00000000e8" }), /cannot be asked on this adapter/);
    for (const count of [0, 4, 1.5, "2", null, -1]) assert.match(await refused({ count }), /count must be a whole number from 1 to 3/, `count ${count}`);
    for (const wait_s of [59, 59.9, 901, "600", null, 0, -5]) assert.match(await refused({ wait_s }), /wait_s must be a number of seconds from 60 to 900/, `wait_s ${wait_s}`);
    await heard(w);
    await w.clock.advance(60_000);
    assert.equal(ask.calls.length, 0, "no refusal armed anything");
    assert.equal(w.adapter.calls.length, 0);
    // The accepted edges.
    assert.equal((await wakeArm(w, { wait_s: 60, count: 1 })).event, "armed");
    assert.match(await refused({ ieeeAddr: "0x00158d00000000e5", transaction: "w2" }), /Hall sensor is already being tested; only one battery device can be tested at a time/);
    assert.match(await refused({ transaction: "w3" }), /already being tested/);
    await w.request({ action: "wake_cancel" });
    assert.equal((await wakeArm(w, { wait_s: 900, count: 3 })).wait_s, 900);
    await w.ext.stop();
});

await test("wake-up test: background probing of mains devices is paused while it is armed, and resumes after", async () => {
    const w = world({ extra: { startDelayMs: 1000 } });
    const conc = routers(w);
    readable(w, w.by("Hall sensor"));
    await w.ext.start();
    await w.clock.advance(500); // before the first background tick
    await wakeArm(w, { wait_s: 900 });
    await w.clock.advance(600_000);
    assert.equal(conc.log.length, 0, "no background ping while armed");
    await w.request({ transaction: "c1", action: "wake_cancel" });
    await w.clock.advance(300_000);
    assert.ok(conc.log.length >= 3, "background probing is back");
    await w.ext.stop();
});

await test("wake-up test: windows carry `wake` only for a device that has some, and caps.wake says whether it is possible", async () => {
    const w = world();
    await w.ext.start();
    await heard(w);
    const win = await snap(w);
    assert.equal(win.caps.wake, false, "no device can be read");
    assert.equal(win.devices[IEEE.sensor].wake, undefined);
    assert.equal((await wakeArm(w)).error, "Hall sensor cannot be asked on this adapter");
    readable(w, w.by("Hall sensor")); // a readable device appears after the start
    assert.equal((await snap(w)).caps.wake, true);
    await w.ext.stop();
});

/* ------------------------------------------------------------------ report numbering */

const feed = (w, nwk, tsns, over = {}) => {
    for (const tsn of tsns) w.report(nwk, { data: zcl({ tsn }), ...over });
};
/** Everything counted for a device over all published windows plus the open one. */
const seqTotal = async (w, ieee = IEEE.sensor) => {
    await w.request({ transaction: "f", action: "flush" });
    const total = { ok: 0, repeat: 0, gap: 0, missed: 0, other: 0 };
    for (const win of w.windows()) for (const [k, v] of Object.entries(win.devices[ieee]?.rx?.seq ?? {})) total[k] += v;
    return total;
};

await test("report numbering: a clean counter with one gap", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    feed(w, 0x2222, [10, 11, 12, 13, 14, 15, 18, 19, 20]);
    assert.deepEqual(await seqTotal(w), { ok: 7, repeat: 0, gap: 1, missed: 2, other: 0 });
    const win = w.windows().at(-1);
    assert.equal(win.devices[IEEE.sensor].rx.n, 9, "rx.n still counts every frame");
    assert.equal(win.caps.seq, true);
    await w.ext.stop();
});

await test("report numbering: the counter wraps from 255 to 0", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    feed(w, 0x2222, [253, 254, 255, 0, 1, 3]);
    assert.deepEqual(await seqTotal(w), { ok: 4, repeat: 0, gap: 1, missed: 1, other: 0 });
    await w.ext.stop();
});

await test("report numbering: a repeated frame is a repeat, not a gap, and does not move the counter", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    feed(w, 0x2222, [5, 6, 6, 7, 7, 7, 8]);
    assert.deepEqual(await seqTotal(w), { ok: 3, repeat: 3, gap: 0, missed: 0, other: 0 });
    await w.ext.stop();
});

await test("report numbering: a gap of 16 is lost frames, 17 or a step back is another counter", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    feed(w, 0x2222, [10, 26]); // +16: 15 missed
    feed(w, 0x2222, [43]); // +17
    feed(w, 0x2222, [42]); // -1
    assert.deepEqual(await seqTotal(w), { ok: 0, repeat: 0, gap: 1, missed: 15, other: 2 });
    await w.ext.stop();
});

await test("report numbering: a device whose numbers are random shows up as `other`, not as missed frames", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    const rng = mulberry32(7);
    feed(w, 0x2222, Array.from({ length: 200 }, () => Math.floor(rng() * 256)));
    const c = await seqTotal(w);
    assert.equal(c.ok + c.repeat + c.gap + c.other, 199);
    assert.ok(c.other >= 150 && c.ok <= 5, JSON.stringify(c));
    await w.ext.stop();
});

await test("report numbering: a restarted device (counter jumps back) is one `other`, then counts on", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    feed(w, 0x2222, [200, 201, 202, 203, 204, 205, 206, 207, 208, 209, 210, 3, 4, 5]);
    assert.deepEqual(await seqTotal(w), { ok: 12, repeat: 0, gap: 0, missed: 0, other: 1 });
    await w.ext.stop();
});

await test("report numbering: two endpoints of one device count independently", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    for (const [ep, tsn] of [[1, 10], [2, 100], [1, 11], [2, 101], [1, 12], [2, 103]]) w.report(0x2222, { srcEp: ep, data: zcl({ tsn }) });
    assert.deepEqual(await seqTotal(w), { ok: 3, repeat: 0, gap: 1, missed: 1, other: 0 });
    await w.ext.stop();
});

await test("report numbering: at most 16 endpoints per device are followed", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    for (let ep = 1; ep <= 20; ep++) w.report(0x2222, { srcEp: ep, data: zcl({ tsn: 1 }) });
    for (let ep = 1; ep <= 20; ep++) w.report(0x2222, { srcEp: ep, data: zcl({ tsn: 2 }) });
    assert.equal((await seqTotal(w)).ok, 16);
    await w.ext.stop();
});

await test("report numbering: manufacturer-specific frames carry the TSN after the 2-byte code", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    // 0x115f has a low byte of 0x5f: reading the TSN from the wrong place would give 95.
    for (const [tsn, manufacturer] of [[10, null], [11, 0x115f], [12, null], [13, 0x1234], [14, 0x115f]]) w.report(0x2222, { data: zcl({ tsn, manufacturer }) });
    assert.deepEqual(await seqTotal(w), { ok: 4, repeat: 0, gap: 0, missed: 0, other: 0 });
    w.report(0x2222, { data: [0x1c, 0x5f, 0x11, 15] }); // truncated: no command byte, so not a frame we can use
    assert.deepEqual(await seqTotal(w), { ok: 4, repeat: 0, gap: 0, missed: 0, other: 0 });
    await w.ext.stop();
});

await test("report numbering: the first frame, and the first after 30 minutes of silence, only seed the counter", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    feed(w, 0x2222, [10]);
    assert.equal((await seqTotal(w)).ok, 0);
    assert.equal(w.windows().at(-1).devices[IEEE.sensor].rx.seq, undefined, "a window with nothing counted has no `seq`");
    await w.clock.advance(29 * 60_000);
    feed(w, 0x2222, [11]); // 29 minutes: still the same counter
    await w.clock.advance(31 * 60_000);
    feed(w, 0x2222, [200]); // 31 minutes: a new start, not 189 lost frames
    feed(w, 0x2222, [201]);
    assert.deepEqual(await seqTotal(w), { ok: 2, repeat: 0, gap: 0, missed: 0, other: 0 });
    await w.ext.stop();
});

await test("report numbering: broadcasts, group frames, Green Power and truncated frames are not counted", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    feed(w, 0x2222, [10]);
    feed(w, 0x2222, [99], { broadcast: 1 });
    feed(w, 0x2222, [98], { groupid: 5 });
    feed(w, 0x2222, [97], { cluster: 0x0021 });
    w.report(0x2222, { data: [0x18, 1] });
    w.report(0x2222, { data: zcl({ tsn: 96, fc: 0x1a }) });
    feed(w, 0x2222, [11]);
    assert.deepEqual(await seqTotal(w), { ok: 1, repeat: 0, gap: 0, missed: 0, other: 0 });
    assert.equal(w.windows().at(-1).devices[IEEE.sensor].rx.n, 7, "every frame still counts as received");
    await w.ext.stop();
});

await test("report numbering: answers to requests (global responses) are not counted, but a device's write-without-response is", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    feed(w, 0x2222, [10]);
    for (const cmd of [0x01, 0x04, 0x07, 0x09, 0x0b, 0x0d, 0x10, 0x12, 0x14, 0x16]) w.report(0x2222, { data: zcl({ tsn: 200, cmd }) });
    feed(w, 0x2222, [11]);
    w.report(0x2222, { data: zcl({ tsn: 12, cmd: 0x05 }) });
    feed(w, 0x2222, [13]);
    assert.deepEqual(await seqTotal(w), { ok: 3, repeat: 0, gap: 0, missed: 0, other: 0 });
    await w.ext.stop();
});

await test("report numbering: a cluster frame that answers OUR request carries our TSN and is skipped, once, for 30 s", async () => {
    const w = world({ raw: true });
    await w.ext.start();
    const plug = w.by("Kitchen plug");
    const frame = (tsn) => ({ cluster: { ID: 6 }, command: { ID: 2, name: "toggle" }, header: { transactionSequenceNumber: tsn }, payload: [] });
    const answer = (tsn) => w.report(0x1111, { data: zcl({ tsn, cmd: 0x00, fc: 0x19 }), cluster: 6 });
    feed(w, 0x1111, [10]);
    await w.send(plug, [{ delay: 30, value: { data: 1 } }], { frame: frame(77) });
    answer(77);
    feed(w, 0x1111, [11]);
    assert.deepEqual(await seqTotal(w, IEEE.plug), { ok: 1, repeat: 0, gap: 0, missed: 0, other: 0 });
    answer(77); // the same number again is not ours any more
    assert.equal((await seqTotal(w, IEEE.plug)).other, 1);
    await w.send(plug, [{ delay: 30, value: { data: 1 } }], { frame: frame(90) });
    await w.clock.advance(31_000);
    answer(90); // too late to be an answer (77 -> 90 is a gap)
    const c = await seqTotal(w, IEEE.plug);
    assert.equal(c.other + c.gap, 2);
    await w.ext.stop();
});

await test("report numbering: without the raw stream nothing is counted and caps.seq is false", async () => {
    const w = world({ raw: false });
    await w.ext.start();
    feed(w, 0x2222, [10, 11, 12]);
    const win = await snap(w);
    assert.equal(win.caps.seq, false);
    assert.equal(win.devices[IEEE.sensor].rx.n, 3);
    assert.equal(win.devices[IEEE.sensor].rx.seq, undefined);
    await w.ext.stop();
});


/* ------------------------------------------------------------------ ZeroStack coordinator telemetry */

const hexOf = (buffer) => Buffer.from(buffer).toString("hex");

/** herdsman's AsyncMutex, as far as the extension relies on it: one job at a time, in order. */
class FakeQueue {
    tail = Promise.resolve();
    running = 0;
    maxRunning = 0;
    run(fn) {
        const job = this.tail.then(async () => {
            this.running++;
            this.maxRunning = Math.max(this.maxRunning, this.running);
            try {
                return await fn();
            } finally {
                this.running--;
            }
        });
        this.tail = job.catch(() => {});
        return job;
    }
}

function topoEntry({ nwk, ieee, lastHop = nwk, rssi = -60, lqi = 200, hops = 1, kind = 1, age = 5 }) {
    const d = Buffer.alloc(18);
    d.writeUInt16LE(nwk, 0);
    Buffer.from(ieee.slice(2), "hex").reverse().copy(d, 2);
    d.writeUInt16LE(lastHop, 10);
    d.writeInt8(rssi, 12);
    d[13] = lqi;
    d[14] = hops;
    d[15] = kind;
    d.writeUInt16LE(age, 16);
    return d;
}

function topoPage({ status = 0, generation = 1, next = 0xffff, entries = [] }) {
    const head = Buffer.alloc(6);
    head[0] = status;
    head.writeUInt16LE(generation, 1);
    head.writeUInt16LE(next, 3);
    head[5] = entries.length;
    return Buffer.concat([head, ...entries]);
}

function extConfirm({ status = 0, dst, macRetries = 0, rssi = -50, lqi = 200, aps = 0 }) {
    const d = Buffer.alloc(10);
    d[0] = status;
    d[1] = 1;
    d[2] = 7;
    d.writeUInt16LE(dst, 3);
    d[6] = macRetries;
    d.writeInt8(rssi === "none" ? 0x7f : rssi, 7);
    d[8] = lqi;
    d[9] = aps;
    return unpi(0x44, 0x80, d);
}

/**
 * A ZStack znp as the extension meets it: a class with a prototype `onFrame` that the
 * real parser calls through `this`, an AsyncMutex `queue`, a `transport` with `write`,
 * and a pretend SMLIGHT coordinator behind `transport.write` (scripted by `coord`).
 */
class FakeZnp extends EventEmitter {
    constructor(clock, coord) {
        super();
        this.clock = clock;
        this.coord = coord;
        this.queue = new FakeQueue();
        this.herdsman = []; // frames herdsman's parser was given
        this.requests = [];
        this.transport = new EventEmitter();
        this.transport.isOpen = true;
        this.transport.write = (buffer) => this.#write(Buffer.from(buffer));
        // herdsman's own "data" listener: cut the stream into frames, call `this.onFrame`.
        this.transport.on("data", (chunk) => {
            let pos = 0;
            while (pos + 5 <= chunk.length && chunk[pos] === 0xfe) {
                const length = chunk[pos + 1];
                const end = pos + length + 5;
                if (end > chunk.length) break;
                this.onFrame(chunk.subarray(pos, end), length, 4 + length);
                pos = end;
            }
        });
    }
    onFrame(buffer, dataLength, fcsPosition) {
        this.herdsman.push({ buffer: Buffer.from(buffer), dataLength, fcsPosition });
    }
    request(subsystem, command, payload) {
        this.requests.push({ subsystem, command, payload });
        return this.queue.run(async () => ({ payload: { capabilities: this.coord.caps } }));
    }
    #write(buffer) {
        const coord = this.coord;
        coord.writes.push({ hex: hexOf(buffer), queued: this.queue.running > 0, at: this.clock.now });
        const reply = (cmd1, data) => queueMicrotask(() => this.transport.emit("data", unpi(0x61, cmd1, data)));
        if (buffer[0] === 0x00) {
            coord.onCobs?.();
            return;
        }
        if (buffer[0] !== 0xfe || buffer[2] !== 0x21) return;
        const cmd1 = buffer[3];
        if (coord.silent.has(cmd1)) return;
        if (cmd1 === 0x73) {
            const want = buffer[5];
            if (want & 0x05) coord.violations.push(want);
            const have = coord.grant !== null ? coord.grant : want & coord.supported;
            if (coord.capsReply) return reply(cmd1, coord.capsReply(have));
            const out = Buffer.alloc(11);
            out[0] = 0;
            out[1] = 1;
            out[2] = have;
            out.writeUInt16LE(766, 3);
            out.writeUInt16LE(coord.nodes, 5);
            out.writeUInt32LE(coord.features, 7);
            reply(cmd1, out);
        } else if (cmd1 === 0x72) {
            const cursor = buffer[4] | (buffer[5] << 8);
            coord.cursors.push(cursor);
            reply(cmd1, coord.topo(cursor, coord.cursors.length));
        } else if (cmd1 === 0x74) {
            reply(cmd1, coord.dup(buffer[4]));
        }
    }
}

/** A world whose adapter has the fake znp, plus the pretend coordinator. */
function zsWorld({ coord: overrides = {}, withGroup = true } = {}) {
    const w = world({ raw: true });
    const coord = {
        caps: 0x2000 | 0x0001,
        supported: 0x2a,
        features: 0x0100 | 0x08 | 0x02,
        nodes: 250,
        grant: null,
        capsReply: null,
        silent: new Set(),
        writes: [],
        violations: [],
        cursors: [],
        topo: () => topoPage({}),
        dup: () => Buffer.from([0, 0, 0, 0]),
        onCobs: null,
        ...overrides,
    };
    const znp = new FakeZnp(w.clock, coord);
    w.adapter.znp = znp;
    if (withGroup) {
        w.adapter.groupCalls = [];
        w.adapter.sendZclFrameToGroup = function (id) {
            this.groupCalls.push(id);
            return w.clock.sleep(10);
        };
    }
    w.znp = znp;
    w.coord = coord;
    w.zsOn = async () => {
        await w.request({ transaction: "zs-on", action: "config", zs_telemetry: true });
        await w.clock.advance(5000);
        await w.clock.advance(0);
    };
    w.confirm = (frame) => znp.transport.emit("data", frame);
    return w;
}

const capsHex = (want) => hexOf(unpi(0x21, 0x73, [1, want, 1]));
const entryFor = (w, name, extra = {}) => topoEntry({ nwk: w.by(name).zh.networkAddress, ieee: w.by(name).ieeeAddr, ...extra });

await test("zerostack: the pure pieces (CRC-16/X-25 and COBS match the spec's SYS_PING example, masks, parsers)", () => {
    assert.equal(crc16x25([0x01, 0x21, 0x01]), 0xb772);
    assert.equal(hexOf(cobsMuxFrame(1, 0x21, 0x01, [])), "00" + "060121017" + "2b700");
    assert.equal(hexOf(cobsEncode([0, 0])), "010101");
    assert.equal(cobsEncode(Array(300).fill(7)).includes(0), false);
    assert.equal(ZS_WANT_ALLOWED, 0x2a);
    assert.equal(ZS_WANT_ALLOWED & ZS_NEVER, 0, "COBS-Mux and EXT_INCOMING are never part of what is requested");
    for (let want = 0; want < 256; want++) assert.equal(zsCapsFrame(want)[5] & 0x05, 0, `want ${want} must be masked`);
    assert.equal(zsCapsFrame(0xff)[5], 0x2a);
    assert.equal(hexOf(zsCapsFrame(0x2a)), capsHex(0x2a));
    assert.equal(parseCapsReply(Buffer.alloc(10)), null);
    assert.equal(parseCapsReply(Buffer.alloc(12)), null);
    assert.equal(parseExtConfirm(Buffer.alloc(3)), null);
    assert.equal(parseExtConfirm(Buffer.alloc(11)), null);
    assert.equal(parseTopologyPage(Buffer.from([0, 0, 0, 0xff, 0xff, 1])), null, "an entry is announced but missing");
    assert.equal(parseTopologyPage(Buffer.from([2, 0, 0, 0xff, 0xff, 0])), null, "a refusal is not a page");
    assert.equal(parseDupStats(Buffer.from([2, 0, 0, 0])), null);
    const good = unpi(0x61, 0x73, Buffer.alloc(11));
    assert.equal(isZsSrsp(good), true);
    assert.equal(isZsSrsp(unpi(0x61, 0x70, [0])), false);
    assert.equal(isZsSrsp(unpi(0x61, 0x01, [0, 0])), false);
    assert.equal(isZsSrsp(unpi(0x41, 0x73, [0])), false);
    const bad = Buffer.from(good);
    bad[bad.length - 1] ^= 1;
    assert.equal(isZsSrsp(bad), false);
});

await test("zerostack: off by default sends nothing, hooks nothing and publishes no ZeroStack fields", async () => {
    const w = zsWorld();
    const proto = Object.getPrototypeOf(w.znp).onFrame;
    await w.ext.start();
    w.report(0x1111);
    await w.clock.advance(300_000);
    assert.deepEqual(w.coord.writes, []);
    assert.deepEqual(w.znp.requests, [], "not even a ping");
    assert.equal(Object.hasOwn(w.znp, "onFrame"), false);
    assert.equal(w.znp.onFrame, proto);
    assert.equal(Object.hasOwn(w.adapter, "sendZclFrameToGroup"), true, "the adapter's own group method is untouched");
    const win = w.windows()[0];
    assert.equal(win.caps.zs, "off");
    assert.equal(win.bridge.zs, undefined);
    assert.equal(win.devices[IEEE.plug].zs, undefined);
    assert.equal(win.devices[IEEE.plug].topo, undefined);
    await w.ext.stop();
    assert.deepEqual(w.coord.writes, [], "stop() has nothing to undo");
});

await test("zerostack: switched on, it pings first and then sends exactly one SYS_ZS_CAPS request, inside the queue", async () => {
    const w = zsWorld();
    await w.ext.start();
    await w.request({ transaction: "t1", action: "config", zs_telemetry: true });
    assert.deepEqual(w.coord.writes, [], "the start is delayed");
    await w.clock.advance(5000);
    await w.clock.advance(0);
    assert.deepEqual(w.znp.requests, [{ subsystem: 1, command: "ping", payload: { capabilities: 1 } }]);
    assert.equal(w.coord.writes.length, 1);
    assert.equal(w.coord.writes[0].hex, capsHex(0x2a));
    assert.equal(w.coord.writes[0].hex.slice(0, 10), "fe03217301", "want sits at byte 5 of a 3-byte request");
    assert.equal(w.coord.writes[0].queued, true, "written while holding herdsman's queue");
    assert.equal(w.znp.queue.maxRunning, 1);
    assert.equal(w.coord.violations.length, 0);
    assert.equal(Object.hasOwn(w.znp, "onFrame"), true);
    const win = await lastWindow(w);
    assert.equal(win.caps.zs, "on");
    assert.equal(win.caps.zs_have, 0x2a & w.coord.supported);
    assert.equal(win.caps.zs_features, w.coord.features);
    assert.equal(win.caps.zs_nodes, 250);
    assert.deepEqual(win.config, { background: true, interval: 300, zs_telemetry: true, topo_interval: 300 });
    assert.equal(win.bridge.zs.state, "on");
    await w.ext.stop();
});

await test("zerostack: no ZeroStack ping bit, no request ever: a plain Z-Stack coordinator is left alone", async () => {
    const w = zsWorld({ coord: { caps: 0x0001 } });
    const proto = Object.getPrototypeOf(w.znp).onFrame;
    await w.ext.start();
    await w.zsOn();
    assert.equal(w.znp.requests.length, 1);
    assert.deepEqual(w.coord.writes, []);
    assert.equal(w.znp.onFrame, proto);
    assert.equal(Object.hasOwn(w.znp, "onFrame"), false);
    assert.equal((await lastWindow(w)).caps.zs, "unsupported");
    await w.ext.stop();
});

await test("zerostack: a znp of an unexpected shape is reported as unsupported and nothing is sent", async () => {
    const w = zsWorld();
    w.znp.queue = undefined;
    await w.ext.start();
    await w.zsOn();
    assert.deepEqual(w.coord.writes, []);
    assert.deepEqual(w.znp.requests, []);
    assert.equal((await lastWindow(w)).caps.zs, "unsupported");
    await w.ext.stop();
});

await test("zerostack: our replies are consumed, every other frame reaches herdsman untouched", async () => {
    const w = zsWorld();
    await w.ext.start();
    await w.zsOn();
    assert.equal(w.znp.herdsman.length, 0, "the SYS_ZS_CAPS reply never reached herdsman");
    const incoming = incomingFrame({ nwk: 0x1111 });
    const route = srcRtgFrame(0x1111, [0x3333]);
    const ping = unpi(0x61, 0x01, [0x93, 0x07]);
    const stray = unpi(0x61, 0x72, [0x00, 0, 0, 0xff, 0xff, 0]);
    const reset = unpi(0x41, 0x80, [0, 2, 0, 2, 0, 0]);
    w.znp.transport.emit("data", Buffer.concat([incoming, stray, route, ping]));
    w.znp.transport.emit("data", reset);
    const seen = w.znp.herdsman.map((f) => hexOf(f.buffer));
    assert.deepEqual(seen, [hexOf(incoming), hexOf(route), hexOf(ping), hexOf(reset)]);
    for (const f of w.znp.herdsman) assert.equal(f.dataLength, f.buffer.length - 5);
    await w.ext.stop();
});

await test("zerostack: extended confirms are attributed per device; 3-byte confirms, broadcasts and unknown addresses are ignored", async () => {
    const w = zsWorld();
    await w.ext.start();
    await w.zsOn();
    w.confirm(extConfirm({ dst: 0x1111, macRetries: 0, rssi: -50, lqi: 210 }));
    w.confirm(extConfirm({ dst: 0x1111, macRetries: 1, rssi: -70, aps: 1 }));
    w.confirm(extConfirm({ dst: 0x1111, macRetries: 5, rssi: -60, aps: 2 }));
    w.confirm(extConfirm({ dst: 0x1111, status: 0xe9, macRetries: 3, rssi: "none", lqi: 0 }));
    w.confirm(extConfirm({ dst: 0x1111, status: 0xcd, macRetries: 0, rssi: "none", lqi: 0xff }));
    w.confirm(unpi(0x44, 0x80, [0, 1, 7])); // the plain 3-byte form
    w.confirm(extConfirm({ dst: 0xfffd })); // broadcast
    w.confirm(extConfirm({ dst: 0xfff8 }));
    w.confirm(extConfirm({ dst: 0x7777 })); // nobody we know
    w.confirm(extConfirm({ dst: 0x0000 })); // the coordinator
    w.confirm(extConfirm({ dst: 0x3333, macRetries: 0, rssi: -40 }));
    const win = await lastWindow(w);
    assert.deepEqual(win.devices[IEEE.plug].zs, {
        n: 5,
        sent: 4,
        mac: { 0: 1, 1: 1, 3: 2 },
        aps: 3,
        noack: 1,
        fail: 2,
        rssi: { n: 3, last: -60, min: -70, mean: -60 },
    });
    assert.equal(win.devices[IEEE.relay].zs.n, 1);
    assert.equal(win.devices[IEEE.relay].zs.rssi.mean, -40);
    assert.equal(win.devices[IEEE.sensor]?.zs, undefined);
    // the next window starts from zero
    assert.equal((await lastWindow(w)).devices[IEEE.plug]?.zs, undefined);
    await w.ext.stop();
});

await test("zerostack: a confirm whose address equals the group being sent to is not a device's", async () => {
    const w = zsWorld();
    await w.ext.start();
    await w.zsOn();
    const send = w.adapter.sendZclFrameToGroup(0x1111);
    assert.equal(typeof send.then, "function", "the original promise comes back");
    w.confirm(extConfirm({ dst: 0x1111 })); // the group's confirm
    await w.clock.advance(20);
    w.confirm(extConfirm({ dst: 0x1111 })); // the device's own, after the group send ended
    const win = await lastWindow(w);
    assert.equal(win.devices[IEEE.plug].zs.n, 1);
    assert.deepEqual(w.adapter.groupCalls, [0x1111]);
    await w.ext.stop();
});

await test("zerostack: topology pages are walked from cursor 0 and published per device", async () => {
    const pages = () => ({
        0: topoPage({
            generation: 4,
            next: 2,
            entries: [
                entryFor(w0(), "Kitchen plug", { lastHop: 0x3333, rssi: -72, lqi: 90, hops: 2, kind: 0, age: 12 }),
                entryFor(w0(), "Stairs relay", { rssi: -41, lqi: 250, hops: 1, kind: 1, age: 0xffff }),
            ],
        }),
        2: topoPage({
            generation: 4,
            next: 0xffff,
            entries: [
                entryFor(w0(), "Hall sensor", { lastHop: 0x9999, hops: 0, kind: 0xff, age: 30 }),
                entryFor(w0(), "Lounge bulb", { lastHop: 0x4444, rssi: -80, lqi: 40, hops: 3, kind: 2, age: 7 }),
            ],
        }),
    });
    const w0 = () => w;
    const w = zsWorld({ coord: { topo: (cursor) => pages()[cursor] } });
    await w.ext.start();
    await w.zsOn();
    await w.clock.advance(3000);
    assert.deepEqual(w.coord.cursors, [0, 2]);
    assert.equal(w.coord.writes.at(-2).hex, hexOf(unpi(0x21, 0x72, [0, 0])));
    assert.equal(w.coord.writes.at(-1).hex, hexOf(unpi(0x21, 0x72, [2, 0])));
    assert.equal(w.coord.writes.at(-1).queued, true);
    const win = await lastWindow(w);
    assert.deepEqual(win.devices[IEEE.plug].topo, { last_hop: IEEE.relay, rssi: -72, lqi: 90, hops: 2, hops_kind: 0, age_s: 12, at: win.devices[IEEE.plug].topo.at });
    assert.equal(win.devices[IEEE.relay].topo.last_hop, "self");
    assert.equal(win.devices[IEEE.relay].topo.age_s, null, "0xFFFF is 'not heard since boot'");
    assert.equal(win.devices[IEEE.sensor].topo.last_hop, null, "an address nobody knows");
    assert.equal(win.devices[IEEE.sensor].topo.hops, null);
    assert.equal(win.devices[IEEE.sensor].topo.hops_kind, null);
    assert.equal(win.devices[IEEE.bulb].topo.last_hop, "self");
    assert.equal(win.devices[IEEE.bulb].topo.hops_kind, 2);
    assert.deepEqual({ ...win.bridge.zs.topo, at: 0 }, { at: 0, generation: 4, n: 4, pages: 2 });
    // and again after topo_interval (300 s by default)
    const before = w.coord.cursors.length;
    await w.clock.advance(200_000);
    assert.equal(w.coord.cursors.length, before);
    await w.clock.advance(60_000);
    assert.equal(w.coord.cursors.length, before + 2);
    await w.ext.stop();
});

await test("zerostack: a table that changes between pages is read again once, then accepted", async () => {
    const calls = [];
    let w;
    const gens = [5, 6, 7, 8]; // the generation each page answer carries
    const topo = (cursor) => {
        calls.push(cursor);
        const generation = gens[calls.length - 1] ?? 8;
        return cursor === 0
            ? topoPage({ generation, next: 1, entries: [entryFor(w, "Kitchen plug")] })
            : topoPage({ generation, next: 0xffff, entries: [entryFor(w, "Stairs relay")] });
    };
    w = zsWorld({ coord: { topo } });
    await w.ext.start();
    await w.zsOn();
    await w.clock.advance(3000);
    // first pass: 0 (gen 5), 1 (gen 6, changed) -> restart: 0 (gen 7), 1 (gen 8, changed again, accepted)
    assert.deepEqual(calls, [0, 1, 0, 1]);
    const win = await lastWindow(w);
    assert.ok(win.devices[IEEE.plug].topo && win.devices[IEEE.relay].topo, "the second pass is kept");
    assert.equal(win.bridge.zs.topo.generation, 8);
    await w.ext.stop();
});

await test("zerostack: topology paging is capped, never advances backwards and times out without holding the queue", async () => {
    let w;
    w = zsWorld({ coord: { topo: (cursor) => topoPage({ generation: 1, next: cursor + 1, entries: [] }) } });
    await w.ext.start();
    await w.zsOn();
    await w.clock.advance(3000);
    assert.equal(w.coord.cursors.length, 64, "at most 64 pages");
    assert.equal((await lastWindow(w)).devices[IEEE.plug]?.topo, undefined, "an unfinished dump is not published");
    await w.ext.stop();

    w = zsWorld({ coord: { topo: (cursor) => topoPage({ generation: 1, next: cursor, entries: [] }) } });
    await w.ext.start();
    await w.zsOn();
    await w.clock.advance(3000);
    assert.equal(w.coord.cursors.length, 1, "a cursor that does not advance ends the walk");
    await w.ext.stop();

    w = zsWorld();
    w.coord.silent.add(0x72);
    await w.ext.start();
    await w.zsOn();
    await w.clock.advance(3000);
    assert.equal(w.coord.cursors.length, 0, "silent coordinator: it is not even in the page counter");
    assert.equal(w.coord.writes.filter((x) => x.hex.includes("2172")).length, 1);
    // herdsman's own request, queued behind ours, waits for the 2 s timeout and then runs
    let done = false;
    const mine = w.znp.request(1, "ping", {}).then(() => (done = true));
    await w.clock.advance(1500);
    assert.equal(done, false, "ours still holds the queue");
    await w.clock.advance(1000);
    await mine;
    assert.equal(done, true, "released after the timeout");
    assert.equal(w.znp.queue.maxRunning, 1);
    await w.ext.stop();
});

await test("zerostack: the topology dump switches itself off after three bad answers; the rest keeps working", async () => {
    const w = zsWorld({ coord: { topo: () => Buffer.from([0x0a, 0, 0, 0xff, 0xff, 0]) } });
    await w.ext.start();
    await w.zsOn();
    await w.clock.advance(3000);
    await w.clock.advance(300_000);
    await w.clock.advance(300_000);
    await w.clock.advance(300_000);
    assert.equal(w.coord.cursors.length, 3);
    assert.ok(w.logs.some((l) => /topology dump failed three times/.test(l)));
    w.confirm(extConfirm({ dst: 0x1111 }));
    const win = await lastWindow(w);
    assert.equal(win.caps.zs, "on");
    assert.equal(win.devices[IEEE.plug].zs.n, 1);
    await w.ext.stop();
});

await test("zerostack: duplicate counters are read and cleared once per window and only when the firmware has them", async () => {
    const reads = [];
    let reply = Buffer.from([0, 2, 3, 0, 0x11, 0x11, 4, 1, 0x33, 0x33, 0, 2]);
    const dup = (flag) => {
        reads.push(flag);
        const out = reply;
        reply = Buffer.from([0, 0, 0, 0]);
        return out;
    };
    let w = zsWorld({ coord: { features: 0x0100 | 0x08 | 0x20, dup } });
    await w.ext.start();
    await w.zsOn();
    await w.clock.advance(60_000); // window 1 closes, the read follows it
    await w.clock.advance(60_000); // window 2 carries the counts
    assert.deepEqual(reads, [0, 0], "[0x00] means read and clear, and it is asked once per window");
    assert.ok(w.coord.writes.some((x) => x.hex === hexOf(unpi(0x21, 0x74, [0]))));
    const wins = w.windows();
    assert.deepEqual(wins[1].devices[IEEE.plug].dup, { aps: 4, nwk: 1 });
    assert.deepEqual(wins[1].devices[IEEE.relay].dup, { aps: 0, nwk: 2 });
    assert.equal(wins[1].bridge.zs.dup_overflow, 3);
    assert.equal(wins[2]?.devices[IEEE.plug]?.dup, undefined, "cleared");
    await w.ext.stop();

    // firmware 1.0.3: no dup feature, so no request
    w = zsWorld({ coord: { features: 0x0100 | 0x08 | 0x02, dup } });
    await w.ext.start();
    await w.zsOn();
    await w.clock.advance(180_000);
    assert.equal(w.coord.writes.some((x) => x.hex.includes("2174")), false);
    assert.equal(w.coord.violations.length, 0);
    await w.ext.stop();
});

await test("zerostack: granted COBS-Mux is undone with a COBS-framed want=0, then a plain one; the feature stays off", async () => {
    let w;
    w = zsWorld({ coord: { grant: 0x03 } });
    w.coord.onCobs = () => (w.coord.grant = null);
    await w.ext.start();
    await w.zsOn();
    await w.clock.advance(1000);
    const writes = w.coord.writes.map((x) => x.hex);
    assert.equal(writes[0], capsHex(0x2a));
    assert.equal(writes[1], hexOf(cobsMuxFrame(1, 0x21, 0x73, [1, 0, 1])), "the undo is COBS framed");
    assert.equal(writes[2], capsHex(0));
    assert.equal(writes.length, 3);
    assert.ok(w.coord.writes.every((x) => x.queued), "all of it inside the queue");
    // the COBS frame is well-formed: delimiter, no zero inside, a valid CRC
    const cobs = Buffer.from(writes[1], "hex");
    assert.equal(cobs[0], 0);
    assert.equal(cobs.at(-1), 0);
    assert.equal(cobs.subarray(1, -1).includes(0), false);
    const body = [1, 0x21, 0x73, 1, 0, 1];
    const crc = crc16x25(body);
    assert.deepEqual([...cobs.subarray(1, -1)], [...cobsEncode([...body, crc & 0xff, crc >>> 8])]);
    assert.ok(w.logs.some((l) => l.startsWith("error:") && /never requested/.test(l)));
    assert.equal(Object.hasOwn(w.znp, "onFrame"), false, "the frame hook is given back");
    assert.equal((await lastWindow(w)).caps.zs, "refused");
    // sticky for the run, even after a coordinator reset or a new switch
    w.znp.transport.emit("data", unpi(0x41, 0x80, [0, 2, 0, 2, 0, 0]));
    await w.request({ transaction: "again", action: "config", zs_telemetry: false });
    await w.request({ transaction: "again2", action: "config", zs_telemetry: true });
    await w.clock.advance(60_000);
    assert.equal(w.coord.writes.length, 3);
    await w.ext.stop();
});

await test("zerostack: granted EXT_INCOMING alone, or any bit never asked for, is reset without a COBS frame", async () => {
    for (const grant of [0x04, 0x10, 0x22 | 0x04]) {
        const w = zsWorld({ coord: { grant } });
        await w.ext.start();
        await w.zsOn();
        await w.clock.advance(1000);
        const writes = w.coord.writes.map((x) => x.hex);
        assert.deepEqual(writes, [capsHex(0x2a), capsHex(0)], `grant ${grant}`);
        assert.equal((await lastWindow(w)).caps.zs, "refused");
        assert.equal(Object.hasOwn(w.znp, "onFrame"), false);
        await w.ext.stop();
    }
});

await test("zerostack: a malformed or refusing SYS_ZS_CAPS reply switches the feature off and sends want=0", async () => {
    const shapes = {
        "ten bytes": (have) => Buffer.from([0, 1, have, 0, 0, 0, 0, 0, 0, 0]),
        "bad status": (have) => Buffer.from([2, 1, have, 0, 0, 0, 0, 0, 0, 0, 0]),
        "other version": (have) => Buffer.from([0, 2, have, 0, 0, 0, 0, 0, 0, 0, 0]),
    };
    for (const [name, capsReply] of Object.entries(shapes)) {
        const w = zsWorld({ coord: { capsReply } });
        await w.ext.start();
        await w.zsOn();
        await w.clock.advance(1000);
        assert.deepEqual(
            w.coord.writes.map((x) => x.hex),
            [capsHex(0x2a), capsHex(0)],
            name,
        );
        w.confirm(extConfirm({ dst: 0x1111 }));
        const win = await lastWindow(w);
        assert.equal(win.caps.zs, "error", name);
        assert.equal(win.devices[IEEE.plug]?.zs, undefined, "nothing is collected without a valid grant");
        await w.ext.stop();
    }
    const w = zsWorld({ coord: { silent: new Set([0x73]) } });
    await w.ext.start();
    await w.zsOn();
    await w.clock.advance(2500);
    assert.equal((await lastWindow(w)).caps.zs, "error", "no reply at all");
    await w.ext.stop();
});

await test("zerostack: stop() sends want=0 through the queue and puts every hook back exactly", async () => {
    const w = zsWorld();
    const proto = Object.getPrototypeOf(w.znp).onFrame;
    const group = w.adapter.sendZclFrameToGroup;
    await w.ext.start();
    await w.zsOn();
    assert.notEqual(w.znp.onFrame, proto);
    assert.notEqual(w.adapter.sendZclFrameToGroup, group);
    await w.ext.stop();
    assert.equal(w.coord.writes.at(-1).hex, capsHex(0));
    assert.equal(w.coord.writes.at(-1).queued, true);
    assert.equal(Object.hasOwn(w.znp, "onFrame"), false);
    assert.equal(w.znp.onFrame, proto);
    assert.equal(w.adapter.sendZclFrameToGroup, group);
    assert.equal(w.znp.transport.listenerCount("data"), 1, "only herdsman's own listener is left");
    assert.equal(w.clock.timers.length, 0);
    // the want=0 reply was consumed too
    assert.equal(w.znp.herdsman.length, 0);
    await w.ext.stop(); // twice is harmless
});

await test("zerostack: stop() cannot hang on a coordinator that never answers", async () => {
    const w = zsWorld();
    await w.ext.start();
    await w.zsOn();
    w.coord.silent.add(0x73);
    const stopping = w.ext.stop();
    await w.clock.until(stopping, 500, 10_000);
    assert.equal(Object.hasOwn(w.znp, "onFrame"), false);
    assert.equal(w.coord.writes.at(-1).hex, capsHex(0));
});

await test("zerostack: switching the setting off sends want=0 and stops everything; switching it on again starts over", async () => {
    const w = zsWorld();
    await w.ext.start();
    await w.zsOn();
    await w.request({ transaction: "off", action: "config", zs_telemetry: false });
    await w.clock.advance(100);
    assert.equal(w.coord.writes.at(-1).hex, capsHex(0));
    assert.equal(Object.hasOwn(w.znp, "onFrame"), false);
    const count = w.coord.writes.length;
    w.confirm(extConfirm({ dst: 0x1111 }));
    const win = await lastWindow(w);
    assert.equal(win.caps.zs, "off");
    assert.equal(win.devices[IEEE.plug]?.zs, undefined);
    assert.equal(win.devices[IEEE.plug]?.topo, undefined);
    await w.clock.advance(600_000);
    assert.equal(w.coord.writes.length, count, "nothing more is sent while it is off");
    await w.zsOn();
    assert.equal(w.coord.writes.at(-1).hex.startsWith("fe0321730 1".replace(" ", "")), true);
    assert.equal((await lastWindow(w)).caps.zs, "on");
    await w.ext.stop();
});

await test("zerostack: a coordinator reset (SYS_RESET_IND) negotiates again after a pause", async () => {
    const w = zsWorld();
    await w.ext.start();
    await w.zsOn();
    const first = w.coord.writes.filter((x) => x.hex === capsHex(0x2a)).length;
    assert.equal(first, 1);
    w.znp.transport.emit("data", unpi(0x41, 0x80, [0, 2, 0, 2, 0, 0]));
    await w.clock.advance(5000);
    assert.equal(w.coord.writes.filter((x) => x.hex === capsHex(0x2a)).length, 1, "it waits for the coordinator to come back");
    await w.clock.advance(6000);
    assert.equal(w.coord.writes.filter((x) => x.hex === capsHex(0x2a)).length, 2);
    assert.equal((await lastWindow(w)).caps.zs, "on");
    await w.ext.stop();
});

await test("zerostack: a newer copy of the extension retires the old one, which sends want=0 first", async () => {
    const w = zsWorld();
    await w.ext.start();
    await w.zsOn();
    const next = w.create();
    await next.start();
    await w.clock.advance(100);
    assert.equal(w.coord.writes.at(-1).hex, capsHex(0));
    assert.equal(w.coord.writes.at(-1).queued, true);
    assert.equal(Object.hasOwn(w.znp, "onFrame"), false);
    assert.equal(w.znp.herdsman.length, 0);
    await next.stop();
    await w.ext.stop();
});

await test("zerostack: config requests validate zs_telemetry and clamp topo_interval", async () => {
    const w = zsWorld();
    await w.ext.start();
    await w.request({ transaction: "a", action: "config", zs_telemetry: "yes" });
    assert.match(w.responses().at(-1).error, /zs_telemetry/);
    await w.request({ transaction: "b", action: "config", topo_interval: 5 });
    assert.equal(w.responses().at(-1).config.topo_interval, 60);
    await w.request({ transaction: "c", action: "config", topo_interval: 99999 });
    assert.equal(w.responses().at(-1).config.topo_interval, 3600);
    await w.request({ transaction: "d", action: "config", topo_interval: "often" });
    assert.match(w.responses().at(-1).error, /topo_interval/);
    assert.equal(w.responses().at(-1).config, undefined);
    await w.clock.advance(60_000);
    assert.deepEqual(w.coord.writes, [], "a rejected or unrelated request never turns it on");
    await w.ext.stop();
});


console.log(failures ? `\n${failures} TEST(S) FAILED` : "\nALL TESTS PASSED");
process.exit(failures ? 1 : 0);
