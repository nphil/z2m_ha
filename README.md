# Zigbee for Home Assistant (Zigbee2MQTT)

Gives Zigbee2MQTT the same kind of first-class surface in Home Assistant that
**Z-Wave JS** and **ZHA** have: an entry under *Settings → Devices & Services* whose
**Configure** button opens a dashboard for managing the network — without leaving Home
Assistant for Zigbee2MQTT's own web UI.

There is deliberately **no sidebar item**. Z-Wave JS does not add one either; a hub
integration belongs behind its entry, not in the navigation. The panel is wired with
`config_panel_domain`, which is the frontend's own mechanism for this — it resolves the
Configure link by matching `config_panel_domain` against the integration domain.

Zigbee2MQTT already exposes every device as MQTT entities. What it does not give you
is a *Home Assistant–native place to manage the network*: rename a device, change its
per-device settings, reconfigure it, re-interview it, check firmware, remove it, or
open the network for pairing. That is what this integration adds.

## Status

Working and in daily use against Zigbee2MQTT **2.13** with 45 devices. Written to be
tweaked — see [Design notes](#design-notes) before changing things.

## Requirements

| Needs | Why |
| --- | --- |
| Home Assistant **2026.10** or newer | `config_panel_domain` panel registration, and the device-registry calls that Home Assistant 2027 keeps |
| Zigbee2MQTT **2.x** | The `bridge/request/*` API shape this targets |
| The **MQTT** integration configured | This integration speaks MQTT through it |

No Python dependencies, no build step, no bundled frontend framework.

## Install

**HACS** → three-dot menu → *Custom repositories* → add this repo as category
**Integration** → install → restart Home Assistant.

**Manually**: copy `custom_components/z2m` into your `<config>/custom_components/`
and restart.

Then *Settings → Devices & Services → Add integration → **Zigbee***. The only
question is the MQTT base topic, which must match `mqtt.base_topic` in your
Zigbee2MQTT `configuration.yaml` (default `zigbee2mqtt`).

To open it afterwards: *Settings → Devices & Services → **Zigbee** → Configure*. It is
not in the sidebar by design, and the panel URL is `/z2m` if you want to bookmark or
iframe it.

## What you get

**Dashboard** — bridge state, device count, offline count, Zigbee2MQTT version, and a
banner when Zigbee2MQTT is holding a pending restart.

**Devices** — searchable list of every device with vendor, model, availability and a
battery marker.

**Device page** — identity (IEEE, network address, firmware build, whether
Zigbee2MQTT has a converter for it), rename, and a **settings form generated from
Zigbee2MQTT's own per-device `options` schema**. Nothing is hard-coded per model: if
Zigbee2MQTT reports a numeric/binary/enum/text option for a device, it renders with
that device's own label, description and bounds.

**Maintenance** — reconfigure, re-interview, check for firmware update, and remove
(with an explicit force path, which is honest about needing a factory reset before the
device can join anywhere again).

**Network** — coordinator type and firmware, channel, PAN ID, extended PAN ID, log
level. The network key is deliberately never shown.

**Diagnostics** — one screen that answers *is everything fine, which device
misbehaves and why, where are the weak spots, did it get worse*. A headline says how
many devices need attention; under it three stops, **Devices**, **Relays** and
**Coordinator to Home Assistant**, are the navigation (`/z2m/diagnostics`,
`/z2m/diagnostics/relays`, `/z2m/diagnostics/system`). Details are under *Response
times* below.

**Map** — a force-directed view of the mesh. Opening it draws **every device at
once**, from the retained device list, and then fills in the links device by device
as each router answers, rather than showing a wait message and a blank canvas. Drag
any device to pull the layout around; double-click to pin it (pinned positions
persist). Links are coloured by LQI, and neighbours that are not parent or child are
drawn faint, so the solid lines are the ones that describe actual tree structure.

Select a device and the map traces **its path to the coordinator**, dimming
everything else. The label on that path is deliberate:

- *Parent chain* — every hop came from a reported parent/child relationship. For an
  end device this is how its traffic really leaves, because end devices talk only to
  their parent.
- *Strongest known path* — the tree was incomplete, so this is inferred from link
  quality. Routers pick routes dynamically, so live traffic may differ. The map says
  so rather than implying certainty it does not have.

A scan walks the coordinator's and every router's neighbour table — 15 of the 45
devices on the network it was built against; end devices hold no neighbour table and
reach the map through their parent's. Requests are paced (at most two outstanding, at
least a second apart) because what hurts a mesh is a burst, not a request. The result
is **cached** (10 minutes by default) and opening the map reads that cache: visiting
the page does not re-probe the mesh. A scan runs when there is nothing cached yet —
the first open after a restart — or when you ask for one. What changed is that the
first scan is no longer a button and a waiting message: it starts by itself and you
watch it happen.

Streaming it needs a per-device neighbour-table query, which Zigbee2MQTT's
first-party endpoint does not offer — that one walks every router inside a single
request and answers once, at the end. So the integration installs an extension
(`z2m_ha_lqi.js`, ~180 lines, in this repository; a second one, `z2m_ha_timing.js`, is described under *Response times* below) into Zigbee2MQTT **once, on setup,
and leaves it installed**. That is the opposite of what the integration this replaces
did: it saved its extension when the panel opened and removed it when the panel
closed, so every visit re-walked every router. Persisting one file is what removes
that.

Installing needs `advanced.enable_external_js`. With it off, nothing is installed —
the integration logs that once and the map uses Zigbee2MQTT's own scan instead: the
fleet is still drawn immediately, and the links arrive in one batch at the end rather
than device by device.

**Diagnostics on the map** — weak links, devices that failed to answer the scan,
links whose two directions disagree by 40 LQI or more, and **choke points**: routers
whose loss would strand other devices, with a count of how many. That last one is the
question worth asking of a mesh — a weak link with a spare route beside it is not a
problem, and a strong link that everything depends on is.

**Measured paths on the map** — the map also draws what the devices' own messages
show. For a device whose messages take two hops, a solid line runs from it to the
relay that handed them over last, its width following the share of messages that took
that way (a second way with at least 20 % is a thinner line). For three or more hops
only the last relay is known, so that line is drawn lighter and labelled *arrives
through*. These measured paths replace the dotted inferred line and override the
parent an older scan reported. Devices that need attention or are worth a look carry a
mark, a link is coloured by its live reading when there is one (the scan's otherwise),
and a relay is drawn larger the more devices it carries. The device card shows signal
bars, *Answers in* and a lost-reports bar (full at 10 %, the same scale as
Diagnostics), and its *Open in Diagnostics* button opens that device there. Weak links use
the theme's error colour. On a phone the legend is behind a *Key* button. Before any
scan exists the map is drawn from the device list and the measured paths, so it is
useful at once; the scan then adds the neighbour links.

**Map as a dashboard card** — the same element is registered as a Lovelace card, so
it can go on any dashboard. It appears in the card picker as *Zigbee map*, or by YAML:

```yaml
type: custom:z2m-map-card
height: 420        # optional, pixels
diagnostics: true  # optional
title: Zigbee mesh # optional
```

No resource registration is needed — the integration serves the file and registers it
with the frontend itself. The card reads the cached scan and will never trigger one.

## Response times

Zigbee2MQTT does not record how long devices take to answer, so the integration
installs a second extension, `z2m_ha_timing.js`, beside the map one — also **once, on
setup, left installed**. It watches the traffic Zigbee2MQTT already sends and
receives and publishes one summary a minute to `<base_topic>/bridge/z2m_timing`
(not retained). The integration keeps those summaries (one-minute resolution for the
last hour, hourly for 24 hours, daily for 14 days; the hourly and daily history and
each device's last route are saved and survive a restart, the one-hour view starts
empty) and turns them into percentiles and plain-language flags. It needs
`advanced.enable_external_js`, like the map. Without it, nothing is installed:
`z2m/latency` answers `supported: false` with the reason (a probe fails with the same
reason), instead of showing stale or empty numbers as if they were real.

**Where it shows.** *Diagnostics* opens on a headline that reflects all three stops
below: *N devices need attention*; or, when only the system has a problem, that problem in
words (*MQTT is disconnected*, *2 routers missing from the coordinator*, ...); or
*Nothing needs attention* when something is only worth a look; and *Everything is fine*
only when every stop is fine. The counts of the rest sit under it. The
period (1 h, 24 h, 7 d, 14 d), *Test now* (checks every mains-powered device one at a
time) and the settings cog sit beside it. Under the headline are three stops that
are also the navigation, each with a glyph (tick, *worth a look*, *needs attention*)
and a line saying why. A stop that cannot be measured yet shows a dash and *Not
measured yet*, never a tick:

- **Devices** — a table with one row per device that needs attention or is worth a look,
  worst first. *Needs attention* means a real problem: a flag, or one of Zigbee2MQTT's
  own health reasons (left and rejoined, changed address, a silent router). *Worth a
  look* means no fault, but a device whose messages take four or more hops, whose route
  changes very often, or that has a weak link of its own (a device behind a weak relay
  is listed only if it has a problem of its own). Messages arriving by two relays are
  stated as a fact, not a concern. A row says *why* in two or three words (*Not answering*, *Loses
  reports*, *Weak link*, *Behind a weak relay*, *Route keeps changing*, ...; a relay
  others arrive through also shows *N use it*), then one cell per hour (per day on
  7 d and 14 d, per 5 minutes on 1 h): a low bar for an ordinary hour, a tall amber
  bar for trouble, an outlined empty bar for nothing heard. Then *Answers in* (the
  typical time, mains devices only), *Signal* (four bars), and *Lost reports* (a
  small bar and a percentage, with a rising mark when it is worse than over the next
  longer period, or *not counted* when the device's numbering cannot be trusted). A
  strip above the cells shows how many devices were in trouble in each period, and
  the key to the cells (*ordinary hour*, *trouble*, *nothing heard*; *day* or *5 min*
  on the other periods) sits under the column header. *Worth a look* shows four rows,
  then *Show N more*. Healthy devices are not listed: they are folded into one row, *Fine*, with a
  *Find a device* search that searches all devices and unfolds the full list.
- **Relays** — one row per mains device that other devices can arrive through, weak
  links first, then by the number of devices observed through it: its link, the device
  count, *Answers in*. Expand a relay to see those devices, sorted by their share of
  messages through it (largest first, then message count and name). Each name opens
  the device page; *Messages* says how many arrived through this relay out of all the
  device's messages with path data, including direct and unknown paths. Even one frame
  counts, so a device can appear under several relays. This records the **last router
  before the coordinator**, not a fixed parent or every router along a multi-hop path.
  Counts follow the selected period and the live updates; expanded lists stay open.
  The separate diagnostics button opens the relay's own pane. At the top, one sentence
  says whether a single relay handles at least half the messages of more than 60 % of the devices
  (the existing dependency count, separate from the observed device count), that a relay
  has a weak link, or how many relays were observed. Everything uses the existing
  statistics; expanding a list sends no requests or Zigbee traffic. Paths already
  grouped into *unknown* cannot be assigned back to individual relays.
- **Coordinator to Home Assistant** — the delays from end to end (coordinator,
  Zigbee2MQTT and Home Assistant with the typical and worst time between them, the
  bridge's up-time, MQTT state and load, and an alert when something slows every
  device), the coordinator's details and channel energy scan, and the routers missing
  from the coordinator.

Tapping a device opens its **pane** (a side pane, or a pull-up sheet on a phone; Back
closes it). It holds one sentence on the cause in plain words; the **path** its
messages take as a line of stops (device, relays, coordinator) with each link's
strength and a few words between them, a weak link drawn dashed, a link not measured
yet saying so (or, after a map scan, that the scan did not report it), and any second
way of 5 % or more as a quiet line; the relay drawn is the one that hands over most of
its messages, so a device heard directly is drawn straight to the coordinator however
many stray frames came through someone else; the same cells, larger; its lost
reports over the period and over the next longer one, and when it was last heard; the
typical and slowest answer for a mains device; and the buttons *Test this device* (a
mains device) or the wake-up test (a battery device), *Show on map* and *Open
device*. *Test this device* sends three test messages one at a time: each answer fills
its own slot with its time as it arrives, and a line says which message is out (and,
after two seconds, how long it has waited and why). The result is one line, such as
"Answers quickly: typically 56 ms" or how many got no answer, followed by what to do,
built from what the statistics already know: a device that answers quickly but loses
reports is told the losses are messages it sends on its own, with its link (signal,
how many messages had to be sent twice) or the weak relay it goes through, and what to
move or add; a missed answer gets the advice for its failure kind. Time a message spent
waiting for the radio before it was sent (`waited_ms`, from the extension) is shown
apart and never counted as the device's, and so is any time Zigbee2MQTT took to pick up the request (busy, for example just after a restart). While a network map scan runs the button
waits ("Map scan running") and comes back when the scan ends, because a test then
measures the scan rather than the device. The extension keeps its background checks
quiet for 15 s after a person's test, so they never slip in between its messages. A device's own page has a *Responsiveness* section built from that same pane
(without *Open device*), above the trend chart.

The cog opens the settings: the switch for background checks, the opt-in
coordinator telemetry, *Check the coordinator* with *Verify now*, and the text on how
these numbers are measured.

**What is measured**

| | What it is | Depends on |
| --- | --- | --- |
| Round trip, `rt` | A request Zigbee2MQTT sends a device, until the device's reply arrives: queue wait and radio retries included. p50, p95, max; failures by reason (`timeout`, `no_route`, `no_ack`, `expired`, `busy`, `other`); how many needed a retry | Any adapter; retries and queue time only on Z-Stack |
| Radio to Zigbee2MQTT, `rx.radio_to_z2m_ms` | From the coordinator hearing a frame to Zigbee2MQTT receiving it: the serial or network link to the adapter | The coordinator's own clock (Z-Stack); available once the clock has *locked*, about 3 minutes after Zigbee2MQTT starts |
| Zigbee2MQTT hold time, `rx.z2m_proc_ms` | From receiving a device's report to publishing its state: `debounce`, or a busy Zigbee2MQTT | — |
| Zigbee2MQTT to Home Assistant, `bridge.z2m_to_ha_ms` | The MQTT hop, from the time stamp on the summary to its arrival here | Both sharing one wall clock (same machine, or NTP) |
| Event-loop lag, `bridge.loop_lag_ms` | How long Zigbee2MQTT's process is too busy to react | — |
| Route, `route` | The relays the coordinator last saw for the device, how often they changed, how often a route had to be rediscovered | Z-Stack |
| Hops and last relay, `rx.hops`, `rx.last_hop` | How many radio hops each frame took to reach the coordinator, and which router handed it over last (`null` address: heard from the device itself) | Z-Stack firmware that appends the radio details to every message (`caps.hops`); a hop count is exact once a direct frame from the device has shown its starting radius or its own route records have confirmed it, until then it is marked `assumed` |
| Report numbering, `rx.reports` | How many of a device's own messages the coordinator never heard, counted from the sequence number the device puts on every message: the numbers it skipped are the messages lost on the way here. Only shown for a device whose counter is shown to be a plain one (see below) | A Z-Stack firmware whose raw stream the extension can read (`caps.seq`) |
| Cells, `timeline` | One cell per bucket of the period, oldest first: 12 of 5 minutes (1 h), 24 hours, 7 days, 14 days. Each cell is *nothing heard*, *ordinary* or *trouble*, and a count of devices in trouble per cell. A cell is trouble on that bucket alone when it has at least 3 attempts with a tenth or more failing, or at least 3 answers with a median ≥ 400 ms or p95 ≥ 1 s, or a trusted report counter with at least 3 missed and ≥ 2 % | The same measurements as the flags |
| Longer period, `base` | The same device over the next longer period (1 h → 24 h, 24 h → 7 d, 7 d → 14 d; none for 14 d): lost reports, median, answered share. The screen marks lost reports as rising when at least 1.25 times the longer figure and at least a point more | — |
| Own first link, `link` | The device's **own** first link: the other end (`coordinator` or a relay), signal in dBm and LQI, bars (RSSI ≥ −66 four, ≥ −74 three, ≥ −84 two, else one; from LQI ≥ 130, ≥ 100, ≥ 60), `weak` (−85 dBm or lower, LQI under 55, or 30 % of commands retried) and `retried_pct`. For a device the coordinator hears directly it is the coordinator's own reading. For a device behind a relay it comes from the last network-map scan, or is unknown | Directly heard: coordinator telemetry. Behind a relay: a map scan |
| Carries, `uses` | How many devices hand this device at least half of their messages | `rx.last_hop` |
| Behind, `behind` | The relay with a weak link that a device's messages arrive through (`null` otherwise); not the same as `via`, which names a slow relay | `link`, `rx.last_hop` |
| Wake-up test, `wake` | How long a *battery* device takes to answer one question the moment it wakes up and talks. Only when you run the test; kept apart from round trips and never raises a flag | An adapter whose device read the extension can call (`caps.wake`) |

**Whose link it is.** The coordinator's signal and retry readings describe the link
between the coordinator and the **last relay** a message came through, not the far
device. So `weak_signal` and `link_retries` are only raised for a device heard
directly. A device whose messages arrive through a relay with a weak link gets the
note `behind_weak_relay` (and `behind` names the relay) instead, and is listed only if
it has a problem of its own.

**What cannot be measured.** A battery device sleeps and sends when it wants to, so
"event happened → frame on the radio" is invisible, and a sleeping device cannot be
pinged: sensors get `rx` (what we heard) and never a round trip. The round trip starts
when Zigbee2MQTT sends, so Home Assistant's own time before that is not in it.
`rx.n` counts every frame heard from the device, not only state reports.

**Round trips only exist when something is sent, so the extension also probes.** Every
mains-powered router with no successful round trip in the last 5 minutes (real traffic
counts) is pinged once, one device at a time, spaced so the whole fleet is covered once
per interval and never closer than 2 seconds apart; it starts 45 seconds after
Zigbee2MQTT does. Turn it off with `z2m/latency/config` (`background: false`); the
choice is kept by the integration and re-sent if Zigbee2MQTT restarts with a different
one. `z2m/latency/probe` pings one device 1 to 5 times on demand and returns each
result.

**Coordinator telemetry (SMLIGHT ZeroStack, opt-in, off by default).** SMLIGHT's
ZeroStack firmware (SLZB-MRW10 and other CC26x2/CC2674 coordinators) can report what its
radio sees, which no frame Zigbee2MQTT receives carries: the signal each device is heard
at, when and through which relay its newest message came, the route the coordinator
keeps to it, how many MAC retries each command needed and how strongly the first hop
acknowledged it, and how many repeated copies were turned away.
Switch it on in *Diagnostics → settings → Coordinator telemetry (ZeroStack)* or with
`z2m/latency/config` (`zs_telemetry: true`; `topo_interval`, 60–3600 s, default 300, sets
how often the coordinator's device table is read). The setting is kept by the
integration and re-sent if Zigbee2MQTT restarts. With it off the extension sends
nothing new to the coordinator, not even a probe. It only works with Z-Stack over a
network or serial link to a coordinator that answers the ZeroStack capability request;
anything else ends in `caps.zs: "unsupported"`, and nothing is changed.

What it asks for, and what it never does:

- It asks for the features *extended confirm* (`0x02`, the retry and acknowledgement
  figures), *topology* (`0x08`) and *duplicate counters* (`0x20`), and nothing else.
  Every send goes through one function that masks the request to those three bits.
- It **never** asks for COBS-Mux (`0x01`) or incoming extension frames (`0x04`). Both
  change how the coordinator frames every message, so a mistake would cut Zigbee2MQTT
  off from the radio; the data wanted here needs neither.
- If the coordinator reports any feature that was not asked for, it is undone at once
  (an emergency "none" request, COBS-framed first if COBS was switched on, then plain),
  the feature stays off until Zigbee2MQTT restarts, and `caps.zs` becomes `"refused"`.
- The features are switched off again when the setting goes off, when the extension
  stops and when it is retired, and negotiated again after a coordinator reset.
- Every request goes through Zigbee2MQTT's own request queue with a 2-second answer
  limit, so it never interleaves with a command. The hook that reads the answers only
  consumes this feature's own replies and is restored exactly when it is done. Topology
  and duplicate polling switch themselves off after 3 failures in a row; nothing here
  throws into Zigbee2MQTT.

The coordinator's table never replaces the hops counted on a device's own messages.
The two are different facts: `rx.hops` is how
each message arrived, `topo.hops` is the route the coordinator holds for the device at
the moment its table is read, once per `topo_interval`. Routes change between reads:
on a 65-device network, five tables read 5 minutes apart matched the device's newest
route record on 212 of 242 readings and were one hop off, in either direction, on the
rest (no device was off on every read), and a device whose every message arrived
directly was listed at 2 to 3 hops.
So `topo.hops` is passed through as it is, the panel shows it ("The route the
coordinator keeps to it has N hops") only for a device none of whose messages has had
its hops counted, and it is used for one thing: such a device is noted `far` when that
route is 4 hops or longer. `topo.last_hop` and `topo.age_s` describe the newest message
the coordinator heard and are shown as "Last heard through ...".

**How it stays out of the way.** It sits in the send path of a live network, so it only
observes. Each hook calls the original with the same arguments and returns the original
promise, observing the result without ever changing it; an error in the statistics is
counted (it appears as `bridge.faults` in the raw summary) and logged, never thrown into
Zigbee2MQTT. Hooks are added to the adapter *instance*, never its prototype; stopping or
replacing the extension restores exactly what was there, and a newer copy retires an
older copy's hooks first, so they never stack. Anything unexpected in the adapter's
shape switches only that measurement off. The hop reader is a second, read-only
listener on the adapter's serial or network stream: it never changes a byte, keeps under
260 bytes of an unfinished frame, and a damaged frame only costs that frame. There is no
per-message publishing: one small message a minute, with fixed-size histograms in memory.

**The radio clock, in three sentences.** A Z-Stack frame carries a microsecond counter
that wraps every 71.6 minutes and runs about 29 ppm away from the host's clock. The
extension unwraps it by comparing its steps with the host's, keeps the smallest
`host − radio` delay in each 10-second bin for 30 minutes, and fits the drift as the
median pairwise slope of those minima. The delay above the lowest drift-corrected
minimum of the last 5 minutes is the radio-to-Zigbee2MQTT time, and a coordinator
reboot or a long silence makes it relearn.

**Hops and the last relay.** Every message a Z-Stack coordinator
passes to Zigbee2MQTT ends with three bytes that the adapter library throws away: the
router that handed the frame to the coordinator last, and the radius (the hop budget)
the frame still had on arrival. The extension reads them from the raw stream beside the
adapter and counts, per device, `hops = starting radius − arriving radius + 1` (1 is
direct) and which router was last. A frame the device sent itself shows its exact
starting radius; until one has been heard the starting radius is taken to be 30 (what
nearly every Zigbee stack uses) and the counts say `assumed`. The route record's relay
count replaces that guess only when 30 would put the device three or more hops further
than the record does, which means the device starts well below 30; a record that is one
relay off (it describes the path to the device, at another moment) changes nothing.

The guess of 30 is confirmed, never adjusted, by the device's own route records. A
device sends its route record just ahead of the frame that needs it, along the same
path, so a relayed frame that arrives within 2 s after the record, handed over by the
record's last relay, travelled the recorded relays: its radius plus the record's relay
count is where the radius started. Each record counts once. When at least 3 said 30,
and at least three times as many as said anything else, the counts stop being
`assumed`. A record that says 29 or 31 is what a record one relay off the frame's path
looks like, so it only ever holds the confirmation back; it never moves a count (taking
the start from the records is what shifted counts by one before 1.17.1). A relayed
frame arriving with 30 or more left withdraws the confirmation. A device that starts
below 30 and is never heard directly stays `assumed`: for it the records are the only
source, so there is nothing to check them against. Each window says where a device
stands: `rx.hops_basis` (`"direct"`, `"route"` or `"assumed"`) and `rx.hops_votes`
(`[records that said 30, records that said something else]`). The integration does not
store these two; they are there to check the counting on a live network
(`mosquitto_sub -t zigbee2mqtt/bridge/z2m_timing`).
Broadcasts are left out of both counts (they are sent on at a
different radius); a firmware that does not append the bytes makes `caps.hops` false
and the fields `null`.

**Report numbering.** Every ZCL message carries a one-byte sequence number that most
devices raise by one for each message they send. The extension reads it from the same
raw stream as the hops, per device and per source endpoint, and counts: `ok` (one more
than the last), `repeat` (the same number again: a retransmission), `gap` (2 to 16
ahead: one event, with the frames it hides added to `missed`) and `other` (anything
else: a restart or another kind of counter). Left out of every count: broadcasts and
group frames, Green Power, OTA, the answers to requests (read, write and discover
responses, configure-reporting responses, default responses) and any frame that
answers one of our own requests. The first frame after a start, or after 30 minutes of
silence, only seeds the counter. The integration then trusts the numbers only for a
device in which this window counted at least 50 frames and at least 9 in 10 of them
were `ok` (`rx.reports.reliable`): some devices number their messages from a counter
shared with other traffic, or at random, and for those a "missed" count would be
noise. For such a device `missed` and `missed_pct` are `null` (a card should say "cannot
be counted for this device") and no flag is set. `missed_pct` is missed ÷ (counted +
missed).

**The wake-up test.** A battery device is asleep almost all the time and only listens
for a moment after it sends something, so it cannot be pinged. The test
(`z2m/latency/wake_test`) therefore waits until the device speaks by itself and asks it **one**
question straight away, while it is awake, and times the answer. This sits next to a
live Zigbee network, so it is built to be harmless; every one of these limits is in the
extension's code and is covered by a test:

- Only an end device (a battery device that sleeps); never a router and never the
  coordinator. Only one device is armed at a time, network-wide.
- Arming sends nothing. A question goes out only in direct reaction to a message the
  armed device sent by itself (a unicast report or command): not a broadcast, not a
  group message, not Green Power, not an OTA frame, not a reply to a request, and never
  the answer to our own question.
- At most 3 questions (`count`, default 3), at least 20 s apart, one in flight at a
  time. Each is a single read of one basic attribute, sent once, with no retries and
  without route repair (`disableRecovery`), timed out after 4 s. Nothing is queued
  and nothing is ever sent to another device.
- Three questions in a row without an answer end the test early (`no_answer`). It also
  ends at its deadline (`wait_s`, 60 to 900 s, default 600), on cancel, when the
  extension stops or a newer copy replaces it, and when the device leaves the network.
- While it is armed the extension's background probing of mains devices is paused.
- The answers go into their own bucket, `wake`; they are never added to the round
  trips, so a sleepy device can never be flagged `slow`, `failing` or `unreliable` by
  it. The time is a sleeping device's there-and-back time, not comparable with a mains
  device's round trip.

`z2m/latency/wake_test` (admin) is a subscription: `{device, count?, wait_s?}`. It
answers at once (or with an error saying why not, in plain words: a mains device,
another test already armed, ...), then pushes `{"type": "armed", ...}`, one
`{"type": "sample", "index", "ok", "ms" | "error" + "message", "trigger"}` per question
(`error` is `no_answer` when the device did not answer, `other` when the radio was busy
or the send failed), and finally one `{"type": "done", "reason", "results"}` with
`reason` `complete`, `deadline`, `cancelled`, `no_answer` or `left`. If Zigbee2MQTT stops
reporting, a last `{"type": "error", "message"}` ends the stream. Unsubscribing, or the
browser closing, cancels the test; `z2m/latency/wake_cancel` (admin) cancels whatever is
armed and says whether anything was (`{"cancelled": true|false}`).

**Flags and notes.** Each device has two lists. `flags` are problems that need a person;
`notes` are observations that are normal on their own (a healthy mesh alternates between
equally good relays, and the coordinator reports a route change each time), shown for
information and never counted as a problem. Both are named in the report and set at these
thresholds; each needs a minimum number of samples so one slow answer does not cry wolf:

| Flag | When |
| --- | --- |
| `slow` / `watch` | Round-trip median ≥ 400 ms or p95 ≥ 1000 ms / median ≥ 200 ms or p95 ≥ 500 ms (5 or more answers; `slow` replaces `watch`) |
| `failing` | At least half of 4 or more attempts failed |
| `unreliable` | 5 or more attempts, at least 10 % failed or 20 % needed a retry (and not `failing`) |
| `losing_reports` | The report numbering is trusted (see above) and at least 3 messages, and at least 2 % of what the device sent, never arrived |
| `held_back` | Zigbee2MQTT's hold time median ≥ 100 ms (5 or more reports) |
| `slow_route` | A relay on the device's route is `slow`, `failing` or `unreliable`, or one that handled at least half of its recent frames is; `via` names it (the route record is looked at first; its relays are listed nearest the device first, which is inferred from the order the coordinator reports) |
| bridge: `bridge_late` / `bridge_busy` / `mqtt_slow` | Radio-to-Zigbee2MQTT p95 ≥ 50 ms (20 frames) / event-loop p99 ≥ 100 ms / MQTT hop p95 ≥ 100 ms (5 windows) |

| Note | When |
| --- | --- |
| `route_unstable` | At least 20 route changes or rediscoveries per hour of data, and at least 12 in total |
| `path_varies` | At least 20 frames heard, and no single last router carried 70 % or more of them (heard directly counts as one path) |
| `far` | The most common hop count is 4 or more, over at least 10 frames; for a device none of whose messages had its hops counted, telemetry on and the route the coordinator keeps to it is 4 hops or longer |
| `link_retries` | Heard directly, telemetry on: at least 10 commands sent and at least 30 % needed a MAC retry |
| `weak_signal` | Heard directly, telemetry on: at least 5 acknowledgements, mean acknowledgement signal at or below −85 dBm |
| `behind_weak_relay` | The relay its messages mostly arrive through (at least half) has a weak link; `behind` names it |
| `dup_repeats` | Telemetry on: at least 30 repeated copies turned away |

Notes are listed in that order.

**Reading it.** `z2m/latency` returns, for a `window` of `1h`, `24h` (default), `7d` or
`14d`:

```json
{ "window": "24h", "supported": true, "reason": null, "received_at": 1797400000.1,
  "caps": {"adapter": "ZStackAdapter", "round_trips": true, "attempts": true,
           "radio_clock": true, "routes": true, "hops": true, "probe": true, "seq": true, "wake": true},
  "config": {"background": true, "interval": 300, "zs_telemetry": false, "topo_interval": 300},
  "bridge": {"flags": [], "radio_to_z2m_ms": {"n": 0, "p50": null, "p95": null, "max": null},
             "z2m_to_ha_ms": {"n": 0, "p50": null, "p95": null, "max": null},
             "loop_lag_ms": {"p50": 0.4, "p99": 3.1, "max": 12.0}, "clock": "locked"},
  "devices": {"0x00158d0000000001": {
    "flags": ["watch"], "notes": ["far"], "via": null,
    "rt": {"n": 100, "fail": 2, "attempts": 102, "ok_pct": 98.0, "p50": 15.6, "p95": 600.0,
           "max": 700.0, "last": 15.0, "last_at": 1797399995.0, "retried": 3, "probes": 4,
           "errors": {"timeout": 2}, "queue_max": 12.0},
    "rx": {"n": 900, "lqi": 143,
           "radio_to_z2m_ms": {"n": 10, "p50": 6.5, "p95": 7.8, "max": 8.0},
           "z2m_proc_ms": {"n": 4, "p50": 14.0, "p95": 17.6, "max": 18.0},
           "hops": {"typical": 2, "min": 1, "max": 3, "dist": {"1": 40, "2": 800, "3": 12}, "assumed": false},
           "last_hop": [{"ieee": "0x00158d0000000002", "share": 0.95, "n": 812},
                        {"ieee": null, "share": 0.05, "n": 40}],
           "reports": {"counted": 120, "missed": 5, "missed_pct": 4.0, "repeats": 3,
                       "reliable": true}},
    "route": {"relays": ["0x00158d0000000002"], "hops": 2, "changes": 1, "discoveries": 0,
              "at": 1797399991.0},
    "wake": {"n": 2, "fail": 1, "p50": 466.0, "max": 801.0, "last": 466.0,
             "last_at": 1797399900.0}}}}
```

Per device, with telemetry on, three more blocks (each `null` when there is nothing):
`zs` `{"n", "sent", "fail", "noack", "aps", "mac": {"0".."3"}, "rssi": {"n", "last",
"min", "mean"}}` (commands this window: all confirms, those sent on the air, failed,
without acknowledgement, resent by the network layer, MAC retries 0/1/2/3-or-more, the
signal the acknowledgement came back at), `topo` `{"last_hop": "self"|ieee|null, "rssi",
"lqi", "hops", "hops_kind": 0 known|1 direct|2 estimated, "age_s", "at"}` (newest read
wins) and `dup` `{"aps", "nwk"}`. `z2m/latency` adds `retried`, `retried_pct` and the
mean signal to `zs`; `bridge.zs` `{state, have, features, nodes, topo, dup_overflow}`
appears only while the setting is on, and `caps` gains `zs`
(`off|starting|on|unsupported|refused|error`), `zs_have`, `zs_features`, `zs_nodes`.

`rx.hops` and `rx.last_hop` are `null` when the extension could not read them
(`caps.hops` is false) or when nothing carrying them has been heard yet. `typical` is
the most common hop count (the smaller one on a tie), `dist` the whole spread, and
`assumed` is true if any counted window had to estimate the starting radius, so after
a device's starting radius is confirmed the mark fades as the older windows leave the
chosen period.
`last_hop` is every router that handed frames over, biggest share first; `ieee: null`
is the device itself (heard directly) and `ieee: "unknown"` a router whose address
could not be matched to a device, or the quietest ones beyond the 16 kept per summary.

`rt`, `rx`, `route` and `wake` are `null` when there is nothing to say, as is
`rx.reports` when no report numbering has been counted; a block's `p50`/`p95`
are `null` with no samples. Times are epoch seconds, durations milliseconds; days and
hours are UTC-aligned. `z2m/latency/device` (by name or address) returns the same
entry for one device plus `series` (`{t, n, fail, p50, p95, max}` per bucket, oldest
first, empty buckets left out) and `rx_series` (`{t, n, p50, p95, max}`).
`z2m/latency/subscribe` pushes `{"type": "window", "received_at": …}` each time a new
summary is merged, so a card can refetch instead of polling. Probing and changing the
setting need an admin; reading does not. Percentiles come from fixed histogram
buckets (5, 10, 20, 35, 50, 75, 100, 150, 200, 300, 500, 750, 1000, 1500, 2000, 3000,
5000, 10000 ms), interpolated inside a bucket and never past the real maximum seen, so
they are accurate to within a bucket's width. The one-hour and longer views merge
windows; the bridge event-loop figures are a time-weighted average of each window's
own p50 and p99, with the true maximum.

## Contributed device fixes (`contrib/`)

Not installed by the integration. These are Zigbee2MQTT **external converters** for
specific devices whose upstream definition is incomplete, kept here so the fix is
versioned rather than living only in a runtime config directory that a rebuild would
wipe. Install one with:

```bash
mosquitto_pub -t zigbee2mqtt/bridge/request/converter/save \
  -m "$(jq -Rn --rawfile c contrib/external_converters/wyze_lock_state.js \
        '{name:"wyze_lock_state.js", code:$c}')"
```

…or paste it into `<z2m config>/external_converters/`. Requires
`advanced.enable_external_js: true`.

### `wyze_lock_state.js` — Wyze WLCKG1 lock never reports state

**Symptom.** Commands appear to work but `state` stays `null` forever, so Home
Assistant shows the lock as `unknown`. Re-pairing, re-interviewing and reconfiguring
all change nothing, because none of them are the problem.

**Cause.** The upstream definition declares `exposes: [e.lock(), e.battery()]` — which
is what [the device page](https://www.zigbee2mqtt.io/devices/WLCKG1.html) is generated
from, and why it tells you to read state with `{"state": ""}` — but its inbound list is
`[fz.battery, fzLocal.wyzeLockRaw]`, with no `fz.lock`. Nothing consumes the standard
`closuresDoorLock` replies. Captured at debug level on a real device:

```
No converter available for 'WLCKG1' with cluster 'closuresDoorLock'
  and type 'readResponse' and data '{"lockState":1}'
No converter available for 'WLCKG1' with cluster 'closuresDoorLock'
  and type 'commandLockDoorRsp' and data '{"status":0}'
```

The lock answers correctly, including `status: 0` for a successful lock command. Z2M
discards both. The doc page cannot show this, because the generator reads `exposes`
and never inspects `fromZigbee`.

**Fix.** Import the built-in definition and **append** `fz.lock`. It deliberately does
not rewrite `fromZigbee`: `fzLocal.wyzeLockRaw` handles the manufacturer cluster
(`64512`), which is the likely path for keypad and manual operation, and on a door lock
that signal matters more than an on-demand read. Both parsers stay live and handle
different clusters.

**Caveat.** This lock refuses reporting configuration (`bindRsp` times out), so state
refreshes when something asks, not by itself. Check whether physical operation emits a
raw frame before adding a poll. Separately, if the device re-announces frequently it
will take a new network address each time and commands sent to the cached one will time
out — that is a mesh problem (put a router near it), not this one.

## Design notes

**No polling.** Zigbee2MQTT publishes `bridge/info`, `bridge/devices`, `bridge/groups`
and `bridge/state` as *retained* MQTT topics, so a fresh subscription is handed the
current picture immediately, and every later change arrives as a push. The coordinator
is a mirror of those topics — there is no request/response polling loop, and it
recovers by itself when Zigbee2MQTT restarts.

**The browser never speaks MQTT.** The panel calls WebSocket commands, which is how
the built-in `zwave_js` panel talks to its integration:

| Command | Purpose |
| --- | --- |
| `z2m/info` | Bridge summary |
| `z2m/devices`, `z2m/groups` | Mirrored inventory |
| `z2m/subscribe`, `z2m/devices/subscribe`, `z2m/groups/subscribe` | Push updates to the panel |
| `z2m/pairing`, `z2m/pairing/subscribe` | Join and interview progress, snapshot first |
| `z2m/group/add`, `/rename`, `/remove`, `/members/add`, `/members/remove` | Group management |
| `z2m/networkmap` | The cached topology, scanning only when stale or forced |
| `z2m/networkmap/scan` | Runs a scan and pushes it out device by device as it happens |
| `z2m/permit_join` | Open/close joining, network-wide or through one router |
| `z2m/device/rename`, `/options`, `/configure`, `/interview`, `/remove` | Device management |
| `z2m/ota/check` | Firmware check |
| `z2m/health_check`, `z2m/backup`, `z2m/restart` | Bridge actions |
| `z2m/latency`, `z2m/latency/device` | Response-time and delivery report for all devices, or one device with its history |
| `z2m/latency/subscribe` | Pushed whenever a new response-time summary arrives |
| `z2m/latency/probe`, `z2m/latency/config` | Ping one device now; turn background probing and coordinator telemetry on or off (`background`, `zs_telemetry`, `topo_interval`, any of them) |
| `z2m/latency/wake_test`, `z2m/latency/wake_cancel` | Test how a battery device answers when it wakes up (a subscription: armed, one event per question, done); cancel it |

All writes require an admin user. That includes `z2m/latency/probe`, `z2m/latency/config` and the wake-up test (`z2m/latency/wake_test`, `z2m/latency/wake_cancel`); reading response times does not.

**Frontend is plain DOM, styled with Home Assistant's own CSS custom properties**
(`--card-background-color`, `--ha-card-border-radius`, `--app-header-background-color`,
`--divider-color`, …) rather than Lit or a bundled framework. That is a deliberate
trade: no build step and no vendored dependency to keep current, and theming, dark
mode and touch sizing are inherited from Home Assistant instead of reimplemented — so
it behaves on phones and wall tablets, not just desktop. Device names are HTML-escaped
on the way in, since they are user-controlled strings.

**Navigation.** Every view has its own URL under `/z2m`, and moves go through Home
Assistant's router (the `navigate` that `ha-panel-custom` offers, or an identical entry
made by hand), so each history entry carries `from`, the page it was opened from. Going
back never pushes: the header arrow, the browser's Back, the iOS edge swipe and the
Android back button all end in the same place. With an earlier entry (`history.state.from`
is set) Back steps to it, so a device opened from Diagnostics returns to Diagnostics. With
none (a deep link, a reload) the header arrow replaces the entry with the view's parent:
device → devices, group → groups, bindings → device, any other page → dashboard, and the
dashboard → the integration's own page (`/config/integrations/integration/z2m`), so the
history does not grow and a second Back does not undo the first. Leaving a page that was
just deleted (a device or group) does the same. The header arrow is `hass-subpage`'s own,
with the parent as `back-path` (a real link) and the panel as `backCallback`. The pairing
dialog owns one history entry, marked `z2mDialog` (not Home Assistant's own `dialog` key,
which its router waits on): Back closes the dialog, any other navigation replaces its
entry, and a stale one met on Forward or reload is stepped over. A page reached by Back
returns to the scroll position it was left at (stored as `z2mScroll` in the entry it
leaves) and keeps it across data refreshes.

**Safe areas.** `__init__.py` registers the panel with `handle_safe_area` where the
running Home Assistant supports it (found by looking at the function's signature, not the
version), so `ha-panel-custom` does not pad the panel for the notch, Dynamic Island and
home indicator, and the panel's header and content pad for them themselves. A release
that ignores the option pads the container instead; padding again would count the inset
twice (an empty band above the header). The panel therefore looks at its container and
sets `data-safe` on itself: `own` (it handles the insets) or `padded` (the container did;
the insets read as zero inside, and the panel is sized to the padded box). It re-checks
on resize and rotation. `hass-subpage` is made `position:relative` because its narrow
layout is `position:fixed` and would otherwise size against the screen, not the panel.
The floating *Add device* button goes in `hass-subpage`'s `fab` slot (it anchors itself
above the home indicator) rather than being `position:fixed`.

**Layout.** The panel element is `position:fixed`, pinned to what is *visible*, not to the
page. Home Assistant sets `html { height:100vh }`, and on Android Chrome `100vh` is the
viewport with the browser's toolbars hidden, about 96px taller than what you can see, so
the document scrolls and an ordinary full-height panel loses its header off the top and
shows an empty band at the bottom. So the panel measures the box Home Assistant lays it
out in (the nearest ancestor that is not `display:inline`: `partial-panel-resolver`, or
`ha-panel-custom` when that is the one padded for the safe areas) and writes its left,
width, top and bottom into `--z2m-left`, `--z2m-width`, `--z2m-top` and `--z2m-bottom` on
itself. It re-measures when that box resizes (the sidebar expanding, collapsing, hiding;
right-to-left follows for free), when the window rotates or resizes, and when the visual
viewport changes (browser toolbars, on-screen keyboard: the bottom edge is lifted above
the keyboard unless the page is pinch-zoomed). The observers are removed when the panel
is disconnected. Inside the panel everything that depends on width uses **container
queries** on `#app` (named `z2m`), never viewport media queries: the sidebar takes
256px off a laptop and nothing off a phone, so the screen width says little about the
room there is. Only height rules (a short screen, such as an Echo Show) and top-layer
dialogs use viewport media queries. `data-layout` on the chrome gives each page its
column: `column` (forms and short lists, 600px), `duo` (dashboard and diagnostics: up to two card
columns, 1240px), `grid` (device page: up to three, 1860px) and `table`
(devices, bindings overview, firmware, logs: up to 1400px, with the devices list as a
table from 760px of panel width). Cards in the grid pages flow in balanced CSS columns; on
diagnostics the device pane slides over the table and becomes a sheet on a phone, and the
firmware list splits into two columns from 960px. On a short screen (under 520px tall)
the floating button and the card spacing shrink.
The floating button follows the content column rather than the far window corner.

**Connection loss.** Losing Home Assistant (`hass.connected === false`) is not the same
as Zigbee2MQTT being offline. The panel keeps the last data on screen under a
*Reconnecting to Home Assistant* notice, shows no per-feed error alerts, and on return
re-subscribes and re-reads by itself. *Offline* is shown only when Zigbee2MQTT reports it.
What the panel last received (summary, devices, groups) is kept in the browser's
`localStorage` and shown, marked as old, while the first live answer is awaited, so a page
opened during an outage is not empty. Counts and versions are left out rather than shown
as zero or `?` until something has answered, and after four seconds without an answer the
page says it is *Waiting for Zigbee2MQTT*.

### Zigbee2MQTT quirks this had to learn the hard way

- `bridge/request/permit_join` reads **only `time`** and throws `Invalid payload` if it
  is absent. The old boolean `value` is gone. Closing the network is `time: 0`.
- Joining state is published as **`permit_join_end`** (epoch milliseconds), not a
  countdown, so the remaining time is derived client-side.
- Zigbee2MQTT **rewrites `configuration.yaml`** whenever settings change, stripping
  comments and inserting its own `version:` migration marker. Do not expect
  hand-authored structure in that file to survive.

## Tests

The Python tests run on Home Assistant's own test harness (`pytest-homeassistant`),
which is versioned like Home Assistant, so the pinned copy in `requirements_test.txt`
tests one specific release:

```sh
pip install -r requirements_test.txt
pytest
```

They load the integration from this repository against Home Assistant's real MQTT
component, frontend and registries, and cover the config flow, setup and unload, the
`Zigbee` label, the naming repair, and every websocket command the panel sends. A test
also fails when Home Assistant reports that the integration used something it is
retiring, because that report is only a log line until the release that removes it.

The panel's JavaScript, the Zigbee2MQTT timing extension and the punctuation rules have
their own checks:

```sh
node tests/render.test.mjs
node tests/map.test.mjs
node tests/timing.test.mjs
python tests/naming.test.py
```

`tests/test_latency.py` covers the history, percentiles and flags (including `far`,
`path_varies`, the last-relay `slow_route` and `losing_reports` at the edges of its
thresholds), hop and report-count merging and persistence (also from history saved before
they existed), the wake-up results never feeding a flag, the websocket commands (the
wake-up subscription end to end) and the installer. It also covers the timeline (cell
counts per period, trouble judged on one bucket alone with the flags' own rules), the
longer-period comparison, a device's own link (direct, behind a relay from the cached map, unknown) and
the attribution rule: a device behind a weak relay is not called weak itself. `timing.test.mjs` runs the extension
against a fake adapter and Zigbee2MQTT with injected clocks: the clock lock and drift,
retries and failures, probing, the raw-stream frame reader and the hop and last-relay
arithmetic (fed both as parsed events and as a split, damaged byte stream), report
numbering (wraps, repeats, gaps, restarts, endpoints, what is not counted), every safety
limit of the wake-up test, and that stopping restores
exactly the original methods.

`render.test.mjs` loads the panel in Node against a stubbed DOM, a synthetic fixture and a
browser-faithful session history, then asserts that every view renders, that the generated
settings form covers each declared option, that the network key is withheld, that buttons
emit the right commands, that every way of going back behaves the same, that the safe area
is counted once, and that losing Home Assistant keeps the last data on screen. The fixture
is synthetic on purpose — a public repo should not carry a real device inventory. It
also covers the Diagnostics screen: headline and stops, the device rows and what is
folded away, the pane and its path, the Relays view, the settings sheet and the
Responsiveness section sharing the pane. `map.test.mjs` covers the measured paths
(widths, the lighter *arrives through* edge, overriding a scan's parent), the marks, the
relay size, and drawing before any scan exists.

CI runs the Python tests against the newest stable and the newest beta Home Assistant on
every push and every Monday (the *HA compatibility* workflow), so a Home Assistant
release that breaks this shows up about a week before it ships. It also runs Home
Assistant's `hassfest`, HACS validation and the checks above.

## Adding a device

*Add device*, next to *Show map*, opens a Home Assistant dialog — the same `ha-dialog`
the rest of the frontend uses, so it scales to the screen and goes full-screen on a
phone. Opening it does **not** open the radio. It subscribes to Zigbee2MQTT's
`bridge/event` stream first — those events are not retained, so a subscription made
after the permit request can miss the join it was opened for — and that subscription is
also what raises Zigbee2MQTT to `debug`, so the live log is already flowing before
anything is asked of the network.

Before starting, two things are chosen:

- **Join through** — any router, or one specific router. This is Zigbee2MQTT's own
  `device` parameter on `permit_join`, and it is the thing to reach for when a device
  will not pair: it joins via a router physically near it, instead of whichever
  neighbour answers first from across the house. The list is the mains-powered devices
  from the retained inventory, coordinator included and labelled.
- **Open for** — 60, 120 or 254 seconds. 254 is Zigbee2MQTT's maximum.

*Start* opens the window; *Stop* closes it and leaves the dialog up so the log is still
readable; *Close* ends both. If the window runs out with nothing joined, that is said
plainly and the same choices are offered again rather than leaving a dead countdown on
screen. The log level is released by the backend when the subscription goes, so it
returns to its previous value even if the tab is simply closed.

The network closes as soon as a device is in, rather than staying open for the rest of
the window, and only if this dialog is what opened it. A device that pairs but has no
Zigbee2MQTT converter is reported as paired-but-unsupported, which is a different
thing from a failed interview. Completion is decided by the interview event, never by
log text.

Once it is in, the same dialog names it and puts it in a room: the Zigbee friendly name
goes to Zigbee2MQTT addressed by IEEE, and the display name and area are written to
Home Assistant's own device registry through `config/device_registry/update`. Entity ids
are deliberately left alone — they belong to MQTT discovery.

## Groups

Create, rename and delete groups, and add or remove individual **endpoints**. Endpoints
rather than devices because that is what the radio binds: a multi-endpoint device can
have one endpoint in a group and not another, and Zigbee2MQTT's `default` is its first
endpoint, which on such a device is the wrong load. Every write is awaited, so a
refusal is shown; membership itself is read back from the retained `bridge/groups`
topic, which Zigbee2MQTT publishes only after the Zigbee command has gone out.

Normal deletion tells each member to leave the group first. Force deletion is offered
separately and says what it leaves behind: the group disappears locally while the
devices stay programmed with its address.

## Not implemented

Honest list, so you know what you would be adding: OTA update progress UI, binding and
reporting configuration, scene management, touchlink, and Zigbee2MQTT's own settings
editor. Device *settings* are covered; bridge *configuration* is not.

## License

MIT — see [LICENSE](LICENSE).
