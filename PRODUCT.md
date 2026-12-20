# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

The owner of a Home Assistant house that runs Zigbee through Zigbee2MQTT. Comfortable with
networks and radios, not a programmer. Opens the panel on a phone, a wall tablet and a
desktop browser, inside Home Assistant.

Confirmed jobs on the Diagnostics screen (owner, 2026-12-19):

1. See whether the mesh is fine right now.
2. Find which device is misbehaving, and why.
3. Find the weak spots: where a repeater is missing or a device sits badly.
4. See whether something got worse over time.

## Product Purpose

Gives Zigbee2MQTT a native place in Home Assistant to manage the Zigbee network (behind
*Settings → Devices & Services → Zigbee → Configure*, panel URL `/z2m`), so nobody has to
leave Home Assistant for Zigbee2MQTT's own web page. Success for the diagnostics part: the
owner knows in one look whether the mesh is healthy, and reaches the cause of a problem in
one or two taps, without reading paragraphs.

## Positioning

It measures what Zigbee2MQTT itself does not record: how long each device takes to answer,
how each message actually travelled (hops and relays), and how many reports never arrived.
With an SMLIGHT coordinator on ZeroStack it also reads signal strength and retries from the
coordinator. Every figure shown is measured; an estimate is marked as one, and what cannot
be measured is said plainly.

## Operating Context

Two screens share the mesh:

- **Network map** (`/z2m/map`): the simple picture of the mesh with basic information.
- **Diagnostics** (`/z2m/diagnostics`): the detail. It covers the mesh's health and response
  times, the coordinator board, the channel energy scan and routers missing from the
  coordinator's table.

A device's own page carries the same diagnostics for that one device.

## Capabilities and Constraints

- The panel is plain DOM built from Home Assistant's own components: no framework, no
  bundler, no build step, no runtime dependencies. This is a requirement of the project.
- It follows the active Home Assistant theme, light or dark, flat or glass; it carries no
  palette of its own.
- Readings the owner cares about first: response time, signal strength, lost reports and the
  path (hops and relays). Retries, last heard and the coordinator, Zigbee2MQTT and Home
  Assistant delays stay one tap away.
- Battery devices sleep: they have no response time, only what was heard from them.
- Coordinator telemetry (signal, retries) exists only on SMLIGHT ZeroStack and is opt-in;
  the screen must work fully without it.
- Terminology in use: device, relay, hop, coordinator, mains powered, battery, response
  time, lost reports, signal.
- A public repository: no real device inventory in fixtures, docs or screenshots.

## Brand Commitments

Reads as part of Home Assistant, not as a bolt-on. Plain language for a non-programmer, in
sentence case. Little text: a visual or a glyph before a sentence. The owner's house style
(Lucent) supplies structure and behaviour; colours come from the Home Assistant theme.

## Evidence on Hand

- Synthetic fixture for tests: `tests/fixture.json`.
- What is measured and how: `README.md`, section "Response times".

## Product Principles

1. Never draw a claim the data does not support; an unmeasured value and a bad value look
   different.
2. A problem needs a person, an observation does not: the two are never mixed.
3. One look for the verdict, one tap for the cause, detail behind that.
4. Works with a finger on a phone and with a pointer on a desktop, with nothing scrolling
   sideways.

## Accessibility & Inclusion

Colour is never the only signal for a state. Text contrast 4.5:1, marks 3:1, measured in the
active theme. Touch targets at least 44 px. Reduced motion is honoured. Usable at 320 px
width and at 200 % text.
