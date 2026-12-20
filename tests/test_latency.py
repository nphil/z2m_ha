"""Response times and delivery: what the panel is told about them.

The numbers themselves are measured by our extension inside Zigbee2MQTT (see
timing.test.mjs for that side). This is the other half: merging one window a minute
into hour/day history, turning histograms into percentiles and plain flags, keeping
the history across a restart, installing the extension, and the websocket commands
a card reads it through.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator
import contextlib
import json
from pathlib import Path
import re

import pytest
from homeassistant.core import HomeAssistant
from pytest_homeassistant.common import MockConfigEntry, async_fire_mqtt_message

from custom_components.z2m.const import (
    CONF_BASE_TOPIC,
    DOMAIN,
    EXTENSION_NAME,
    LATENCY_CONFIG_DEFAULT,
    LATENCY_FIRST_WINDOW_GRACE,
    TIMING_EXTENSION_NAME,
)
from custom_components.z2m.latency import (
    BOUNDS,
    LatencyError,
    Z2MLatency,
    percentile,
)

# Observations that are normal on their own: listed in `notes`, never in `flags`.
NOTES = (
    "route_unstable",
    "path_varies",
    "far",
    "behind_weak_relay",
    "link_retries",
    "weak_signal",
    "dup_repeats",
)

INTEGRATION = Path(__file__).parent.parent / "custom_components" / "z2m"
BASE = "zigbee2mqtt"

# A UTC midnight, so hour and day boundaries are easy to see in the numbers.
DAY0 = 20_800 * 86_400
NOON = DAY0 + 12 * 3600

COORD = "0x00124b0000abcdef"
PLUG = "0x00158d0000000001"
RELAY = "0x00158d0000000002"
LEAF = "0x00158d0000000003"
SENSOR = "0x00158d0000000004"
FAR = "0x00158d0000000005"
GONE = "0x00158d00000000ff"

DEVICES = [
    {"ieee_address": COORD, "friendly_name": "Coordinator", "type": "Coordinator"},
    {"ieee_address": PLUG, "friendly_name": "Kitchen plug", "type": "Router"},
    {"ieee_address": RELAY, "friendly_name": "Hall relay", "type": "Router"},
    {"ieee_address": LEAF, "friendly_name": "Study lamp", "type": "Router"},
    {"ieee_address": SENSOR, "friendly_name": "Door sensor", "type": "EndDevice"},
    {"ieee_address": FAR, "friendly_name": "Far relay", "type": "Router"},
]


CAPS = {
    "adapter": "ZStackAdapter",
    "round_trips": True,
    "attempts": True,
    "radio_clock": True,
    "routes": True,
    "hops": True,
    "probe": True,
    "seq": True,
    "wake": True,
}


# ---------------------------------------------------------------------- builders


def hist(counts: dict[int, int], maximum: float | None) -> dict:
    return {
        "n": sum(counts.values()),
        "h": {str(k): v for k, v in counts.items()},
        "max": maximum,
    }


def rt(
    counts: dict[int, int],
    maximum: float,
    *,
    fail: int = 0,
    retried: int = 0,
    probes: int = 0,
    errors: dict | None = None,
    last: float | None = None,
    last_at: int | None = None,
    queue_max: float | None = None,
) -> dict:
    return {
        "n": sum(counts.values()),
        "h": {str(k): v for k, v in counts.items()},
        "max": maximum,
        "last": maximum if last is None else last,
        "last_at": last_at,
        "fail": fail,
        "errors": errors or {},
        "retried": retried,
        "probes": probes,
        "unconfirmed": 0,
        "queue_max": queue_max,
    }


def rx_seq(**counts: int) -> dict:
    """An `rx` block that carries report numbering (`ok`, `repeat`, `gap`, `missed`, `other`)."""
    seq = {"ok": 0, "repeat": 0, "gap": 0, "missed": 0, "other": 0, **counts}
    heard = seq["ok"] + seq["repeat"] + seq["gap"] + seq["other"] + 1
    return {"n": heard, "lqi": 120, "transport": None, "proc": None, "seq": seq}


def wake(
    counts: dict[int, int],
    maximum: float | None,
    *,
    fail: int = 0,
    last: float | None = None,
    last_at: int | None = None,
) -> dict:
    """A battery device's wake-up test block, as the extension publishes it."""
    return {
        "n": sum(counts.values()),
        "h": {str(k): v for k, v in counts.items()},
        "max": maximum,
        "last": maximum if last is None else last,
        "last_at": last_at,
        "fail": fail,
    }


def route(relays, hops=1, changes=0, discoveries=0, at=NOON * 1000) -> dict:
    return {
        "relays": relays,
        "hops": hops,
        "changes": changes,
        "discoveries": discoveries,
        "at": at,
    }


def rx_hops(
    dist: dict[int, int],
    via: dict[str, int] | None = None,
    *,
    assumed: bool = False,
) -> dict:
    """An `rx` block that carries hop counts; every frame direct unless `via` says otherwise."""
    heard = sum(dist.values())
    return {
        "n": heard,
        "lqi": 120,
        "transport": None,
        "proc": None,
        "hops": {str(k): v for k, v in dist.items()},
        "hops_assumed": assumed,
        "via": {"self": heard} if via is None else via,
    }


def window(
    t1: float,
    devices: dict | None = None,
    *,
    boot: str = "boot-1",
    span: float = 60,
    transport: dict | None = None,
    loop: dict | None = None,
    clock: str = "locked",
    config: dict | None = None,
) -> dict:
    """One extension window ending at `t1` (epoch seconds), as published."""
    return {
        "v": 1,
        "boot": boot,
        "t0": int((t1 - span) * 1000),
        "t1": int(t1 * 1000),
        "sent_at": int(t1 * 1000) + 100,
        "config": config or dict(LATENCY_CONFIG_DEFAULT),
        "caps": dict(CAPS),
        "bounds": list(BOUNDS),
        "bridge": {
            "loop_lag_ms": loop or {"p50": 0.4, "p99": 3.1, "max": 12.0},
            "transport": transport or {"n": 0, "h": {}, "max": None},
            "clock": {"state": clock, "drift_ppm": 29.0},
        },
        "devices": devices or {},
    }


class Clock:
    def __init__(self, now: float) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def clock() -> Clock:
    return Clock(NOON)


@pytest.fixture
def engine(hass: HomeAssistant, clock: Clock) -> Z2MLatency:
    latency = Z2MLatency(hass, BASE, lambda: DEVICES)
    latency._time = clock
    latency.set_installed(True)
    return latency


def deliver(
    engine: Z2MLatency, clock: Clock, win: dict, delay_ms: float = 5.0
) -> bool:
    """Hand a window over as if it had reached Home Assistant `delay_ms` after sending."""
    received = win["sent_at"] / 1000 + delay_ms / 1000
    clock.now = received
    return engine.ingest(win, received)


def plug_view(engine: Z2MLatency, clock: Clock, entry: dict, **kwargs) -> dict:
    """The Kitchen plug's entry after one window carrying `entry`."""
    deliver(engine, clock, window(NOON, {PLUG: entry}, **kwargs))
    return engine.report("24h", now=clock.now)["devices"][PLUG]


# ------------------------------------------------------------------- percentiles


def test_the_two_sides_agree_on_the_histogram_bounds() -> None:
    """Merging buckets that mean different things would be silent nonsense."""
    source = (INTEGRATION / "z2m_ha_timing.js").read_text()
    found = re.search(r"export const BOUNDS = Object\.freeze\(\[([^\]]+)\]\)", source)
    assert found
    assert tuple(int(x) for x in found.group(1).split(",")) == BOUNDS


def test_percentiles_interpolate_inside_a_bucket_and_never_past_the_real_maximum() -> None:
    # Ten samples in (20, 35] ms; the slowest really was 30.
    assert percentile({"3": 10}, 0.5, 30.0) == 25.0
    assert percentile({"3": 10}, 1.0, 30.0) == 30.0
    # One sample is exact, not a bucket edge.
    assert percentile({"3": 1}, 0.5, 27.0) == 27.0
    # 90 quick answers and 10 slow ones: the median is among the quick ones, the
    # 95th is half way through the slow bucket, capped at the 700 ms really seen.
    mixed = {"2": 90, "11": 10}
    assert percentile(mixed, 0.5, 700.0) == pytest.approx(10 + 10 * 50 / 90)
    assert percentile(mixed, 0.95, 700.0) == pytest.approx(600.0)


def test_over_the_last_bound_the_exact_maximum_is_the_only_upper_end() -> None:
    assert percentile({"18": 4}, 0.5, 12_000.0) == 11_000.0
    assert percentile({}, 0.5, None) is None


# -------------------------------------------------------------------- the flags


@pytest.mark.parametrize(
    ("label", "entry", "flags"),
    [
        # Round-trip time: 5 samples in (300, 500] with max 500 put the median at
        # exactly 400 ms, the line for `slow`; one millisecond less is only `watch`.
        ("slow at the line", {"rt": rt({10: 5}, 500.0)}, ["slow"]),
        ("watch just under it", {"rt": rt({10: 5}, 498.0)}, ["watch"]),
        ("slow by the tail alone", {"rt": rt({2: 90, 14: 10}, 2000.0)}, ["slow"]),
        ("watch by the tail alone", {"rt": rt({2: 90, 11: 10}, 700.0)}, ["watch"]),
        ("tail under a second is not slow", {"rt": rt({2: 90, 12: 10}, 1000.0)}, ["watch"]),
        ("fast is fine", {"rt": rt({2: 90, 10: 10}, 500.0)}, []),
        ("too few answers to judge speed", {"rt": rt({10: 4}, 500.0)}, []),
        # Delivery
        ("half failed", {"rt": rt({1: 2}, 10.0, fail=2)}, ["failing"]),
        ("a quarter failed, too few tries", {"rt": rt({1: 3}, 10.0, fail=1)}, []),
        ("a fifth failed", {"rt": rt({1: 4}, 10.0, fail=1)}, ["unreliable"]),
        ("a fifth needed a retry", {"rt": rt({1: 5}, 10.0, retried=1)}, ["unreliable"]),
        ("a sixth needed a retry", {"rt": rt({1: 6}, 10.0, retried=1)}, []),
        ("failing replaces unreliable", {"rt": rt({1: 2}, 10.0, fail=2, retried=3)}, ["failing"]),
        # Routing
        ("twenty route changes in an hour", {"route": route([], changes=20)}, ["route_unstable"]),
        ("nineteen are fine", {"route": route([], changes=19)}, []),
        ("ten is what a healthy mesh does", {"route": route([], changes=10)}, []),
        ("twenty discoveries count too", {"route": route([], discoveries=20)}, ["route_unstable"]),
        # Zigbee2MQTT sitting on a report before publishing it
        (
            "held back at the line",
            {"rx": {"n": 9, "lqi": 120, "transport": None, "proc": hist({7: 5}, 150.0)}},
            ["held_back"],
        ),
        (
            "not held back under it",
            {"rx": {"n": 9, "lqi": 120, "transport": None, "proc": hist({6: 5}, 100.0)}},
            [],
        ),
        (
            "too few to say",
            {"rx": {"n": 9, "lqi": 120, "transport": None, "proc": hist({7: 4}, 150.0)}},
            [],
        ),
        # Distance: the most common hop count, over enough frames
        ("far at the line", {"rx": rx_hops({4: 10})}, ["far"]),
        ("far, one frame short", {"rx": rx_hops({4: 9})}, []),
        ("three hops is not far", {"rx": rx_hops({3: 50})}, []),
        ("far is the usual distance, not the worst", {"rx": rx_hops({3: 8, 4: 7, 6: 1})}, []),
        ("far when most frames are far", {"rx": rx_hops({4: 8, 3: 7})}, ["far"]),
        # Path: no single last relay carries 70 % of at least 20 frames
        ("path varies under 70 %", {"rx": rx_hops({2: 20}, {RELAY: 13, FAR: 7})}, ["path_varies"]),
        ("exactly 70 % is a steady path", {"rx": rx_hops({2: 20}, {RELAY: 14, FAR: 6})}, []),
        ("too few frames to say the path varies", {"rx": rx_hops({2: 19}, {RELAY: 12, FAR: 7})}, []),
        (
            "direct is a path too",
            {"rx": rx_hops({1: 10, 2: 10}, {"self": 10, RELAY: 10})},
            ["path_varies"],
        ),
        (
            "far and varying are both said, varying first",
            {"rx": rx_hops({4: 20}, {RELAY: 10, FAR: 10})},
            ["path_varies", "far"],
        ),
        # Several at once, listed most important first
        (
            "slow, unreliable and unstable together",
            {"rt": rt({10: 5}, 500.0, fail=1), "route": route([], changes=20)},
            ["slow", "unreliable", "route_unstable"],
        ),
    ],
)
def test_a_device_flag_appears_at_its_threshold_and_not_just_below(
    engine: Z2MLatency, clock: Clock, label: str, entry: dict, flags: list[str]
) -> None:
    view = plug_view(engine, clock, entry)
    # `far`, `path_varies` and `route_unstable` are notes: normal on their own.
    assert view["flags"] == [f for f in flags if f not in NOTES], label
    assert view["notes"] == [f for f in flags if f in NOTES], label


def test_a_healthy_mesh_that_alternates_between_two_relays_needs_nobody(
    engine: Z2MLatency, clock: Clock
) -> None:
    """Live pattern: 52/48 between two relays and 10 route changes in an hour."""
    entry = {"rx": rx_hops({2: 25}, {RELAY: 26, FAR: 24}), "route": route([RELAY], changes=10)}
    view = plug_view(engine, clock, entry)
    assert view["flags"] == []
    assert view["notes"] == ["path_varies"]


def test_a_device_behind_a_bad_relay_is_flagged_with_the_relay_named(
    engine: Z2MLatency, clock: Clock
) -> None:
    quiet = rt({1: 5}, 10.0)
    failing = rt({1: 2}, 10.0, fail=2)
    slow = rt({10: 5}, 500.0)
    deliver(
        engine,
        clock,
        window(
            NOON,
            {
                RELAY: {"rt": failing},
                FAR: {"rt": slow},
                PLUG: {"rt": quiet, "route": route([RELAY], hops=2)},
                # A relay we could not name is skipped, the next one is judged.
                LEAF: {"rt": quiet, "route": route([None, RELAY], hops=3)},
                # Nearest relay first: the first bad one is the one named.
                SENSOR: {"rt": quiet, "route": route([FAR, RELAY], hops=3)},
            },
        ),
    )
    devices = engine.report("24h", now=clock.now)["devices"]

    assert devices[PLUG]["flags"] == ["slow_route"]
    assert devices[PLUG]["via"] == RELAY
    assert devices[LEAF]["via"] == RELAY
    assert devices[SENSOR]["via"] == FAR
    # The relays themselves are not "behind a bad relay".
    assert devices[RELAY]["flags"] == ["failing"]
    assert devices[RELAY]["via"] is None
    assert devices[FAR]["flags"] == ["slow"]


def test_a_relay_that_is_only_worth_watching_does_not_condemn_what_is_behind_it(
    engine: Z2MLatency, clock: Clock
) -> None:
    quiet = rt({1: 5}, 10.0)
    deliver(
        engine,
        clock,
        window(
            NOON,
            {FAR: {"rt": rt({10: 5}, 498.0)}, PLUG: {"rt": quiet, "route": route([FAR])}},
        ),
    )

    devices = engine.report("24h", now=clock.now)["devices"]

    assert devices[FAR]["flags"] == ["watch"]
    assert devices[PLUG]["flags"] == []
    assert devices[PLUG]["via"] is None


# ------------------------------------------------------------- hops and last relay


def test_hops_are_summarised_as_typical_min_max_and_the_whole_spread(
    engine: Z2MLatency, clock: Clock
) -> None:
    view = plug_view(engine, clock, {"rx": rx_hops({1: 2, 2: 7, 3: 4}, {"self": 2, RELAY: 11})})

    assert view["rx"]["hops"] == {
        "typical": 2,
        "min": 1,
        "max": 3,
        "dist": {"1": 2, "2": 7, "3": 4},
        "assumed": False,
    }
    assert view["rx"]["last_hop"] == [
        {"ieee": RELAY, "share": 0.846, "n": 11},
        {"ieee": None, "share": 0.154, "n": 2},
    ]


@pytest.mark.parametrize(
    ("dist", "typical"),
    [({1: 5, 3: 5}, 1), ({3: 5, 2: 5, 4: 1}, 2), ({4: 6, 2: 5}, 4)],
)
def test_typical_is_the_most_common_hop_count_and_the_smaller_one_on_a_tie(
    engine: Z2MLatency, clock: Clock, dist: dict[int, int], typical: int
) -> None:
    view = plug_view(engine, clock, {"rx": rx_hops(dist)})

    assert view["rx"]["hops"]["typical"] == typical


def test_last_relays_are_listed_largest_share_first_with_direct_first_on_a_tie(
    engine: Z2MLatency, clock: Clock
) -> None:
    via = {"self": 4, RELAY: 4, FAR: 5, "unknown": 1}
    view = plug_view(engine, clock, {"rx": rx_hops({1: 4, 2: 10}, via)})

    assert [(e["ieee"], e["n"]) for e in view["rx"]["last_hop"]] == [
        (FAR, 5),
        (None, 4),
        (RELAY, 4),
        ("unknown", 1),
    ]
    assert sum(e["share"] for e in view["rx"]["last_hop"]) == pytest.approx(1.0, abs=0.01)


def test_hop_counts_add_up_across_windows_hours_and_days(engine: Z2MLatency, clock: Clock) -> None:
    deliver(engine, clock, window(NOON, {PLUG: {"rx": rx_hops({1: 3, 2: 2}, {"self": 3, RELAY: 2})}}))
    deliver(engine, clock, window(NOON + 60, {PLUG: {"rx": rx_hops({2: 4, 3: 1}, {RELAY: 4, FAR: 1})}}))

    for span in ("1h", "24h", "7d", "14d"):
        rx = engine.report(span, now=clock.now)["devices"][PLUG]["rx"]
        assert rx["n"] == 10, span
        assert rx["hops"]["dist"] == {"1": 3, "2": 6, "3": 1}, span
        assert {e["ieee"]: e["n"] for e in rx["last_hop"]} == {None: 3, RELAY: 6, FAR: 1}, span


def test_a_guessed_initial_radius_marks_the_hops_assumed_for_as_long_as_that_window_counts(
    engine: Z2MLatency, clock: Clock
) -> None:
    deliver(engine, clock, window(NOON, {PLUG: {"rx": rx_hops({2: 3}, {RELAY: 3}, assumed=True)}}))
    deliver(engine, clock, window(NOON + 60, {PLUG: {"rx": rx_hops({1: 3})}}))

    assert engine.report("1h", now=clock.now)["devices"][PLUG]["rx"]["hops"]["assumed"] is True
    # An hour later only the exact window is left in the one-hour view.
    later = engine.report("1h", now=NOON + 3600 + 30)["devices"][PLUG]["rx"]["hops"]
    assert later["assumed"] is False
    assert later["dist"] == {"1": 3}


def test_a_window_from_an_extension_that_cannot_read_hops_has_none_and_flags_nothing(
    engine: Z2MLatency, clock: Clock
) -> None:
    win = window(NOON, {PLUG: {"rx": {"n": 30, "lqi": 100, "transport": None, "proc": None}}})
    win["caps"] = {**CAPS, "hops": False}
    deliver(engine, clock, win)

    report = engine.report("24h", now=clock.now)

    assert report["caps"]["hops"] is False
    assert report["devices"][PLUG]["rx"]["n"] == 30
    assert report["devices"][PLUG]["rx"]["hops"] is None
    assert report["devices"][PLUG]["rx"]["last_hop"] is None
    assert report["devices"][PLUG]["flags"] == []


@pytest.mark.parametrize(
    "garbage",
    [
        {"hops": {"x": 3, "0": 2, "99": 1, "2": -1, "3": True, "4": 2.5}, "hops_assumed": "yes", "via": {"": 1, "a": True, "b": 0}},
        {"hops": [1, 2], "via": "text"},
        {"hops": 7, "hops_assumed": True, "via": None},
    ],
)
def test_garbage_in_the_hop_fields_is_ignored_and_the_rest_of_the_window_is_kept(
    engine: Z2MLatency, clock: Clock, garbage: dict
) -> None:
    view = plug_view(engine, clock, {"rx": {"n": 3, "lqi": 100, "transport": None, "proc": None, **garbage}})

    assert view["rx"]["n"] == 3
    assert view["rx"]["hops"] is None
    assert view["rx"]["last_hop"] is None


def test_a_window_naming_a_flood_of_relays_keeps_the_busiest_and_loses_no_frame(
    engine: Z2MLatency, clock: Clock
) -> None:
    flood = {f"0x00158d00000010{i:02d}": 1 for i in range(30)}
    flood[RELAY] = 9
    view = plug_view(engine, clock, {"rx": rx_hops({2: 44}, {"self": 5, **flood})})

    last = view["rx"]["last_hop"]
    assert len(last) <= 16
    assert sum(e["n"] for e in last) == 44
    named = {e["ieee"]: e["n"] for e in last}
    assert named[RELAY] == 9, "the busiest relay is kept by name"
    assert named[None] == 5
    assert named["unknown"] > 0, "the quietest were folded into unknown"


def test_a_device_whose_frames_mostly_come_through_a_bad_relay_is_flagged_without_a_route_record(
    engine: Z2MLatency, clock: Clock
) -> None:
    quiet = rt({1: 5}, 10.0)
    deliver(
        engine,
        clock,
        window(
            NOON,
            {
                RELAY: {"rt": rt({1: 2}, 10.0, fail=2)},
                # Half of the frames through it: at the line.
                PLUG: {"rt": quiet, "rx": rx_hops({1: 5, 2: 5}, {"self": 5, RELAY: 5})},
                # Four in ten: not enough to blame it.
                LEAF: {"rt": quiet, "rx": rx_hops({1: 6, 2: 4}, {"self": 6, RELAY: 4})},
                # Mostly through a healthy relay.
                SENSOR: {"rt": quiet, "rx": rx_hops({2: 10}, {LEAF: 10})},
            },
        ),
    )

    devices = engine.report("24h", now=clock.now)["devices"]

    assert devices[PLUG]["flags"] == ["slow_route"]
    assert devices[PLUG]["via"] == RELAY
    assert devices[LEAF]["flags"] == []
    assert devices[LEAF]["via"] is None
    assert devices[SENSOR]["flags"] == []


def test_the_route_record_is_looked_at_first_and_the_last_relay_adds_to_it(
    engine: Z2MLatency, clock: Clock
) -> None:
    quiet = rt({1: 5}, 10.0)
    deliver(
        engine,
        clock,
        window(
            NOON,
            {
                RELAY: {"rt": rt({1: 2}, 10.0, fail=2)},
                FAR: {"rt": rt({10: 5}, 500.0)},
                # The route record names the failing relay; the frames came through a healthy one.
                PLUG: {"rt": quiet, "route": route([RELAY], hops=2), "rx": rx_hops({2: 10}, {LEAF: 10})},
                # Both name a bad relay: the route record's is the one given.
                SENSOR: {"rt": quiet, "route": route([FAR], hops=2), "rx": rx_hops({2: 10}, {RELAY: 10})},
                # The route record is healthy but the frames really came through the failing relay.
                LEAF: {"rt": quiet, "route": route([PLUG], hops=2), "rx": rx_hops({2: 10}, {RELAY: 10})},
            },
        ),
    )

    devices = engine.report("24h", now=clock.now)["devices"]

    assert devices[PLUG]["via"] == RELAY
    assert devices[SENSOR]["via"] == FAR
    assert devices[LEAF]["via"] == RELAY
    assert all(devices[d]["flags"] == ["slow_route"] for d in (PLUG, SENSOR, LEAF))


def test_a_relay_we_cannot_name_or_the_device_itself_never_condemns_anything(
    engine: Z2MLatency, clock: Clock
) -> None:
    deliver(
        engine,
        clock,
        window(
            NOON,
            {
                # Failing itself, and every one of its frames is direct.
                RELAY: {"rt": rt({1: 2}, 10.0, fail=2), "rx": rx_hops({1: 10})},
                PLUG: {"rt": rt({1: 5}, 10.0), "rx": rx_hops({2: 10}, {"unknown": 10})},
            },
        ),
    )

    devices = engine.report("24h", now=clock.now)["devices"]

    assert devices[RELAY]["flags"] == ["failing"]
    assert devices[PLUG]["flags"] == []


def test_the_percentiles_and_counts_a_device_is_given_are_the_merged_ones(
    engine: Z2MLatency, clock: Clock
) -> None:
    view = plug_view(
        engine,
        clock,
        {
            "rt": rt(
                {2: 90, 11: 10},
                700.0,
                fail=2,
                retried=3,
                probes=4,
                errors={"timeout": 2},
                last=15.0,
                last_at=NOON * 1000 - 5000,
                queue_max=12.0,
            ),
            "rx": {
                "n": 900,
                "lqi": 143,
                "transport": hist({1: 10}, 8.0),
                "proc": hist({2: 4}, 18.0),
            },
            "route": route([RELAY], hops=2, changes=1, at=NOON * 1000 - 9000),
        },
    )

    assert view["rt"] == {
        "n": 100,
        "fail": 2,
        "attempts": 102,
        "ok_pct": 98.0,
        "p50": 15.6,
        "p95": 600.0,
        "max": 700.0,
        "last": 15.0,
        "last_at": NOON - 5.0,
        "retried": 3,
        "probes": 4,
        "errors": {"timeout": 2},
        "queue_max": 12.0,
    }
    assert view["rx"]["n"] == 900
    assert view["rx"]["lqi"] == 143
    assert view["rx"]["radio_to_z2m_ms"]["n"] == 10
    assert view["rx"]["radio_to_z2m_ms"]["max"] == 8.0
    assert view["rx"]["z2m_proc_ms"]["max"] == 18.0
    assert view["route"] == {
        "relays": [RELAY],
        "hops": 2,
        "changes": 1,
        "discoveries": 0,
        "at": NOON - 9.0,
    }


def test_a_device_with_no_samples_has_null_blocks_not_zeros(
    engine: Z2MLatency, clock: Clock
) -> None:
    view = plug_view(
        engine,
        clock,
        {"rx": {"n": 7, "lqi": 90, "transport": None, "proc": None}},
    )

    assert view["rt"] is None
    assert view["route"] is None
    assert view["rx"]["radio_to_z2m_ms"] is None
    assert view["rx"]["z2m_proc_ms"] is None


# ------------------------------------------------------------------- bridge flags


@pytest.mark.parametrize(
    ("transport", "loop", "flags"),
    [
        (hist({5: 20}, 70.0), None, ["bridge_late"]),
        (hist({5: 19}, 70.0), None, []),  # too few frames to say
        (hist({4: 20}, 50.0), None, []),  # p95 under 50 ms
        (None, {"p50": 1.0, "p99": 100.0, "max": 150.0}, ["bridge_busy"]),
        (None, {"p50": 1.0, "p99": 99.9, "max": 150.0}, []),
        (hist({5: 20}, 70.0), {"p50": 1.0, "p99": 120.0, "max": 150.0}, ["bridge_late", "bridge_busy"]),
    ],
)
def test_bridge_flags(
    engine: Z2MLatency,
    clock: Clock,
    transport: dict | None,
    loop: dict | None,
    flags: list[str],
) -> None:
    deliver(engine, clock, window(NOON, transport=transport, loop=loop))

    assert engine.report("24h", now=clock.now)["bridge"]["flags"] == flags


def test_a_slow_trip_to_home_assistant_is_flagged_and_implausible_clocks_are_dropped(
    engine: Z2MLatency, clock: Clock
) -> None:
    # 150 ms every minute for four minutes: not enough samples yet.
    for minute in range(4):
        deliver(engine, clock, window(NOON + 60 * minute), delay_ms=150.0)
    bridge = engine.report("24h", now=clock.now)["bridge"]
    assert bridge["z2m_to_ha_ms"]["n"] == 4
    assert bridge["flags"] == []

    deliver(engine, clock, window(NOON + 240), delay_ms=150.0)
    assert engine.report("24h", now=clock.now)["bridge"]["flags"] == ["mqtt_slow"]


def test_the_two_clocks_can_disagree_a_little_but_not_a_lot(
    hass: HomeAssistant, clock: Clock
) -> None:
    fresh = Z2MLatency(hass, BASE, lambda: DEVICES)
    fresh._time = clock
    fresh.set_installed(True)
    # Slightly ahead of us: a sample of zero. Far ahead, or a minute behind: no sample.
    for minute, delay in enumerate((12.0, -30.0, -80.0, 61_000.0)):
        deliver(fresh, clock, window(NOON + 60 * minute), delay_ms=delay)

    to_ha = fresh.report("24h", now=clock.now)["bridge"]["z2m_to_ha_ms"]

    assert to_ha["n"] == 2
    assert to_ha["max"] == 12.0


# ------------------------------------------------------- merging, tiers, retention


def test_windows_merge_into_the_hour_and_day_they_ended_in(
    engine: Z2MLatency, clock: Clock
) -> None:
    hour = DAY0 + 10 * 3600
    for end, n in ((hour - 30, 2), (hour + 30, 3), (hour + 90, 4)):
        deliver(engine, clock, window(end, {PLUG: {"rt": rt({2: n}, 15.0)}}))
    now = hour + 100

    def total(name: str) -> int:
        return engine.report(name, now=now)["devices"][PLUG]["rt"]["n"]

    assert [total(name) for name in ("1h", "24h", "7d", "14d")] == [9, 9, 9, 9]

    by_hour = engine.device_report(PLUG, "24h", now=now)["series"]
    assert [(p["t"], p["n"]) for p in by_hour] == [(hour - 3600, 2), (hour, 7)]
    by_day = engine.device_report(PLUG, "7d", now=now)["series"]
    assert [(p["t"], p["n"]) for p in by_day] == [(DAY0, 9)]
    by_minute = engine.device_report(PLUG, "1h", now=now)["series"]
    assert [p["n"] for p in by_minute] == [2, 3, 4]
    assert [p["t"] for p in by_minute] == [hour - 90, hour - 30, hour + 30]


def test_old_data_ages_out_of_a_window_but_stays_in_the_longer_ones(
    engine: Z2MLatency, clock: Clock
) -> None:
    deliver(engine, clock, window(DAY0 + 10 * 3600 + 30, {PLUG: {"rt": rt({2: 5}, 15.0)}}))
    deliver(engine, clock, window(DAY0 + 86_400 + 11 * 3600, {PLUG: {"rt": rt({2: 1}, 15.0)}}))
    now = DAY0 + 86_400 + 11 * 3600 + 200  # 25 hours after the first window

    def count(name: str) -> int:
        return engine.report(name, now=now)["devices"][PLUG]["rt"]["n"]

    assert count("1h") == 1
    assert count("24h") == 1
    assert count("7d") == 6
    assert count("14d") == 6
    assert [p["n"] for p in engine.device_report(PLUG, "7d", now=now)["series"]] == [5, 1]


def test_history_is_capped_at_24_hours_and_14_days(
    engine: Z2MLatency, clock: Clock
) -> None:
    for day in range(16):
        deliver(engine, clock, window(DAY0 + day * 86_400 + 600, {PLUG: {"rt": rt({2: 1}, 15.0)}}))

    assert len(engine.daily) == 14
    assert len(engine.hourly) == 1
    assert len(engine.minute) == 16
    assert engine.report("14d", now=clock.now)["devices"][PLUG]["rt"]["n"] == 14


def test_the_one_minute_ring_keeps_the_last_hour_of_windows(
    engine: Z2MLatency, clock: Clock
) -> None:
    for minute in range(75):
        deliver(engine, clock, window(NOON + 60 * minute, {PLUG: {"rt": rt({2: 1}, 15.0)}}))

    assert len(engine.minute) == 60
    assert engine.report("1h", now=clock.now)["devices"][PLUG]["rt"]["n"] == 60


def test_a_replayed_or_older_window_is_ignored_and_a_new_boot_is_not(
    engine: Z2MLatency, clock: Clock
) -> None:
    entry = {PLUG: {"rt": rt({2: 3}, 15.0)}}
    assert deliver(engine, clock, window(NOON, entry))
    assert deliver(engine, clock, window(NOON + 60, entry))

    assert not deliver(engine, clock, window(NOON + 60, entry)), "the same window twice"
    assert not deliver(engine, clock, window(NOON, entry)), "older than one already merged"
    assert engine.report("24h", now=clock.now)["devices"][PLUG]["rt"]["n"] == 6

    # Zigbee2MQTT restarted: a different boot starts counting afresh, it does not
    # subtract, and nothing is lost.
    assert deliver(engine, clock, window(NOON + 120, entry, boot="boot-2"))
    assert deliver(engine, clock, window(NOON + 180, entry, boot="boot-2"))
    assert engine.report("24h", now=clock.now)["devices"][PLUG]["rt"]["n"] == 12


def test_windows_that_are_not_ours_are_ignored(engine: Z2MLatency, clock: Clock) -> None:
    good = window(NOON, {PLUG: {"rt": rt({2: 3}, 15.0)}})
    assert not engine.ingest({**good, "v": 2}, NOON)
    assert not engine.ingest({**good, "bounds": [5, 10]}, NOON)
    assert not engine.ingest({**good, "t1": None}, NOON)
    assert not engine.ingest({**good, "t0": good["t1"] + 1}, NOON)
    assert engine.report("24h", now=NOON)["devices"] == {}
    assert engine.received_at is None


def test_only_devices_still_on_the_network_are_kept(engine: Z2MLatency, clock: Clock) -> None:
    entry = {"rt": rt({2: 3}, 15.0)}
    deliver(engine, clock, window(NOON, {PLUG: entry, GONE: entry}))

    assert set(engine.report("24h", now=clock.now)["devices"]) == {PLUG}


def test_before_the_device_list_is_known_nothing_is_thrown_away(
    hass: HomeAssistant, clock: Clock
) -> None:
    early = Z2MLatency(hass, BASE, lambda: [])
    early._time = clock
    early.set_installed(True)
    entry = {"rt": rt({2: 3}, 15.0)}
    deliver(early, clock, window(NOON, {PLUG: entry}))

    assert set(early.report("24h", now=clock.now)["devices"]) == {PLUG}


def test_a_device_that_leaves_takes_its_history_with_it_and_an_empty_list_prunes_nothing(
    engine: Z2MLatency, clock: Clock
) -> None:
    entry = {"rt": rt({2: 3}, 15.0), "route": route([RELAY], at=NOON * 1000)}
    deliver(engine, clock, window(NOON, {PLUG: entry, LEAF: entry}))

    engine.reconcile(set())
    assert set(engine.report("24h", now=clock.now)["devices"]) == {PLUG, LEAF}

    engine.reconcile({PLUG})
    for tier in ("1h", "24h", "14d"):
        assert set(engine.report(tier, now=clock.now)["devices"]) == {PLUG}, tier
    assert LEAF not in engine.routes
    assert PLUG in engine.routes


def test_loop_lag_is_averaged_by_time_and_keeps_its_true_maximum(
    engine: Z2MLatency, clock: Clock
) -> None:
    deliver(engine, clock, window(NOON, loop={"p50": 1.0, "p99": 10.0, "max": 20.0}, span=60))
    deliver(engine, clock, window(NOON + 180, loop={"p50": 3.0, "p99": 30.0, "max": 90.0}, span=180))

    # Weighted by the seconds each covers: 1 minute and 3 minutes.
    assert engine.report("24h", now=clock.now)["bridge"]["loop_lag_ms"] == {
        "p50": 2.5,
        "p99": 25.0,
        "max": 90.0,
    }


def test_the_clock_state_and_capabilities_are_those_of_the_newest_window(
    engine: Z2MLatency, clock: Clock
) -> None:
    deliver(engine, clock, window(NOON, clock="learning"))
    assert engine.report("24h", now=clock.now)["bridge"]["clock"] == "learning"
    deliver(engine, clock, window(NOON + 60, clock="locked"))
    report = engine.report("24h", now=clock.now)

    assert report["bridge"]["clock"] == "locked"
    assert report["caps"] == CAPS
    assert report["received_at"] == clock.now
    assert report["config"] == LATENCY_CONFIG_DEFAULT


# -------------------------------------------------------- one device, and its series


def test_a_device_can_be_asked_for_by_name_or_address_and_comes_with_its_history(
    engine: Z2MLatency, clock: Clock
) -> None:
    for minute, (n, p) in enumerate(((3, 2), (5, 10))):
        deliver(
            engine,
            clock,
            window(
                NOON + 60 * minute,
                {PLUG: {"rt": rt({p: n}, 400.0), "rx": {"n": 4, "lqi": 100, "transport": hist({1: 4}, 7.0), "proc": None}}},
            ),
        )

    by_name = engine.device_report("Kitchen plug", "1h", now=clock.now)
    by_ieee = engine.device_report(PLUG, "1h", now=clock.now)

    assert by_name == by_ieee
    assert by_name["rt"]["n"] == 8
    assert [(p["n"], p["fail"]) for p in by_name["series"]] == [(3, 0), (5, 0)]
    assert [p["n"] for p in by_name["rx_series"]] == [4, 4]
    assert by_name["rx_series"][0]["max"] == 7.0
    with pytest.raises(LatencyError, match="Nobody"):
        engine.device_report("Nobody", "1h", now=clock.now)


def test_a_device_with_nothing_in_the_window_still_answers(
    engine: Z2MLatency, clock: Clock
) -> None:
    deliver(engine, clock, window(NOON))

    assert engine.device_report(SENSOR, "24h", now=clock.now) == {
        "flags": [],
        "notes": [],
        "via": None,
        "rt": None,
        "rx": None,
        "wake": None,
        "zs": None,
        "topo": None,
        "dup": None,
        "route": None,
        "base": None,
        "link": None,
        "uses": 0,
        "behind": None,
        "timeline": {"step": 3600, "t": [float(NOON + (i - 23) * 3600) for i in range(24)], "cells": "." * 24},
        "series": [],
        "rx_series": [],
    }


# ------------------------------------------------------------------- persistence


async def test_hourly_and_daily_history_survive_a_restart_but_the_minute_ring_does_not(
    hass: HomeAssistant, hass_storage: dict, engine: Z2MLatency, clock: Clock
) -> None:
    entry = {"rt": rt({2: 3}, 15.0), "route": route([RELAY], hops=2, at=NOON * 1000)}
    deliver(engine, clock, window(NOON, {PLUG: entry}))
    engine.set_installed(False, "bridge unreachable")
    await engine.async_set_config(False)  # an unreachable bridge: the choice is only stored
    await engine.async_flush()
    assert hass_storage["z2m.latency"]["data"]["config"]["background"] is False

    reloaded = Z2MLatency(hass, BASE, lambda: DEVICES)
    reloaded._time = clock
    await reloaded.async_load()

    again = reloaded.report("24h", now=clock.now)
    assert again["supported"], "history restored, so there is something to show"
    assert again["devices"][PLUG]["rt"]["n"] == 3
    assert again["devices"][PLUG]["route"]["relays"] == [RELAY]
    assert again["config"] == {"background": False, "interval": 300, "zs_telemetry": False, "topo_interval": 300}
    assert again["received_at"] == engine.received_at
    assert reloaded.report("1h", now=clock.now)["devices"] == {}
    assert reloaded.report("7d", now=clock.now)["devices"][PLUG]["rt"]["n"] == 3

    # ... and keeps merging into the restored hour rather than starting a second one.
    echo = {"background": False, "interval": 300}
    deliver(reloaded, clock, window(NOON + 60, {PLUG: entry}, boot="boot-2", config=echo))
    assert reloaded.report("24h", now=clock.now)["devices"][PLUG]["rt"]["n"] == 6
    assert len(reloaded.hourly) == 1


async def test_hop_counts_survive_a_restart_and_merge_into_the_restored_hour(
    hass: HomeAssistant, hass_storage: dict, engine: Z2MLatency, clock: Clock
) -> None:
    deliver(engine, clock, window(NOON, {PLUG: {"rx": rx_hops({2: 5, 4: 12}, {RELAY: 17}, assumed=True)}}))
    await engine.async_flush()

    reloaded = Z2MLatency(hass, BASE, lambda: DEVICES)
    reloaded._time = clock
    await reloaded.async_load()

    view = reloaded.report("24h", now=clock.now)["devices"][PLUG]
    assert view["rx"]["hops"] == {
        "typical": 4,
        "min": 2,
        "max": 4,
        "dist": {"2": 5, "4": 12},
        "assumed": True,
    }
    assert view["flags"] == []
    assert view["notes"] == ["far"]

    deliver(reloaded, clock, window(NOON + 60, {PLUG: {"rx": rx_hops({4: 3}, {RELAY: 3})}}, boot="boot-2"))
    again = reloaded.report("24h", now=clock.now)["devices"][PLUG]["rx"]
    assert again["hops"]["dist"] == {"2": 5, "4": 15}
    assert again["last_hop"] == [{"ieee": RELAY, "share": 1.0, "n": 20}]
    assert len(reloaded.hourly) == 1


async def test_history_saved_before_hops_existed_still_loads_and_takes_new_data(
    hass: HomeAssistant, hass_storage: dict, engine: Z2MLatency, clock: Clock
) -> None:
    deliver(engine, clock, window(NOON, {PLUG: {"rx": rx_hops({2: 5}, {RELAY: 5})}}))
    await engine.async_flush()
    saved = hass_storage["z2m.latency"]["data"]
    for tier in ("hourly", "daily"):
        for bucket in saved[tier].values():
            for key in ("hops", "assumed", "via"):
                del bucket["dev"][PLUG]["rx"][key]

    reloaded = Z2MLatency(hass, BASE, lambda: DEVICES)
    reloaded._time = clock
    await reloaded.async_load()

    old = reloaded.report("24h", now=clock.now)["devices"][PLUG]["rx"]
    assert old["n"] == 5
    assert old["hops"] is None
    assert old["last_hop"] is None

    deliver(reloaded, clock, window(NOON + 60, {PLUG: {"rx": rx_hops({3: 4}, {RELAY: 4})}}, boot="boot-2"))
    new = reloaded.report("24h", now=clock.now)["devices"][PLUG]["rx"]
    assert new["n"] == 9
    assert new["hops"]["dist"] == {"3": 4}
    assert new["hops"]["assumed"] is False
    assert new["last_hop"] == [{"ieee": RELAY, "share": 1.0, "n": 4}]


async def test_history_older_than_the_retention_is_dropped_when_it_is_loaded(
    hass: HomeAssistant, hass_storage: dict, engine: Z2MLatency, clock: Clock
) -> None:
    deliver(engine, clock, window(NOON, {PLUG: {"rt": rt({2: 3}, 15.0)}}))
    await engine.async_flush()

    later = Z2MLatency(hass, BASE, lambda: DEVICES)
    later._time = Clock(NOON + 20 * 86_400)
    await later.async_load()

    assert later.hourly == {}
    assert later.daily == {}


@pytest.mark.parametrize("damage", [{"hourly": {"x": {}}}, {"hourly": [1]}, {"daily": {"1": 5}}, "text"])
async def test_a_damaged_history_file_starts_empty_instead_of_stopping_setup(
    hass: HomeAssistant, hass_storage: dict, clock: Clock, damage
) -> None:
    hass_storage["z2m.latency"] = {"version": 1, "minor_version": 1, "key": "z2m.latency", "data": damage}
    fresh = Z2MLatency(hass, BASE, lambda: DEVICES)
    fresh._time = clock

    await fresh.async_load()

    assert fresh.report("24h", now=clock.now)["devices"] == {}


# ----------------------------------------------------------- supported, and why not


def test_before_the_extension_is_known_to_be_there_the_answer_is_a_reason_not_an_error(
    hass: HomeAssistant, clock: Clock
) -> None:
    fresh = Z2MLatency(hass, BASE, lambda: DEVICES)
    fresh._time = clock

    report = fresh.report("24h", now=clock.now)

    assert report["supported"] is False
    assert "still being set up" in report["reason"]
    assert report["devices"] == {}
    assert report["bridge"]["flags"] == []
    assert report["bridge"]["radio_to_z2m_ms"] == {"n": 0, "p50": None, "p95": None, "max": None}
    assert report["bridge"]["loop_lag_ms"] is None
    assert report["received_at"] is None


def test_when_the_extension_cannot_be_installed_nothing_is_shown_and_why_is_said(
    engine: Z2MLatency, clock: Clock
) -> None:
    deliver(engine, clock, window(NOON, {PLUG: {"rt": rt({2: 3}, 15.0)}}))
    engine.set_installed(False, "Zigbee2MQTT has external extensions turned off.")

    report = engine.report("24h", now=clock.now)

    assert report["supported"] is False
    assert report["reason"] == "Zigbee2MQTT has external extensions turned off."
    assert report["devices"] == {}, "stale numbers are not shown beside a reason"
    assert report["received_at"] == engine.received_at

    engine.set_installed(True)
    assert engine.report("24h", now=clock.now)["supported"] is True


def test_an_installed_extension_that_never_reports_is_called_out_after_a_grace_period(
    hass: HomeAssistant, clock: Clock
) -> None:
    fresh = Z2MLatency(hass, BASE, lambda: DEVICES)
    fresh._time = clock
    fresh.set_installed(True)

    assert fresh.report("24h", now=clock.now + LATENCY_FIRST_WINDOW_GRACE - 1)["supported"] is True
    late = fresh.report("24h", now=clock.now + LATENCY_FIRST_WINDOW_GRACE + 1)
    assert late["supported"] is False
    assert "has not reported yet" in late["reason"]


async def test_a_broker_that_is_gone_is_reported_in_words_not_as_a_crash(
    engine: Z2MLatency,
) -> None:
    # No MQTT integration is set up here, which is what a lost broker looks like.
    with pytest.raises(LatencyError, match="MQTT broker"):
        await engine.async_probe(PLUG, 1)
    assert engine._waiters == {}

    # A preference that cannot be sent yet is still stored, and the call succeeds.
    assert await engine.async_set_config(False) == {"config": {"background": False, "interval": 300, "zs_telemetry": False, "topo_interval": 300}}


# ----------------------------------------------------- the integration, end to end


@pytest.fixture
async def loaded(hass: HomeAssistant, mqtt) -> AsyncGenerator[MockConfigEntry]:
    entry = MockConfigEntry(domain=DOMAIN, title="Zigbee", data={CONF_BASE_TOPIC: BASE})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", json.dumps(DEVICES))
    await hass.async_block_till_done()
    yield entry
    await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()


def latency_of(hass: HomeAssistant, entry: MockConfigEntry) -> Z2MLatency:
    return hass.data[DOMAIN][entry.entry_id].latency


async def ask(client, number: int, message: dict) -> dict:
    await client.send_json({"id": number, **message})
    return await client.receive_json()


async def published(mqtt, suffix: str, index: int = 0) -> dict:
    """The `index`th message the integration published on `<base>/<suffix>`."""
    for _ in range(300):
        found = [
            call
            for call in mqtt.async_publish.call_args_list
            if call.args[0] == f"{BASE}/{suffix}"
        ]
        if len(found) > index:
            return json.loads(found[index].args[1])
        await asyncio.sleep(0.01)
    raise AssertionError(f"nothing was published on {suffix}")


def fire_window(hass: HomeAssistant, win: dict) -> None:
    async_fire_mqtt_message(hass, f"{BASE}/bridge/z2m_timing", json.dumps(win))


def reply(hass: HomeAssistant, transaction: str, **body) -> None:
    async_fire_mqtt_message(
        hass,
        f"{BASE}/bridge/response/z2m_timing",
        json.dumps({"transaction": transaction, **body}),
    )


async def settle() -> None:
    for _ in range(5):
        await asyncio.sleep(0)


async def test_a_window_published_by_the_extension_reaches_the_card(
    hass: HomeAssistant, loaded: MockConfigEntry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)

    before = await ask(client, 1, {"type": "z2m/latency"})
    assert before["success"], before
    assert before["result"]["supported"] is False
    assert before["result"]["window"] == "24h"

    now = latency_of(hass, loaded)._time()
    fire_window(
        hass,
        window(now - 5, {PLUG: {"rt": rt({2: 40, 3: 2}, 31.0, fail=1)}, GONE: {"rt": rt({2: 1}, 5.0)}}),
    )
    await settle()
    after = await ask(client, 2, {"type": "z2m/latency", "window": "1h"})

    result = after["result"]
    assert result["supported"] is True
    assert result["window"] == "1h"
    assert set(result["devices"]) == {PLUG}
    assert result["devices"][PLUG]["rt"]["n"] == 42
    assert result["devices"][PLUG]["rt"]["fail"] == 1
    assert result["bridge"]["clock"] == "locked"
    assert result["received_at"] == pytest.approx(now, abs=5)

    bad = await ask(client, 3, {"type": "z2m/latency", "window": "3d"})
    assert bad["error"]["code"] == "invalid_format"


async def test_one_device_can_be_asked_for_by_name_and_an_unknown_one_is_a_clean_error(
    hass: HomeAssistant, loaded: MockConfigEntry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    now = latency_of(hass, loaded)._time()
    fire_window(hass, window(now - 5, {PLUG: {"rt": rt({2: 6}, 15.0)}}))
    await settle()

    named = await ask(client, 1, {"type": "z2m/latency/device", "device": "Kitchen plug", "window": "1h"})
    unknown = await ask(client, 2, {"type": "z2m/latency/device", "device": "Nobody"})

    assert named["success"], named
    assert named["result"]["rt"]["n"] == 6
    assert [p["n"] for p in named["result"]["series"]] == [6]
    assert unknown["success"] is False
    assert unknown["error"]["code"] == "z2m_error"
    assert "Nobody" in unknown["error"]["message"]


async def test_hops_and_the_last_relay_reach_the_card_in_both_commands(
    hass: HomeAssistant, loaded: MockConfigEntry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    now = latency_of(hass, loaded)._time()
    fire_window(hass, window(now - 5, {PLUG: {"rx": rx_hops({1: 2, 2: 18}, {"self": 2, RELAY: 18})}}))
    await settle()

    everything = (await ask(client, 1, {"type": "z2m/latency", "window": "1h"}))["result"]
    one = (await ask(client, 2, {"type": "z2m/latency/device", "device": "Kitchen plug", "window": "1h"}))["result"]

    assert everything["caps"]["hops"] is True
    assert everything["devices"][PLUG]["rx"]["hops"]["typical"] == 2
    assert one["rx"]["last_hop"][0] == {"ieee": RELAY, "share": 0.9, "n": 18}
    assert one["rx"] == everything["devices"][PLUG]["rx"]


async def test_a_device_removed_from_the_network_disappears_from_the_answer(
    hass: HomeAssistant, loaded: MockConfigEntry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    now = latency_of(hass, loaded)._time()
    entry = {"rt": rt({2: 6}, 15.0)}
    fire_window(hass, window(now - 5, {PLUG: entry, LEAF: entry}))
    await settle()
    async_fire_mqtt_message(
        hass, f"{BASE}/bridge/devices", json.dumps([d for d in DEVICES if d["ieee_address"] != LEAF])
    )
    await hass.async_block_till_done()

    result = (await ask(client, 1, {"type": "z2m/latency"}))["result"]

    assert set(result["devices"]) == {PLUG}


async def test_a_card_that_subscribes_is_told_about_each_merged_window(
    hass: HomeAssistant, loaded: MockConfigEntry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    started = await ask(client, 1, {"type": "z2m/latency/subscribe"})
    assert started["success"], started

    now = latency_of(hass, loaded)._time()
    fire_window(hass, window(now - 5))
    async with asyncio.timeout(5):
        event = await client.receive_json()

    assert event["id"] == 1
    assert event["type"] == "event"
    assert event["event"]["type"] == "window"
    assert event["event"]["received_at"] == latency_of(hass, loaded).received_at

    # The same window again is not news.
    fire_window(hass, window(now - 5))
    await settle()
    await hass.async_block_till_done()
    with pytest.raises(TimeoutError):
        async with asyncio.timeout(0.2):
            await client.receive_json()


async def test_a_probe_goes_to_the_extension_and_its_answer_comes_back_verbatim(
    hass: HomeAssistant, loaded: MockConfigEntry, mqtt, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    latency_of(hass, loaded).set_installed(True)

    await client.send_json({"id": 1, "type": "z2m/latency/probe", "device": "Kitchen plug"})
    request = await published(mqtt, "bridge/request/z2m_timing")
    assert request["action"] == "probe"
    assert request["ieeeAddr"] == PLUG
    assert request["count"] == 3
    results = [{"ok": True, "ms": 38.2, "attempts": 1}, {"ok": False, "error": "timeout", "ms": 10012.0}]
    reply(hass, request["transaction"], name="Kitchen plug", type="Router", results=results, waited_ms=4200.5)
    answer = await client.receive_json()

    assert answer["success"], answer
    assert answer["result"] == {"results": results, "name": "Kitchen plug", "type": "Router", "waited_ms": 4200.5}


async def test_a_refused_probe_surfaces_the_extensions_own_words(
    hass: HomeAssistant, loaded: MockConfigEntry, mqtt, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    latency_of(hass, loaded).set_installed(True)

    await client.send_json({"id": 1, "type": "z2m/latency/probe", "device": SENSOR, "count": 5})
    request = await published(mqtt, "bridge/request/z2m_timing")
    assert request["count"] == 5
    reply(hass, request["transaction"], error="Door sensor is battery powered and sleeps; it cannot be probed")
    answer = await client.receive_json()

    assert answer["success"] is False
    assert answer["error"]["code"] == "z2m_error"
    assert answer["error"]["message"] == "Door sensor is battery powered and sleeps; it cannot be probed"


@pytest.mark.parametrize(
    ("message", "code"),
    [
        ({"device": "Kitchen plug", "count": 0}, "invalid_format"),
        ({"device": "Kitchen plug", "count": 6}, "invalid_format"),
        ({"device": "Kitchen plug", "count": "3"}, "invalid_format"),
        ({"count": 3}, "invalid_format"),
        ({"device": "Nobody"}, "z2m_error"),
    ],
)
async def test_a_probe_is_refused_before_anything_is_sent(
    hass: HomeAssistant, loaded: MockConfigEntry, mqtt, hass_ws_client, message: dict, code: str
) -> None:
    client = await hass_ws_client(hass)
    latency_of(hass, loaded).set_installed(True)
    mqtt.async_publish.reset_mock()

    answer = await ask(client, 1, {"type": "z2m/latency/probe", **message})

    assert answer["error"]["code"] == code
    assert not [c for c in mqtt.async_publish.call_args_list if c.args[0].endswith("z2m_timing")]


async def test_a_probe_without_the_extension_says_why_instead_of_waiting(
    hass: HomeAssistant, loaded: MockConfigEntry, mqtt, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    latency_of(hass, loaded).set_installed(False, "Zigbee2MQTT has external extensions turned off.")

    answer = await ask(client, 1, {"type": "z2m/latency/probe", "device": "Kitchen plug"})

    assert answer["error"]["code"] == "z2m_error"
    assert answer["error"]["message"] == "Zigbee2MQTT has external extensions turned off."


async def test_a_probe_that_is_never_answered_times_out_with_a_plain_message(
    hass: HomeAssistant, loaded: MockConfigEntry, mqtt, hass_ws_client, monkeypatch
) -> None:
    client = await hass_ws_client(hass)
    engine = latency_of(hass, loaded)
    engine.set_installed(True)
    monkeypatch.setattr("custom_components.z2m.latency.LATENCY_PROBE_PING_TIMEOUT", 0.0)
    monkeypatch.setattr("custom_components.z2m.latency.LATENCY_PROBE_MARGIN", 0.05)

    answer = await ask(client, 1, {"type": "z2m/latency/probe", "device": "Kitchen plug", "count": 1})

    assert answer["error"]["code"] == "z2m_error"
    assert "did not answer" in answer["error"]["message"]
    assert engine._waiters == {}


async def test_switching_background_probing_is_remembered_and_sent_to_the_extension(
    hass: HomeAssistant, loaded: MockConfigEntry, mqtt, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    engine = latency_of(hass, loaded)
    engine.set_installed(True)

    await client.send_json({"id": 1, "type": "z2m/latency/config", "background": False})
    request = await published(mqtt, "bridge/request/z2m_timing")
    assert request["action"] == "config"
    assert request["background"] is False
    reply(hass, request["transaction"], config={"background": False, "interval": 300})
    answer = await client.receive_json()

    assert answer["success"], answer
    assert answer["result"] == {"config": {"background": False, "interval": 300, "zs_telemetry": False, "topo_interval": 300}}
    assert engine.config["background"] is False
    shown = (await ask(client, 2, {"type": "z2m/latency"}))["result"]
    assert shown["config"] == {"background": False, "interval": 300, "zs_telemetry": False, "topo_interval": 300}

    bad = await ask(client, 3, {"type": "z2m/latency/config", "background": "off"})
    assert bad["error"]["code"] == "invalid_format"


async def test_the_preference_is_kept_even_when_the_extension_cannot_be_reached_yet(
    hass: HomeAssistant, loaded: MockConfigEntry, mqtt, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    engine = latency_of(hass, loaded)
    engine.set_installed(False, "not installed")

    answer = await ask(client, 1, {"type": "z2m/latency/config", "background": False})

    assert answer["result"] == {"config": {"background": False, "interval": 300, "zs_telemetry": False, "topo_interval": 300}}
    assert not [c for c in mqtt.async_publish.call_args_list if c.args[0].endswith("z2m_timing")]


async def test_reading_is_open_to_everyone_but_probing_and_configuring_need_an_admin(
    hass: HomeAssistant, loaded: MockConfigEntry, mqtt, hass_ws_client, hass_read_only_access_token
) -> None:
    client = await hass_ws_client(hass, hass_read_only_access_token)
    engine = latency_of(hass, loaded)
    engine.set_installed(True)
    mqtt.async_publish.reset_mock()

    for number, message in enumerate(
        (
            {"type": "z2m/latency"},
            {"type": "z2m/latency/device", "device": PLUG},
            {"type": "z2m/latency/subscribe"},
        ),
        start=1,
    ):
        assert (await ask(client, number, message))["success"], message
    for number, message in enumerate(
        (
            {"type": "z2m/latency/probe", "device": PLUG},
            {"type": "z2m/latency/config", "background": False},
            {"type": "z2m/latency/wake_test", "device": SENSOR},
            {"type": "z2m/latency/wake_cancel"},
        ),
        start=10,
    ):
        answer = await ask(client, number, message)
        assert answer["error"]["code"] == "unauthorized", message

    assert engine.config["background"] is True
    assert not [c for c in mqtt.async_publish.call_args_list if c.args[0].endswith("z2m_timing")]


async def test_when_the_extension_disagrees_with_the_saved_preference_it_is_told_again_but_not_too_often(
    hass: HomeAssistant, loaded: MockConfigEntry, mqtt
) -> None:
    engine = latency_of(hass, loaded)
    engine.set_installed(True)
    clock = Clock(NOON)
    engine._time = clock
    engine.config["background"] = False  # chosen earlier, then Z2M restarted
    stale = {"background": True, "interval": 300}

    def stale_window(minute: int) -> dict:
        return window(NOON + 60 * minute, config=stale)

    def sends() -> int:
        return len([c for c in mqtt.async_publish.call_args_list if c.args[0].endswith("request/z2m_timing")])

    clock.now = NOON + 1
    fire_window(hass, stale_window(0))
    request = await published(mqtt, "bridge/request/z2m_timing")
    assert request["action"] == "config"
    assert request["background"] is False
    reply(hass, request["transaction"], config={"background": False, "interval": 300})
    await settle()

    clock.now = NOON + 10  # a window 10 s later still disagrees: not yet
    fire_window(hass, stale_window(1))
    await settle()
    await asyncio.sleep(0.05)
    assert sends() == 1

    clock.now = NOON + 40  # past the 30 s back-off: again
    fire_window(hass, stale_window(2))
    second = await published(mqtt, "bridge/request/z2m_timing", 1)
    reply(hass, second["transaction"], config={"background": False, "interval": 300})
    await settle()
    assert sends() == 2

    clock.now = NOON + 100  # it agrees now: nothing more to say
    fire_window(hass, window(NOON + 180, config={"background": False, "interval": 300}))
    await settle()
    await asyncio.sleep(0.05)
    assert sends() == 2


async def test_a_response_nobody_asked_for_or_garbage_on_the_topics_is_ignored(
    hass: HomeAssistant, loaded: MockConfigEntry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    reply(hass, "someone-elses-transaction", config={})
    async_fire_mqtt_message(hass, f"{BASE}/bridge/response/z2m_timing", "not json")
    async_fire_mqtt_message(hass, f"{BASE}/bridge/response/z2m_timing", "[1, 2]")
    for payload in ("not json", "[1, 2]", "3", "null"):
        async_fire_mqtt_message(hass, f"{BASE}/bridge/z2m_timing", payload)
    await hass.async_block_till_done()

    answer = await ask(client, 1, {"type": "z2m/latency"})

    assert answer["success"]
    assert answer["result"]["received_at"] is None


async def test_unloading_writes_the_history_so_a_reload_does_not_lose_the_last_minutes(
    hass: HomeAssistant, hass_storage: dict, mqtt
) -> None:
    entry = MockConfigEntry(domain=DOMAIN, title="Zigbee", data={CONF_BASE_TOPIC: BASE})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", json.dumps(DEVICES))
    await hass.async_block_till_done()
    now = latency_of(hass, entry)._time()
    fire_window(hass, window(now - 5, {PLUG: {"rt": rt({2: 7}, 15.0)}}))
    await settle()
    assert "z2m.latency" not in hass_storage, "saved on a delay, not on every window"

    await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()

    saved = hass_storage["z2m.latency"]["data"]
    assert saved["hourly"] and saved["daily"]
    [bucket] = saved["daily"].values()
    assert bucket["dev"][PLUG]["rt"]["n"] == 7


# --------------------------------------------------------------------- installation


def extension_sources() -> dict[str, str]:
    return {
        name: (INTEGRATION / name).read_text(encoding="utf8")
        for name in (EXTENSION_NAME, TIMING_EXTENSION_NAME)
    }


async def announce(
    hass: HomeAssistant, *, external_js: bool, extensions: dict[str, str] | None = None
) -> None:
    """What Zigbee2MQTT publishes retained: its info and the extensions it holds."""
    async_fire_mqtt_message(
        hass,
        f"{BASE}/bridge/info",
        json.dumps({"version": "2.14.4", "config": {"advanced": {"enable_external_js": external_js}}}),
        retain=True,
    )
    async_fire_mqtt_message(
        hass,
        f"{BASE}/bridge/extensions",
        json.dumps([{"name": n, "code": c} for n, c in (extensions or {}).items()]),
        retain=True,
    )


async def serve_saves(hass: HomeAssistant, mqtt, saved: list[dict], refuse: dict[str, str]) -> None:
    """Answer `extension/save` the way Zigbee2MQTT does, until cancelled."""
    handled = 0
    while True:
        calls = [
            c for c in mqtt.async_publish.call_args_list
            if c.args[0] == f"{BASE}/bridge/request/extension/save"
        ]
        for call in calls[handled:]:
            body = json.loads(call.args[1])
            saved.append(body)
            error = refuse.get(body["name"])
            async_fire_mqtt_message(
                hass,
                f"{BASE}/bridge/response/extension/save",
                json.dumps(
                    {"transaction": body["transaction"], "status": "error", "error": error}
                    if error
                    else {"transaction": body["transaction"], "status": "ok", "data": {}}
                ),
            )
        handled = len(calls)
        await asyncio.sleep(0.005)


async def install(
    hass: HomeAssistant,
    loaded: MockConfigEntry,
    mqtt,
    *,
    external_js: bool = True,
    held: dict[str, str] | None = None,
    refuse: dict[str, str] | None = None,
) -> list[dict]:
    """Let the setup-time installer run against a Zigbee2MQTT that holds `held`."""
    saved: list[dict] = []
    server = asyncio.create_task(serve_saves(hass, mqtt, saved, refuse or {}))
    try:
        await announce(hass, external_js=external_js, extensions=held)
        for _ in range(500):
            if hass.data[DOMAIN][loaded.entry_id].latency.installed is not None:
                break
            await asyncio.sleep(0.01)
        else:
            raise AssertionError("the installer never finished")
    finally:
        server.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await server
    return saved


async def test_both_extensions_are_installed_when_zigbee2mqtt_holds_neither(
    hass: HomeAssistant, loaded: MockConfigEntry, mqtt
) -> None:
    saved = await install(hass, loaded, mqtt)

    assert {body["name"]: body["code"] for body in saved} == extension_sources()
    data = hass.data[DOMAIN][loaded.entry_id]
    assert data.stream_ready is True
    assert data.latency.installed is True


async def test_extensions_zigbee2mqtt_already_holds_are_left_alone(
    hass: HomeAssistant, loaded: MockConfigEntry, mqtt
) -> None:
    saved = await install(hass, loaded, mqtt, held=extension_sources())

    assert saved == []
    data = hass.data[DOMAIN][loaded.entry_id]
    assert data.stream_ready is True
    assert data.latency.installed is True


async def test_only_the_extension_that_differs_is_replaced(
    hass: HomeAssistant, loaded: MockConfigEntry, mqtt
) -> None:
    held = {**extension_sources(), TIMING_EXTENSION_NAME: "// an older version\n"}

    saved = await install(hass, loaded, mqtt, held=held)

    assert [body["name"] for body in saved] == [TIMING_EXTENSION_NAME]
    assert saved[0]["code"] == extension_sources()[TIMING_EXTENSION_NAME]


async def test_with_external_extensions_switched_off_nothing_is_installed_and_the_reason_is_shown(
    hass: HomeAssistant, loaded: MockConfigEntry, mqtt, hass_ws_client
) -> None:
    saved = await install(hass, loaded, mqtt, external_js=False)

    assert saved == []
    data = hass.data[DOMAIN][loaded.entry_id]
    assert data.stream_ready is False
    client = await hass_ws_client(hass)
    result = (await ask(client, 1, {"type": "z2m/latency"}))["result"]
    assert result["supported"] is False
    assert "enable_external_js" in result["reason"]
    assert result["devices"] == {}


async def test_the_timing_extension_being_refused_does_not_take_the_map_extension_with_it(
    hass: HomeAssistant, loaded: MockConfigEntry, mqtt, hass_ws_client
) -> None:
    saved = await install(
        hass, loaded, mqtt, refuse={TIMING_EXTENSION_NAME: "SyntaxError: nope"}
    )

    assert [body["name"] for body in saved] == [EXTENSION_NAME, TIMING_EXTENSION_NAME]
    data = hass.data[DOMAIN][loaded.entry_id]
    assert data.stream_ready is True
    client = await hass_ws_client(hass)
    result = (await ask(client, 1, {"type": "z2m/latency"}))["result"]
    assert result["supported"] is False
    assert "SyntaxError: nope" in result["reason"]


async def test_the_map_extension_being_refused_does_not_stop_response_times(
    hass: HomeAssistant, loaded: MockConfigEntry, mqtt
) -> None:
    await install(hass, loaded, mqtt, refuse={EXTENSION_NAME: "SyntaxError: nope"})

    data = hass.data[DOMAIN][loaded.entry_id]
    assert data.stream_ready is False
    assert data.latency.installed is True


# ------------------------------------------------------------- report numbering


def reports(ok=0, repeat=0, gap=0, missed=0, other=0):
    return rx_seq(ok=ok, repeat=repeat, gap=gap, missed=missed, other=other)


def _reports_block(counted, missed, pct, repeats, reliable):
    return {
        "counted": counted,
        "missed": missed,
        "missed_pct": pct,
        "repeats": repeats,
        "reliable": reliable,
    }


@pytest.mark.parametrize(
    ("label", "seq", "block", "flags"),
    [
        # The count is trusted from 50 counted frames, nine in ten of them following on.
        ("49 counted is too few to trust", {"ok": 49}, _reports_block(49, None, None, 0, False), []),
        ("50 counted is enough", {"ok": 50}, _reports_block(50, 0, 0.0, 0, True), []),
        ("nine in ten following on is enough", {"ok": 90, "other": 10}, _reports_block(100, 0, 0.0, 0, True), []),
        ("just under nine in ten is not", {"ok": 89, "other": 11}, _reports_block(100, None, None, 0, False), []),
        ("repeats are counted and shown", {"ok": 45, "repeat": 5}, _reports_block(50, 0, 0.0, 5, True), []),
        # `losing_reports`: trusted, at least 3 missed, at least 2 % of what the device sent.
        (
            "three missed in a trusted count",
            {"ok": 49, "gap": 1, "missed": 3},
            _reports_block(50, 3, 5.7, 0, True),
            ["losing_reports"],
        ),
        (
            "two missed is not enough",
            {"ok": 49, "gap": 1, "missed": 2},
            _reports_block(50, 2, 3.8, 0, True),
            [],
        ),
        (
            "exactly 2 %",
            {"ok": 146, "gap": 1, "missed": 3},
            _reports_block(147, 3, 2.0, 0, True),
            ["losing_reports"],
        ),
        (
            "just under 2 % (shown rounded, judged exactly)",
            {"ok": 147, "gap": 1, "missed": 3},
            _reports_block(148, 3, 2.0, 0, True),
            [],
        ),
        (
            "a counter that is not a plain one never raises the flag, however much it seems to miss",
            {"ok": 40, "gap": 10, "other": 30, "missed": 50},
            _reports_block(80, None, None, 0, False),
            [],
        ),
        (
            "the share is of frames sent: counted plus missed",
            {"ok": 96, "gap": 4, "missed": 12},
            _reports_block(100, 12, 10.7, 0, True),
            ["losing_reports"],
        ),
    ],
)
def test_report_numbering_is_only_believed_for_a_plain_counter_and_the_flag_needs_a_clear_loss(
    engine: Z2MLatency, clock: Clock, label: str, seq: dict, block: dict, flags: list[str]
) -> None:
    view = plug_view(engine, clock, {"rx": reports(**seq)})

    assert view["rx"]["reports"] == block, label
    assert view["flags"] == flags, label


def test_no_numbering_data_means_no_reports_block_and_no_flag(engine: Z2MLatency, clock: Clock) -> None:
    assert plug_view(engine, clock, {"rx": rx_hops({1: 80})})["rx"]["reports"] is None
    deliver(engine, clock, window(NOON + 60, {PLUG: {"rx": reports()}}))
    view = engine.report("24h", now=clock.now)["devices"][PLUG]
    assert view["rx"]["reports"] is None
    assert "losing_reports" not in view["flags"]


def test_losing_reports_is_listed_after_unreliable_and_notes_are_kept_apart(
    engine: Z2MLatency, clock: Clock
) -> None:
    entry = {
        "rt": rt({10: 5}, 500.0, fail=1),
        "rx": {**reports(ok=49, gap=1, missed=3), **{"hops": {"4": 60}, "via": {RELAY: 30, FAR: 30}}},
        "route": route([], changes=20),
    }
    view = plug_view(engine, clock, entry)
    assert view["flags"] == ["slow", "unreliable", "losing_reports"]
    assert view["notes"] == ["route_unstable", "path_varies", "far"]


def test_report_counts_add_up_across_windows_and_the_trust_is_judged_on_the_chosen_window(
    engine: Z2MLatency, clock: Clock
) -> None:
    deliver(engine, clock, window(NOON - 7200, {PLUG: {"rx": reports(ok=30)}}))
    deliver(engine, clock, window(NOON, {PLUG: {"rx": reports(ok=29, gap=1, missed=5)}}))

    last_hour = engine.report("1h", now=clock.now)["devices"][PLUG]
    assert last_hour["rx"]["reports"] == _reports_block(30, None, None, 0, False)
    assert last_hour["flags"] == []

    for span in ("24h", "7d", "14d"):
        both = engine.report(span, now=clock.now)["devices"][PLUG]
        assert both["rx"]["reports"] == _reports_block(60, 5, 7.7, 0, True), span
        assert both["flags"] == ["losing_reports"], span

    detail = engine.device_report(PLUG, "24h", now=clock.now)
    assert detail["rx"]["reports"]["counted"] == 60
    assert detail["flags"] == ["losing_reports"]


def test_garbage_in_the_numbering_fields_is_ignored(engine: Z2MLatency, clock: Clock) -> None:
    messy = reports(ok=60)
    messy["seq"].update({"repeat": -3, "gap": "many", "missed": True, "other": 2.9})
    view = plug_view(engine, clock, {"rx": messy})
    assert view["rx"]["reports"] == _reports_block(62, 0, 0.0, 0, True)
    broken = plug_view(engine, clock, {"rx": {**reports(), "seq": "nonsense"}})
    assert broken["rx"]["reports"] is not None  # the earlier window still counts


async def test_report_numbering_and_wake_results_survive_a_restart_and_old_history_still_loads(
    hass: HomeAssistant, hass_storage: dict, engine: Z2MLatency, clock: Clock
) -> None:
    entry = {"rx": reports(ok=49, gap=1, missed=3), "wake": wake({10: 2}, 480.0, fail=1, last_at=NOON * 1000)}
    deliver(engine, clock, window(NOON, {PLUG: entry}))
    await engine.async_flush()

    reloaded = Z2MLatency(hass, BASE, lambda: DEVICES)
    reloaded._time = clock
    await reloaded.async_load()
    view = reloaded.report("24h", now=clock.now)["devices"][PLUG]
    assert view["rx"]["reports"] == _reports_block(50, 3, 5.7, 0, True)
    assert view["wake"]["n"] == 2
    assert view["wake"]["fail"] == 1

    deliver(reloaded, clock, window(NOON + 60, {PLUG: entry}, boot="boot-2"))
    again = reloaded.report("24h", now=clock.now)["devices"][PLUG]
    assert again["rx"]["reports"]["counted"] == 100
    assert again["wake"]["n"] == 4
    assert len(reloaded.hourly) == 1

    # History saved before either existed: no `seq` in `rx`, no `wake` in the device entry.
    saved = hass_storage["z2m.latency"]["data"]
    for tier in ("hourly", "daily"):
        for bucket in saved[tier].values():
            del bucket["dev"][PLUG]["rx"]["seq"]
            del bucket["dev"][PLUG]["wake"]
    old = Z2MLatency(hass, BASE, lambda: DEVICES)
    old._time = clock
    await old.async_load()
    quiet = old.report("24h", now=clock.now)["devices"][PLUG]
    assert quiet["rx"]["reports"] is None
    assert quiet["wake"] is None
    assert quiet["rx"]["n"] > 0

    deliver(old, clock, window(NOON + 120, {PLUG: entry}, boot="boot-3"))
    fresh = old.report("24h", now=clock.now)["devices"][PLUG]
    assert fresh["rx"]["reports"] == _reports_block(50, 3, 5.7, 0, True)
    assert fresh["wake"]["n"] == 2


# ---------------------------------------------------------------- wake-up results


def test_wake_up_results_are_shown_but_never_judged(engine: Z2MLatency, clock: Clock) -> None:
    # A battery device that never answers its wake-up questions ...
    view = plug_view(engine, clock, {"wake": wake({10: 5}, 500.0, fail=50, last=480.0, last_at=NOON * 1000 - 5000)})
    assert view["wake"] == {"n": 5, "fail": 50, "p50": 400.0, "max": 500.0, "last": 480.0, "last_at": NOON - 5.0}
    assert view["flags"] == [], "wake-up answers can never raise slow, failing or unreliable"
    assert view["rt"] is None


def test_wake_up_results_stay_apart_from_round_trips(engine: Z2MLatency, clock: Clock) -> None:
    """A healthy round trip next to a wake-up test that failed every time: two separate blocks."""
    both = plug_view(engine, clock, {"rt": rt({1: 20}, 9.0), "wake": wake({12: 3}, 1200.0, fail=9)})
    assert both["flags"] == []
    assert both["rt"]["n"] == 20
    assert both["rt"]["fail"] == 0
    assert both["wake"]["fail"] == 9


def test_an_empty_wake_block_is_not_a_result(engine: Z2MLatency, clock: Clock) -> None:
    assert plug_view(engine, clock, {"wake": wake({}, None)})["wake"] is None
    assert plug_view(engine, clock, {"rt": rt({1: 3}, 4.0)}, boot="boot-2")["wake"] is None


def test_wake_up_results_add_up_across_windows_keeping_the_newest_last_and_the_largest_max(
    engine: Z2MLatency, clock: Clock
) -> None:
    deliver(engine, clock, window(NOON - 7200, {PLUG: {"wake": wake({10: 2}, 480.0, last=470.0, last_at=(NOON - 7200) * 1000)}}))
    deliver(engine, clock, window(NOON, {PLUG: {"wake": wake({11: 1}, 650.0, fail=2, last=650.0, last_at=NOON * 1000)}}))

    for span in ("24h", "7d", "14d"):
        view = engine.report(span, now=clock.now)["devices"][PLUG]["wake"]
        assert view["n"] == 3, span
        assert view["fail"] == 2, span
        assert view["max"] == 650.0, span
        assert view["last"] == 650.0, span
    assert engine.report("1h", now=clock.now)["devices"][PLUG]["wake"]["n"] == 1
    assert engine.device_report(PLUG, "24h", now=clock.now)["wake"]["n"] == 3


# ------------------------------------------------------------ the wake-up command

WAKE_TOPIC = "bridge/request/z2m_timing"


def ready(hass: HomeAssistant, loaded: MockConfigEntry, **caps) -> Z2MLatency:
    engine = latency_of(hass, loaded)
    engine.set_installed(True)
    engine.caps = {**CAPS, **caps}
    return engine


def timing_requests(mqtt, action: str | None = None) -> list[dict]:
    found = [
        json.loads(call.args[1])
        for call in mqtt.async_publish.call_args_list
        if call.args[0] == f"{BASE}/{WAKE_TOPIC}"
    ]
    return [r for r in found if action is None or r.get("action") == action]


ARMED = {"event": "armed", "ieeeAddr": SENSOR, "name": "Door sensor", "count": 2, "wait_s": 120}


async def start_wake_test(hass, client, mqtt, number: int = 1, **message) -> dict:
    """Send `z2m/latency/wake_test` for the Door sensor and return the request the extension got."""
    await client.send_json({"id": number, "type": "z2m/latency/wake_test", "device": "Door sensor", **message})
    return await published(mqtt, WAKE_TOPIC)


async def test_a_wake_up_test_forwards_what_the_extension_reports_and_ends_after_done(
    hass: HomeAssistant, loaded: MockConfigEntry, mqtt, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    engine = ready(hass, loaded)

    request = await start_wake_test(hass, client, mqtt, count=2, wait_s=120)
    assert request["action"] == "wake_probe"
    assert request["ieeeAddr"] == SENSOR
    assert request["count"] == 2
    assert request["wait_s"] == 120
    reply(hass, request["transaction"], **ARMED)

    started = await client.receive_json()
    assert started["id"] == 1 and started["type"] == "result" and started["success"], started
    armed = await client.receive_json()
    assert armed == {
        "id": 1,
        "type": "event",
        "event": {"type": "armed", "ieeeAddr": SENSOR, "name": "Door sensor", "count": 2, "wait_s": 120},
    }

    sample = {"index": 1, "ok": True, "ms": 466.0, "trigger": "0x0006/report"}
    reply(hass, request["transaction"], event="sample", **sample)
    assert (await client.receive_json())["event"] == {"type": "sample", **sample}

    failed = {"index": 2, "ok": False, "error": "no_answer", "message": "Timeout", "trigger": "0x0402/report"}
    reply(hass, request["transaction"], event="sample", **failed)
    assert (await client.receive_json())["event"] == {"type": "sample", **failed}

    reply(hass, request["transaction"], event="done", reason="complete", results=[{**sample}, {**failed}])
    done = await client.receive_json()
    assert done["event"] == {"type": "done", "reason": "complete", "results": [sample, failed]}
    assert "transaction" not in done["event"]
    await settle()
    assert engine._streams == {}

    # The test is over: letting go of the subscription cancels nothing.
    await client.send_json({"id": 2, "type": "unsubscribe_events", "subscription": 1})
    assert (await client.receive_json())["success"]
    await hass.async_block_till_done()
    assert timing_requests(mqtt, "wake_cancel") == []


async def test_a_wake_up_test_the_extension_refuses_is_an_error_in_its_own_words(
    hass: HomeAssistant, loaded: MockConfigEntry, mqtt, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    engine = ready(hass, loaded)

    request = await start_wake_test(hass, client, mqtt)
    assert request["count"] == 3
    assert request["wait_s"] == 600, "the defaults are the extension's own"
    message = "Kitchen plug is mains powered and always awake (Router); use the normal probe instead"
    reply(hass, request["transaction"], error=message)
    answer = await client.receive_json()

    assert answer["success"] is False
    assert answer["error"] == {"code": "z2m_error", "message": message}
    assert engine._streams == {}
    assert timing_requests(mqtt, "wake_cancel") == []


async def test_letting_go_of_a_wake_up_test_cancels_it_and_a_late_message_is_ignored(
    hass: HomeAssistant, loaded: MockConfigEntry, mqtt, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    engine = ready(hass, loaded)
    request = await start_wake_test(hass, client, mqtt)
    reply(hass, request["transaction"], **ARMED)
    await client.receive_json()  # result
    await client.receive_json()  # armed

    await client.send_json({"id": 2, "type": "unsubscribe_events", "subscription": 1})
    assert (await client.receive_json())["success"]
    cancel = await published(mqtt, WAKE_TOPIC, 1)
    assert cancel["action"] == "wake_cancel"
    assert cancel["transaction"] != request["transaction"]
    reply(hass, cancel["transaction"], cancelled=True)
    await settle()
    assert engine._streams == {}
    assert engine._waiters == {}

    # What the extension still says about the old test goes nowhere.
    reply(hass, request["transaction"], event="done", reason="cancelled", results=[])
    await hass.async_block_till_done()
    with pytest.raises(TimeoutError):
        async with asyncio.timeout(0.2):
            await client.receive_json()


async def test_wake_cancel_asks_the_extension_and_says_whether_anything_was_armed(
    hass: HomeAssistant, loaded: MockConfigEntry, mqtt, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    ready(hass, loaded)

    for number, armed in ((1, True), (2, False)):
        await client.send_json({"id": number, "type": "z2m/latency/wake_cancel"})
        request = await published(mqtt, WAKE_TOPIC, number - 1)
        assert request["action"] == "wake_cancel"
        reply(hass, request["transaction"], cancelled=armed)
        answer = await client.receive_json()
        assert answer["result"] == {"cancelled": armed}


@pytest.mark.parametrize(
    ("message", "code"),
    [
        ({"count": 0}, "invalid_format"),
        ({"count": 4}, "invalid_format"),
        ({"count": "2"}, "invalid_format"),
        ({"wait_s": 59}, "invalid_format"),
        ({"wait_s": 901}, "invalid_format"),
        ({"wait_s": "600"}, "invalid_format"),
        ({"device": "Nobody"}, "z2m_error"),
    ],
)
async def test_a_wake_up_test_is_refused_before_anything_is_sent(
    hass: HomeAssistant, loaded: MockConfigEntry, mqtt, hass_ws_client, message: dict, code: str
) -> None:
    client = await hass_ws_client(hass)
    ready(hass, loaded)
    mqtt.async_publish.reset_mock()

    answer = await ask(client, 1, {"type": "z2m/latency/wake_test", "device": "Door sensor", **message})

    assert answer["error"]["code"] == code
    assert timing_requests(mqtt) == []


@pytest.mark.parametrize(
    ("caps", "words"),
    [
        ({"wake": False}, "No battery device can be asked on this Zigbee adapter"),
        ({"wake": None}, "too old"),
    ],
)
async def test_a_wake_up_test_says_why_when_the_extension_cannot_do_it(
    hass: HomeAssistant, loaded: MockConfigEntry, mqtt, hass_ws_client, caps: dict, words: str
) -> None:
    client = await hass_ws_client(hass)
    engine = ready(hass, loaded, **caps)
    if caps["wake"] is None:
        del engine.caps["wake"]  # an extension from before the test existed does not say
    mqtt.async_publish.reset_mock()

    answer = await ask(client, 1, {"type": "z2m/latency/wake_test", "device": "Door sensor"})

    assert answer["error"]["code"] == "z2m_error"
    assert words in answer["error"]["message"]
    assert timing_requests(mqtt) == []


async def test_a_wake_up_test_without_the_extension_says_why(
    hass: HomeAssistant, loaded: MockConfigEntry, mqtt, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    latency_of(hass, loaded).set_installed(False, "Zigbee2MQTT has external extensions turned off.")

    answer = await ask(client, 1, {"type": "z2m/latency/wake_test", "device": "Door sensor"})
    assert answer["error"]["message"] == "Zigbee2MQTT has external extensions turned off."
    cancel = await ask(client, 2, {"type": "z2m/latency/wake_cancel"})
    assert cancel["error"]["message"] == "Zigbee2MQTT has external extensions turned off."


async def test_an_arming_nobody_confirms_fails_in_plain_words_and_asks_the_extension_to_stand_down(
    hass: HomeAssistant, loaded: MockConfigEntry, mqtt, hass_ws_client, monkeypatch
) -> None:
    client = await hass_ws_client(hass)
    engine = ready(hass, loaded)
    monkeypatch.setattr("custom_components.z2m.latency.LATENCY_WAKE_ARM_TIMEOUT", 0.05)

    answer = await ask(client, 1, {"type": "z2m/latency/wake_test", "device": "Door sensor"})

    assert answer["error"]["code"] == "z2m_error"
    assert "did not confirm" in answer["error"]["message"]
    assert engine._streams == {}
    # It may have armed anyway, so nothing is left armed unseen.
    cancel = await published(mqtt, WAKE_TOPIC, 1)
    assert cancel["action"] == "wake_cancel"
    reply(hass, cancel["transaction"], cancelled=False)
    await settle()


async def test_a_test_whose_extension_goes_quiet_ends_with_an_error_event(
    hass: HomeAssistant, loaded: MockConfigEntry, mqtt, hass_ws_client, monkeypatch
) -> None:
    client = await hass_ws_client(hass)
    engine = ready(hass, loaded)
    # The shortest test is 60 s; a margin of -59.95 s turns that into 50 ms of silence.
    monkeypatch.setattr("custom_components.z2m.latency.LATENCY_WAKE_MARGIN", -59.95)
    request = await start_wake_test(hass, client, mqtt, wait_s=60)
    reply(hass, request["transaction"], **{**ARMED, "wait_s": 60})
    await client.receive_json()
    await client.receive_json()

    async with asyncio.timeout(5):
        event = await client.receive_json()

    assert event["event"]["type"] == "error"
    assert "stopped reporting" in event["event"]["message"]
    await settle()
    assert engine._streams == {}


async def test_shutting_down_ends_a_running_wake_up_test(
    hass: HomeAssistant, loaded: MockConfigEntry, mqtt, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    engine = ready(hass, loaded)
    request = await start_wake_test(hass, client, mqtt)
    reply(hass, request["transaction"], **ARMED)
    await client.receive_json()
    await client.receive_json()

    engine.async_stop()
    async with asyncio.timeout(5):
        event = await client.receive_json()

    assert event["event"] == {"type": "error", "message": "The Zigbee integration is shutting down."}
    assert engine._streams == {}


# ------------------------------------------------- coordinator telemetry (SMLIGHT ZeroStack)


def zs_block(
    sent: int = 20, retried: int = 0, *, rssi: tuple[int, float] | None = (10, -60.0), noack: int = 0, fail: int = 0, aps: int = 0
) -> dict:
    """A `zs` block as the extension publishes it: `retried` of `sent` frames needed MAC retries."""
    mac = {"0": sent - retried}
    if retried:
        mac["1"] = retried
    block = {
        "n": sent + fail,
        "sent": sent,
        "mac": {k: v for k, v in mac.items() if v},
        "aps": aps,
        "noack": noack,
        "fail": fail,
        "rssi": None,
    }
    if rssi is not None:
        block["rssi"] = {"n": rssi[0], "last": round(rssi[1]), "min": round(rssi[1]) - 5, "mean": rssi[1]}
    return block


def topo_block(*, hops: int | None = 2, kind: int | None = 0, last_hop: str | None = RELAY, rssi: int = -70, at: int = NOON * 1000) -> dict:
    return {"last_hop": last_hop, "rssi": rssi, "lqi": 120, "hops": hops, "hops_kind": kind, "age_s": 12, "at": at}


@pytest.mark.parametrize(
    ("label", "entry", "notes"),
    [
        ("three in ten needed a retry", {"zs": zs_block(10, 3)}, ["link_retries"]),
        ("two in ten is not enough", {"zs": zs_block(10, 2)}, []),
        ("nine commands are too few to say", {"zs": zs_block(9, 9)}, []),
        ("weak acknowledgements", {"zs": zs_block(10, 0, rssi=(5, -85.0))}, ["weak_signal"]),
        ("a little stronger is fine", {"zs": zs_block(10, 0, rssi=(5, -84.9))}, []),
        ("four readings are too few", {"zs": zs_block(10, 0, rssi=(4, -95.0))}, []),
        ("thirty rejected repeats", {"dup": {"aps": 20, "nwk": 10}}, ["dup_repeats"]),
        ("twenty-nine are fine", {"dup": {"aps": 20, "nwk": 9}}, []),
        ("two at once, in the listed order", {"zs": zs_block(10, 4, rssi=(5, -90.0))}, ["link_retries", "weak_signal"]),
    ],
)
def test_coordinator_telemetry_only_ever_adds_worth_a_look_notes(
    engine: Z2MLatency, clock: Clock, label: str, entry: dict, notes: list[str]
) -> None:
    view = plug_view(engine, clock, entry)
    assert view["notes"] == notes, label
    assert view["flags"] == [], "telemetry alone never makes a device need attention"


def test_command_delivery_is_summarised_and_adds_up_across_windows(engine: Z2MLatency, clock: Clock) -> None:
    deliver(engine, clock, window(NOON, {PLUG: {"zs": zs_block(10, 3, noack=1, aps=2, rssi=(10, -60.0))}}))
    deliver(engine, clock, window(NOON + 60, {PLUG: {"zs": zs_block(10, 1, fail=2, aps=1, rssi=(10, -80.0))}}))
    view = engine.report("24h", now=clock.now)["devices"][PLUG]["zs"]
    assert view == {
        "n": 22,
        "sent": 20,
        "fail": 2,
        "noack": 1,
        "aps": 3,
        "mac": {"0": 16, "1": 4},
        "retried": 4,
        "retried_pct": 20.0,
        "rssi": {"n": 20, "last": -80, "min": -85, "mean": -70.0},
    }


def test_the_coordinators_topology_snapshot_is_replaced_never_summed(engine: Z2MLatency, clock: Clock) -> None:
    deliver(engine, clock, window(NOON, {PLUG: {"topo": topo_block(hops=3, rssi=-70, at=NOON * 1000)}}))
    deliver(engine, clock, window(NOON + 60, {PLUG: {"topo": topo_block(hops=2, rssi=-60, at=(NOON + 60) * 1000)}}))
    topo = engine.report("24h", now=clock.now)["devices"][PLUG]["topo"]
    assert topo == {"last_hop": RELAY, "rssi": -60, "lqi": 120, "hops": 2, "hops_kind": 0, "age_s": 12, "at": NOON + 60}
    # an older snapshot arriving later does not win
    old = window(NOON + 120, {PLUG: {"topo": topo_block(hops=5, rssi=-90, at=(NOON - 600) * 1000)}})
    deliver(engine, clock, old)
    assert engine.report("24h", now=clock.now)["devices"][PLUG]["topo"]["hops"] == 2


def test_repeats_the_coordinator_rejected_add_up(engine: Z2MLatency, clock: Clock) -> None:
    deliver(engine, clock, window(NOON, {PLUG: {"dup": {"aps": 3, "nwk": 1}}}))
    deliver(engine, clock, window(NOON + 60, {PLUG: {"dup": {"aps": 2, "nwk": 0}}}))
    assert engine.report("24h", now=clock.now)["devices"][PLUG]["dup"] == {"aps": 5, "nwk": 1}


@pytest.mark.parametrize(("kind", "hops"), [(0, 4), (1, 1), (2, 4), (None, None)])
def test_the_coordinators_hop_count_never_replaces_the_hops_counted_on_the_messages(
    engine: Z2MLatency, clock: Clock, kind: int | None, hops: int | None
) -> None:
    """Its table holds the route it sends by, read every few minutes: another fact, shown as that."""
    counted = rx_hops({2: 11, 3: 1}, {RELAY: 12}, assumed=True)
    view = plug_view(engine, clock, {"rx": counted, "topo": topo_block(hops=hops, kind=kind)})
    assert view["rx"]["hops"] == {"typical": 2, "min": 2, "max": 3, "dist": {"2": 11, "3": 1}, "assumed": True}
    assert view["notes"] == [], "a longer route for sending does not make its messages far"
    assert view["topo"]["hops"] == hops


def test_a_far_device_that_sent_nothing_is_still_far_by_the_coordinators_table(
    engine: Z2MLatency, clock: Clock
) -> None:
    view = plug_view(engine, clock, {"topo": topo_block(hops=4, kind=1)})
    assert view["rx"] is None
    assert view["notes"] == ["far"]


def test_garbage_in_the_telemetry_fields_is_dropped_and_the_rest_of_the_window_is_kept(
    engine: Z2MLatency, clock: Clock
) -> None:
    entry = {
        "rt": rt({2: 3}, 15.0),
        "zs": {"n": "many", "sent": -4, "mac": {"9": 5, "x": "y"}, "rssi": {"n": 3, "mean": "loud"}},
        "topo": {"last_hop": 7, "hops": "two", "at": "later"},
        "dup": {"aps": "lots", "nwk": float("nan")},
    }
    view = plug_view(engine, clock, entry)
    assert view["rt"]["n"] == 3
    assert view["zs"] is None and view["topo"] is None and view["dup"] is None


def test_history_saved_before_coordinator_telemetry_still_merges_with_new_data(
    engine: Z2MLatency, clock: Clock
) -> None:
    deliver(engine, clock, window(NOON, {PLUG: {"rt": rt({2: 3}, 15.0)}}))
    for tier in (engine.hourly, engine.daily):
        for bucket in tier.values():
            for key in ("zs", "topo", "dup"):
                del bucket["dev"][PLUG][key]
    deliver(engine, clock, window(NOON + 60, {PLUG: {"zs": zs_block(10, 0), "dup": {"aps": 1, "nwk": 1}}}))
    view = engine.report("24h", now=clock.now)["devices"][PLUG]
    assert view["rt"]["n"] == 3
    assert view["zs"]["sent"] == 10
    assert view["dup"] == {"aps": 1, "nwk": 1}


async def test_the_telemetry_choice_defaults_to_off_and_is_remembered(
    hass: HomeAssistant, hass_storage: dict, engine: Z2MLatency, clock: Clock
) -> None:
    assert engine.config["zs_telemetry"] is False
    engine.set_installed(False, "bridge unreachable")
    result = await engine.async_set_config(zs_telemetry=True, topo_interval=120)
    assert result == {"config": {"background": True, "interval": 300, "zs_telemetry": True, "topo_interval": 120}}
    await engine.async_flush()
    saved = hass_storage["z2m.latency"]["data"]["config"]
    assert saved["zs_telemetry"] is True and saved["topo_interval"] == 120

    reloaded = Z2MLatency(hass, BASE, lambda: DEVICES)
    await reloaded.async_load()
    assert reloaded.config["zs_telemetry"] is True
    assert reloaded.config["topo_interval"] == 120
    assert reloaded.config["background"] is True, "setting one thing leaves the others alone"

    hass_storage["z2m.latency"]["data"]["config"] = {"zs_telemetry": "yes", "topo_interval": "soon"}
    broken = Z2MLatency(hass, BASE, lambda: DEVICES)
    await broken.async_load()
    assert broken.config["zs_telemetry"] is False
    assert broken.config["topo_interval"] == 300


async def test_an_extension_without_telemetry_is_not_asked_again_and_again(
    hass: HomeAssistant, engine: Z2MLatency, clock: Clock, monkeypatch: pytest.MonkeyPatch
) -> None:
    pushes: list[int] = []

    async def push() -> None:
        pushes.append(1)

    monkeypatch.setattr(engine, "_async_push_config", push)
    old = {"background": True, "interval": 300}  # what an extension from before ZeroStack echoes
    engine._sync_config(old, 1000.0)
    await hass.async_block_till_done()
    assert pushes == []

    await engine.async_set_config(zs_telemetry=True)
    engine._sync_config(old, 2000.0)  # it never echoes the new keys, so it is believed
    await hass.async_block_till_done()
    assert pushes == []
    engine._sync_config({**old, "zs_telemetry": False, "topo_interval": 300}, 3000.0)  # a new one that disagrees
    await hass.async_block_till_done()
    assert pushes == [1]


async def test_the_telemetry_setting_is_sent_to_the_extension_and_validated(
    hass: HomeAssistant, loaded: MockConfigEntry, mqtt, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    engine = latency_of(hass, loaded)
    engine.set_installed(True)

    await client.send_json({"id": 1, "type": "z2m/latency/config", "zs_telemetry": True})
    request = await published(mqtt, "bridge/request/z2m_timing")
    assert request["action"] == "config"
    assert request["zs_telemetry"] is True
    assert request["background"] is True
    reply(hass, request["transaction"], config={"background": True, "interval": 300, "zs_telemetry": True, "topo_interval": 300})
    answer = await client.receive_json()
    assert answer["success"], answer
    assert answer["result"]["config"]["zs_telemetry"] is True
    assert engine.config["zs_telemetry"] is True

    bads = ({}, {"zs_telemetry": "on"}, {"topo_interval": 10}, {"topo_interval": 99999}, {"topo_interval": "soon"})
    for number, bad in enumerate(bads, start=5):
        refused = await ask(client, number, {"type": "z2m/latency/config", **bad})
        assert refused["error"]["code"] == "invalid_format", bad
    assert engine.config["zs_telemetry"] is True
    assert engine.config["topo_interval"] == 300


# ------------------------------------------------ timeline, comparison and own link


def feed(engine: Z2MLatency, clock: Clock, windows: list[tuple[float, dict]], now: float | None = None) -> None:
    """Deliver windows oldest first, then put the clock at `now` (default: just after the last)."""
    for t1, devices in sorted(windows, key=lambda item: item[0]):
        assert deliver(engine, clock, window(t1, devices))
    if now is not None:
        clock.now = now


def direct(rssi: int | None = -60, lqi: int | None = 120, **kwargs) -> dict:
    """A device heard directly, with the coordinator's own record of it."""
    topo = topo_block(hops=1, kind=1, last_hop=None, **kwargs) | {"lqi": lqi}
    if rssi is None:
        del topo["rssi"]
    else:
        topo["rssi"] = rssi
    return {"rx": rx_hops({1: 20}), "topo": topo}


def behind(relay: str, **kwargs) -> dict:
    """A device whose frames all come through `relay`."""
    return {"rx": rx_hops({2: 20}, {relay: 20}), **kwargs}


@pytest.mark.parametrize(
    ("label", "entry", "char"),
    [
        ("nothing in it", {"topo": topo_block()}, "."),
        ("answers, nothing wrong", {"rt": rt({1: 4}, 10.0)}, "o"),
        ("only heard", {"rx": rx_hops({1: 2})}, "o"),
        ("only a probe", {"rt": rt({}, 0.0, probes=1)}, "o"),
        ("one in three failed", {"rt": rt({1: 2}, 10.0, fail=1)}, "x"),
        ("two tries are too few", {"rt": rt({}, 0.0, fail=2)}, "o"),
        ("one in thirty-one failed", {"rt": rt({1: 30}, 10.0, fail=1)}, "o"),
        ("one in ten failed", {"rt": rt({1: 9}, 10.0, fail=1)}, "x"),
        ("slow at the line over three answers", {"rt": rt({10: 3}, 500.0)}, "x"),
        ("a millisecond under", {"rt": rt({10: 3}, 498.0)}, "o"),
        ("slow but only two answers", {"rt": rt({10: 2}, 500.0)}, "o"),
        ("tail over a second", {"rt": rt({2: 2, 14: 1}, 2000.0)}, "x"),
        ("three reports lost in a hundred", {"rx": rx_seq(ok=97, gap=3, missed=3)}, "x"),
        ("two lost is under the line", {"rx": rx_seq(ok=98, gap=2, missed=2)}, "o"),
        ("lost but too few frames to believe", {"rx": rx_seq(ok=40, gap=3, missed=3)}, "o"),
    ],
)
def test_a_timeline_cell_uses_the_flags_own_rules_on_that_cell_alone(
    engine: Z2MLatency, clock: Clock, label: str, entry: dict, char: str
) -> None:
    feed(engine, clock, [(NOON + 600, {PLUG: entry})])
    timeline = engine.report("24h", now=clock.now)["timeline"]
    assert timeline["dev"][PLUG] == "." * 23 + char, label


def test_the_24h_timeline_has_a_cell_per_hour_and_counts_devices_in_trouble(
    engine: Z2MLatency, clock: Clock
) -> None:
    ok, bad = {"rt": rt({1: 4}, 10.0)}, {"rt": rt({1: 2}, 10.0, fail=2)}
    feed(
        engine,
        clock,
        [
            (NOON - 2 * 3600 + 600, {PLUG: ok, RELAY: ok}),
            (NOON - 3600 + 600, {PLUG: bad, RELAY: bad, LEAF: ok}),
            (NOON + 600, {PLUG: ok}),
        ],
        now=NOON + 1200,
    )
    timeline = engine.report("24h", now=clock.now)["timeline"]

    assert timeline["step"] == 3600
    assert timeline["t"][0] == NOON - 23 * 3600 and timeline["t"][-1] == NOON
    assert timeline["dev"][PLUG] == "." * 21 + "oxo"
    assert timeline["dev"][RELAY] == "." * 21 + "ox."
    assert timeline["dev"][LEAF] == "." * 22 + "o."
    assert timeline["trouble"] == [0] * 22 + [2, 0]
    assert {len(s) for s in timeline["dev"].values()} == {len(timeline["t"]), len(timeline["trouble"])}


def test_the_1h_timeline_merges_the_minute_windows_in_fives(engine: Z2MLatency, clock: Clock) -> None:
    # Each minute alone is fine (two tries); the five together are half failed.
    one = {"rt": rt({1: 1}, 10.0, fail=1)}
    feed(
        engine,
        clock,
        [(NOON + 60 * k, {PLUG: one}) for k in range(5)] + [(NOON + 600, {PLUG: {"rt": rt({1: 4}, 10.0)}})],
        now=NOON + 660,
    )
    timeline = engine.report("1h", now=clock.now)["timeline"]

    assert timeline["step"] == 300
    assert timeline["t"][-1] == NOON + 600 and len(timeline["t"]) == 12
    assert timeline["dev"][PLUG] == "." * 9 + "x.o"
    assert timeline["trouble"][9:] == [1, 0, 0]


@pytest.mark.parametrize(("window", "cells", "step"), [("1h", 12, 300), ("24h", 24, 3600), ("7d", 7, 86400), ("14d", 14, 86400)])
def test_every_timeline_string_is_as_long_as_its_axis_even_with_no_data(
    engine: Z2MLatency, clock: Clock, window: str, cells: int, step: int
) -> None:
    feed(engine, clock, [(NOON - 86400 + 600, {PLUG: {"rt": rt({1: 4}, 10.0)}}), (NOON + 600, {RELAY: {"rt": rt({1: 4}, 10.0)}})])
    timeline = engine.report(window, now=clock.now)["timeline"]

    assert timeline["step"] == step
    assert len(timeline["t"]) == len(timeline["trouble"]) == cells
    assert all(b - a == step for a, b in zip(timeline["t"], timeline["t"][1:]))
    assert timeline["dev"] and all(len(s) == cells for s in timeline["dev"].values())
    assert set("".join(timeline["dev"].values())) <= set("o.x")


def test_the_daily_timelines_have_a_cell_per_day(engine: Z2MLatency, clock: Clock) -> None:
    bad = {"rt": rt({1: 2}, 10.0, fail=2)}
    feed(engine, clock, [(NOON - 6 * 86400, {PLUG: bad}), (NOON - 3 * 86400, {PLUG: {"rt": rt({1: 4}, 10.0)}})], now=NOON + 600)
    seven = engine.report("7d", now=clock.now)["timeline"]
    fourteen = engine.report("14d", now=clock.now)["timeline"]

    assert seven["dev"][PLUG] == "x..o..."
    assert fourteen["dev"][PLUG] == "." * 7 + "x..o..."
    assert seven["trouble"] == [1, 0, 0, 0, 0, 0, 0]


def test_an_unsupported_report_has_no_timeline(engine: Z2MLatency, clock: Clock) -> None:
    engine.set_installed(False, "not installed")
    report = engine.report("24h", now=clock.now)
    assert report["supported"] is False and report["timeline"] is None
    assert engine.device_report(PLUG, "24h", now=clock.now)["timeline"] is None


def test_the_device_report_carries_its_own_timeline_cells(engine: Z2MLatency, clock: Clock) -> None:
    feed(engine, clock, [(NOON - 3600 + 600, {PLUG: {"rt": rt({1: 2}, 10.0, fail=2)}}), (NOON + 600, {PLUG: {"rt": rt({1: 4}, 10.0)}})])
    view = engine.device_report(PLUG, "24h", now=clock.now)
    fleet = engine.report("24h", now=clock.now)["timeline"]

    assert view["timeline"]["cells"] == fleet["dev"][PLUG] == "." * 22 + "xo"
    assert view["timeline"]["step"] == 3600 and view["timeline"]["t"] == fleet["t"]


def test_each_device_is_compared_with_the_next_longer_window(engine: Z2MLatency, clock: Clock) -> None:
    long_ago = {"rt": rt({2: 10}, 15.0), "rx": rx_seq(ok=100)}
    now = {"rt": rt({2: 5}, 15.0, fail=5), "rx": rx_seq(ok=95, gap=5, missed=5)}
    feed(engine, clock, [(NOON - 5 * 86400, {PLUG: long_ago}), (NOON + 600, {PLUG: now})])
    for window_, base_window in (("1h", "24h"), ("24h", "7d"), ("7d", "14d")):
        view = engine.report(window_, now=clock.now)["devices"][PLUG]
        assert view["base"]["window"] == base_window
    assert engine.report("14d", now=clock.now)["devices"][PLUG]["base"] is None

    # The week holds both: 15 of 20 answered, a median of 12.5 ms, 5 of 205 reports lost.
    assert engine.report("24h", now=clock.now)["devices"][PLUG]["base"] == {
        "window": "7d", "lost_pct": 2.4, "p50": 12.5, "ok_pct": 75.0,
    }
    # An hour is compared with the day, which has only the new window.
    assert engine.report("1h", now=clock.now)["devices"][PLUG]["base"] == {
        "window": "24h", "lost_pct": 4.8, "p50": 12.5, "ok_pct": 50.0,
    }
    assert engine.device_report(PLUG, "24h", now=clock.now)["base"]["window"] == "7d"


def test_a_device_with_nothing_in_the_longer_window_has_no_base(engine: Z2MLatency, clock: Clock) -> None:
    feed(engine, clock, [(NOON + 600, {PLUG: {"topo": topo_block()}, RELAY: {"rt": rt({1: 4}, 10.0)}})])
    devices = engine.report("1h", now=clock.now)["devices"]
    assert devices[PLUG]["base"] is None
    assert devices[RELAY]["base"] == {"window": "24h", "lost_pct": None, "p50": 7.5, "ok_pct": 100.0}


@pytest.mark.parametrize(
    ("rssi", "lqi", "bars", "weak"),
    [
        (-66, 120, 4, False),
        (-67, 120, 3, False),
        (-74, 120, 3, False),
        (-75, 120, 2, False),
        (-84, 120, 2, False),
        (-85, 120, 1, True),
        (None, 130, 4, False),
        (None, 129, 3, False),
        (None, 100, 3, False),
        (None, 99, 2, False),
        (None, 60, 2, False),
        (None, 59, 1, False),
        (None, 55, 1, False),
        (None, 54, 1, True),
    ],
)
def test_a_direct_device_has_bars_and_a_weak_line_from_the_coordinators_reading(
    engine: Z2MLatency, clock: Clock, rssi: int | None, lqi: int, bars: int, weak: bool
) -> None:
    view = plug_view(engine, clock, direct(rssi, lqi))
    assert view["link"] == {
        "to": "coordinator", "rssi": rssi, "lqi": lqi, "bars": bars, "weak": weak, "retried_pct": None,
        "source": "coordinator",
    }
    assert ("weak_signal" in view["notes"]) is weak
    assert view["behind"] is None


def test_retries_make_a_direct_link_weak_and_acknowledgements_stand_in_for_a_missing_table(
    engine: Z2MLatency, clock: Clock
) -> None:
    view = plug_view(engine, clock, {"rx": rx_hops({1: 20}), "zs": zs_block(10, 3, rssi=(5, -70.0))})
    assert view["link"] == {
        "to": "coordinator", "rssi": -70.0, "lqi": None, "bars": 3, "weak": True, "retried_pct": 30.0,
        "source": "coordinator",
    }
    assert view["notes"] == ["link_retries"]


def test_a_device_with_no_reading_at_all_has_a_link_without_numbers_or_none(
    engine: Z2MLatency, clock: Clock
) -> None:
    feed(engine, clock, [(NOON, {PLUG: {"rx": rx_hops({1: 5})}, RELAY: {"rt": rt({1: 4}, 10.0)}})])
    devices = engine.report("24h", now=clock.now)["devices"]
    assert devices[PLUG]["link"] == {
        "to": "coordinator", "rssi": None, "lqi": None, "bars": None, "weak": False, "retried_pct": None,
        "source": None,
    }
    assert devices[RELAY]["link"] is None


def link_to(relay: str, lqi: int | None = None, bars: int | None = None, weak: bool = False) -> dict:
    return {
        "to": relay, "rssi": None, "lqi": lqi, "bars": bars, "weak": weak, "retried_pct": None,
        "source": None if lqi is None else "scan",
    }


def test_behind_a_weak_relay_a_device_is_not_called_weak_itself(engine: Z2MLatency, clock: Clock) -> None:
    # The coordinator's readings for PLUG and LEAF are about their last relay's link.
    noisy = {"zs": zs_block(10, 4, rssi=(5, -92.0)), "topo": topo_block(rssi=-92, last_hop=RELAY) | {"lqi": 30}}
    feed(
        engine,
        clock,
        [(NOON, {RELAY: direct(-90, 40), PLUG: behind(RELAY, **noisy), LEAF: behind(RELAY, **noisy), SENSOR: {"rx": rx_hops({2: 20}, {FAR: 20})}, FAR: direct(-60, 120)})],
    )
    devices = engine.report("24h", now=clock.now)["devices"]

    for ieee in (PLUG, LEAF):
        assert devices[ieee]["notes"] == ["behind_weak_relay"], "no weak_signal or link_retries of its own"
        assert devices[ieee]["behind"] == RELAY
        assert devices[ieee]["link"] == link_to(RELAY)
    assert devices[RELAY]["link"]["weak"] is True and devices[RELAY]["notes"] == ["weak_signal"]
    assert devices[RELAY]["uses"] == 2 and devices[RELAY]["behind"] is None
    # Behind a healthy relay: nothing to say.
    assert devices[SENSOR]["notes"] == [] and devices[SENSOR]["behind"] is None
    assert devices[FAR]["uses"] == 1


def test_a_device_behind_a_relay_reads_its_own_link_from_the_cached_map(engine: Z2MLatency, clock: Clock) -> None:
    feed(engine, clock, [(NOON, {RELAY: direct(-90, 40), PLUG: behind(RELAY), LEAF: behind(RELAY), SENSOR: behind(RELAY)})])
    topology = {
        "links": [
            {"source": PLUG, "target": RELAY, "lqi": 40, "relationship": 1},  # the relay's table lists PLUG
            {"source": RELAY, "target": LEAF, "lqi": 140, "relationship": 0},  # LEAF's table lists the relay
            {"source": SENSOR, "target": RELAY, "lqi": None, "relationship": 1},  # never rated
            {"source": PLUG, "target": FAR, "lqi": 250, "relationship": 3},  # someone else's neighbour
        ]
    }
    devices = engine.report("24h", now=clock.now, topology=topology)["devices"]

    assert devices[PLUG]["link"] == link_to(RELAY, 40, 1, True)
    assert devices[PLUG]["behind"] == RELAY and "behind_weak_relay" in devices[PLUG]["notes"]
    assert devices[LEAF]["link"] == link_to(RELAY, 140, 4)
    assert devices[SENSOR]["link"] == link_to(RELAY)
    assert engine.device_report(PLUG, "24h", now=clock.now, topology=topology)["link"] == link_to(RELAY, 40, 1, True)

    for missing in (None, {"coordinator": None, "nodes": [], "links": []}):
        again = engine.report("24h", now=clock.now, topology=missing)["devices"]
        assert again[PLUG]["link"] == link_to(RELAY), "no cached map or no row: unknown, not zero"
        assert again[PLUG]["behind"] == RELAY, "the relay's own link still says the relay is weak"


def test_a_device_without_a_main_relay_has_no_link_and_a_relay_needs_half_the_frames(
    engine: Z2MLatency, clock: Clock
) -> None:
    split = {"rx": rx_hops({2: 20}, {RELAY: 9, FAR: 11})}
    edge = {"rx": rx_hops({2: 20}, {RELAY: 10, FAR: 10})}
    vague = {"rx": rx_hops({2: 20}, {RELAY: 8, FAR: 7, PLUG: 5})}
    feed(engine, clock, [(NOON, {RELAY: direct(-90, 40), FAR: direct(-90, 40), PLUG: split, LEAF: edge, SENSOR: vague})])
    devices = engine.report("24h", now=clock.now)["devices"]

    assert devices[PLUG]["link"]["to"] == FAR and devices[PLUG]["behind"] == FAR
    assert devices[LEAF]["link"]["to"] == RELAY, "half of the frames is a main relay; a tie goes to the lower address"
    assert devices[SENSOR]["link"] is None and devices[SENSOR]["behind"] is None, "no relay carries half"
    # 9 of 20 is not enough for PLUG to use RELAY; LEAF hands half of its frames to each.
    assert devices[RELAY]["uses"] == 1
    assert devices[FAR]["uses"] == 2
    assert devices[PLUG]["uses"] == 0


async def test_the_cached_map_reaches_the_report_but_asking_never_scans(
    hass: HomeAssistant, loaded: MockConfigEntry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    coordinator = hass.data[DOMAIN][loaded.entry_id]
    now = latency_of(hass, loaded)._time()
    fire_window(hass, window(now - 5, {RELAY: direct(-90, 40), PLUG: behind(RELAY)}))
    await settle()

    before = (await ask(client, 1, {"type": "z2m/latency", "window": "1h"}))["result"]
    assert before["devices"][PLUG]["link"] == link_to(RELAY)
    assert coordinator.map is None and coordinator.map_scanning is False

    coordinator.map = {"coordinator": COORD, "nodes": [], "links": [{"source": PLUG, "target": RELAY, "lqi": 100}]}
    after = (await ask(client, 2, {"type": "z2m/latency", "window": "1h"}))["result"]
    one = (await ask(client, 3, {"type": "z2m/latency/device", "device": PLUG, "window": "1h"}))["result"]

    assert after["devices"][PLUG]["link"] == link_to(RELAY, 100, 3)
    assert one["link"] == after["devices"][PLUG]["link"]
    assert len(one["timeline"]["cells"]) == 12 and len(after["timeline"]["t"]) == 12
    assert coordinator.map_scanning is False


async def test_history_saved_before_these_fields_loads_and_reports_them_empty(
    hass: HomeAssistant, hass_storage: dict, engine: Z2MLatency, clock: Clock
) -> None:
    feed(engine, clock, [(NOON, {PLUG: {"rt": rt({2: 3}, 15.0), "rx": rx_hops({1: 10})}})])
    await engine.async_flush()
    saved = hass_storage["z2m.latency"]["data"]
    for tier in ("hourly", "daily"):
        for bucket in saved[tier].values():
            for key in ("wake", "zs", "topo", "dup"):
                del bucket["dev"][PLUG][key]
            for key in ("hops", "via", "seq", "assumed"):
                bucket["dev"][PLUG]["rx"].pop(key, None)
    old = Z2MLatency(hass, BASE, lambda: DEVICES)
    old._time = clock
    await old.async_load()
    old.set_installed(True)

    report = old.report("24h", now=clock.now)
    view = report["devices"][PLUG]
    assert report["timeline"]["dev"][PLUG] == "." * 23 + "o"
    assert view["link"] is None and view["behind"] is None and view["uses"] == 0
    assert view["base"] == {"window": "7d", "lost_pct": None, "p50": 12.5, "ok_pct": 100.0}
    assert old.device_report(PLUG, "7d", now=clock.now)["timeline"]["cells"] == "." * 6 + "o"
