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
(`z2m_ha_lqi.js`, ~180 lines, in this repository) into Zigbee2MQTT **once, on setup,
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

All writes require an admin user.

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

The panel's JavaScript and the punctuation rules have their own checks:

```sh
node tests/render.test.mjs
node tests/map.test.mjs
python tests/naming.test.py
```

`render.test.mjs` loads the panel in Node against a stubbed DOM, a synthetic fixture and a
browser-faithful session history, then asserts that every view renders, that the generated
settings form covers each declared option, that the network key is withheld, that buttons
emit the right commands, that every way of going back behaves the same, that the safe area
is counted once, and that losing Home Assistant keeps the last data on screen. The fixture
is synthetic on purpose — a public repo should not carry a real device inventory.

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
