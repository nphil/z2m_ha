"""Response-time and delivery statistics, from our `z2m_ha_timing.js` extension.

The extension (see that file for what it measures and how it stays out of the way)
pushes one window of counters and histograms every 60 seconds on
`<base>/bridge/z2m_timing`. This module merges those windows into rolling buckets,
turns the merged histograms into percentiles and plain flags, keeps the hourly and
daily history across restarts, and answers the five `z2m/latency*` websocket
commands. Everything that decides what "slow" means lives here and in the
LATENCY_* constants, so the panel and any later card agree.

How the numbers are built
-------------------------

A window is converted to a *bucket* (a plain, JSON-friendly dict) and merged, by
addition, into three tiers: the last 60 one-minute windows (memory only), 24 hourly
buckets and 14 daily buckets (both persisted). An hourly/daily bucket is the hour
or day, in UTC, in which a window ended. Every number in a window is a delta (the
extension resets its counters each window), so a restart of Zigbee2MQTT or of the
extension -- a new `boot` -- can only leave a gap, never corrupt a total. A window
that is replayed or older than the last one from the same boot is dropped.

Histograms are the extension's sparse form: `{bucket index (str): count}` over
`BOUNDS`, index `len(BOUNDS)` meaning "over the last bound". A bucket i holds
values in (BOUNDS[i-1], BOUNDS[i]] (the first from 0). Percentiles are linearly
interpolated inside the bucket the rank falls in. The exact `max` (and `last`) is
kept alongside, so the top non-empty bucket is only interpolated up to the largest
value really seen, and p100 is exact. Percentile resolution is therefore one
bucket wide below the top: good enough to say "40 ms or 400 ms", not "41 or 43".

Three things are approximations on purpose and are documented where they appear:
the event-loop lag is a percentile of percentiles (averaged across windows, the
exact maximum is kept), `radio_to_z2m_ms` only counts frames received after the
extension's radio clock had locked, and a hop count is only exact once the device's
initial radio radius has been seen on a direct frame (`rx.hops.assumed` says when it
has not).

Two further things are counted per device, and both are judged conservatively
because they sit next to a live network. Report numbering (`rx.seq`): the extension
follows each device's own ZCL sequence number and counts frames that followed on,
repeats, gaps (and how many frames a gap hides) and jumps; `rx.reports` only
reports the missed count when the counter is shown to be a plain one, and
`losing_reports` needs a clear, repeated loss on top. The wake-up test of a battery
device (`wake`): its answers are kept in their own bucket and never feed a flag.
"""

from __future__ import annotations

import asyncio
from collections import deque
from collections.abc import AsyncIterator, Callable, Iterable
import contextlib
import json
import logging
import math
import time
from typing import Any

from homeassistant.components import mqtt
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.storage import Store

from .const import (
    DOMAIN,
    LATENCY_BARS_LQI,
    LATENCY_BARS_RSSI,
    LATENCY_BASE_WINDOW,
    LATENCY_BRIDGE_BUSY_P99_MS,
    LATENCY_BRIDGE_LATE_MIN_SAMPLES,
    LATENCY_BRIDGE_LATE_P95_MS,
    LATENCY_CONFIG_DEFAULT,
    LATENCY_CONFIG_RESEND,
    LATENCY_CONFIG_TIMEOUT,
    LATENCY_DAILY_BUCKETS,
    LATENCY_DEFAULT_WINDOW,
    LATENCY_DUP_MIN,
    LATENCY_FAILING_MIN_ATTEMPTS,
    LATENCY_FAILING_RATIO,
    LATENCY_FAR_HOPS,
    LATENCY_FAR_MIN_SAMPLES,
    LATENCY_FIRST_WINDOW_GRACE,
    LATENCY_HELD_BACK_MIN_SAMPLES,
    LATENCY_HELD_BACK_P50_MS,
    LATENCY_HOURLY_BUCKETS,
    LATENCY_LAST_RELAY_SHARE,
    LATENCY_LINK_WEAK_LQI,
    LATENCY_LOSING_MIN_MISSED,
    LATENCY_LOSING_MIN_PCT,
    LATENCY_MIN_SAMPLES,
    LATENCY_MINUTE_WINDOWS,
    LATENCY_MQTT_MS_MAX,
    LATENCY_MQTT_MS_MIN,
    LATENCY_MQTT_SLOW_MIN_SAMPLES,
    LATENCY_MQTT_SLOW_P95_MS,
    LATENCY_PATH_VARIES_MIN_SAMPLES,
    LATENCY_PATH_VARIES_SHARE,
    LATENCY_PROBE_MARGIN,
    LATENCY_PROBE_PING_TIMEOUT,
    LATENCY_REPORTS_MIN_COUNTED,
    LATENCY_REPORTS_MIN_OK_SHARE,
    LATENCY_ROUTE_EVENTS_MIN,
    LATENCY_ROUTE_EVENTS_PER_HOUR,
    LATENCY_SAVE_DELAY,
    LATENCY_SLOW_P50_MS,
    LATENCY_SLOW_P95_MS,
    LATENCY_STORE_KEY,
    LATENCY_STORE_VERSION,
    LATENCY_TIMELINE,
    LATENCY_TIMELINE_MIN_SAMPLES,
    LATENCY_UNRELIABLE_FAIL_RATIO,
    LATENCY_UNRELIABLE_MIN_ATTEMPTS,
    LATENCY_UNRELIABLE_RETRY_RATIO,
    LATENCY_WAKE_ARM_TIMEOUT,
    LATENCY_WAKE_MARGIN,
    LATENCY_WATCH_P50_MS,
    LATENCY_WATCH_P95_MS,
    LATENCY_WINDOWS,
    LATENCY_ZS_MIN_SENT,
    LATENCY_ZS_RETRY_RATIO,
    LATENCY_ZS_RSSI_MIN_SAMPLES,
    LATENCY_ZS_WEAK_RSSI,
    REQ,
    SIGNAL_LATENCY,
    TOPIC_TIMING,
)

_LOGGER = logging.getLogger(__package__)

# The histogram bounds the extension publishes (`bounds` in every window). Windows
# that carry anything else are ignored rather than merged into the wrong buckets.
BOUNDS = (5, 10, 20, 35, 50, 75, 100, 150, 200, 300, 500, 750, 1000, 1500, 2000, 3000, 5000, 10000)

# The largest hop count the extension reports, and how many different last relays
# one device's `via` may name in a bucket (the busiest are kept, the rest are
# counted as "unknown").
MAX_HOPS = 32
VIA_LIMIT = 16

HOUR = 3600
DAY = 86400

# Device flags (problems that need a person), most important first; also the order
# they are listed in.
DEVICE_FLAGS = (
    "slow",
    "watch",
    "failing",
    "unreliable",
    "losing_reports",
    "held_back",
    "slow_route",
)
# Device notes: observations that are normal on their own (a healthy mesh alternates
# between equally good relays), listed in this order.
DEVICE_NOTES = (
    "route_unstable",
    "path_varies",
    "far",
    "behind_weak_relay",
    "link_retries",
    "weak_signal",
    "dup_repeats",
)
# A relay carrying these flags is what makes the devices behind it `slow_route`.
RELAY_FLAGS = ("slow", "failing", "unreliable")

CLOCK_STATES = ("locked", "learning", "unavailable")


class LatencyError(Exception):
    """A latency request could not be served (and why, in plain words)."""


# ---------------------------------------------------------------- small helpers


def _num(value: Any, default: float | None = None) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return default
    return float(value) if math.isfinite(value) else default


def _int(value: Any) -> int:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return 0
    return int(value) if math.isfinite(value) and value > 0 else 0


def _r1(value: float | None) -> float | None:
    return None if value is None else round(value, 1)


def _ms_to_s(value: Any) -> float | None:
    number = _num(value)
    return None if number is None else number / 1000


def _clean_hist(raw: Any) -> dict[str, int]:
    out: dict[str, int] = {}
    if isinstance(raw, dict):
        for key, count in raw.items():
            if isinstance(count, int) and not isinstance(count, bool) and count > 0:
                try:
                    index = int(key)
                except (TypeError, ValueError):
                    continue
                if 0 <= index <= len(BOUNDS):
                    out[str(index)] = out.get(str(index), 0) + count
    return out


def _bucket_index(ms: float) -> int:
    for index, bound in enumerate(BOUNDS):
        if ms <= bound:
            return index
    return len(BOUNDS)


def percentile(hist: dict[str, int], q: float, maximum: float | None) -> float | None:
    """The `q` quantile (0..1) of a sparse histogram, linearly interpolated.

    `maximum` is the exact largest value in the histogram (or None if unknown).
    It caps the top non-empty bucket, which is what makes p100, and a histogram of
    one sample, exact instead of a bucket edge.
    """
    total = sum(hist.values())
    if not total:
        return None
    top = max(int(k) for k in hist)
    if q >= 1 or total == 1:
        if maximum is not None:
            return maximum
        return float(BOUNDS[top]) if top < len(BOUNDS) else float(BOUNDS[-1])
    rank = q * total
    seen = 0
    for key in sorted(hist, key=int):
        count = hist[key]
        index = int(key)
        if seen + count >= rank:
            low = 0.0 if index == 0 else float(BOUNDS[index - 1])
            if index < len(BOUNDS):
                high = float(BOUNDS[index])
                if maximum is not None:
                    high = min(high, maximum)
            else:
                # Over the last bound there is no edge to interpolate to; the
                # exact maximum is the only upper end there is.
                high = maximum if maximum is not None else low
            return low + (max(high, low) - low) * ((rank - seen) / count)
        seen += count
    return maximum


def _summary(hist: dict[str, int], maximum: float | None, quantiles: tuple[float, ...]) -> dict[str, Any]:
    out: dict[str, Any] = {"n": sum(hist.values())}
    for q in quantiles:
        out[f"p{round(q * 100)}"] = _r1(percentile(hist, q, maximum))
    out["max"] = _r1(maximum) if out["n"] else None
    return out


# ------------------------------------------------------------ bucket structure


def _empty_hist() -> dict[str, Any]:
    return {"h": {}, "max": 0.0}


def _hist_obj(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        return _empty_hist()
    return {"h": _clean_hist(raw.get("h")), "max": _num(raw.get("max"), 0.0) or 0.0}


def _merge_hist_obj(into: dict[str, Any], add: dict[str, Any]) -> None:
    for key, count in add["h"].items():
        into["h"][key] = into["h"].get(key, 0) + count
    if add["max"] > into["max"]:
        into["max"] = add["max"]


def _empty_rt() -> dict[str, Any]:
    return {
        "h": {},
        "n": 0,
        "fail": 0,
        "retried": 0,
        "probes": 0,
        "errors": {},
        "max": None,
        "last": None,
        "last_at": None,
        "queue_max": None,
    }


def _rt_from_window(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    rt = _empty_rt()
    rt["h"] = _clean_hist(raw.get("h"))
    rt["n"] = sum(rt["h"].values())
    rt["fail"] = _int(raw.get("fail"))
    rt["retried"] = _int(raw.get("retried"))
    rt["probes"] = _int(raw.get("probes"))
    errors = raw.get("errors")
    if isinstance(errors, dict):
        rt["errors"] = {str(k): _int(v) for k, v in errors.items() if _int(v)}
    rt["max"] = _num(raw.get("max"))
    rt["last"] = _num(raw.get("last"))
    rt["last_at"] = _ms_to_s(raw.get("last_at"))
    rt["queue_max"] = _num(raw.get("queue_max"))
    return rt


def _merge_rt(into: dict[str, Any], add: dict[str, Any]) -> None:
    for key, count in add["h"].items():
        into["h"][key] = into["h"].get(key, 0) + count
    for field in ("n", "fail", "retried", "probes"):
        into[field] += add[field]
    for key, count in add["errors"].items():
        into["errors"][key] = into["errors"].get(key, 0) + count
    for field in ("max", "queue_max"):
        if add[field] is not None and (into[field] is None or add[field] > into[field]):
            into[field] = add[field]
    if add["last_at"] is not None and (into["last_at"] is None or add["last_at"] >= into["last_at"]):
        into["last"] = add["last"]
        into["last_at"] = add["last_at"]


SEQ_KEYS = ("ok", "repeat", "gap", "missed", "other")


def _empty_seq() -> dict[str, int]:
    return dict.fromkeys(SEQ_KEYS, 0)


def _clean_seq(raw: Any) -> dict[str, int]:
    """The five report-numbering counts of a window, each a non-negative whole number."""
    if not isinstance(raw, dict):
        return _empty_seq()
    return {key: _int(raw.get(key)) for key in SEQ_KEYS}


def _empty_rx() -> dict[str, Any]:
    return {
        "n": 0,
        "lqi": None,
        "tr": _empty_hist(),
        "proc": _empty_hist(),
        "hops": {},  # hop count (str) -> frames; empty when the extension cannot tell
        "assumed": False,  # an initial radius was guessed for some of those counts
        "via": {},  # last relay -> frames: "self" (direct), an IEEE address, or "unknown"
        "seq": _empty_seq(),  # report numbering: ok / repeat / gap / missed / other counts
    }


def _clean_hops(raw: Any) -> dict[str, int]:
    out: dict[str, int] = {}
    if isinstance(raw, dict):
        for key, count in raw.items():
            if isinstance(count, int) and not isinstance(count, bool) and count > 0:
                try:
                    hops = int(key)
                except (TypeError, ValueError):
                    continue
                if 1 <= hops <= MAX_HOPS:
                    out[str(hops)] = out.get(str(hops), 0) + count
    return out


def _cap_via(via: dict[str, int]) -> None:
    """Keep at most VIA_LIMIT keys: the busiest relays stay, the rest become "unknown"."""
    if len(via) <= VIA_LIMIT:
        return
    relays = sorted((k for k in via if k not in ("self", "unknown")), key=lambda k: (-via[k], k))
    for key in relays[VIA_LIMIT - 2 :]:
        via["unknown"] = via.get("unknown", 0) + via.pop(key)


def _clean_via(raw: Any) -> dict[str, int]:
    out: dict[str, int] = {}
    if isinstance(raw, dict):
        for key, count in raw.items():
            if (
                isinstance(key, str)
                and 0 < len(key) <= 64
                and isinstance(count, int)
                and not isinstance(count, bool)
                and count > 0
            ):
                out[key] = out.get(key, 0) + count
    _cap_via(out)
    return out


def _rx_from_window(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    rx = _empty_rx()
    rx["n"] = _int(raw.get("n"))
    lqi = _num(raw.get("lqi"))
    rx["lqi"] = None if lqi is None else int(lqi)
    rx["tr"] = _hist_obj(raw.get("transport"))
    rx["proc"] = _hist_obj(raw.get("proc"))
    rx["hops"] = _clean_hops(raw.get("hops"))
    rx["assumed"] = bool(rx["hops"]) and raw.get("hops_assumed") is True
    rx["via"] = _clean_via(raw.get("via"))
    rx["seq"] = _clean_seq(raw.get("seq"))
    return rx


def _add_counts(into: dict[str, int], add: Any) -> None:
    if isinstance(add, dict):
        for key, count in add.items():
            into[key] = into.get(key, 0) + count


def _merge_rx(into: dict[str, Any], add: dict[str, Any]) -> None:
    into["n"] += add["n"]
    if add["lqi"] is not None:
        into["lqi"] = add["lqi"]
    _merge_hist_obj(into["tr"], add["tr"])
    _merge_hist_obj(into["proc"], add["proc"])
    # Buckets saved before hops existed have none of these keys, on either side.
    _add_counts(into.setdefault("hops", {}), add.get("hops"))
    _add_counts(into.setdefault("via", {}), add.get("via"))
    _cap_via(into["via"])
    into["assumed"] = bool(into.get("assumed")) or bool(add.get("assumed"))
    # Buckets saved before report numbering existed have no `seq`, on either side.
    seq = into.setdefault("seq", _empty_seq())
    for key, count in _clean_seq(add.get("seq")).items():
        seq[key] = seq.get(key, 0) + count


def _hops_view(rx: dict[str, Any]) -> tuple[dict[str, Any] | None, list[dict[str, Any]] | None]:
    """`rx.hops` and `rx.last_hop` as the commands report them (None without data)."""
    hops_out = None
    counts = {int(k): v for k, v in (rx.get("hops") or {}).items()}
    if counts:
        hops_out = {
            # The most common hop count; on a tie the smaller.
            "typical": min(counts, key=lambda h: (-counts[h], h)),
            "min": min(counts),
            "max": max(counts),
            "dist": {str(h): counts[h] for h in sorted(counts)},
            "assumed": bool(rx.get("assumed")),
        }
    last_hop = None
    via = rx.get("via") or {}
    total = sum(via.values())
    if total:
        ordered = sorted(via.items(), key=lambda item: (-item[1], item[0] != "self", item[0]))
        last_hop = [
            {"ieee": None if key == "self" else key, "share": round(count / total, 3), "n": count}
            for key, count in ordered
        ]
    return hops_out, last_hop


def _empty_route() -> dict[str, Any]:
    return {"relays": None, "hops": None, "changes": 0, "discoveries": 0, "at": None}


def _route_from_window(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    route = _empty_route()
    relays = raw.get("relays")
    if isinstance(relays, list):
        route["relays"] = [r if isinstance(r, str) else None for r in relays]
    hops = _num(raw.get("hops"))
    route["hops"] = None if hops is None else int(hops)
    route["changes"] = _int(raw.get("changes"))
    route["discoveries"] = _int(raw.get("discoveries"))
    route["at"] = _ms_to_s(raw.get("at"))
    return route


def _merge_route(into: dict[str, Any], add: dict[str, Any]) -> None:
    into["changes"] += add["changes"]
    into["discoveries"] += add["discoveries"]
    if add["at"] is not None and (into["at"] is None or add["at"] >= into["at"]):
        into["relays"] = add["relays"]
        into["hops"] = add["hops"]
        into["at"] = add["at"]


def _reports_view(rx: dict[str, Any]) -> tuple[dict[str, Any] | None, bool]:
    """`rx.reports` and whether the device is `losing_reports`.

    The frames counted are those that followed the one before (`ok`), repeats, gap
    events and jumps; `missed` are the frames the gaps hide. A device's counter is
    only believed when it behaves like a plain counter in this window: enough frames
    and nearly all of them `ok`. Otherwise (some devices number frames from a counter
    shared with other traffic, or at random) the missed count would be noise, so it
    is withheld (`missed`, `missed_pct` None) and no flag can come from it.
    """
    seq = rx.get("seq") or {}
    ok, repeat, gap, missed, other = (_int(seq.get(key)) for key in SEQ_KEYS)
    counted = ok + repeat + gap + other
    if not counted:
        return None, False
    reliable = counted >= LATENCY_REPORTS_MIN_COUNTED and ok / counted >= LATENCY_REPORTS_MIN_OK_SHARE
    pct = missed / (counted + missed) * 100
    reports = {
        "counted": counted,
        "missed": missed if reliable else None,
        "missed_pct": round(pct, 1) if reliable else None,
        "repeats": repeat,
        "reliable": reliable,
    }
    losing = reliable and missed >= LATENCY_LOSING_MIN_MISSED and pct >= LATENCY_LOSING_MIN_PCT
    return reports, losing


def _bars(rssi: float | None, lqi: float | None) -> int | None:
    """Signal bars 1-4 from RSSI when known, else from LQI, else None."""
    for value, steps in ((rssi, LATENCY_BARS_RSSI), (lqi, LATENCY_BARS_LQI)):
        if value is not None:
            return 4 - sum(1 for step in steps if value < step)
    return None


def _path_kind(hops: dict[str, Any] | None, last_hop: list[dict[str, Any]] | None) -> tuple[str, str | None]:
    """How a device's messages reach the coordinator: ("direct", None), ("behind", relay) or ("unknown", None).

    Direct: the typical hop count is 1, or the busiest last relay is "self". Behind: the
    busiest last relay carries at least LAST_RELAY_SHARE of the frames. Without any path
    evidence a device is taken as direct (the coordinator's own readings are all there is).
    """
    if last_hop:
        main = last_hop[0]
        if (hops is not None and hops["typical"] == 1) or main["ieee"] is None:
            return "direct", None
        if main["n"] / sum(entry["n"] for entry in last_hop) >= LATENCY_LAST_RELAY_SHARE:
            return "behind", main["ieee"]
        return "unknown", None
    if hops is not None and hops["typical"] > 1:
        return "unknown", None
    return "direct", None


def _headline(entry: dict[str, Any]) -> dict[str, float | None]:
    """The three numbers a device is compared on across windows (same maths as the views)."""
    out: dict[str, float | None] = {"lost_pct": None, "p50": None, "ok_pct": None}
    rt = entry.get("rt")
    if rt is not None:
        attempts = rt["n"] + rt["fail"]
        out["p50"] = _r1(percentile(rt["h"], 0.5, rt["max"]))
        out["ok_pct"] = round(100 * rt["n"] / attempts, 1) if attempts else None
    rx = entry.get("rx")
    if rx is not None:
        reports, _ = _reports_view(rx)
        out["lost_pct"] = None if reports is None else reports["missed_pct"]
    return out


def _cell_char(entry: dict[str, Any] | None) -> str:
    """One timeline character for one device in one cell: `.` nothing heard, `o` ordinary, `x` trouble.

    Trouble is the flags' own rules (same constants) judged on this cell alone.
    """
    if entry is None:
        return "."
    heard = trouble = False
    rt, rx = entry.get("rt"), entry.get("rx")
    if rt is not None:
        n, fail = rt["n"], rt["fail"]
        heard = bool(n or fail or rt.get("probes"))
        attempts = n + fail
        if attempts >= LATENCY_TIMELINE_MIN_SAMPLES and fail / attempts >= LATENCY_UNRELIABLE_FAIL_RATIO:
            trouble = True
        elif n >= LATENCY_TIMELINE_MIN_SAMPLES and (
            percentile(rt["h"], 0.5, rt["max"]) >= LATENCY_SLOW_P50_MS
            or percentile(rt["h"], 0.95, rt["max"]) >= LATENCY_SLOW_P95_MS
        ):
            trouble = True
    if rx is not None:
        reports, losing = _reports_view(rx)
        heard = heard or bool(rx["n"]) or reports is not None
        trouble = trouble or losing
    return "x" if trouble else "o" if heard else "."


def _empty_wake() -> dict[str, Any]:
    return {"h": {}, "n": 0, "fail": 0, "max": None, "last": None, "last_at": None}


def _wake_from_window(raw: Any) -> dict[str, Any] | None:
    """A battery device's wake-up test answers (kept apart from `rt` on purpose)."""
    if not isinstance(raw, dict):
        return None
    wake = _empty_wake()
    wake["h"] = _clean_hist(raw.get("h"))
    wake["n"] = sum(wake["h"].values())
    wake["fail"] = _int(raw.get("fail"))
    wake["max"] = _num(raw.get("max"))
    wake["last"] = _num(raw.get("last"))
    wake["last_at"] = _ms_to_s(raw.get("last_at"))
    return wake


def _merge_wake(into: dict[str, Any], add: dict[str, Any]) -> None:
    for key, count in add["h"].items():
        into["h"][key] = into["h"].get(key, 0) + count
    for field in ("n", "fail"):
        into[field] += add[field]
    if add["max"] is not None and (into["max"] is None or add["max"] > into["max"]):
        into["max"] = add["max"]
    if add["last_at"] is not None and (into["last_at"] is None or add["last_at"] >= into["last_at"]):
        into["last"] = add["last"]
        into["last_at"] = add["last_at"]


def _empty_zs() -> dict[str, Any]:
    """First-hop delivery of the commands sent to a device (SMLIGHT ZeroStack confirms)."""
    return {
        "n": 0,  # confirms seen
        "sent": 0,  # of those, frames that actually went on the air
        "fail": 0,  # confirms with an error status
        "noack": 0,  # sent, but the first hop never acknowledged
        "aps": 0,  # APS retries, summed
        "mac": {},  # MAC retries per sent frame: "0", "1", "2", "3" (3 or more) -> frames
        "rssi_n": 0,  # acknowledged frames with a signal reading
        "rssi_sum": 0.0,
        "rssi_min": None,
        "rssi_last": None,
    }


def _zs_from_window(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    zs = _empty_zs()
    for key in ("n", "sent", "fail", "noack", "aps"):
        zs[key] = _int(raw.get(key))
    mac = raw.get("mac")
    if isinstance(mac, dict):
        for key in ("0", "1", "2", "3"):
            count = _int(mac.get(key))
            if count:
                zs["mac"][key] = count
    rssi = raw.get("rssi")
    if isinstance(rssi, dict):
        count, mean = _int(rssi.get("n")), _num(rssi.get("mean"))
        if count and mean is not None:
            zs["rssi_n"] = count
            zs["rssi_sum"] = mean * count
            zs["rssi_min"] = _num(rssi.get("min"))
            zs["rssi_last"] = _num(rssi.get("last"))
    return zs if zs["n"] else None


def _merge_zs(into: dict[str, Any], add: dict[str, Any]) -> None:
    for field in ("n", "sent", "fail", "noack", "aps", "rssi_n"):
        into[field] += add[field]
    into["rssi_sum"] += add["rssi_sum"]
    for key, count in add["mac"].items():
        into["mac"][key] = into["mac"].get(key, 0) + count
    if add["rssi_min"] is not None and (into["rssi_min"] is None or add["rssi_min"] < into["rssi_min"]):
        into["rssi_min"] = add["rssi_min"]
    if add["rssi_last"] is not None:
        into["rssi_last"] = add["rssi_last"]


def _empty_topo() -> dict[str, Any]:
    return {"last_hop": None, "rssi": None, "lqi": None, "hops": None, "hops_kind": None, "age_s": None, "at": None}


def _topo_from_window(raw: Any) -> dict[str, Any] | None:
    """The coordinator's own record of a device (a snapshot: the newest one is kept, never summed)."""
    if not isinstance(raw, dict):
        return None
    at = _ms_to_s(raw.get("at"))
    if at is None:
        return None
    topo = _empty_topo()
    last_hop = raw.get("last_hop")
    topo["last_hop"] = last_hop if isinstance(last_hop, str) and len(last_hop) <= 40 else None
    for key in ("rssi", "lqi", "hops", "hops_kind", "age_s"):
        number = _num(raw.get(key))
        topo[key] = None if number is None else int(number)
    topo["at"] = at
    return topo


def _merge_topo(into: dict[str, Any], add: dict[str, Any]) -> None:
    if into["at"] is None or (add["at"] or 0) >= into["at"]:
        into.update(add)


def _empty_dup() -> dict[str, int]:
    return {"aps": 0, "nwk": 0}


def _dup_from_window(raw: Any) -> dict[str, int] | None:
    """Repeats the coordinator rejected (a repeated copy of a message is dropped)."""
    if not isinstance(raw, dict):
        return None
    dup = {"aps": _int(raw.get("aps")), "nwk": _int(raw.get("nwk"))}
    return dup if dup["aps"] or dup["nwk"] else None


def _merge_dup(into: dict[str, int], add: dict[str, int]) -> None:
    into["aps"] += add["aps"]
    into["nwk"] += add["nwk"]


def _empty_bucket(start: float, end: float) -> dict[str, Any]:
    return {
        "t": start,  # when the bucket starts (epoch seconds)
        "e": end,  # when it ends
        "w": 0.0,  # seconds of data merged in
        "tr": _empty_hist(),  # all-device radio -> Zigbee2MQTT delay above baseline
        "ha": _empty_hist(),  # Zigbee2MQTT -> Home Assistant, one sample per window
        "loop": {"w": 0.0, "p50": 0.0, "p99": 0.0, "max": 0.0},  # sums weighted by seconds
        "dev": {},  # ieee -> {"rt": ..., "rx": ..., "route": ..., "wake": ...}
    }


def bucket_from_window(window: dict[str, Any], mqtt_ms: float | None) -> dict[str, Any] | None:
    """One extension window as a bucket, or None if it is not one we understand."""
    t0, t1 = _ms_to_s(window.get("t0")), _ms_to_s(window.get("t1"))
    if t0 is None or t1 is None or t1 < t0:
        return None
    bucket = _empty_bucket(t0, t1)
    seconds = t1 - t0
    bucket["w"] = seconds
    bridge = window.get("bridge")
    if isinstance(bridge, dict):
        bucket["tr"] = _hist_obj(bridge.get("transport"))
        lag = bridge.get("loop_lag_ms")
        if isinstance(lag, dict):
            p50, p99, peak = _num(lag.get("p50")), _num(lag.get("p99")), _num(lag.get("max"))
            if p50 is not None and p99 is not None and peak is not None:
                bucket["loop"] = {"w": seconds, "p50": p50 * seconds, "p99": p99 * seconds, "max": peak}
    if mqtt_ms is not None:
        bucket["ha"] = {"h": {str(_bucket_index(mqtt_ms)): 1}, "max": mqtt_ms}
    devices = window.get("devices")
    if isinstance(devices, dict):
        for ieee, entry in devices.items():
            if not isinstance(ieee, str) or not isinstance(entry, dict):
                continue
            rt, rx = _rt_from_window(entry.get("rt")), _rx_from_window(entry.get("rx"))
            route = _route_from_window(entry.get("route"))
            wake = _wake_from_window(entry.get("wake"))
            zs, topo, dup = (
                _zs_from_window(entry.get("zs")),
                _topo_from_window(entry.get("topo")),
                _dup_from_window(entry.get("dup")),
            )
            if rt or rx or route or wake or zs or topo or dup:
                bucket["dev"][ieee] = {
                    "rt": rt, "rx": rx, "route": route, "wake": wake, "zs": zs, "topo": topo, "dup": dup
                }
    return bucket


def merge_bucket(into: dict[str, Any], add: dict[str, Any]) -> None:
    """Add `add` into `into` (both buckets). Never aliases structures of `add`."""
    into["w"] += add["w"]
    _merge_hist_obj(into["tr"], add["tr"])
    _merge_hist_obj(into["ha"], add["ha"])
    loop, other = into["loop"], add["loop"]
    for key in ("w", "p50", "p99"):
        loop[key] += other[key]
    loop["max"] = max(loop["max"], other["max"])
    for ieee, entry in add["dev"].items():
        mine = into["dev"].setdefault(
            ieee, {"rt": None, "rx": None, "route": None, "wake": None, "zs": None, "topo": None, "dup": None}
        )
        for old in ("wake", "zs", "topo", "dup"):
            mine.setdefault(old, None)  # entries saved before these existed have none
        for field, empty, merge in (
            ("rt", _empty_rt, _merge_rt),
            ("rx", _empty_rx, _merge_rx),
            ("route", _empty_route, _merge_route),
            ("wake", _empty_wake, _merge_wake),
            ("zs", _empty_zs, _merge_zs),
            ("topo", _empty_topo, _merge_topo),
            ("dup", _empty_dup, _merge_dup),
        ):
            if entry.get(field) is not None:
                if mine[field] is None:
                    mine[field] = empty()
                merge(mine[field], entry[field])


# ------------------------------------------------------------------ the engine


def _wake_event(msg: dict[str, Any]) -> dict[str, Any] | None:
    """An extension wake-up message as a websocket event: `{"type": armed|sample|done, ...}`."""
    kind = msg.get("event")
    if kind not in ("armed", "sample", "done"):
        return None
    event = {key: value for key, value in msg.items() if key not in ("transaction", "event")}
    event["type"] = kind
    if kind == "done" and not isinstance(event.get("results"), list):
        event["results"] = []
    return event


class WakeTest:
    """One running wake-up test: what the extension confirmed, then its events.

    The extension only speaks when the battery device does, so the events arrive
    minutes apart; `events()` ends after the single `done`.
    """

    def __init__(
        self,
        engine: Z2MLatency,
        transaction: str,
        queue: asyncio.Queue[dict[str, Any]],
        armed: dict[str, Any],
        wait_s: int,
    ) -> None:
        self._engine = engine
        self._transaction = transaction
        self._queue = queue
        self.armed = armed
        self.finished = False
        self._deadline = engine.hass.loop.time() + wait_s + LATENCY_WAKE_MARGIN

    async def events(self) -> AsyncIterator[dict[str, Any]]:
        """The `sample` events, then one `done`. Raises LatencyError if the extension goes silent."""
        try:
            while True:
                try:
                    async with asyncio.timeout_at(self._deadline):
                        msg = await self._queue.get()
                except TimeoutError:
                    raise LatencyError(
                        "Zigbee2MQTT stopped reporting on the wake-up test."
                        " It may have restarted; the test has been cancelled."
                    ) from None
                if msg.get("stopped"):
                    raise LatencyError("The Zigbee integration is shutting down.")
                if msg.get("error") and "event" not in msg:
                    raise LatencyError(str(msg["error"]))
                event = _wake_event(msg)
                if event is None:
                    continue
                if event["type"] == "done":
                    self.finished = True
                yield event
                if self.finished:
                    return
        finally:
            self._engine._streams.pop(self._transaction, None)  # noqa: SLF001

    async def cancel(self) -> None:
        """Stop the test now (a no-op once it has ended)."""
        if self.finished:
            return
        self.finished = True
        self._engine._streams.pop(self._transaction, None)  # noqa: SLF001
        try:
            await self._engine.async_wake_cancel()
        except LatencyError as err:
            _LOGGER.debug("Could not cancel the wake-up test: %s", err)


class Z2MLatency:
    """Merges extension windows and serves the `z2m/latency*` commands."""

    def __init__(
        self,
        hass: HomeAssistant,
        base_topic: str,
        get_devices: Callable[[], list[dict[str, Any]]],
    ) -> None:
        self.hass = hass
        self.base_topic = base_topic
        self._get_devices = get_devices
        self._store: Store[dict[str, Any]] = Store(hass, LATENCY_STORE_VERSION, LATENCY_STORE_KEY)
        self._time: Callable[[], float] = time.time
        self.minute: deque[dict[str, Any]] = deque(maxlen=LATENCY_MINUTE_WINDOWS)
        self.hourly: dict[int, dict[str, Any]] = {}
        self.daily: dict[int, dict[str, Any]] = {}
        # Latest relay list per device: {ieee: {"relays", "hops", "at"}}.
        self.routes: dict[str, dict[str, Any]] = {}
        self.config: dict[str, Any] = dict(LATENCY_CONFIG_DEFAULT)
        self.caps: dict[str, Any] | None = None
        self.clock_state = "unavailable"
        self.received_at: float | None = None
        # None until the installer has decided; see set_installed.
        self.installed: bool | None = None
        self.reason: str | None = None
        self._installed_at: float | None = None
        self._boot: Any = None
        self._last_t1: float | None = None
        self._warned_bounds = False
        self._config_sent_at = 0.0
        self._transaction = 0
        self._waiters: dict[str, asyncio.Future[dict[str, Any]]] = {}
        # Running wake-up tests: transaction -> every message the extension sends on it.
        self._streams: dict[str, asyncio.Queue[dict[str, Any]]] = {}

    # ------------------------------------------------------------- lifecycle

    async def async_load(self) -> None:
        """Read the persisted hourly/daily buckets, preference and last routes."""
        try:
            data = await self._store.async_load()
        except Exception:  # noqa: BLE001 -- a damaged file must not stop setup
            _LOGGER.warning("Could not read the saved response-time history; starting empty", exc_info=True)
            return
        if not isinstance(data, dict):
            return
        try:
            for key, bucket in (data.get("hourly") or {}).items():
                self.hourly[int(key)] = bucket
            for key, bucket in (data.get("daily") or {}).items():
                self.daily[int(key)] = bucket
            self.routes = dict(data.get("routes") or {})
            config = data.get("config")
            if isinstance(config, dict) and isinstance(config.get("background"), bool):
                self.config["background"] = config["background"]
            if isinstance(config, dict) and isinstance(config.get("interval"), (int, float)):
                self.config["interval"] = int(config["interval"])
            if isinstance(config, dict) and isinstance(config.get("zs_telemetry"), bool):
                self.config["zs_telemetry"] = config["zs_telemetry"]
            if isinstance(config, dict) and isinstance(config.get("topo_interval"), (int, float)):
                self.config["topo_interval"] = int(config["topo_interval"])
            if isinstance(data.get("caps"), dict):
                self.caps = data["caps"]
            self.received_at = _num(data.get("received_at"))
        except (TypeError, ValueError, AttributeError):
            _LOGGER.warning("The saved response-time history is damaged; starting empty", exc_info=True)
            self.hourly.clear()
            self.daily.clear()
            self.routes.clear()
            return
        self._prune(self._time())

    @callback
    def async_stop(self) -> None:
        for waiter in self._waiters.values():
            if not waiter.done():
                waiter.set_exception(LatencyError("The Zigbee integration is shutting down."))
        self._waiters.clear()
        for stream in self._streams.values():
            with contextlib.suppress(asyncio.QueueFull):
                stream.put_nowait({"stopped": True})
        self._streams.clear()

    async def async_flush(self) -> None:
        """Write the history now (unload / shutdown)."""
        await self._store.async_save(self._to_save())

    @callback
    def _schedule_save(self) -> None:
        self._store.async_delay_save(self._to_save, LATENCY_SAVE_DELAY)

    def _to_save(self) -> dict[str, Any]:
        return {
            "hourly": {str(k): v for k, v in self.hourly.items()},
            "daily": {str(k): v for k, v in self.daily.items()},
            "routes": self.routes,
            "config": self.config,
            "caps": self.caps,
            "received_at": self.received_at,
        }

    # -------------------------------------------------------- install status

    @callback
    def set_installed(self, installed: bool, reason: str | None = None) -> None:
        """Record what the installer decided about the timing extension."""
        self.installed = installed
        self.reason = None if installed else reason
        self._installed_at = self._time() if installed else None

    def status(self, now: float | None = None) -> tuple[bool, str | None]:
        """(supported, plain reason when not)."""
        now = self._time() if now is None else now
        if self.installed is False:
            return False, self.reason or "The response-time extension is not installed in Zigbee2MQTT."
        if self.installed is None:
            if self.received_at is None:
                return False, "The response-time extension is still being set up."
            return True, None
        if (
            self.received_at is None
            and self._installed_at is not None
            and now - self._installed_at > LATENCY_FIRST_WINDOW_GRACE
        ):
            return (
                False,
                "The response-time extension is installed but has not reported yet."
                " Zigbee2MQTT may still be starting, or it could not load it.",
            )
        return True, None

    # ---------------------------------------------------------------- ingest

    def known_devices(self) -> dict[str, dict[str, Any]]:
        return {
            d["ieee_address"]: d
            for d in self._get_devices()
            if isinstance(d, dict) and isinstance(d.get("ieee_address"), str)
        }

    def resolve(self, ident: str) -> str | None:
        """The ieee behind an ieee address or a friendly name."""
        devices = self._get_devices()
        for device in devices:
            if device.get("ieee_address") == ident:
                return ident
        for device in devices:
            if device.get("friendly_name") == ident and isinstance(device.get("ieee_address"), str):
                return device["ieee_address"]
        return None

    @callback
    def on_window(self, msg: mqtt.ReceiveMessage) -> None:
        """MQTT handler for `<base>/bridge/z2m_timing`."""
        try:
            payload = json.loads(msg.payload)
        except ValueError:
            return
        if isinstance(payload, dict):
            self.ingest(payload, self._time())

    def ingest(self, window: dict[str, Any], received: float) -> bool:
        """Merge one window. Returns False when it was ignored."""
        if window.get("v") != 1:
            return False
        if list(window.get("bounds") or []) != list(BOUNDS):
            if not self._warned_bounds:
                self._warned_bounds = True
                _LOGGER.warning("Ignoring response-time windows with unexpected histogram bounds")
            return False
        t1 = _ms_to_s(window.get("t1"))
        boot = window.get("boot")
        if t1 is None:
            return False
        if boot == self._boot and self._last_t1 is not None and t1 <= self._last_t1:
            return False  # a replay, or a window older than one already merged
        sent_at = _ms_to_s(window.get("sent_at"))
        mqtt_ms = None
        if sent_at is not None:
            candidate = (received - sent_at) * 1000
            if LATENCY_MQTT_MS_MIN <= candidate <= LATENCY_MQTT_MS_MAX:
                mqtt_ms = max(candidate, 0.0)
        bucket = bucket_from_window(window, mqtt_ms)
        if bucket is None:
            return False
        known = self.known_devices()
        if known:
            bucket["dev"] = {i: d for i, d in bucket["dev"].items() if i in known}
        self._boot, self._last_t1 = boot, t1

        self.minute.append(bucket)
        for tier, size, keep in (
            (self.hourly, HOUR, LATENCY_HOURLY_BUCKETS),
            (self.daily, DAY, LATENCY_DAILY_BUCKETS),
        ):
            index = int(t1 // size)
            target = tier.get(index)
            if target is None:
                target = tier[index] = _empty_bucket(index * size, (index + 1) * size)
            merge_bucket(target, bucket)
            for old in [i for i in tier if i <= index - keep]:
                del tier[old]

        for ieee, entry in bucket["dev"].items():
            route = entry["route"]
            if route and route["relays"] is not None and route["at"] is not None:
                current = self.routes.get(ieee)
                if current is None or route["at"] >= (current.get("at") or 0):
                    self.routes[ieee] = {"relays": route["relays"], "hops": route["hops"], "at": route["at"]}

        if isinstance(window.get("caps"), dict):
            self.caps = window["caps"]
        clock = (window.get("bridge") or {}).get("clock") if isinstance(window.get("bridge"), dict) else None
        state = clock.get("state") if isinstance(clock, dict) else None
        self.clock_state = state if state in CLOCK_STATES else "unavailable"
        self.received_at = received
        self._schedule_save()
        self._sync_config(window.get("config"), received)
        async_dispatcher_send(self.hass, SIGNAL_LATENCY, {"type": "window", "received_at": received})
        return True

    @callback
    def reconcile(self, known: set[str]) -> None:
        """Forget devices that are no longer on the network."""
        if not known:
            return
        for bucket in (*self.minute, *self.hourly.values(), *self.daily.values()):
            for ieee in [i for i in bucket["dev"] if i not in known]:
                del bucket["dev"][ieee]
        for ieee in [i for i in self.routes if i not in known]:
            del self.routes[ieee]
        self._schedule_save()

    def _prune(self, now: float) -> None:
        for tier, size, keep in (
            (self.hourly, HOUR, LATENCY_HOURLY_BUCKETS),
            (self.daily, DAY, LATENCY_DAILY_BUCKETS),
        ):
            current = int(now // size)
            for old in [i for i in tier if i <= current - keep]:
                del tier[old]

    # ------------------------------------------------------------- requests

    @callback
    def on_response(self, msg: mqtt.ReceiveMessage) -> None:
        """MQTT handler for `<base>/bridge/response/z2m_timing`, matched by transaction."""
        try:
            payload = json.loads(msg.payload)
        except ValueError:
            return
        if not isinstance(payload, dict) or not isinstance(payload.get("transaction"), str):
            return
        transaction = payload["transaction"]
        stream = self._streams.get(transaction)
        if stream is not None:
            try:
                stream.put_nowait(payload)
            except asyncio.QueueFull:
                _LOGGER.debug("Dropping a wake-up message; nobody is reading them")
            return
        waiter = self._waiters.get(transaction)
        if waiter is None or waiter.done():
            _LOGGER.debug("Ignoring unclaimed response-time reply %s", transaction)
            return
        waiter.set_result(payload)

    def _next_transaction(self) -> str:
        self._transaction += 1
        return f"{DOMAIN}-latency-{self._transaction}"

    async def _publish(self, transaction: str, body: dict[str, Any]) -> None:
        try:
            await mqtt.async_publish(
                self.hass,
                f"{self.base_topic}/{REQ}/{TOPIC_TIMING}",
                json.dumps({"transaction": transaction, **body}),
                qos=0,
                retain=False,
            )
        except HomeAssistantError as err:
            # The broker went away underneath us: say so instead of a traceback.
            raise LatencyError(f"Home Assistant could not reach the MQTT broker: {err}") from err

    async def _request(self, body: dict[str, Any], timeout: float) -> dict[str, Any]:
        transaction = self._next_transaction()
        waiter: asyncio.Future[dict[str, Any]] = self.hass.loop.create_future()
        self._waiters[transaction] = waiter
        try:
            await self._publish(transaction, body)
            async with asyncio.timeout(timeout):
                return await waiter
        except TimeoutError:
            raise LatencyError(
                "Zigbee2MQTT did not answer the response-time request in time."
                " The extension may be stopped or Zigbee2MQTT may be busy."
            ) from None
        finally:
            self._waiters.pop(transaction, None)

    def _require_supported(self) -> None:
        supported, reason = self.status()
        if not supported:
            raise LatencyError(reason or "Response-time measurement is not available.")

    async def async_probe(self, ident: str, count: int) -> dict[str, Any]:
        """Ping one mains device `count` times through the extension."""
        self._require_supported()
        ieee = self.resolve(ident)
        if ieee is None:
            raise LatencyError(f"Unknown device '{ident}'")
        reply = await self._request(
            {"action": "probe", "ieeeAddr": ieee, "count": count},
            count * LATENCY_PROBE_PING_TIMEOUT + LATENCY_PROBE_MARGIN,
        )
        if reply.get("error"):
            raise LatencyError(str(reply["error"]))
        results = reply.get("results")
        if not isinstance(results, list):
            raise LatencyError("The extension sent no probe results.")
        # waited_ms: time the request stood behind an earlier probe (None from older extensions).
        return {
            "results": results,
            "name": reply.get("name"),
            "type": reply.get("type"),
            "waited_ms": _num(reply.get("waited_ms")),
        }

    async def async_wake_start(self, ident: str, count: int, wait_s: int) -> WakeTest:
        """Arm the wake-up test of one battery device; the returned test streams its events.

        Arming sends nothing to the device. The extension asks it (at most `count`
        times, 20 s apart, never retried) only in direct reaction to its own messages.
        """
        self._require_supported()
        caps = self.caps or {}
        if "wake" not in caps:
            raise LatencyError(
                "The installed timing extension is too old for the wake-up test."
                " Reload the Zigbee integration so it can update it."
            )
        if caps["wake"] is not True:
            raise LatencyError("No battery device can be asked on this Zigbee adapter.")
        ieee = self.resolve(ident)
        if ieee is None:
            raise LatencyError(f"Unknown device '{ident}'")
        transaction = self._next_transaction()
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=16)
        self._streams[transaction] = queue
        try:
            await self._publish(
                transaction, {"action": "wake_probe", "ieeeAddr": ieee, "count": count, "wait_s": wait_s}
            )
            async with asyncio.timeout(LATENCY_WAKE_ARM_TIMEOUT):
                first = await queue.get()
        except TimeoutError:
            self._streams.pop(transaction, None)
            # It may have armed after all; make sure nothing stays armed unseen.
            self.hass.async_create_task(self._async_quiet_cancel(), f"{DOMAIN} wake-up cancel")
            raise LatencyError(
                "Zigbee2MQTT did not confirm the wake-up test in time."
                " The extension may be stopped or Zigbee2MQTT may be busy."
            ) from None
        except BaseException:
            self._streams.pop(transaction, None)
            raise
        if first.get("stopped"):
            raise LatencyError("The Zigbee integration is shutting down.")
        if first.get("error") and "event" not in first:
            self._streams.pop(transaction, None)
            raise LatencyError(str(first["error"]))
        armed = _wake_event(first)
        if armed is None or armed["type"] != "armed":
            self._streams.pop(transaction, None)
            raise LatencyError("The extension did not confirm the wake-up test.")
        return WakeTest(self, transaction, queue, armed, int(armed.get("wait_s") or wait_s))

    async def async_wake_cancel(self) -> dict[str, Any]:
        """Cancel whatever wake-up test is armed; `cancelled` says whether there was one."""
        self._require_supported()
        reply = await self._request({"action": "wake_cancel"}, LATENCY_CONFIG_TIMEOUT)
        if reply.get("error"):
            raise LatencyError(str(reply["error"]))
        return {"cancelled": reply.get("cancelled") is True}

    async def _async_quiet_cancel(self) -> None:
        try:
            await self.async_wake_cancel()
        except LatencyError as err:
            _LOGGER.debug("Could not cancel the wake-up test: %s", err)

    async def async_set_config(
        self,
        background: bool | None = None,
        zs_telemetry: bool | None = None,
        topo_interval: int | None = None,
    ) -> dict[str, Any]:
        """Store the preferences (probing, coordinator telemetry) and push them to the extension."""
        changes = {"background": background, "zs_telemetry": zs_telemetry, "topo_interval": topo_interval}
        self.config = {**self.config, **{k: v for k, v in changes.items() if v is not None}}
        self._schedule_save()
        if self.status()[0]:
            try:
                await self._request({"action": "config", **self.config}, LATENCY_CONFIG_TIMEOUT)
            except LatencyError as err:
                # Stored; the next window's echo mismatch re-sends it.
                _LOGGER.debug("Could not apply the probing preference yet: %s", err)
        return {"config": dict(self.config)}

    @callback
    def _sync_config(self, echo: Any, now: float) -> None:
        """Keep the extension's config equal to the stored preference."""
        if not isinstance(echo, dict):
            return
        # A copy of the extension from before coordinator telemetry does not echo the last two:
        # nothing to compare then, or it would be asked every 30 seconds for ever.
        if (
            echo.get("background") == self.config["background"]
            and echo.get("interval") == self.config["interval"]
            and echo.get("zs_telemetry", self.config["zs_telemetry"]) == self.config["zs_telemetry"]
            and echo.get("topo_interval", self.config["topo_interval"]) == self.config["topo_interval"]
        ):
            return
        if now - self._config_sent_at < LATENCY_CONFIG_RESEND:
            return
        self._config_sent_at = now
        self.hass.async_create_task(self._async_push_config(), f"{DOMAIN} latency config")

    async def _async_push_config(self) -> None:
        try:
            await self._request({"action": "config", **self.config}, LATENCY_CONFIG_TIMEOUT)
        except LatencyError as err:
            _LOGGER.debug("Could not apply the probing preference: %s", err)

    # ---------------------------------------------------------------- reports

    def _select(self, window: str, now: float) -> list[dict[str, Any]]:
        """The buckets a window covers, oldest first."""
        tier, count = LATENCY_WINDOWS[window]
        if tier == "minute":
            return [b for b in self.minute if b["e"] > now - HOUR]
        store, size = (self.hourly, HOUR) if tier == "hour" else (self.daily, DAY)
        current = int(now // size)
        return [store[i] for i in sorted(store) if current - count < i <= current]

    def _merged(self, buckets: list[dict[str, Any]]) -> dict[str, Any]:
        merged = _empty_bucket(buckets[0]["t"] if buckets else 0.0, buckets[-1]["e"] if buckets else 0.0)
        for bucket in buckets:
            merge_bucket(merged, bucket)
        return merged

    def _empty_bridge(self) -> dict[str, Any]:
        return {
            "flags": [],
            "radio_to_z2m_ms": _summary({}, None, (0.5, 0.95)),
            "z2m_to_ha_ms": _summary({}, None, (0.5, 0.95)),
            "loop_lag_ms": None,
            "clock": self.clock_state,
        }

    def _timeline_cells(self, window: str, now: float) -> tuple[int, list[float], list[dict[str, Any] | None]]:
        """(seconds per cell, each cell's start, each cell's bucket or None), oldest first.

        1h merges the minute windows in fives; the other windows are one stored bucket
        per cell. Only cells that hold several buckets are merged.
        """
        step, count = LATENCY_TIMELINE[window]
        current = int(now // step)
        first = current - count + 1
        starts = [float((first + i) * step) for i in range(count)]
        if LATENCY_WINDOWS[window][0] == "minute":
            groups: list[list[dict[str, Any]]] = [[] for _ in range(count)]
            for bucket in self.minute:
                i = int(bucket["e"] // step) - first
                if 0 <= i < count:
                    groups[i].append(bucket)
            cells = [None if not g else g[0] if len(g) == 1 else self._merged(g) for g in groups]
        else:
            store = self.hourly if LATENCY_WINDOWS[window][0] == "hour" else self.daily
            cells = [store.get(first + i) for i in range(count)]
        return step, starts, cells

    def _timeline(self, window: str, now: float, ieees: Iterable[str]) -> dict[str, Any]:
        """`{"step", "t", "trouble", "dev": {ieee: "o.x"}}` for the given devices."""
        step, starts, cells = self._timeline_cells(window, now)
        ieees = list(ieees)
        trouble = [0] * len(cells)
        chars: dict[str, list[str]] = {ieee: [] for ieee in ieees}
        for i, bucket in enumerate(cells):
            devs = bucket["dev"] if bucket is not None else {}
            for ieee in ieees:
                char = _cell_char(devs.get(ieee))
                chars[ieee].append(char)
                if char == "x":
                    trouble[i] += 1
        return {"step": step, "t": starts, "trouble": trouble, "dev": {i: "".join(c) for i, c in chars.items()}}

    def _add_base(self, window: str, now: float, views: dict[str, Any]) -> None:
        """Give every device its numbers over the next longer window (None for the longest)."""
        base_window = LATENCY_BASE_WINDOW[window]
        if base_window is None or not views:
            return
        base = self._merged(self._select(base_window, now))["dev"]
        for ieee, view in views.items():
            entry = base.get(ieee)
            numbers = _headline(entry) if entry is not None else None
            if numbers is not None and any(v is not None for v in numbers.values()):
                view["base"] = {"window": base_window, **numbers}

    def report(
        self,
        window: str = LATENCY_DEFAULT_WINDOW,
        now: float | None = None,
        topology: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """The `z2m/latency` payload.

        `topology` is the integration's cached network map (never scanned for here): a
        device behind a relay has its own link read from the relay's neighbour row.
        """
        now = self._time() if now is None else now
        supported, reason = self.status(now)
        out: dict[str, Any] = {
            "window": window,
            "supported": supported,
            "reason": reason,
            "received_at": self.received_at,
            "caps": self.caps,
            "config": dict(self.config),
            "bridge": self._empty_bridge(),
            "devices": {},
            "timeline": None,
        }
        if not supported:
            return out
        merged = self._merged(self._select(window, now))
        out["bridge"] = self._bridge_view(merged)
        views = self._device_views(merged, topology)
        self._add_base(window, now, views)
        out["devices"] = views
        out["timeline"] = self._timeline(window, now, views)
        return out

    def device_report(
        self,
        ident: str,
        window: str = LATENCY_DEFAULT_WINDOW,
        now: float | None = None,
        topology: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """The `z2m/latency/device` payload: one device plus its series."""
        ieee = self.resolve(ident)
        if ieee is None:
            raise LatencyError(f"Unknown device '{ident}'")
        now = self._time() if now is None else now
        view: dict[str, Any] = {
            "flags": [], "notes": [], "via": None, "rt": None, "rx": None, "route": None, "wake": None,
            "zs": None, "topo": None, "dup": None, "base": None, "link": None, "uses": 0, "behind": None,
            "timeline": None,
        }
        series: list[dict[str, Any]] = []
        rx_series: list[dict[str, Any]] = []
        if self.status(now)[0]:
            buckets = self._select(window, now)
            merged = self._merged(buckets)
            view = self._device_views(merged, topology, only=ieee).get(ieee, view)
            self._add_base(window, now, {ieee: view})
            line = self._timeline(window, now, (ieee,))
            view["timeline"] = {"step": line["step"], "t": line["t"], "cells": line["dev"][ieee]}
            for bucket in buckets:
                entry = bucket["dev"].get(ieee)
                if entry is None:
                    continue
                rt, rx = entry["rt"], entry["rx"]
                if rt is not None and (rt["n"] or rt["fail"]):
                    series.append(
                        {
                            "t": bucket["t"],
                            "n": rt["n"],
                            "fail": rt["fail"],
                            "p50": _r1(percentile(rt["h"], 0.5, rt["max"])),
                            "p95": _r1(percentile(rt["h"], 0.95, rt["max"])),
                            "max": _r1(rt["max"]),
                        }
                    )
                if rx is not None and rx["tr"]["h"]:
                    hist = rx["tr"]
                    rx_series.append(
                        {
                            "t": bucket["t"],
                            "n": sum(hist["h"].values()),
                            "p50": _r1(percentile(hist["h"], 0.5, hist["max"])),
                            "p95": _r1(percentile(hist["h"], 0.95, hist["max"])),
                            "max": _r1(hist["max"]),
                        }
                    )
        return {**view, "series": series, "rx_series": rx_series}

    def _bridge_view(self, merged: dict[str, Any]) -> dict[str, Any]:
        tr, ha, loop = merged["tr"], merged["ha"], merged["loop"]
        transport = _summary(tr["h"], tr["max"], (0.5, 0.95))
        to_ha = _summary(ha["h"], ha["max"], (0.5, 0.95))
        lag = None
        if loop["w"] > 0:
            lag = {
                "p50": _r1(loop["p50"] / loop["w"]),
                "p99": _r1(loop["p99"] / loop["w"]),
                "max": _r1(loop["max"]),
            }
        flags = []
        if (
            transport["n"] >= LATENCY_BRIDGE_LATE_MIN_SAMPLES
            and transport["p95"] >= LATENCY_BRIDGE_LATE_P95_MS
        ):
            flags.append("bridge_late")
        if lag is not None and lag["p99"] >= LATENCY_BRIDGE_BUSY_P99_MS:
            flags.append("bridge_busy")
        if to_ha["n"] >= LATENCY_MQTT_SLOW_MIN_SAMPLES and to_ha["p95"] >= LATENCY_MQTT_SLOW_P95_MS:
            flags.append("mqtt_slow")
        return {
            "flags": flags,
            "radio_to_z2m_ms": transport,
            "z2m_to_ha_ms": to_ha,
            "loop_lag_ms": lag,
            "clock": self.clock_state,
        }

    def _device_views(
        self, merged: dict[str, Any], topology: dict[str, Any] | None = None, only: str | None = None
    ) -> dict[str, Any]:
        hours = max(1.0, merged["w"] / HOUR)
        # The cached network map, as {(neighbour, owner of the table): lqi}.
        rows = {
            (link["source"], link["target"]): link["lqi"]
            for link in (topology or {}).get("links") or ()
            if isinstance(link, dict) and isinstance(link.get("lqi"), (int, float))
        }
        views = {ieee: self._device_view(ieee, entry, hours, rows) for ieee, entry in merged["dev"].items()}
        # Who relies on whom, and who sits behind a relay whose own link is weak: both
        # need every device's link, so this is a pass over all of them.
        uses: dict[str, int] = {}
        for ieee, view in views.items():
            last_hop = (view["rx"] or {}).get("last_hop") or []
            total = sum(entry["n"] for entry in last_hop)
            for entry in last_hop:
                relay = entry["ieee"]
                if relay is not None and relay != ieee and entry["n"] / total >= LATENCY_LAST_RELAY_SHARE:
                    uses[relay] = uses.get(relay, 0) + 1
        for ieee, view in views.items():
            view["uses"] = uses.get(ieee, 0)
            relay = view.pop("_relay")
            if relay is not None and (views.get(relay, {}).get("link") or {}).get("weak"):
                view["behind"] = relay
                view["notes"].append("behind_weak_relay")
                view["notes"].sort(key=DEVICE_NOTES.index)
        # `slow_route` needs every device's own flags, so it is a second pass over
        # all of them: a relay is judged on this window even when only one device
        # behind it was asked for. The route record is the first place to look for
        # the relay; then the last relay most of the frames really came through.
        for ieee, view in views.items():
            relay = self._slow_relay(ieee, view, views)
            if relay is not None:
                view["via"] = relay
                view["flags"].append("slow_route")
        for view in views.values():
            view["flags"].sort(key=DEVICE_FLAGS.index)
        return views if only is None else {i: v for i, v in views.items() if i == only}

    def _slow_relay(self, ieee: str, view: dict[str, Any], views: dict[str, Any]) -> str | None:
        """The relay that makes this device `slow_route`, if one does."""

        def troubled(relay: str | None) -> bool:
            return (
                relay is not None
                and relay != ieee
                and any(flag in RELAY_FLAGS for flag in views.get(relay, {}).get("flags", ()))
            )

        for relay in (self.routes.get(ieee) or {}).get("relays") or []:
            if troubled(relay):
                return relay
        last_hop = (view["rx"] or {}).get("last_hop") or []
        total = sum(entry["n"] for entry in last_hop)
        for entry in last_hop:
            if entry["n"] / total >= LATENCY_LAST_RELAY_SHARE and troubled(entry["ieee"]):
                return entry["ieee"]
        return None

    def _device_view(
        self, ieee: str, entry: dict[str, Any], hours: float, rows: dict[tuple[str, str], float]
    ) -> dict[str, Any]:
        flags: list[str] = []
        notes: list[str] = []
        rt_out = rx_out = route_out = wake_out = zs_out = topo_out = dup_out = hops_out = last_hop_out = None

        # The coordinator's own record of the device (ZeroStack), when it is switched on.
        # Its hop count is the route it holds for the device when the table is read, once
        # every few minutes. It is shown as that and never replaces the hops counted on
        # the device's own messages, which say how each message actually arrived.
        topo = entry.get("topo")
        topo_hops = None
        if topo is not None:
            topo_out = {k: topo[k] for k in ("last_hop", "rssi", "lqi", "hops", "hops_kind", "age_s", "at")}
            if topo["hops"] and topo["hops_kind"] in (0, 1):
                topo_hops = topo["hops"]  # a known route or heard directly, not the firmware's estimate

        rt = entry["rt"]
        if rt is not None and (rt["n"] or rt["fail"] or rt["probes"]):
            n, fail = rt["n"], rt["fail"]
            attempts = n + fail
            p50, p95 = percentile(rt["h"], 0.5, rt["max"]), percentile(rt["h"], 0.95, rt["max"])
            rt_out = {
                "n": n,
                "fail": fail,
                "attempts": attempts,
                "ok_pct": round(100 * n / attempts, 1) if attempts else None,
                "p50": _r1(p50),
                "p95": _r1(p95),
                "max": _r1(rt["max"]),
                "last": _r1(rt["last"]),
                "last_at": rt["last_at"],
                "retried": rt["retried"],
                "probes": rt["probes"],
                "errors": dict(rt["errors"]),
                "queue_max": _r1(rt["queue_max"]),
            }
            slow = n >= LATENCY_MIN_SAMPLES and (
                p50 >= LATENCY_SLOW_P50_MS or p95 >= LATENCY_SLOW_P95_MS
            )
            watch = (
                not slow
                and n >= LATENCY_MIN_SAMPLES
                and (p50 >= LATENCY_WATCH_P50_MS or p95 >= LATENCY_WATCH_P95_MS)
            )
            failing = attempts >= LATENCY_FAILING_MIN_ATTEMPTS and fail / attempts >= LATENCY_FAILING_RATIO
            unreliable = (
                not failing
                and attempts >= LATENCY_UNRELIABLE_MIN_ATTEMPTS
                and (
                    fail / attempts >= LATENCY_UNRELIABLE_FAIL_RATIO
                    or rt["retried"] / attempts >= LATENCY_UNRELIABLE_RETRY_RATIO
                )
            )
            for name, on in (("slow", slow), ("watch", watch), ("failing", failing), ("unreliable", unreliable)):
                if on:
                    flags.append(name)

        rx = entry["rx"]
        if rx is not None:
            transport, proc = rx["tr"], rx["proc"]
            tr_n, proc_n = sum(transport["h"].values()), sum(proc["h"].values())
            hops_out, last_hop_out = _hops_view(rx)
            reports, losing = _reports_view(rx)
            rx_out = {
                "n": rx["n"],
                "lqi": rx["lqi"],
                "radio_to_z2m_ms": (
                    _summary(transport["h"], transport["max"], (0.5, 0.95)) if tr_n else None
                ),
                "z2m_proc_ms": _summary(proc["h"], proc["max"], (0.5, 0.95)) if proc_n else None,
                "hops": hops_out,
                "last_hop": last_hop_out,
                "reports": reports,
            }
            if (
                proc_n >= LATENCY_HELD_BACK_MIN_SAMPLES
                and percentile(proc["h"], 0.5, proc["max"]) >= LATENCY_HELD_BACK_P50_MS
            ):
                flags.append("held_back")
            if (
                hops_out is not None
                and hops_out["typical"] >= LATENCY_FAR_HOPS
                and sum(hops_out["dist"].values()) >= LATENCY_FAR_MIN_SAMPLES
            ):
                notes.append("far")
            if last_hop_out is not None:
                heard = sum(entry["n"] for entry in last_hop_out)
                if (
                    heard >= LATENCY_PATH_VARIES_MIN_SAMPLES
                    and last_hop_out[0]["n"] / heard < LATENCY_PATH_VARIES_SHARE
                ):
                    notes.append("path_varies")
            if losing:
                flags.append("losing_reports")

        merged_route = entry["route"] or _empty_route()
        known = self.routes.get(ieee)
        if entry["route"] is not None or known is not None:
            route_out = {
                "relays": list(known["relays"]) if known else merged_route["relays"],
                "hops": known["hops"] if known else merged_route["hops"],
                "changes": merged_route["changes"],
                "discoveries": merged_route["discoveries"],
                "at": known["at"] if known else merged_route["at"],
            }
            events = max(merged_route["changes"], merged_route["discoveries"])
            if events >= LATENCY_ROUTE_EVENTS_MIN and events / hours >= LATENCY_ROUTE_EVENTS_PER_HOUR:
                notes.append("route_unstable")

        # A device none of whose messages had its hops counted is still far when the
        # coordinator's own route to it is that long.
        if hops_out is None and topo_hops is not None and topo_hops >= LATENCY_FAR_HOPS:
            notes.append("far")

        # First-hop delivery of the commands sent to it, and repeats the coordinator rejected.
        zs = entry.get("zs")
        zs_rssi = None
        if zs is not None and zs["n"]:
            sent = zs["sent"]
            retried = sum(zs["mac"].get(k, 0) for k in ("1", "2", "3"))
            rssi_n = zs["rssi_n"]
            mean = zs["rssi_sum"] / rssi_n if rssi_n else None
            if mean is not None and rssi_n >= LATENCY_ZS_RSSI_MIN_SAMPLES:
                zs_rssi = mean
            zs_out = {
                "n": zs["n"],
                "sent": sent,
                "fail": zs["fail"],
                "noack": zs["noack"],
                "aps": zs["aps"],
                "mac": dict(zs["mac"]),
                "retried": retried,
                "retried_pct": round(100 * retried / sent, 1) if sent else None,
                "rssi": (
                    {"n": rssi_n, "last": zs["rssi_last"], "min": zs["rssi_min"], "mean": round(mean, 1)}
                    if mean is not None
                    else None
                ),
            }
        dup = entry.get("dup")
        if dup is not None and (dup["aps"] or dup["nwk"]):
            dup_out = {"aps": dup["aps"], "nwk": dup["nwk"]}
            if dup["aps"] + dup["nwk"] >= LATENCY_DUP_MIN:
                notes.append("dup_repeats")

        # The wake-up test is shown, never judged: no flag can come from it.
        wake = entry.get("wake")
        if wake is not None and (wake["n"] or wake["fail"]):
            wake_out = {
                "n": wake["n"],
                "fail": wake["fail"],
                "p50": _r1(percentile(wake["h"], 0.5, wake["max"])),
                "max": _r1(wake["max"]),
                "last": _r1(wake["last"]),
                "last_at": wake["last_at"],
            }

        # The device's OWN first link. What the coordinator measures (its table, the
        # acknowledgements of commands) is the link to the LAST relay, so it describes
        # this device only when it is heard directly. Behind a relay, the only reading
        # of the device's own link is the relay's neighbour row from the network map.
        kind, relay = _path_kind(hops_out, last_hop_out)
        link = None
        if kind == "direct":
            rssi = topo["rssi"] if topo is not None else None
            lqi = topo["lqi"] if topo is not None else None
            if rssi is None and zs_rssi is not None:
                rssi = round(zs_rssi, 1)
            retried_pct = zs_out["retried_pct"] if zs_out else None
            retries = zs_out is not None and zs_out["sent"] >= LATENCY_ZS_MIN_SENT and (
                zs_out["retried"] / zs_out["sent"] >= LATENCY_ZS_RETRY_RATIO
            )
            weak_signal = (rssi is not None and rssi <= LATENCY_ZS_WEAK_RSSI) or (
                lqi is not None and lqi < LATENCY_LINK_WEAK_LQI
            )
            known = rssi is not None or lqi is not None or retried_pct is not None
            if known or hops_out is not None or last_hop_out:
                link = {
                    "to": "coordinator",
                    "rssi": rssi,
                    "lqi": lqi,
                    "bars": _bars(rssi, lqi),
                    "weak": weak_signal or retries,
                    "retried_pct": retried_pct,
                    "source": "coordinator" if known else None,
                }
            if retries:
                notes.append("link_retries")
            if weak_signal:
                notes.append("weak_signal")
        elif kind == "behind":
            lqi = rows.get((ieee, relay))
            if lqi is None:
                lqi = rows.get((relay, ieee))
            link = {
                "to": relay,
                "rssi": None,
                "lqi": None if lqi is None else int(lqi),
                "bars": None if lqi is None else _bars(None, lqi),
                "weak": lqi is not None and lqi < LATENCY_LINK_WEAK_LQI,
                "retried_pct": None,
                "source": None if lqi is None else "scan",
            }

        flags.sort(key=DEVICE_FLAGS.index)
        notes.sort(key=DEVICE_NOTES.index)
        return {
            "flags": flags, "notes": notes, "via": None, "rt": rt_out, "rx": rx_out, "route": route_out,
            "wake": wake_out, "zs": zs_out, "topo": topo_out, "dup": dup_out,
            "base": None, "link": link, "uses": 0, "behind": None, "_relay": relay,
        }
