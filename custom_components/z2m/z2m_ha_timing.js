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
 *          With the raw radio stream (see "Hops and last relay") also `hops` (radio
 *          hops per frame, {"1": 12, "2": 3}), `hops_assumed`, `hops_basis`,
 *          `hops_votes` and `via` (who handed each frame to the coordinator:
 *          {"self": 12, "<ieee>": 3, "unknown": 0}).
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
 * Hops and last relay. herdsman parses `AF_INCOMING_MSG` and drops its last three
 * bytes, which on this firmware are `macsrc` (uint16 LE: the node that handed the
 * frame to the coordinator, the last relay) and `radius` (uint8: NWK radius left on
 * arrival). So the extension reads the serial/TCP byte stream itself
 * (`adapter.znp.transport`, a "data" listener put BEFORE herdsman's own, so a frame
 * is stamped no later than it used to be) and cuts it into UNPI frames with the same
 * rules (`UnpiReader`: start byte, length, checksum, skip ahead over garbage). That
 * one parse feeds everything under `rx` and `route`, so a frame is counted once; the
 * parsed `received` event is only used as long as the stream has delivered nothing.
 * Hops = initial radius - radius on arrival + 1. A frame whose `macsrc` is its own
 * sender is direct (1 hop) and shows the device's exact initial radius (usually
 * 30). Until one is seen the initial radius is taken to be 30, the value nearly every
 * stack uses, and `hops_assumed` is true; the route record's relay count replaces
 * that guess only when 30 would put the device 3 or more hops further than the
 * record does (a device that starts well below 30). Broadcast frames are not used (their radius cannot be
 * compared). `caps.hops` is false, and `hops`/`via` are left out, unless the raw
 * stream is readable and every frame seen so far carried the three bytes.
 *
 * Confirming the 30. A device sends its route record just ahead of the frame that needs
 * it, along the same path. So a relayed frame that arrives within 2 s after the device's
 * route record, handed over by that record's last relay, travelled the recorded relays:
 * its radius plus the record's relay count is where the radius started. Each record is
 * such a witness once (`hops_votes`: [said 30, said something else]). When at least 3
 * said 30, and at least three times as many as said otherwise, the 30 stops being a
 * guess: `hops_assumed` is false and `hops_basis` is "route" ("direct" after a direct
 * frame, "assumed" otherwise). The records only ever confirm; they never move the count.
 * A witness that says 29 or 31 is what a record one relay off the frame's path looks
 * like, which is why an earlier version that took the start from the records shifted
 * counts by one. The coordinator's own device table (ZeroStack topology) is not used
 * here: its hop count is the route it holds when the table is read, every few minutes,
 * not the path a given frame took.
 *
 * Report numbering (`rx.seq`). A ZCL frame a device originates carries that device's own
 * transaction sequence number (TSN), normally counting up by one (mod 256). From the
 * raw payload (frame control byte, a 2-byte manufacturer code when bit 2 is set, then
 * the TSN) the extension compares each counted frame with the previous one of the same
 * device AND source endpoint: +1 is `ok`, +0 a `repeat`, +2..+16 one `gap` adding
 * (delta - 1) to `missed`, anything else `other` (a restarted or unrelated counter).
 * Not counted: broadcasts and group frames, global response commands and cluster
 * frames that answer a request we sent (they carry OUR number), Green Power. The first
 * frame after a start, or after 30 minutes of silence, only seeds the state. State is
 * bounded (devices, endpoints per device). Whether a device's numbering can be trusted
 * is decided by the integration, never here.
 *
 * Wake-up test (`wake_probe`). A battery device sleeps; "how fast does it answer" can
 * only be measured right after it has spoken. On request, ONE end device is armed.
 * Arming sends nothing. When that device's own message arrives (not an answer to us),
 * one read of genBasic zclVersion goes out in direct reaction, with no retries, no route
 * repair, no queueing and a 4 s timeout. HARD LIMITS (every one has a test): end devices
 * only; one armed device network-wide; at most 3 questions, >= 20 s apart, one in
 * flight; the device's answer never triggers another question; stops after three
 * unanswered in a row, at the deadline (`wait_s`), on cancel, on `stop()`/retire and
 * when the device leaves; background probing is paused while armed; the result goes to
 * its own `wake` bucket and never touches `rt`, so it cannot raise a delivery flag.
 *
 * Coordinator telemetry (opt-in, SMLIGHT ZeroStack firmware only). Off by default; with
 * `config.zs_telemetry` false nothing new is ever sent to the coordinator. Switched on,
 * the extension pings the coordinator and only when the ping says `MT_CAP_ZS` sends ONE
 * `SYS_ZS_CAPS` request asking for exactly ZS_WANT_ALLOWED (extended confirms, topology,
 * duplicate counters). It NEVER asks for COBS-Mux (changes the framing: Zigbee2MQTT's
 * parser would be cut off) or EXT_INCOMING (replaces the incoming-message frame with one
 * herdsman cannot parse); if the coordinator reports either as granted anyway, they are
 * undone at once and the feature stays off until restart (`caps.zs` "refused"). Every raw
 * request runs inside herdsman's own request queue (never overlapping one of its SREQs),
 * and its reply is consumed by an own-property hook on `znp.onFrame` (restored exactly on
 * stop) so herdsman never logs it as an unknown frame. It collects per device, per window:
 * `zs` (the 10-byte confirm: first-hop MAC retries, ACK signal, APS retries, no-ACKs),
 * `topo` (the coordinator's own view: last hop, RSSI, LQI, hops, age; polled every
 * `topo_interval` s) and `dup` (duplicates the coordinator rejected, firmware 1.1+).
 * Turning it off, `stop()` and a newer copy of this extension send `want = 0`.
 *
 * Messages (relative to the Zigbee2MQTT base topic)
 *
 *   bridge/z2m_timing              window push, every 60 s, not retained
 *   bridge/request/z2m_timing      {transaction, action: "probe"|"config"|"flush"|"wake_probe"|"wake_cancel", ...}
 *   bridge/response/z2m_timing     {transaction, ...}, always answered
 *
 * The payload is documented in README.md ("Response times").
 */
import { monitorEventLoopDelay, performance } from "node:perf_hooks";

const VERSION = "5";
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
const DEFAULT_CONFIG = Object.freeze({ background: true, interval: 300, zs_telemetry: false, topo_interval: 300 });
const MIN_INTERVAL_S = 60;
const MAX_INTERVAL_S = 3600;
const START_DELAY_MS = 45_000;
const PROBE_GAP_MS = 200;
const PROBE_MAX = 5;
const PROBE_QUEUE_MAX = 4;
// A person's test is often several single probes in a row; background probing stays
// off for this long after one ends, so it never slips in between them.
const ON_DEMAND_QUIET_MS = 15_000;
const LOOP_RESOLUTION_MS = 10;
const FAULT_LOG_LIMIT = 3;

const UNPI_SOF = 0xfe;
const AF_INCOMING_FIXED = 17; // bytes of AF_INCOMING_MSG before the ZCL payload
const AF_INCOMING_TRAILER = 3; // macsrc (2) + radius (1) after it, on this firmware
const DEFAULT_RADIUS = 30;
const LOW_RADIUS_MARGIN = 3; // 30 vs the route record: this many hops apart means the device starts lower
const RADIUS_PAIR_MS = 2000; // a relayed frame this soon after its device's route record took the recorded path
const RADIUS_PROOF_MIN = 3; // route records that must say 30 before it stops being a guess ...
const RADIUS_PROOF_RATIO = 3; // ... and this many times the ones that said something else
const RADIUS_VOTES_KEEP = 32; // older witnesses count half beyond this, so the answer can still change
const MAX_HOPS = 32;
const VIA_KEEP = 6;
const VIA_MAX_KEYS = 16;

const SEQ_SILENCE_MS = 30 * 60_000; // a counter unseen for this long is seeded again
const SEQ_MAX_GAP = 16; // a jump of 2..16 is lost frames; anything bigger is another counter
const SEQ_MAX_ENDPOINTS = 16;
const SENT_TTL_MS = 30_000; // how long a request of ours may still be answered
const SENT_MAX = 8; // requests remembered per device
const OTA_CLUSTER = 0x0019;
const GP_CLUSTER = 0x0021;
// Global (foundation) commands that ANSWER something, so their TSN is the requester's.
// (0x05, write-without-response, is a request and is not in the list.)
const RESPONSE_COMMANDS = new Set([0x01, 0x04, 0x07, 0x09, 0x0b, 0x0d, 0x10, 0x12, 0x14, 0x16]);

const WAKE_COUNT_MAX = 3;
const WAKE_WAIT_MIN_S = 60;
const WAKE_WAIT_MAX_S = 900;
const WAKE_WAIT_DEFAULT_S = 600;
const WAKE_GAP_MS = 20_000; // at least this long between two questions
const WAKE_TIMEOUT_MS = 4_000; // the adapter's own response timeout for a question
const WAKE_GUARD_MS = 2_000; // our own backstop if the adapter never settles
const WAKE_MAX_NO_ANSWER = 3;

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

/* ------------------------------------------------------------------ ZeroStack (SMLIGHT) coordinator telemetry */

const SYS_SREQ = 0x21;
const SYS_SRSP = 0x61;
const ZS_TOPOLOGY = 0x72; // SYS_ZS_TOPOLOGY_DUMP
const ZS_CAPS = 0x73; // SYS_ZS_CAPS
const ZS_DUP_STATS = 0x74; // SYS_ZS_DUP_STATS
const MT_CAP_ZS = 0x2000; // SYS_PING capability bit: SYS_ZS_CAPS exists
const ZS_PROTOCOL = 1;
const ZS_WINDOW_HINT = 1; // COBS-Mux window hint; irrelevant while framing stays UNPI
const ZS_CAPS_EXT_CONFIRM = 0x02;
const ZS_CAPS_TOPOLOGY = 0x08;
const ZS_CAPS_DUP_STATS = 0x20;
/**
 * The ONLY capability bits this extension may ever request. NEVER 0x01 (COBS-Mux: it
 * changes the wire framing, so Zigbee2MQTT's parser would be cut off) and NEVER 0x04
 * (EXT_INCOMING: replaces AF_INCOMING_MSG 0x44 0x81 with 0x44 0x84, which herdsman
 * cannot parse, so every device message would be lost). Every request goes through
 * `zsCapsFrame`, which masks `want` with this.
 */
export const ZS_WANT_ALLOWED = ZS_CAPS_EXT_CONFIRM | ZS_CAPS_TOPOLOGY | ZS_CAPS_DUP_STATS;
/** Bits that must never be granted; seeing one in a reply triggers the emergency reset. */
export const ZS_NEVER = 0x01 | 0x04;
const ZS_SRSP_TIMEOUT_MS = 2000;
const ZS_SHUTDOWN_MS = 3000;
const ZS_START_DELAY_MS = 5000;
const ZS_RESET_DELAY_MS = 10_000;
const ZS_FIRST_TOPO_MS = 3000;
const ZS_COBS_SETTLE_MS = 300;
const ZS_TOPO_MAX_PAGES = 64;
const ZS_TOPO_PAGE_MAX = 13;
const ZS_TOPO_ENTRY = 18;
const ZS_DUP_MAX = 32;
const ZS_CONFIRM_LEN = 10;
const ZS_NO_ACK = 0x7f;
const ZS_STATUS_NO_ROUTE = 0xcd;
const ZS_TOPO_UNKNOWN = 0xff;
const ZS_GROUP_GUARD_MAX = 64;

/** One UNPI frame: SOF, length, cmd0, cmd1, data, XOR checksum. */
export function unpiFrame(cmd0, cmd1, data) {
    const frame = Buffer.alloc(data.length + 5);
    frame[0] = UNPI_SOF;
    frame[1] = data.length;
    frame[2] = cmd0;
    frame[3] = cmd1;
    Buffer.from(data).copy(frame, 4);
    let fcs = 0;
    for (let i = 1; i < frame.length - 1; i++) fcs ^= frame[i];
    frame[frame.length - 1] = fcs;
    return frame;
}

/** `SYS_ZS_CAPS` as an UNPI SREQ. `want` is masked to ZS_WANT_ALLOWED: nothing else can be sent. */
export function zsCapsFrame(want) {
    return unpiFrame(SYS_SREQ, ZS_CAPS, [ZS_PROTOCOL, want & ZS_WANT_ALLOWED, ZS_WINDOW_HINT]);
}

/** CRC-16/X-25 (reflected 0x1021, init and xor-out 0xFFFF). */
export function crc16x25(bytes) {
    let crc = 0xffff;
    for (const byte of bytes) {
        crc ^= byte;
        for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0x8408 : crc >>> 1;
    }
    return (crc ^ 0xffff) & 0xffff;
}

/** Consistent-overhead byte stuffing: no zero byte in the output. */
export function cobsEncode(bytes) {
    const out = [0];
    let codeAt = 0;
    let code = 1;
    for (const byte of bytes) {
        if (byte === 0) {
            out[codeAt] = code;
            codeAt = out.length;
            out.push(0);
            code = 1;
        } else {
            out.push(byte);
            code++;
            if (code === 0xff) {
                out[codeAt] = code;
                codeAt = out.length;
                out.push(0);
                code = 1;
            }
        }
    }
    out[codeAt] = code;
    return Buffer.from(out);
}

/**
 * A COBS-Mux SREQ (optional 0x00 prefix, COBS of `seq, cmd0, cmd1, data, crc16 LE`,
 * 0x00 delimiter). Only used to take the coordinator OUT of COBS-Mux again, as a last
 * resort, when it granted a bit that was never requested.
 */
export function cobsMuxFrame(seq, cmd0, cmd1, data) {
    const body = [seq, cmd0, cmd1, ...data];
    const crc = crc16x25(body);
    body.push(crc & 0xff, crc >>> 8);
    return Buffer.concat([Buffer.from([0]), cobsEncode(body), Buffer.from([0])]);
}

/** A `SYS_ZS_CAPS` reply, or null when it is not the 11 bytes the protocol defines. */
export function parseCapsReply(d) {
    if (!(d instanceof Uint8Array) || d.length !== 11) return null;
    return {
        status: d[0],
        version: d[1],
        have: d[2],
        rxBudget: d[3] | (d[4] << 8),
        nodes: d[5] | (d[6] << 8),
        features: (d[7] | (d[8] << 8) | (d[9] << 16) | (d[10] << 24)) >>> 0,
    };
}

/** The 10-byte extended `AF_DATA_CONFIRM`, or null (the 3-byte form, or anything else). */
export function parseExtConfirm(d) {
    if (!(d instanceof Uint8Array) || d.length !== ZS_CONFIRM_LEN) return null;
    const rssi = (d[7] << 24) >> 24;
    const noAck = d[7] === ZS_NO_ACK;
    return {
        status: d[0],
        dst: d[3] | (d[4] << 8),
        macRetries: d[6],
        noAck,
        rssi: noAck ? null : rssi,
        lqi: noAck ? null : d[8],
        apsRetries: d[9],
        // 0xCD (no route), or no ACK with lqi 0xFF: nothing went over the air.
        sent: !(d[0] === ZS_STATUS_NO_ROUTE || (noAck && d[8] === 0xff)),
    };
}

function ieeeFromLE(d, at) {
    let out = "0x";
    for (let i = 7; i >= 0; i--) out += d[at + i].toString(16).padStart(2, "0");
    return out;
}

/** One `SYS_ZS_TOPOLOGY_DUMP` page, or null when it is malformed. */
export function parseTopologyPage(d) {
    if (!(d instanceof Uint8Array) || d.length < 6 || d[0] !== 0) return null;
    const count = d[5];
    if (count > ZS_TOPO_PAGE_MAX || d.length < 6 + count * ZS_TOPO_ENTRY) return null;
    const entries = [];
    for (let i = 0; i < count; i++) {
        const o = 6 + i * ZS_TOPO_ENTRY;
        entries.push({
            nwk: d[o] | (d[o + 1] << 8),
            ieee: ieeeFromLE(d, o + 2),
            lastHop: d[o + 10] | (d[o + 11] << 8),
            rssi: (d[o + 12] << 24) >> 24,
            lqi: d[o + 13],
            hops: d[o + 14],
            kind: d[o + 15],
            age: d[o + 16] | (d[o + 17] << 8),
        });
    }
    return { generation: d[1] | (d[2] << 8), next: d[3] | (d[4] << 8), entries };
}

/** A `SYS_ZS_DUP_STATS` reply, or null when it is malformed. */
export function parseDupStats(d) {
    if (!(d instanceof Uint8Array) || d.length < 4 || d[0] !== 0) return null;
    const count = d[1];
    if (count > ZS_DUP_MAX || d.length < 4 + 4 * count) return null;
    const entries = [];
    for (let i = 0; i < count; i++) {
        const o = 4 + 4 * i;
        entries.push({ nwk: d[o] | (d[o + 1] << 8), aps: d[o + 2], nwkDups: d[o + 3] });
    }
    return { overflow: d[2] | (d[3] << 8), entries };
}

function newZs() {
    return { n: 0, sent: 0, mac: [0, 0, 0, 0], aps: 0, noack: 0, fail: 0, rssiN: 0, rssiSum: 0, rssiMin: null, rssiLast: null };
}

function zsJson(z) {
    const mac = {};
    for (let i = 0; i < 4; i++) {
        if (z.mac[i] > 0) mac[String(i)] = z.mac[i];
    }
    return {
        n: z.n,
        sent: z.sent,
        mac,
        aps: z.aps,
        noack: z.noack,
        fail: z.fail,
        rssi: z.rssiN === 0 ? null : { n: z.rssiN, last: z.rssiLast, min: z.rssiMin, mean: round1(z.rssiSum / z.rssiN) },
    };
}

/** Is this a complete, checksummed SYS SRSP of one of our three ZeroStack commands? */
export function isZsSrsp(buf) {
    if (!(buf instanceof Uint8Array) || buf.length < 5 || buf[0] !== UNPI_SOF) return false;
    if (buf[2] !== SYS_SRSP || buf[3] < ZS_TOPOLOGY || buf[3] > ZS_DUP_STATS) return false;
    if (buf.length !== buf[1] + 5) return false;
    let fcs = 0;
    for (let i = 1; i < buf.length - 1; i++) fcs ^= buf[i];
    return fcs === buf[buf.length - 1];
}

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

/** True once the device's own route records have borne out an initial radius of 30. See "Confirming the 30". */
function radiusConfirmed(st) {
    return st.agree >= RADIUS_PROOF_MIN && st.agree >= RADIUS_PROOF_RATIO * st.differ && st.maxR < DEFAULT_RADIUS;
}

function newRx() {
    return { n: 0, lqi: null, transport: new Hist(), proc: new Hist(), hops: null, assumed: false, via: null, seq: null };
}

function newWake() {
    return { n: 0, h: newCounts(), max: null, last: null, lastAt: null, fail: 0 };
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

function wakeJson(wake) {
    return {
        n: wake.n,
        fail: wake.fail,
        h: sparse(wake.h),
        max: wake.max === null ? null : round1(wake.max),
        last: wake.last === null ? null : round1(wake.last),
        last_at: wake.lastAt,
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

/** The ZCL header fields of an incoming frame, or null when the payload is too short. */
function zclHeader(data) {
    if (!data || data.length < 3) return null;
    const frameControl = data[0];
    const at = frameControl & 0x04 ? 3 : 1; // a manufacturer code sits before the TSN
    if (data.length < at + 2) return null;
    return { type: frameControl & 0x03, tsn: data[at], cmd: data[at + 1] };
}

/**
 * The ZCL header of an incoming frame that a device itself originated and that counts
 * for report numbering and as a wake-up trigger, else null: unicast only (no broadcast,
 * no group), not Green Power, ZCL frame types 0/1 only, and no global RESPONSE command
 * (those carry the requester's TSN).
 */
function countable(p) {
    if (p.wasbroadcast || p.groupid || p.clusterid === GP_CLUSTER) return null;
    const z = zclHeader(p.data);
    if (z === null || z.type > 1) return null;
    if (z.type === 0 && RESPONSE_COMMANDS.has(z.cmd)) return null;
    return z;
}

function hex(value, width) {
    return `0x${value.toString(16).padStart(width, "0")}`;
}

/** `<cluster>/<what>` for the message that made us ask, for the wake-up report. */
function describeTrigger(cluster, z) {
    const what = z.type === 0 ? (z.cmd === 0x0a ? "report" : `global-${hex(z.cmd, 2)}`) : `command-${hex(z.cmd, 2)}`;
    return `${hex(cluster, 4)}/${what}`;
}

/** The one read the wake-up test sends: genBasic zclVersion, as `Device.ping` does. */
function isWakeRead(frame) {
    return (
        isBasicRead(frame) &&
        Array.isArray(frame.payload) &&
        frame.payload.length === 1 &&
        (frame.payload[0]?.attrId === 0 || frame.payload[0]?.attrId === "zclVersion")
    );
}

function wakeEndpoint(device) {
    const endpoints = device?.zh?.endpoints;
    if (!Array.isArray(endpoints)) return null;
    const found = endpoints.find((ep) => Array.isArray(ep?.inputClusters) && ep.inputClusters.includes(0)) ?? endpoints[0];
    return found && typeof found.read === "function" ? found : null;
}

function isObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function canListen(emitter) {
    return (
        emitter !== null &&
        typeof emitter === "object" &&
        typeof emitter.on === "function" &&
        (typeof emitter.removeListener === "function" || typeof emitter.off === "function")
    );
}

function unlisten(emitter, event, listener) {
    if (typeof emitter.removeListener === "function") emitter.removeListener(event, listener);
    else emitter.off(event, listener);
}

/**
 * Cuts the coordinator's byte stream into UNPI frames (`0xFE, length, cmd0, cmd1,
 * data[length], fcs`) with the rules of Zigbee2MQTT's own parser, but only reads:
 * chunks are never modified, and what is kept between chunks is a copy that is
 * always shorter than one frame (at most 259 bytes), so memory stays bounded
 * however malformed the stream is. Bytes before a start byte are skipped; a frame
 * with a wrong checksum is not delivered and scanning resumes one byte after its
 * start byte (so a false start byte cannot swallow a real frame).
 *
 * `onFrame(cmd0, cmd1, data, fresh)`: `data` is only valid during the call;
 * `fresh` is false for a frame that was already complete when the previous chunk
 * ended (found only after a resynchronisation), so it was received earlier than now.
 */
export class UnpiReader {
    #carry = new Uint8Array(0);
    #onFrame;
    #onError;

    constructor(onFrame, onError) {
        this.#onFrame = onFrame;
        this.#onError = onError;
    }

    /** Bytes held back for the next chunk. */
    get pending() {
        return this.#carry.length;
    }

    reset() {
        this.#carry = new Uint8Array(0);
    }

    push(chunk) {
        if (!(chunk instanceof Uint8Array) || chunk.length === 0) return;
        const old = this.#carry.length;
        const buf = old === 0 ? chunk : Buffer.concat([this.#carry, chunk]);
        const end = buf.length;
        let pos = 0;
        while (pos < end) {
            if (buf[pos] !== UNPI_SOF) {
                const sof = buf.indexOf(UNPI_SOF, pos);
                if (sof < 0) {
                    pos = end;
                    break;
                }
                pos = sof;
            }
            if (end - pos < 5) break; // start, length, cmd0, cmd1, checksum
            const length = buf[pos + 1];
            const total = length + 5;
            if (end - pos < total) break;
            let fcs = 0;
            for (let i = pos + 1; i < pos + total - 1; i++) fcs ^= buf[i];
            if (fcs !== buf[pos + total - 1]) {
                pos += 1;
                continue;
            }
            try {
                this.#onFrame(buf[pos + 2], buf[pos + 3], buf.subarray(pos + 4, pos + 4 + length), pos + total > old);
            } catch (error) {
                this.#onError?.(error);
            }
            pos += total;
        }
        this.#carry = pos >= end ? new Uint8Array(0) : Buffer.from(buf.subarray(pos));
    }
}

/** An `AF_INCOMING_MSG` body as the fields we use, or null when it is malformed. */
export function parseIncoming(d) {
    if (d.length < AF_INCOMING_FIXED) return null;
    const end = AF_INCOMING_FIXED + d[16];
    if (end > d.length) return null;
    const trailing = d.length - end;
    const withTrailer = trailing === AF_INCOMING_TRAILER;
    return {
        groupid: d[0] | (d[1] << 8),
        clusterid: d[2] | (d[3] << 8),
        srcaddr: d[4] | (d[5] << 8),
        srcendpoint: d[6],
        wasbroadcast: d[8],
        linkquality: d[9],
        timestamp: (d[11] | (d[12] << 8) | (d[13] << 16) | (d[14] << 24)) >>> 0,
        data: d.subarray(AF_INCOMING_FIXED, end),
        trailing,
        macsrc: withTrailer ? d[end] | (d[end + 1] << 8) : null,
        radius: withTrailer ? d[end + 2] : null,
    };
}

/** A `srcRtgInd` (route record) body, or null when it is malformed. */
export function parseSrcRtgInd(d) {
    if (d.length < 3) return null;
    const count = d[2];
    if (d.length < 3 + 2 * count) return null;
    const relaylist = [];
    for (let i = 0; i < Math.min(count, MAX_RELAYS); i++) relaylist.push(d[3 + 2 * i] | (d[4 + 2 * i] << 8));
    return { dstaddr: d[0] | (d[1] << 8), relaycount: count, relaylist };
}

/** `via` for the payload: "self", the VIA_KEEP busiest relays, the rest folded into "unknown". */
function viaJson(via) {
    const out = {};
    if (via.has("self")) out.self = via.get("self");
    let unknown = via.get("unknown") ?? 0;
    const relays = [];
    for (const [key, count] of via) {
        if (key !== "self" && key !== "unknown") relays.push([key, count]);
    }
    relays.sort((a, b) => b[1] - a[1]);
    for (let i = 0; i < relays.length; i++) {
        if (i < VIA_KEEP) out[relays[i][0]] = relays[i][1];
        else unknown += relays[i][1];
    }
    if (unknown > 0) out.unknown = unknown;
    return out;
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
    #caps = {
        adapter: null,
        round_trips: false,
        attempts: false,
        radio_clock: false,
        routes: false,
        hops: false,
        seq: false,
        wake: false,
        probe: true,
        zs: "off",
        zs_have: 0,
        zs_features: null,
        zs_nodes: null,
    };
    #adapter = null;
    #hooks = [];
    #token = null;
    #znp = null;
    #transport = null;
    #reader = null;
    #rawAt = 0;
    #rawSeen = false;
    #trailerFrames = 0;
    #plainFrames = 0;
    #radii = new Map();
    #frames = new WeakMap();
    #claim = null;

    #win = null;
    #windowIndex = 0;
    #windowTimer = null;
    #clock = new RadioClock();
    #clockMissing = false;
    #loop = null;
    #routes = new Map();
    #routeSerial = 0;
    #pending = new Map();
    #last = new Map();
    #faults = 0;
    #faultsThisWindow = 0;

    #probeTimer = null;
    #probeTail = Promise.resolve();
    #probeBusy = false;
    #onDemand = 0;
    #onDemandAt = -Infinity;

    // The wake-up test: at most one armed device, and at most one question outstanding.
    // `#wakeBusy` stays true until the adapter has settled the read, even after a cancel,
    // so a new question can never overlap an old one.
    #wake = null;
    #wakeBusy = false;
    #wakeClaim = null;

    // Report numbering: last TSN per device and source endpoint, and our own recent
    // requests (their answers carry OUR TSN and must not be counted).
    #seq = new Map();
    #sent = new Map();

    // ZeroStack telemetry (see the file header): negotiated state, serialised steps, data.
    #zsState = "off"; // off | starting | on | unsupported | refused | error
    #zs = { have: 0, features: null, nodes: null };
    #zsRefused = false;
    #zsSent = false; // a non-zero `want` may be active on the coordinator
    #zsFrameHook = null;
    #zsGroupHook = null;
    #zsPending = null;
    #zsChain = Promise.resolve();
    #zsTimer = null;
    #topoTimer = null;
    #zsRelearns = 0;
    #topo = new Map();
    #topoMeta = null;
    #topoFails = 0;
    #topoOff = false;
    #dup = new Map();
    #dupOverflow = 0;
    #dupBusy = false;
    #dupFails = 0;
    #dupOff = false;
    #groupSends = new Map();
    #zsStartDelayMs;
    #zsResetDelayMs;
    #zsFirstTopoMs;
    #zsTimeoutMs;
    #zsSettleMs;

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
        this.#zsStartDelayMs = o.zsStartDelayMs ?? ZS_START_DELAY_MS;
        this.#zsResetDelayMs = o.zsResetDelayMs ?? ZS_RESET_DELAY_MS;
        this.#zsFirstTopoMs = o.zsFirstTopoMs ?? ZS_FIRST_TOPO_MS;
        this.#zsTimeoutMs = o.zsTimeoutMs ?? ZS_SRSP_TIMEOUT_MS;
        this.#zsSettleMs = o.zsSettleMs ?? ZS_COBS_SETTLE_MS;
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
            this.#wakeCapability();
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
        // Give the coordinator back its plain protocol first (bounded: never hold up shutdown).
        try {
            let timer = null;
            const limit = new Promise((resolve) => {
                timer = this.#setTimeout(resolve, ZS_SHUTDOWN_MS);
                timer?.unref?.();
            });
            await Promise.race([this.#zsDisable(), limit]);
            if (timer !== null) this.#clearTimeout(timer);
            this.#zsRemoveFrameHook();
            this.#zsRemoveGroupGuard();
        } catch (error) {
            this.#fault(error);
        }
        this.#wakeFinish("cancelled");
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
        this.#wakeClaim = null;
        this.#seq.clear();
        this.#sent.clear();
        this.#pending.clear();
        this.#routes.clear();
        this.#last.clear();
        this.#radii.clear();
    }

    /** Called by a newer copy of this extension on the same adapter: drop hooks and timers only. */
    #retire() {
        void this.#zsDisable();
        this.#wakeFinish("cancelled");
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
        if (this.#zsTimer !== null) this.#clearTimeout(this.#zsTimer);
        if (this.#topoTimer !== null) this.#clearTimeout(this.#topoTimer);
        this.#zsTimer = null;
        this.#topoTimer = null;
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

    #wakeCapability() {
        for (const device of this.#zigbee.devicesIterator()) {
            if (device?.zh?.type === "Coordinator") continue;
            if (wakeEndpoint(device) !== null) {
                this.#caps.wake = true;
                return;
            }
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
        const transport = znp?.transport;
        if (canListen(transport)) {
            // The raw byte stream carries what herdsman drops (last relay, radius), so
            // it is the one source for rx and routes. It goes FIRST in the listener
            // list: receipt is stamped before herdsman spends time on earlier frames
            // of the same chunk.
            try {
                this.#reader = new UnpiReader(this.#onRawFrame, (error) => this.#fault(error));
                if (typeof transport.prependListener === "function") transport.prependListener("data", this.#onRawData);
                else transport.on("data", this.#onRawData);
                this.#transport = transport;
            } catch (error) {
                this.#fault(error);
                this.#reader = null;
            }
        }
        if (canListen(znp)) {
            // Dormant while the raw stream delivers; takes over (without hops) when
            // `transport` is not what it looks like and nothing is ever read from it.
            try {
                znp.on("received", this.#onZnp);
                this.#znp = znp;
            } catch (error) {
                this.#fault(error);
            }
        }
        if (this.#transport !== null || this.#znp !== null) {
            this.#caps.radio_clock = true;
            this.#caps.routes = true;
        } else {
            this.#caps.routes = discovery;
        }
    }

    /** Install one wrapper as an own property; returns whether it was installed. */
    #hook(adapter, name, build) {
        const entry = this.#install(adapter, name, build);
        if (entry === null) return false;
        this.#hooks.push(entry);
        return true;
    }

    /** Install one wrapper as an own property of `target`; returns its entry, or null. */
    #install(target, name, build) {
        try {
            const original = target[name];
            if (typeof original !== "function") return null;
            const entry = { target, name, wrapper: null, desc: Object.getOwnPropertyDescriptor(target, name), active: true };
            entry.wrapper = build(original, entry);
            Object.defineProperty(target, name, {
                value: entry.wrapper,
                writable: true,
                configurable: true,
                enumerable: entry.desc ? entry.desc.enumerable === true : false,
            });
            return entry;
        } catch (error) {
            this.#fault(error);
            return null;
        }
    }

    /** Put back what was there, but only when the property is still our wrapper. */
    #restore(entry) {
        entry.active = false;
        try {
            const target = entry.target;
            if (target && target[entry.name] === entry.wrapper) {
                if (entry.desc) Object.defineProperty(target, entry.name, entry.desc);
                else delete target[entry.name];
            }
        } catch (error) {
            this.#fault(error);
        }
    }

    #uninstallHooks() {
        const adapter = this.#adapter;
        for (let i = this.#hooks.length - 1; i >= 0; i--) this.#restore(this.#hooks[i]);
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
            if (this.#transport) unlisten(this.#transport, "data", this.#onRawData);
        } catch (error) {
            this.#fault(error);
        }
        this.#transport = null;
        this.#reader = null;
        this.#rawSeen = false;
        this.#trailerFrames = 0;
        this.#plainFrames = 0;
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
        this.#caps.hops = false;
        this.#caps.seq = false;
    }

    // ------------------------------------------------------------------ round trips

    #dev(ieee) {
        const devices = this.#win.devices;
        let d = devices.get(ieee);
        if (d === undefined) {
            if (devices.size >= MAX_DEVICES) return null;
            d = { rt: null, rx: null, routeN: null, wake: null, zs: null };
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
        const rec = { ieee, frame, start: this.#now(), calls: 0, firstAt: null, probe: false, wake: false, result: null, prev: this.#frames.get(frame) };
        this.#frames.set(frame, rec);
        const claim = this.#claim;
        if (claim !== null && claim.rec === null && claim.ieee === ieee && isBasicRead(frame)) {
            rec.probe = true;
            claim.rec = rec;
        }
        const wake = this.#wakeClaim;
        if (wake !== null && wake.rec === null && wake.ieee === ieee && isWakeRead(frame)) {
            rec.wake = true;
            wake.rec = rec;
        }
        this.#noteSent(ieee, frame);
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
            if (!rec.wake) this.#record(rec.ieee, outcome, rec.probe); // a wake-up question never counts as a round trip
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

    /** A chunk of the coordinator's byte stream, before herdsman has seen it. */
    #onRawData = (chunk) => {
        try {
            if (this.#stopped || this.#reader === null) return;
            this.#rawAt = this.#now();
            this.#reader.push(chunk);
        } catch (error) {
            this.#fault(error);
        }
    };

    #onRawFrame = (cmd0, cmd1, data, fresh) => {
        try {
            if (this.#stopped) return;
            if (cmd0 === 0x44 && cmd1 === 0x81) {
                const p = parseIncoming(data);
                if (p === null) return;
                this.#rawSeen = true;
                if (p.trailing === AF_INCOMING_TRAILER) this.#trailerFrames++;
                else this.#plainFrames++;
                this.#onIncoming(p, this.#rawAt, fresh, true);
            } else if (cmd0 === 0x45 && cmd1 === 0xc4) {
                const p = parseSrcRtgInd(data);
                if (p === null) return;
                this.#rawSeen = true;
                this.#onRoute(p, this.#rawAt);
            } else if (cmd0 === 0x44 && cmd1 === 0x80) {
                this.#onConfirm(data);
            } else if (cmd0 === 0x41 && cmd1 === 0x80) {
                this.#zsReset(); // SYS_RESET_IND: the coordinator restarted and forgot what we negotiated
            }
        } catch (error) {
            this.#fault(error);
        }
    };

    /** The parsed event: only a fallback, see #installHooks. */
    #onZnp = (obj) => {
        try {
            if (this.#stopped || this.#rawSeen) return;
            const name = obj?.command?.name;
            if (name === "incomingMsg") this.#onIncoming(obj.payload, this.#now(), true);
            else if (name === "srcRtgInd") this.#onRoute(obj.payload, this.#now());
        } catch (error) {
            this.#fault(error);
        }
    };

    #hopsReadable() {
        return this.#trailerFrames > 0 && this.#plainFrames === 0;
    }

    /** `h`: when the frame reached the host; `fresh`: false when that is only an upper bound. */
    #onIncoming(p, h, fresh, raw = false) {
        if (!isObject(p)) return;
        let transport = null;
        if (typeof p.timestamp === "number") {
            this.#clockMissing = false;
            if (fresh) transport = this.#clock.observe(p.timestamp, h);
        } else {
            this.#clockMissing = true;
        }
        if (transport !== null) this.#win.transport.add(transport);
        if (this.#clock.relearns !== this.#zsRelearns) {
            this.#zsRelearns = this.#clock.relearns;
            if (this.#zsState === "on") this.#zsReset(); // the radio clock saw a restart
        }
        const device = this.#lookup(p.srcaddr);
        if (!device || device.zh?.type === "Coordinator" || typeof device.ieeeAddr !== "string") return;
        const ieee = device.ieeeAddr;
        const dev = this.#dev(ieee);
        if (dev === null) return;
        const rx = (dev.rx ??= newRx());
        rx.n++;
        if (typeof p.linkquality === "number") rx.lqi = p.linkquality;
        if (transport !== null) rx.transport.add(transport);
        if (typeof p.macsrc === "number" && typeof p.radius === "number" && !p.wasbroadcast) this.#hop(ieee, rx, p, h);
        const z = countable(p);
        if (z !== null && !this.#isOurAnswer(ieee, p.clusterid, z)) {
            if (raw) this.#seqCount(ieee, rx, p, z, h);
            if (fresh) this.#wakeTrigger(ieee, p, z);
        }
        if (!fresh) return;
        const first = this.#pending.get(ieee);
        if ((first === undefined || h - first > PROC_STALE_MS) && isReportFrame(p)) this.#pending.set(ieee, h);
    }

    /** Count one frame's hops and last relay. See "Hops and last relay" at the top. `h`: when it reached the host. */
    #hop(ieee, rx, p, h) {
        let st = this.#radii.get(ieee);
        if (st === undefined) {
            if (this.#radii.size >= MAX_DEVICES) return;
            st = { exact: false, init: DEFAULT_RADIUS, maxR: -1, maxK: null, agree: 0, differ: 0, paired: 0 };
            this.#radii.set(ieee, st);
        }
        let hops = 1;
        let assumed = false;
        let key = "self";
        if (p.macsrc === p.srcaddr) {
            st.exact = true;
            st.init = p.radius;
        } else {
            if (st.exact && p.radius >= st.init) {
                // A relay can only lower the radius, so the initial radius changed.
                st.exact = false;
                st.maxR = -1;
                st.agree = 0;
                st.differ = 0;
            }
            if (p.radius > st.maxR) {
                st.maxR = p.radius;
                const relays = this.#routes.get(ieee)?.relays.length ?? 0;
                st.maxK = relays > 0 ? relays : null;
            }
            let init = st.init;
            if (!st.exact) {
                this.#radiusWitness(ieee, st, p, h);
                if (radiusConfirmed(st)) {
                    init = DEFAULT_RADIUS;
                } else {
                    // Nearly every stack starts at 30, so that is the guess. The route record
                    // describes the path TO the device at another moment; a frame coming back
                    // by a path one relay shorter or longer would shift a guess built on it by
                    // one hop. It is only believed when 30 would put the device several hops
                    // further than the record does: a device that starts well below 30.
                    const standard = Math.max(DEFAULT_RADIUS, st.maxR + 1);
                    const recorded = st.maxK !== null ? st.maxR + st.maxK : standard;
                    init = standard - recorded >= LOW_RADIUS_MARGIN ? recorded : standard;
                    assumed = true;
                }
            }
            hops = Math.min(MAX_HOPS, Math.max(2, init - p.radius + 1));
            key = this.#ieeeOf(p.macsrc) ?? "unknown";
        }
        (rx.hops ??= new Array(MAX_HOPS + 1).fill(0))[hops]++;
        if (assumed) rx.assumed = true;
        const via = (rx.via ??= new Map());
        if (key !== "unknown" && key !== "self" && !via.has(key) && via.size >= VIA_MAX_KEYS - 1) key = "unknown";
        via.set(key, (via.get(key) ?? 0) + 1);
    }

    /** One route record, once, as a witness for an initial radius of 30. See "Confirming the 30". */
    #radiusWitness(ieee, st, p, h) {
        const route = this.#routes.get(ieee);
        if (route === undefined || route.serial === st.paired || route.near !== p.macsrc) return;
        const age = h - route.heard;
        if (age < 0 || age > RADIUS_PAIR_MS) return;
        st.paired = route.serial;
        if (p.radius + route.relays.length === DEFAULT_RADIUS) st.agree++;
        else st.differ++;
        if (st.agree + st.differ > RADIUS_VOTES_KEEP) {
            st.agree >>= 1;
            st.differ >>= 1;
        }
    }

    /** `heard`: when the record reached the host, on the clock `#hop` gets its frames on. */
    #onRoute(p, heard) {
        if (!isObject(p) || !Array.isArray(p.relaylist)) return;
        const device = this.#lookup(p.dstaddr);
        if (!device || device.zh?.type === "Coordinator" || typeof device.ieeeAddr !== "string") return;
        const ieee = device.ieeeAddr;
        const list = p.relaylist.slice(0, MAX_RELAYS);
        const key = list.join(",");
        const relays = list.map((nwk) => this.#ieeeOf(nwk));
        const prev = this.#routes.get(ieee);
        const at = this.#wall();
        // For "Confirming the 30": the relay next to the coordinator (null for a longer
        // list than is kept, whose last relay is unknown), when it was heard, and which record it is.
        const near = list.length > 0 && list.length === p.relaylist.length ? list[list.length - 1] : null;
        const serial = ++this.#routeSerial;
        if (prev === undefined) {
            this.#routes.set(ieee, { key, relays, hops: relays.length + 1, at, near, heard, serial, dirty: true, sentIndex: -Infinity });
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
        prev.near = near;
        prev.heard = heard;
        prev.serial = serial;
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
            this.#radii.delete(id);
            this.#seq.delete(id);
            this.#sent.delete(id);
            this.#topo.delete(id);
            this.#dup.delete(id);
            if (this.#wake !== null && this.#wake.ieee === id) this.#wakeFinish("left");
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
            this.#zsDupRead();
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
        const hopsOn = this.#hopsReadable();
        this.#caps.hops = hopsOn;
        this.#caps.seq = this.#reader !== null;
        if (!this.#caps.wake) this.#wakeCapability(); // a first readable device may have joined since start
        const devices = {};
        const known = (ieee) => live.size === 0 || live.has(ieee);
        const index = this.#windowIndex;
        for (const [ieee, d] of win.devices) {
            if (!known(ieee)) continue;
            const out = {};
            const active = d.rt !== null || d.rx !== null || d.routeN !== null || d.wake !== null || d.zs !== null;
            if (d.rt !== null) out.rt = rtJson(d.rt);
            if (d.wake !== null) out.wake = wakeJson(d.wake);
            if (d.zs !== null) out.zs = zsJson(d.zs);
            if (d.rx !== null) {
                const rx = d.rx;
                out.rx = { n: rx.n, lqi: rx.lqi, transport: rx.transport.json(), proc: rx.proc.json() };
                if (hopsOn && rx.hops !== null) {
                    out.rx.hops = sparse(rx.hops);
                    out.rx.hops_assumed = rx.assumed;
                    const st = this.#radii.get(ieee);
                    if (st !== undefined) {
                        out.rx.hops_basis = st.exact ? "direct" : radiusConfirmed(st) ? "route" : "assumed";
                        out.rx.hops_votes = [st.agree, st.differ];
                    }
                    out.rx.via = viaJson(rx.via);
                }
                if (this.#caps.seq && rx.seq !== null) out.rx.seq = { ...rx.seq };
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
        for (const [ieee, t] of this.#topo) {
            if (known(ieee)) (devices[ieee] ??= {}).topo = { ...t };
        }
        for (const [ieee, c] of this.#dup) {
            if (known(ieee) && (c.aps > 0 || c.nwk > 0)) (devices[ieee] ??= {}).dup = { aps: c.aps, nwk: c.nwk };
        }
        const dupOverflow = this.#dupOverflow;
        this.#dup.clear();
        this.#dupOverflow = 0;
        const drift = this.#clock.driftPpm;
        const bridge = {
            loop_lag_ms: this.#loopLag(),
            transport: { n: win.transport.n, h: sparse(win.transport.counts), max: win.transport.n ? round1(win.transport.max) : null },
            clock: { state: this.#clockState(), drift_ppm: drift === null ? null : round1(drift) },
        };
        this.#caps.zs = this.#zsCapsState();
        this.#caps.zs_have = this.#zs.have;
        this.#caps.zs_features = this.#zs.features;
        this.#caps.zs_nodes = this.#zs.nodes;
        if (this.#config.zs_telemetry) {
            bridge.zs = { state: this.#caps.zs, have: this.#zs.have, features: this.#zs.features, nodes: this.#zs.nodes, topo: this.#topoMeta ? { ...this.#topoMeta } : null, dup_overflow: dupOverflow };
        }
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
        if (this.#wake !== null && !live.has(this.#wake.ieee)) this.#wakeFinish("left");
        for (const map of [this.#routes, this.#last, this.#radii, this.#seq, this.#sent, this.#topo]) {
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
            case "wake_probe":
                return this.#requestWakeProbe(request);
            case "wake_cancel":
                return { cancelled: this.#wakeFinish("cancelled") };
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
        if (request.zs_telemetry !== undefined) {
            if (typeof request.zs_telemetry !== "boolean") return { error: "zs_telemetry must be true or false" };
            next.zs_telemetry = request.zs_telemetry;
        }
        if (request.topo_interval !== undefined) {
            if (typeof request.topo_interval !== "number" || !Number.isFinite(request.topo_interval)) return { error: "topo_interval must be a number of seconds" };
            next.topo_interval = Math.min(MAX_INTERVAL_S, Math.max(MIN_INTERVAL_S, Math.round(request.topo_interval)));
        }
        const before = this.#config;
        this.#config = next;
        if (next.zs_telemetry && !before.zs_telemetry) this.#zsSchedule(this.#zsStartDelayMs);
        else if (!next.zs_telemetry && before.zs_telemetry) void this.#zsDisable();
        else if (next.zs_telemetry && next.topo_interval !== before.topo_interval && this.#zsState === "on") this.#zsArmTopology(next.topo_interval * 1000);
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
        const asked = this.#now();
        let began = asked;
        try {
            // waited_ms: how long the request stood behind an earlier probe before its
            // first ping left, so a slow answer is never blamed on the device.
            const results = await this.#exclusive(() => {
                began = this.#now();
                return this.#probe(device, count);
            });
            return { ...base, results, waited_ms: round1(began - asked) };
        } finally {
            this.#onDemand--;
            this.#onDemandAt = this.#now();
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
            if (!this.#probeBusy && this.#onDemand === 0 && this.#now() - this.#onDemandAt >= ON_DEMAND_QUIET_MS
                && this.#wake === null && !this.#wakeBusy) {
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

    // ------------------------------------------------------------------ report numbering

    /** Remember a request of ours: its cluster-specific answer carries OUR TSN, not the device's. */
    #noteSent(ieee, frame) {
        const tsn = frame?.header?.transactionSequenceNumber;
        if (!Number.isInteger(tsn)) return;
        let list = this.#sent.get(ieee);
        if (list === undefined) {
            if (this.#sent.size >= MAX_DEVICES) return;
            list = [];
            this.#sent.set(ieee, list);
        }
        const now = this.#now();
        while (list.length > 0 && now - list[0].at > SENT_TTL_MS) list.shift();
        if (list.length >= SENT_MAX) list.shift();
        list.push({ cluster: frame.cluster?.ID, tsn, at: now });
    }

    /** Is this frame the answer to one of our own requests? Consumes the match. */
    #isOurAnswer(ieee, cluster, z) {
        if (z.type !== 1) return false;
        const list = this.#sent.get(ieee);
        if (list === undefined) return false;
        const now = this.#now();
        const i = list.findIndex((s) => s.tsn === z.tsn && s.cluster === cluster && now - s.at <= SENT_TTL_MS);
        if (i < 0) return false;
        list.splice(i, 1);
        return true;
    }

    /** Count one frame against the device's (and source endpoint's) own counter. */
    #seqCount(ieee, rx, p, z, h) {
        let endpoints = this.#seq.get(ieee);
        if (endpoints === undefined) {
            if (this.#seq.size >= MAX_DEVICES) return;
            endpoints = new Map();
            this.#seq.set(ieee, endpoints);
        }
        const ep = Number.isInteger(p.srcendpoint) ? p.srcendpoint : 0;
        let st = endpoints.get(ep);
        if (st === undefined) {
            if (endpoints.size >= SEQ_MAX_ENDPOINTS) return;
            st = { last: -1, at: 0 };
            endpoints.set(ep, st);
        }
        const comparable = st.last >= 0 && h - st.at <= SEQ_SILENCE_MS;
        const previous = st.last;
        st.last = z.tsn;
        st.at = h;
        if (!comparable) return; // the first frame (or the first after a long silence) only seeds
        const c = (rx.seq ??= { ok: 0, repeat: 0, gap: 0, missed: 0, other: 0 });
        const delta = (z.tsn - previous + 256) & 0xff;
        if (delta === 1) c.ok++;
        else if (delta === 0) c.repeat++;
        else if (delta <= SEQ_MAX_GAP) {
            c.gap++;
            c.missed += delta - 1;
        } else c.other++;
    }

    // ------------------------------------------------------------------ wake-up test

    /** Why this device cannot be wake-tested, or `null` when it can. */
    #wakeRefusal(device) {
        const zh = device.zh;
        if (zh?.type === "Coordinator") return `${device.name} is the coordinator and cannot be tested`;
        if (zh?.type !== "EndDevice") return `${device.name} is mains powered and always awake (${zh?.type ?? "unknown type"}); use the normal probe instead`;
        if (device.options?.disabled) return `${device.name} is disabled`;
        if (!device.interviewed) return `${device.name} has not been interviewed`;
        if (wakeEndpoint(device) === null) return `${device.name} cannot be asked on this adapter`;
        return null;
    }

    #requestWakeProbe(request) {
        if (this.#stopped) return { error: "the timing extension is stopping" };
        const ieee = request.ieeeAddr;
        if (typeof ieee !== "string" || !/^0x[0-9a-f]{16}$/i.test(ieee)) return { error: `'${ieee}' is not an ieee address` };
        const device = this.#zigbee.resolveEntity({ ieeeAddr: ieee });
        if (!device || device.isGroup?.()) return { ieeeAddr: ieee, error: `${ieee} is not a known device` };
        const base = { ieeeAddr: ieee, name: device.name, type: device.zh?.type };
        const refusal = this.#wakeRefusal(device);
        if (refusal !== null) return { ...base, error: refusal };
        const count = request.count === undefined ? WAKE_COUNT_MAX : request.count;
        if (!Number.isInteger(count) || count < 1 || count > WAKE_COUNT_MAX) return { ...base, error: `count must be a whole number from 1 to ${WAKE_COUNT_MAX}` };
        const waitS = request.wait_s === undefined ? WAKE_WAIT_DEFAULT_S : request.wait_s;
        if (typeof waitS !== "number" || !Number.isFinite(waitS) || waitS < WAKE_WAIT_MIN_S || waitS > WAKE_WAIT_MAX_S) {
            return { ...base, error: `wait_s must be a number of seconds from ${WAKE_WAIT_MIN_S} to ${WAKE_WAIT_MAX_S}` };
        }
        if (this.#wake !== null) return { ...base, error: `${this.#wake.name} is already being tested; only one battery device can be tested at a time` };
        if (this.#wakeBusy) return { ...base, error: "the previous wake-up question has not finished yet; try again in a few seconds" };
        const w = {
            ieee,
            name: device.name,
            transaction: request.transaction,
            count,
            lastAskAt: -Infinity,
            asking: false,
            results: [],
            streak: 0,
            deadlineTimer: null,
            guardTimer: null,
        };
        // Arming sends nothing: it only starts the deadline.
        w.deadlineTimer = this.#setTimeout(() => this.#wakeFinish("deadline"), waitS * 1000);
        w.deadlineTimer?.unref?.();
        this.#wake = w;
        return { event: "armed", ieeeAddr: ieee, name: device.name, count, wait_s: waitS };
    }

    /** End the test (idempotent): stop its timers and send the one `done` event. */
    #wakeFinish(reason) {
        const w = this.#wake;
        if (w === null) return false;
        this.#wake = null;
        if (w.deadlineTimer !== null) this.#clearTimeout(w.deadlineTimer);
        if (w.guardTimer !== null) this.#clearTimeout(w.guardTimer);
        w.deadlineTimer = null;
        w.guardTimer = null;
        this.#publishEvent(w.transaction, { event: "done", reason, results: w.results });
        return true;
    }

    /** Not awaited, and fine after stop(): the wake-up test's events must never be lost or throw. */
    #publishEvent(transaction, body) {
        try {
            Promise.resolve(this.#mqtt.publish(RESPONSE_TOPIC, JSON.stringify({ transaction, ...body }))).catch((error) =>
                this.#logger.warning(`z2m_ha_timing: could not publish a wake-up event: ${error?.message ?? error}`),
            );
        } catch (error) {
            this.#fault(error);
        }
    }

    /**
     * A fresh, device-originated unicast frame arrived from the armed device: ask, once,
     * if every limit allows. Runs inside the radio handler, so it only decides; the read
     * itself is sent a microtask later, after herdsman has handled this chunk.
     */
    #wakeTrigger(ieee, p, z) {
        const w = this.#wake;
        if (w === null || w.ieee !== ieee || w.asking || this.#wakeBusy) return;
        if (p.clusterid === OTA_CLUSTER || w.results.length >= w.count) return;
        const now = this.#now();
        if (now - w.lastAskAt < WAKE_GAP_MS) return;
        w.asking = true;
        w.lastAskAt = now;
        const trigger = describeTrigger(p.clusterid, z);
        Promise.resolve()
            .then(() => this.#wakeAsk(w, trigger))
            .catch((error) => this.#fault(error));
    }

    async #wakeAsk(w, trigger) {
        const claim = { ieee: w.ieee, rec: null };
        try {
            if (this.#wake !== w || this.#stopped || this.#wakeBusy) {
                w.asking = false;
                return;
            }
            const device = this.#zigbee.resolveEntity({ ieeeAddr: w.ieee });
            const endpoint = device ? wakeEndpoint(device) : null;
            const started = this.#now();
            let outcome;
            if (endpoint === null) {
                outcome = { ok: false, error: new Error(`${w.name} has no endpoint to ask`) };
            } else {
                this.#wakeBusy = true;
                this.#wakeClaim = claim;
                let read;
                try {
                    // One question: no retries, no route repair, not queued, a 4 s timeout.
                    read = endpoint.read("genBasic", ["zclVersion"], { disableRecovery: true, sendPolicy: "immediate", timeout: WAKE_TIMEOUT_MS });
                } catch (error) {
                    read = Promise.reject(error);
                }
                const real = Promise.resolve(read).then(
                    () => ({ ok: true }),
                    (error) => ({ ok: false, error }),
                );
                real.then(() => {
                    this.#wakeBusy = false;
                    if (this.#wakeClaim === claim) this.#wakeClaim = null;
                });
                const guard = new Promise((resolve) => {
                    w.guardTimer = this.#setTimeout(() => resolve({ ok: false, error: new Error(`Timeout - no answer within ${WAKE_TIMEOUT_MS + WAKE_GUARD_MS} ms`) }), WAKE_TIMEOUT_MS + WAKE_GUARD_MS);
                    w.guardTimer?.unref?.();
                });
                outcome = await Promise.race([real, guard]);
                if (w.guardTimer !== null) this.#clearTimeout(w.guardTimer);
                w.guardTimer = null;
            }
            if (this.#wake !== w) return; // cancelled, expired or stopped meanwhile: the late result is dropped
            const index = w.results.length + 1;
            let sample;
            if (outcome.ok) {
                const hooked = claim.rec?.result;
                const ms = hooked?.kind === "ok" ? hooked.ms : this.#now() - started;
                sample = { index, ok: true, ms: round1(ms), trigger };
            } else {
                const bucket = classifyError(outcome.error);
                const silent = bucket === "timeout" || bucket === "no_ack" || bucket === "expired" || bucket === "no_route";
                sample = { index, ok: false, error: silent ? "no_answer" : "other", message: `${outcome.error?.message ?? outcome.error}`.slice(0, 200), trigger };
            }
            this.#recordWake(w.ieee, sample);
            w.results.push(sample);
            w.streak = sample.error === "no_answer" ? w.streak + 1 : 0;
            w.asking = false;
            this.#publishEvent(w.transaction, { event: "sample", ...sample });
            if (w.streak >= WAKE_MAX_NO_ANSWER) this.#wakeFinish("no_answer");
            else if (w.results.length >= w.count) this.#wakeFinish("complete");
        } catch (error) {
            w.asking = false;
            this.#fault(error);
        }
    }

    /** A wake-up answer goes to its own bucket; it never touches `rt`. */
    #recordWake(ieee, sample) {
        if (this.#stopped) return;
        const dev = this.#dev(ieee);
        if (dev === null) return;
        const wake = (dev.wake ??= newWake());
        if (!sample.ok) {
            wake.fail++;
            return;
        }
        wake.n++;
        wake.h[bucketIndex(sample.ms)]++;
        if (wake.max === null || sample.ms > wake.max) wake.max = sample.ms;
        wake.last = sample.ms;
        wake.lastAt = this.#wall();
    }

    // ------------------------------------------------------------------ ZeroStack telemetry

    #zsEnabled() {
        return this.#config.zs_telemetry === true && !this.#stopped;
    }

    /** `caps.zs`: off, starting, on, unsupported, refused or error. */
    #zsCapsState() {
        return this.#config.zs_telemetry ? this.#zsState : "off";
    }

    /** The znp object when it has everything the raw exchange needs, else null. */
    #zsUsable() {
        const znp = this.#adapter?.znp;
        if (this.#caps.adapter !== "ZStackAdapter" || !znp) return null;
        if (typeof znp.queue?.run !== "function" || typeof znp.transport?.write !== "function") return null;
        if (typeof znp.onFrame !== "function" || typeof znp.request !== "function") return null;
        if (znp.transport.isOpen === false) return null;
        return znp;
    }

    /** One step at a time: negotiation, topology pages, dup reads and shutdown never overlap. */
    #zsRun(fn) {
        const next = this.#zsChain.then(() => fn()).catch((error) => this.#fault(error));
        this.#zsChain = next;
        return next;
    }

    #zsSchedule(ms) {
        if (this.#zsTimer !== null) this.#clearTimeout(this.#zsTimer);
        this.#zsTimer = this.#setTimeout(() => {
            this.#zsTimer = null;
            void this.#zsNegotiate();
        }, ms);
        this.#zsTimer?.unref?.();
    }

    /** The coordinator forgot what was negotiated (it restarted): ask again, later. */
    #zsReset() {
        if (!this.#zsEnabled() || this.#zsRefused || this.#zsFrameHook === null) return;
        this.#zs = { have: 0, features: null, nodes: null };
        this.#zsSent = false;
        this.#zsState = "starting";
        this.#zsStopPolling();
        this.#zsSchedule(this.#zsResetDelayMs);
    }

    #zsStopPolling() {
        if (this.#topoTimer !== null) this.#clearTimeout(this.#topoTimer);
        this.#topoTimer = null;
        this.#topo.clear();
        this.#topoMeta = null;
        this.#dup.clear();
        this.#dupOverflow = 0;
    }

    /** Expect the next SRSP of `cmd1`; resolves to its data or null after the timeout. */
    #zsExpect(cmd1) {
        let resolve;
        const promise = new Promise((r) => {
            resolve = r;
        });
        const pending = {
            cmd1,
            done: false,
            timer: null,
            resolve: (value) => {
                if (pending.done) return;
                pending.done = true;
                if (pending.timer !== null) this.#clearTimeout(pending.timer);
                if (this.#zsPending === pending) this.#zsPending = null;
                resolve(value);
            },
        };
        pending.timer = this.#setTimeout(() => pending.resolve(null), this.#zsTimeoutMs);
        pending.timer?.unref?.();
        this.#zsPending = pending;
        return { promise, cancel: () => pending.resolve(null) };
    }

    /** Our hook on `znp.onFrame` hands us each ZeroStack reply; herdsman never sees it. */
    #zsDeliver(frame) {
        const pending = this.#zsPending;
        if (pending === null || pending.cmd1 !== frame[3]) return;
        pending.resolve(Buffer.from(frame.subarray(4, 4 + frame[1])));
    }

    /**
     * One raw SREQ, alone: inside herdsman's own request queue (so it can never overlap
     * one of herdsman's SREQs), held only until our SRSP arrives or `zsTimeoutMs` passes.
     * Resolves to the reply data, or null. Never throws.
     */
    async #zsExchange(znp, cmd1, frame, onReply) {
        try {
            return await znp.queue.run(async () => {
                this.#zsInstallFrameHook(znp); // idempotent; a reply must never reach herdsman's parser
                const wait = this.#zsExpect(cmd1);
                try {
                    znp.transport.write(frame);
                } catch (error) {
                    wait.cancel();
                    throw error;
                }
                const reply = await wait.promise;
                if (reply !== null && onReply) await onReply(reply);
                return reply;
            });
        } catch (error) {
            this.#fault(error);
            return null;
        }
    }

    #zsInstallFrameHook(znp) {
        if (this.#zsFrameHook !== null) return;
        const self = this;
        this.#zsFrameHook = this.#install(znp, "onFrame", (original) => {
            return function onFrame(...args) {
                if (isZsSrsp(args[0])) {
                    try {
                        self.#zsDeliver(args[0]);
                    } catch (error) {
                        self.#fault(error);
                    }
                    return undefined;
                }
                return original.apply(this, args);
            };
        });
    }

    #zsRemoveFrameHook() {
        const entry = this.#zsFrameHook;
        this.#zsFrameHook = null;
        if (entry !== null) this.#restore(entry);
    }

    /** Group sends in flight: their confirms carry a group id, which is not a device address. */
    #zsInstallGroupGuard(adapter) {
        if (this.#zsGroupHook !== null || typeof adapter?.sendZclFrameToGroup !== "function") return;
        const self = this;
        const entry = this.#install(adapter, "sendZclFrameToGroup", (original, e) => {
            return function sendZclFrameToGroup(...args) {
                let id = null;
                if (e.active) {
                    try {
                        id = self.#groupBegin(args[0]);
                    } catch (error) {
                        self.#fault(error);
                    }
                }
                let result;
                try {
                    result = original.apply(this, args);
                } catch (error) {
                    self.#groupEnd(id);
                    throw error;
                }
                if (id !== null) {
                    try {
                        if (result !== null && typeof result === "object" && typeof result.then === "function") {
                            result.then(
                                () => self.#groupEnd(id),
                                () => self.#groupEnd(id),
                            );
                        } else {
                            self.#groupEnd(id);
                        }
                    } catch (error) {
                        self.#fault(error);
                    }
                }
                return result;
            };
        });
        if (entry !== null) {
            this.#hooks.push(entry);
            this.#zsGroupHook = entry;
        }
    }

    #zsRemoveGroupGuard() {
        const entry = this.#zsGroupHook;
        this.#zsGroupHook = null;
        if (entry === null) return;
        this.#restore(entry);
        const i = this.#hooks.indexOf(entry);
        if (i >= 0) this.#hooks.splice(i, 1);
        this.#groupSends.clear();
    }

    #groupBegin(id) {
        if (!Number.isInteger(id)) return null;
        if (!this.#groupSends.has(id) && this.#groupSends.size >= ZS_GROUP_GUARD_MAX) return null;
        this.#groupSends.set(id, (this.#groupSends.get(id) ?? 0) + 1);
        return id;
    }

    #groupEnd(id) {
        if (id === null) return;
        const n = (this.#groupSends.get(id) ?? 0) - 1;
        if (n > 0) this.#groupSends.set(id, n);
        else this.#groupSends.delete(id);
    }

    /** Switch the setting on: ping, then (only if the coordinator says so) negotiate. */
    #zsNegotiate() {
        return this.#zsRun(async () => {
            if (!this.#zsEnabled() || this.#zsRefused) return;
            const znp = this.#zsUsable();
            if (znp === null) {
                this.#zsState = "unsupported";
                this.#logger.info("z2m_ha_timing: ZeroStack telemetry needs the ZStack adapter with a writable stream; nothing was sent");
                return;
            }
            this.#zsState = "starting";
            this.#zs = { have: 0, features: null, nodes: null };
            this.#zsStopPolling();
            let capabilities;
            try {
                const reply = await znp.request(1, "ping", { capabilities: 1 });
                capabilities = reply?.payload?.capabilities;
            } catch (error) {
                this.#zsState = "error";
                this.#logger.warning(`z2m_ha_timing: ZeroStack: the coordinator did not answer a ping (${error?.message ?? error}); telemetry stays off`);
                return;
            }
            if (!this.#zsEnabled()) return;
            if (!Number.isInteger(capabilities) || (capabilities & MT_CAP_ZS) === 0) {
                this.#zsState = "unsupported";
                this.#logger.info("z2m_ha_timing: ZeroStack: this coordinator has no ZeroStack extensions; nothing was sent");
                return;
            }
            // Our own replies must be consumed before the first one can arrive.
            this.#zsInstallFrameHook(znp);
            if (this.#zsFrameHook === null) {
                this.#zsState = "error";
                return;
            }
            this.#zsInstallGroupGuard(this.#adapter);
            const want = ZS_WANT_ALLOWED & ~(this.#reader === null ? ZS_CAPS_EXT_CONFIRM : 0);
            this.#zsSent = true;
            let refused = false;
            const raw = await this.#zsExchange(znp, ZS_CAPS, zsCapsFrame(want), async (data) => {
                const have = data.length > 2 ? data[2] : 0;
                if ((have & ~want) !== 0) {
                    refused = true;
                    await this.#zsEmergency(znp, have);
                }
            });
            if (refused) {
                this.#zsRemoveFrameHook();
                this.#zsRemoveGroupGuard();
                return;
            }
            const caps = raw === null ? null : parseCapsReply(raw);
            if (caps === null || caps.status !== 0 || caps.version !== ZS_PROTOCOL) {
                this.#zsState = "error";
                this.#logger.warning(
                    `z2m_ha_timing: ZeroStack: unexpected answer to SYS_ZS_CAPS (${raw === null ? "none" : raw.toString("hex")}); switching coordinator telemetry off`,
                );
                await this.#zsExchange(znp, ZS_CAPS, zsCapsFrame(0));
                this.#zsSent = false;
                return;
            }
            this.#zs = { have: caps.have, features: caps.features, nodes: caps.nodes };
            this.#zsState = "on";
            this.#zsRelearns = this.#clock.relearns;
            this.#logger.info(`z2m_ha_timing: ZeroStack telemetry on (granted 0x${caps.have.toString(16)}, features 0x${caps.features.toString(16)}, ${caps.nodes} nodes)`);
            this.#zsArmTopology(this.#zsFirstTopoMs);
        });
    }

    /**
     * The coordinator granted something that was never requested (inside the queue, so
     * herdsman cannot talk meanwhile). COBS-Mux is undone with a COBS-framed request;
     * then, in every case, an UNPI `want = 0`, whose reply also proves we speak UNPI.
     */
    async #zsEmergency(znp, have) {
        this.#zsRefused = true;
        this.#zsState = "refused";
        this.#logger.error(
            `z2m_ha_timing: ZeroStack: the coordinator granted 0x${have.toString(16)}, which was never requested ` +
                "(0x01 = COBS-Mux, 0x04 = incoming-message format); undoing it and keeping coordinator telemetry off until Zigbee2MQTT restarts",
        );
        if (have & 0x01) {
            try {
                znp.transport.write(cobsMuxFrame(1, SYS_SREQ, ZS_CAPS, [ZS_PROTOCOL, 0, ZS_WINDOW_HINT]));
            } catch (error) {
                this.#fault(error);
            }
            await this.#sleep(this.#zsSettleMs);
        }
        const wait = this.#zsExpect(ZS_CAPS);
        try {
            znp.transport.write(zsCapsFrame(0));
        } catch (error) {
            wait.cancel();
            this.#fault(error);
            return;
        }
        const reply = await wait.promise;
        const caps = reply === null ? null : parseCapsReply(reply);
        if (caps === null || caps.have !== 0) {
            this.#logger.error("z2m_ha_timing: ZeroStack: could not confirm that the coordinator is back to plain UNPI; restart Zigbee2MQTT and the coordinator if devices stop answering");
        } else {
            this.#zsSent = false;
            this.#logger.info("z2m_ha_timing: ZeroStack: the coordinator is back to the standard protocol");
        }
    }

    /** Setting off, `stop()` or a newer copy: `want = 0` (best effort), then give the stream back. */
    #zsDisable() {
        return this.#zsRun(async () => {
            this.#zsStopPolling();
            if (this.#zsTimer !== null) this.#clearTimeout(this.#zsTimer);
            this.#zsTimer = null;
            try {
                const znp = this.#zsUsable();
                if (this.#zsSent && znp !== null) {
                    await this.#zsExchange(znp, ZS_CAPS, zsCapsFrame(0));
                    this.#zsSent = false;
                }
            } catch (error) {
                this.#fault(error);
            } finally {
                this.#zsSent = false;
                this.#zs = { have: 0, features: null, nodes: null };
                if (!this.#zsRefused) this.#zsState = "off";
                this.#zsRemoveFrameHook();
                this.#zsRemoveGroupGuard();
            }
        });
    }

    #zsArmTopology(ms) {
        if (this.#topoTimer !== null) this.#clearTimeout(this.#topoTimer);
        this.#topoTimer = null;
        if (!this.#zsEnabled() || this.#zsState !== "on" || this.#topoOff) return;
        if (!(this.#zs.have & ZS_CAPS_TOPOLOGY) || !((this.#zs.features ?? 0) & ZS_CAPS_TOPOLOGY)) return;
        this.#topoTimer = this.#setTimeout(() => {
            this.#topoTimer = null;
            void this.#topoTick();
        }, ms);
        this.#topoTimer?.unref?.();
    }

    async #topoTick() {
        await this.#zsRun(() => this.#zsTopology());
        this.#zsArmTopology(this.#config.topo_interval * 1000);
    }

    /** Page the coordinator's device table into `#topo`. */
    async #zsTopology() {
        const znp = this.#zsUsable();
        if (znp === null || !this.#zsEnabled() || this.#zsState !== "on") return;
        for (let attempt = 0; attempt < 2; attempt++) {
            const lastTry = attempt === 1;
            const entries = [];
            let cursor = 0;
            let generation = null;
            let pages = 0;
            let restart = false;
            let failed = false;
            for (;;) {
                if (!this.#zsEnabled() || this.#zsState !== "on") return;
                if (pages >= ZS_TOPO_MAX_PAGES) {
                    failed = true;
                    break;
                }
                pages++;
                const raw = await this.#zsExchange(znp, ZS_TOPOLOGY, unpiFrame(SYS_SREQ, ZS_TOPOLOGY, [cursor & 0xff, cursor >>> 8]));
                const page = raw === null ? null : parseTopologyPage(raw);
                if (page === null) {
                    failed = true;
                    break;
                }
                if (generation !== null && page.generation !== generation) {
                    generation = page.generation;
                    if (!lastTry) {
                        restart = true; // the table changed between pages: start over, once
                        break;
                    }
                }
                generation ??= page.generation;
                entries.push(...page.entries);
                if (page.next === 0xffff) break;
                if (page.next <= cursor) {
                    failed = true;
                    break;
                }
                cursor = page.next;
            }
            if (restart) continue;
            if (failed) {
                this.#topoFails++;
                if (this.#topoFails === 3) {
                    this.#topoOff = true;
                    this.#logger.warning("z2m_ha_timing: ZeroStack: the topology dump failed three times in a row; it is switched off for this run");
                }
                return;
            }
            this.#topoFails = 0;
            this.#zsAcceptTopology(entries, generation, pages);
            return;
        }
    }

    #zsAcceptTopology(entries, generation, pages) {
        const byNwk = new Map();
        for (const e of entries) byNwk.set(e.nwk, e.ieee);
        const at = this.#wall();
        const next = new Map();
        for (const e of entries) {
            if (e.nwk === 0 || next.size >= MAX_DEVICES) continue; // the coordinator itself
            const lastHop = e.lastHop === e.nwk ? "self" : (byNwk.get(e.lastHop) ?? this.#ieeeOf(e.lastHop));
            next.set(e.ieee, {
                last_hop: lastHop,
                rssi: e.rssi,
                lqi: e.lqi,
                hops: e.hops > 0 ? e.hops : null,
                hops_kind: e.kind <= 2 ? e.kind : null,
                age_s: e.age === 0xffff ? null : e.age,
                at,
            });
        }
        this.#topo = next;
        this.#topoMeta = { at, generation, n: next.size, pages };
    }

    /** Read and clear the duplicate counters; the next window carries them. Never awaited by a window. */
    #zsDupRead() {
        if (this.#zsState !== "on" || this.#dupOff || !(this.#zs.have & ZS_CAPS_DUP_STATS) || !((this.#zs.features ?? 0) & ZS_CAPS_DUP_STATS)) return;
        if (this.#dupBusy) return;
        this.#dupBusy = true;
        void this.#zsRun(async () => {
            try {
                const znp = this.#zsUsable();
                if (znp === null || !this.#zsEnabled() || this.#zsState !== "on") return;
                const raw = await this.#zsExchange(znp, ZS_DUP_STATS, unpiFrame(SYS_SREQ, ZS_DUP_STATS, [0x00]));
                const stats = raw === null ? null : parseDupStats(raw);
                if (stats === null) {
                    this.#dupFails++;
                    if (this.#dupFails === 3) {
                        this.#dupOff = true;
                        this.#logger.warning("z2m_ha_timing: ZeroStack: the duplicate counters failed three times in a row; they are switched off for this run");
                    }
                    return;
                }
                this.#dupFails = 0;
                this.#dupOverflow = Math.min(0xffffffff, this.#dupOverflow + stats.overflow);
                for (const e of stats.entries) {
                    const ieee = this.#ieeeOf(e.nwk);
                    if (ieee === null) continue;
                    let c = this.#dup.get(ieee);
                    if (c === undefined) {
                        if (this.#dup.size >= MAX_DEVICES) continue;
                        c = { aps: 0, nwk: 0 };
                        this.#dup.set(ieee, c);
                    }
                    c.aps += e.aps;
                    c.nwk += e.nwkDups;
                }
            } finally {
                this.#dupBusy = false;
            }
        });
    }

    /** An extended `AF_DATA_CONFIRM`: how the first hop treated one command of ours. */
    #onConfirm(d) {
        if (this.#zsState !== "on" || !(this.#zs.have & ZS_CAPS_EXT_CONFIRM)) return;
        const c = parseExtConfirm(d);
        if (c === null || c.dst === 0 || c.dst >= 0xfff8 || this.#groupSends.has(c.dst)) return;
        const ieee = this.#ieeeOf(c.dst);
        if (ieee === null) return;
        const dev = this.#dev(ieee);
        if (dev === null) return;
        const z = (dev.zs ??= newZs());
        z.n++;
        if (c.status !== 0) z.fail++;
        if (!c.sent) return;
        z.sent++;
        z.mac[Math.min(3, c.macRetries)]++;
        z.aps += c.apsRetries;
        if (c.noAck) {
            z.noack++;
            return;
        }
        z.rssiN++;
        z.rssiSum += c.rssi;
        z.rssiLast = c.rssi;
        if (z.rssiMin === null || c.rssi < z.rssiMin) z.rssiMin = c.rssi;
    }
}
