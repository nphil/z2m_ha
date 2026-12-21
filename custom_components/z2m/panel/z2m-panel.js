/**
 * Zigbee panel: Settings > Devices & Services > Zigbee > Configure.
 *
 * Built out of Home Assistant's OWN components -- hass-subpage, ha-card, its list rows
 * (ha-md-list-item up to 2026.10, ha-list-item-button / ha-list-item-base from 2026.11),
 * ha-svg-icon, ha-icon-next, ha-alert, ha-button -- laid out the way
 * HA's own ZHA and Z-Wave config pages are laid out, so it reads as part of Home
 * Assistant rather than as a bolt-on. Nothing here re-implements a component HA
 * already ships, and most of the top level is delegation into HA's own device and
 * entity tables.
 *
 * Deliberately plain DOM: no Lit, no bundler, no CDN, no dependencies at all. The
 * cost of that choice is two small hand-written passes -- a template string per view,
 * then one hydration pass that assigns the JS properties markup cannot carry
 * (`.path`, `.hass`, `.backCallback`, `.topology`, `.scan`) and wires events.
 *
 * Availability of those components is a runtime condition. On a cold load straight
 * onto this URL, HA may not yet have fetched its list elements or hass-subpage. The panel
 * paints with the elements that already exist, then upgrades naturally as the rest
 * arrive. Loading helpers are strictly opportunistic: a helper promise that never
 * settles must never delay data reads or first paint.

 * There is deliberately no whole-page "components unavailable" screen. A missing
 * list container falls back to a neutral semantic wrapper while the genuine HA list
 * rows remain in place, and a missing page shell uses HA header tokens rather than
 * inventing a second visual system.
 */

/* MDI paths, taken from Home Assistant's own icon set so the iconography matches the
 * rest of Settings exactly. Several are the very paths HA's ZHA page uses. */
const MDI = {
  check: 'M21,7L9,19L3.5,13.5L4.91,12.09L9,16.17L19.59,5.59L21,7Z',
  back: 'M20,11V13H8L13.5,18.5L12.08,19.92L4.16,12L12.08,4.08L13.5,5.5L8,11H20Z',
  alert: 'M11,15H13V17H11V15M11,7H13V13H11V7M12,2C6.47,2 2,6.5 2,12A10,10 0 0,0 12,22A10,10 0 0,0 22,12A10,10 0 0,0 12,2M12,20A8,8 0 0,1 4,12A8,8 0 0,1 12,4A8,8 0 0,1 20,12A8,8 0 0,1 12,20Z',
  devices: 'M3 6H21V4H3C1.9 4 1 4.9 1 6V18C1 19.1 1.9 20 3 20H7V18H3V6M13 12H9V13.78C8.39 14.33 8 15.11 8 16C8 16.89 8.39 17.67 9 18.22V20H13V18.22C13.61 17.67 14 16.88 14 16S13.61 14.33 13 13.78V12M11 17.5C10.17 17.5 9.5 16.83 9.5 16S10.17 14.5 11 14.5 12.5 15.17 12.5 16 11.83 17.5 11 17.5M22 8H16C15.5 8 15 8.5 15 9V19C15 19.5 15.5 20 16 20H22C22.5 20 23 19.5 23 19V9C23 8.5 22.5 8 22 8M21 18H17V10H21V18Z',
  entities: 'M11,13.5V21.5H3V13.5H11M12,2L17.5,11H6.5L12,2M17.5,13C20,13 22,15 22,17.5C22,20 20,22 17.5,22C15,22 13,20 13,17.5C13,15 15,13 17.5,13Z',
  groups: 'M22,4A2,2 0 0,1 24,6V16A2,2 0 0,1 22,18H6A2,2 0 0,1 4,16V4A2,2 0 0,1 6,2H12L14,4H22M2,6V20H20V22H2A2,2 0 0,1 0,20V11H0V6H2M6,6V16H22V6H6Z',
  options: 'M3,17V19H9V17H3M3,5V7H13V5H3M13,21V19H21V17H13V15H11V21H13M7,9V11H3V13H7V15H9V9H7M21,13V11H11V13H21M15,9H17V7H21V5H17V3H15V9Z',
  info: 'M11,9H13V7H11M12,20C7.59,20 4,16.41 4,12C4,7.59 7.59,4 12,4C16.41,4 20,7.59 20,12C20,16.41 16.41,20 12,20M12,2A10,10 0 0,0 2,12A10,10 0 0,0 12,22A10,10 0 0,0 22,12A10,10 0 0,0 12,2M11,17H13V11H11V17Z',
  download: 'M5,20H19V18H5M19,9H15V3H9V9H5L12,16L19,9Z',
  plus: 'M19,13H13V19H11V13H5V11H11V5H13V11H19V13Z',
  map: 'M2 3V9H4.95L6.95 15H6V21H12V16.41L17.41 11H22V5H16V9.57L10.59 15H9.06L7.06 9H8V3M4 5H6V7H4M18 7H20V9H18M8 17H10V19H8Z',
  logs: 'M6,2A2,2 0 0,0 4,4V20A2,2 0 0,0 6,22H18A2,2 0 0,0 20,20V8L14,2H6M6,4H13V9H18V20H6V4M8,12V14H16V12H8M8,16V18H13V16H8Z',
  diagnostics: 'M19,8C19.56,8 20,8.43 20,9A1,1 0 0,1 19,10C18.43,10 18,9.55 18,9C18,8.43 18.43,8 19,8M2,2V11C2,13.96 4.19,16.5 7.14,16.91C7.76,19.92 10.42,22 13.5,22A6.5,6.5 0 0,0 20,15.5V11.81C21.16,11.39 22,10.29 22,9A3,3 0 0,0 19,6A3,3 0 0,0 16,9C16,10.29 16.84,11.4 18,11.81V15.41C18,17.91 16,19.91 13.5,19.91C11.5,19.91 9.82,18.7 9.22,16.9C12,16.3 14,13.8 14,11V2H10V5H12V11A4,4 0 0,1 8,15A4,4 0 0,1 4,11V5H6V2H2Z',
  firmware: 'M5.12,5L5.93,4H17.93L18.87,5M12,17.5L6.5,12H10V10H14V12H17.5L12,17.5M20.54,5.23L19.15,3.55C18.88,3.21 18.47,3 18,3H6C5.53,3 5.12,3.21 4.84,3.55L3.46,5.23C3.17,5.57 3,6 3,6.5V19A2,2 0 0,0 5,21H19A2,2 0 0,0 21,19V6.5C21,6 20.83,5.57 20.54,5.23Z',
  restart: 'M12,4C14.1,4 16.1,4.8 17.6,6.3C20.7,9.4 20.7,14.5 17.6,17.6C15.8,19.5 13.3,20.2 10.9,19.9L11.4,17.9C13.1,18.1 14.9,17.5 16.2,16.2C18.5,13.9 18.5,10.1 16.2,7.7C15.1,6.6 13.5,6 12,6V10.6L7,5.6L12,0.6V4M6.3,17.6C3.7,15 3.3,11 5.1,7.9L6.6,9.4C5.5,11.6 5.9,14.4 7.8,16.2C8.3,16.7 8.9,17.1 9.6,17.4L9,19.4C8,19 7.1,18.4 6.3,17.6Z',
  search: 'M9.5,3A6.5,6.5 0 0,1 16,9.5C16,11.11 15.41,12.59 14.44,13.73L14.71,14H15.5L20.5,19L19,20.5L14,15.5V14.71L13.73,14.44C12.59,15.41 11.11,16 9.5,16A6.5,6.5 0 0,1 3,9.5A6.5,6.5 0 0,1 9.5,3M9.5,5C7,5 5,7 5,9.5C5,12 7,14 9.5,14C12,14 14,12 14,9.5C14,7 12,5 9.5,5Z',
  refresh: 'M17.65,6.35C16.2,4.9 14.21,4 12,4A8,8 0 0,0 4,12A8,8 0 0,0 12,20C15.73,20 18.84,17.45 19.73,14H17.65C16.83,16.33 14.61,18 12,18A6,6 0 0,1 6,12A6,6 0 0,1 12,6C13.66,6 15.14,6.69 16.22,7.78L13,11H20V4L17.65,6.35Z',
  battery: 'M16,20H8V6H16M16.67,4H15V2H9V4H7.33A1.33,1.33 0 0,0 6,5.33V20.67C6,21.4 6.6,22 7.33,22H16.67A1.33,1.33 0 0,0 18,20.67V5.33C18,4.6 17.4,4 16.67,4Z',
  rename: 'M20.71,7.04C21.1,6.65 21.1,6 20.71,5.63L18.37,3.29C18,2.9 17.35,2.9 16.96,3.29L15.12,5.12L18.87,8.87M3,17.25V21H6.75L17.81,9.93L14.06,6.18L3,17.25Z',
  remove: 'M19,4H15.5L14.5,3H9.5L8.5,4H5V6H19M6,19A2,2 0 0,0 8,21H16A2,2 0 0,0 18,19V7H6V19Z',
  wrench: 'M22.7,19L13.6,9.9C14.5,7.6 14,4.9 12.1,3C10.1,1 7.1,0.6 4.7,1.7L9,6L6,9L1.6,4.7C0.4,7.1 0.9,10.1 2.9,12.1C4.8,14 7.5,14.5 9.8,13.6L18.9,22.7C19.3,23.1 19.9,23.1 20.3,22.7L22.6,20.4C23.1,20 23.1,19.3 22.7,19Z',
  link: 'M10.59,13.41C11,13.8 11,14.44 10.59,14.83C10.2,15.22 9.56,15.22 9.17,14.83C7.22,12.88 7.22,9.71 9.17,7.76V7.76L12.71,4.22C14.66,2.27 17.83,2.27 19.78,4.22C21.73,6.17 21.73,9.34 19.78,11.29L18.29,12.78C18.3,11.96 18.17,11.14 17.89,10.36L18.36,9.88C19.54,8.71 19.54,6.81 18.36,5.64C17.19,4.46 15.29,4.46 14.12,5.64L10.59,9.17C9.41,10.34 9.41,12.24 10.59,13.41M13.41,9.17C13.8,8.78 14.44,8.78 14.83,9.17C16.78,11.12 16.78,14.29 14.83,16.24V16.24L11.29,19.78C9.34,21.73 6.17,21.73 4.22,19.78C2.27,17.83 2.27,14.66 4.22,12.71L5.71,11.22C5.7,12.04 5.83,12.86 6.11,13.65L5.64,14.12C4.46,15.29 4.46,17.19 5.64,18.36C6.81,19.54 8.71,19.54 9.88,18.36L13.41,14.83C14.59,13.66 14.59,11.76 13.41,10.59C13,10.2 13,9.56 13.41,9.17Z',
  radar: 'M19.07,4.93L17.66,6.34C19.1,7.79 20,9.79 20,12A8,8 0 0,1 12,20A8,8 0 0,1 4,12C4,7.92 7.05,4.56 11,4.07V6.09C8.16,6.57 6,9.03 6,12A6,6 0 0,0 12,18A6,6 0 0,0 18,12C18,10.34 17.33,8.84 16.24,7.76L14.83,9.17C15.55,9.9 16,10.9 16,12A4,4 0 0,1 12,16A4,4 0 0,1 8,12C8,10.14 9.28,8.59 11,8.14V10.28C10.4,10.63 10,11.26 10,12A2,2 0 0,0 12,14A2,2 0 0,0 14,12C14,11.26 13.6,10.62 13,10.28V2H12A10,10 0 0,0 2,12A10,10 0 0,0 12,22A10,10 0 0,0 22,12C22,9.24 20.88,6.74 19.07,4.93Z',
  health: 'M7.5,4A5.5,5.5 0 0,0 2,9.5C2,10 2.09,10.5 2.22,11H6.3L7.57,7.63C7.87,6.83 9.05,6.75 9.43,7.63L11.5,13L12.09,11.58C12.22,11.25 12.57,11 13,11H21.78C21.91,10.5 22,10 22,9.5A5.5,5.5 0 0,0 16.5,4C14.64,4 13,4.93 12,6.34C11,4.93 9.36,4 7.5,4V4M3,12.5A1,1 0 0,0 2,13.5A1,1 0 0,0 3,14.5H5.44L11,20C12,20.9 12,20.9 13,20L18.56,14.5H21A1,1 0 0,0 22,13.5A1,1 0 0,0 21,12.5H13.4L12.47,14.8C12.07,15.81 10.92,15.67 10.55,14.83L8.5,9.5L7.54,11.83C7.39,12.21 7.05,12.5 6.6,12.5H3Z',
  unlinked: 'M4,1C2.89,1 2,1.89 2,3V7C2,8.11 2.89,9 4,9H1V11H13V9H10C11.11,9 12,8.11 12,7V3C12,1.89 11.11,1 10,1H4M4,3H10V7H4V3M14,13C12.89,13 12,13.89 12,15V19C12,20.11 12.89,21 14,21H11V23H23V21H20C21.11,21 22,20.11 22,19V15C22,13.89 21.11,13 20,13H14M3.88,13.46L2.46,14.88L4.59,17L2.46,19.12L3.88,20.54L6,18.41L8.12,20.54L9.54,19.12L7.41,17L9.54,14.88L8.12,13.46L6,15.59L3.88,13.46M14,15H20V19H14V15Z',
  updating: 'M13,2.03C17.73,2.5 21.5,6.25 21.95,11C22.5,16.5 18.5,21.38 13,21.93V19.93C16.64,19.5 19.5,16.61 19.96,12.97C20.5,8.58 17.39,4.59 13,4.05V2.05L13,2.03M11,2.06V4.06C9.57,4.26 8.22,4.84 7.1,5.74L5.67,4.26C7.19,3 9.05,2.25 11,2.06M4.26,5.67L5.69,7.1C4.8,8.23 4.24,9.58 4.05,11H2.05C2.25,9.04 3,7.19 4.26,5.67M2.06,13H4.06C4.24,14.42 4.81,15.77 5.69,16.9L4.27,18.33C3.03,16.81 2.26,14.96 2.06,13M7.1,18.37C8.23,19.25 9.58,19.82 11,20V22C9.04,21.79 7.18,21 5.67,19.74L7.1,18.37M12,16.5L7.5,12H11V8H13V12H16.5L12,16.5Z',
  close: 'M19,6.41L17.59,5L12,10.59L6.41,5L5,6.41L10.59,12L5,17.59L6.5,19L12,13.41L17.59,19L19,17.59L13.41,12L19,6.41Z',
  cog: 'M12,15.5A3.5,3.5 0 0,1 8.5,12A3.5,3.5 0 0,1 12,8.5A3.5,3.5 0 0,1 15.5,12A3.5,3.5 0 0,1 12,15.5M19.43,12.97C19.47,12.65 19.5,12.33 19.5,12C19.5,11.67 19.47,11.34 19.43,11L21.54,9.37C21.73,9.22 21.78,8.95 21.66,8.73L19.66,5.27C19.54,5.05 19.27,4.96 19.05,5.05L16.56,6.05C16.04,5.66 15.5,5.32 14.87,5.07L14.5,2.42C14.46,2.18 14.25,2 14,2H10C9.75,2 9.54,2.18 9.5,2.42L9.13,5.07C8.5,5.32 7.96,5.66 7.44,6.05L4.95,5.05C4.73,4.96 4.46,5.05 4.34,5.27L2.34,8.73C2.21,8.95 2.27,9.22 2.46,9.37L4.57,11C4.53,11.34 4.5,11.67 4.5,12C4.5,12.33 4.53,12.65 4.57,12.97L2.46,14.63C2.27,14.78 2.21,15.05 2.34,15.27L4.34,18.73C4.46,18.95 4.73,19.03 4.95,18.95L7.44,17.94C7.96,18.34 8.5,18.68 9.13,18.93L9.5,21.58C9.54,21.82 9.75,22 10,22H14C14.25,22 14.46,21.82 14.5,21.58L14.87,18.93C15.5,18.67 16.04,18.34 16.56,17.94L19.05,18.95C19.27,19.03 19.54,18.95 19.66,18.73L21.66,15.27C21.78,15.05 21.73,14.78 21.54,14.63L19.43,12.97Z',
  play: 'M8,5.14V19.14L19,12.14L8,5.14Z',
  chevron: 'M8.59,16.58L13.17,12L8.59,7.41L10,6L16,12L10,18L8.59,16.58Z',
};

/* Home Assistant components this page is built from. Every one of them is OPTIONAL:
 * the list is what we wait for, not what we demand. */
const HA_ELEMENTS = [
  'ha-card',
  // Row elements: the md pair up to 2026.10 (2026.11 removed it), the ha-list-* trio
  // from then on. The generation a given Home Assistant lacks simply never defines; its
  // whenDefined then never settles, which the non-blocking warm-up tolerates.
  'ha-md-list',
  'ha-md-list-item',
  'ha-list-base',
  'ha-list-item-base',
  'ha-list-item-button',
  'ha-svg-icon',
  'ha-icon-next',
  'ha-icon-button',
  'ha-alert',
  'ha-button',
  'ha-dialog',
  // Settings-card editors: a switch is common enough to be worth waiting for, and
  // the converter-options/diagnostic groups and every composite row collapse behind
  // ha-expansion-panel, so it earns the same late-upgrade treatment as the rest.
  'ha-switch',
  'ha-expansion-panel',
  // Form furniture. Every control the operator types into is one of HA's own, because
  // a hand-rolled input hosted in HA's row component is exactly what broke on a phone:
  // the trailing slot took the whole row and the label collapsed to nothing.
  'ha-form',
  'ha-settings-row',
  'ha-select',
  'ha-list-item',
  'ha-textfield',
  'hass-subpage',
];

/* The page chrome. Present when the operator arrives from Devices & Services, absent
 * on a cold load straight onto the panel URL. */
const CHROME = 'hass-subpage';


/* Matches the backend's own ring buffer, so the view can never claim more history
 * than z2m/logs is able to replay after a reload. */
const LOG_MAX = 300;

const LOG_LEVELS = ['error', 'warning', 'info', 'debug'];

const PAIR_OPEN_SECONDS = 254;
const PAIR_LOG_MAX = 200;
// Longest text a reading tile shows before it is trimmed and the rest moves to the
// tooltip. Numbers never reach this; converters that pack a structure into one
// state do, and HA truncates those at 255 characters anyway.
const SENS_TEXT_MAX = 28;

const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );

/**
 * Straighten what a phone keyboard curls.
 *
 * iOS and Android substitute typographic punctuation as you type, so a name
 * entered on a phone arrives as "Isabel\u2019s Lamp" while the same name typed on a
 * desktop is "Isabel's Lamp". That single invisible difference forks in three
 * places at once: Zigbee2MQTT keys the MQTT topic AND its state cache on the
 * string, Home Assistant slugifies it into entity ids (isabels_ versus
 * isabel_s_), and a name that matches an area creates a SECOND area rather than
 * joining the existing one. Normalising on the way in is the only cheap moment.
 *
 * Non-breaking spaces are included because they are invisible in a name field and
 * survive into topics, where they are impossible to spot afterwards.
 */
const typedName = (s) =>
  String(s ?? '')
    .replace(/[\u2018\u2019\u201a\u201b\u02bc\u2032]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f\u2033]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[\u00a0\u2007\u202f]/g, ' ')
    .trim();

/** `.path` is assigned as a JS property during hydration; markup carries data-* only. */
const icon = (path, slot = 'start') =>
  `<ha-svg-icon${slot ? ` slot="${slot}"` : ''} data-path="${path}"></ha-svg-icon>`;

/**
 * Which row elements this Home Assistant ships. Up to 2026.10 that is ha-md-list /
 * ha-md-list-item; 2026.11 removed them in favour of ha-list-base with
 * ha-list-item-button (clickable rows) and ha-list-item-base (static rows). Both
 * generations take the same slots (start, headline, supporting-text, end), so the row
 * template below is shared and only the tag and the click wiring differ.
 *
 * The md rows win for as long as their element is defined, so 2026.10 renders exactly
 * as before. The new rows take over once the md element is absent and
 * ha-list-item-button is defined, which on 2026.11 is always (its own sidebar is built
 * from it). With neither defined yet -- a cold load -- the md tags are emitted and
 * upgrade when they arrive, as they always did.
 */
const rowsNew = () =>
  !customElements.get('ha-md-list-item') && !!customElements.get('ha-list-item-button');

/**
 * One HA list row. `href` produces a real link row -- HA's own tables then do the
 * work; `go` navigates inside the panel; `act` fires a command. A row that carries
 * its own button must not itself be a button, so `end` suppresses that.
 */
const row = (o) => {
  // `tap` marks a row whose own click is handled in JS (a device row, say). It still
  // has to be a button row, or HA renders it as inert text: no ripple, no focus
  // ring, no keyboard activation.
  const hook = o.href
    ? ''
    : o.go
      ? ` data-go="${esc(o.go)}"`
      : o.act && o.end === undefined
        ? ` data-act="${esc(o.act)}"`
        : '';
  const clickable = !!(o.href || hook || o.tap);
  const end =
    o.end !== undefined
      ? o.end
      : o.href || o.go || o.act || o.tap
        ? '<ha-icon-next slot="end"></ha-icon-next>'
        : '';
  const next = rowsNew();
  const tag = !next ? 'ha-md-list-item' : clickable ? 'ha-list-item-button' : 'ha-list-item-base';
  let attrs;
  if (next) {
    // Without ha-list-base nothing gives the row its roving tabindex, so a clickable
    // row carries its own and _wire() answers Enter and Space for it.
    attrs =
      (o.href ? ` href="${esc(o.href)}"` : '') +
      hook +
      (clickable && !customElements.get('ha-list-base') ? ' tabindex="0" data-kbd' : '');
  } else {
    attrs = o.href
      ? ` type="link" href="${esc(o.href)}"`
      : hook
        ? ` type="button"${hook}`
        : o.tap
          ? ' type="button"'
          : '';
  }
  return `
      <${tag}${attrs}${o.data || ''}>
        ${o.icon ? icon(o.icon) : ''}
        <div slot="headline">${o.headline}</div>
        ${o.text ? `<div slot="supporting-text">${o.text}</div>` : ''}
        ${end}
      </${tag}>`;
};

/**
 * HA's own list container when it is defined, otherwise a neutral role="list"
 * wrapper. The container is only layout and semantics, so this substitution costs
 * nothing: the ROWS stay genuine HA row elements, which is where the visual identity
 * lives. On a cold panel load this is the one element that is reliably missing while
 * its own rows are present.
 */
const list = (rows) => {
  const tag = rowsNew() ? 'ha-list-base' : 'ha-md-list';
  return customElements.get(tag)
    ? `<${tag}>${rows}</${tag}>`
    : `<div role="list" class="mdlist">${rows}</div>`;
};

/**
 * Choices for an ha-select. Current HA builds the menu from an `options` property (it
 * is a Web Awesome dropdown that only recognises its own ha-dropdown-item children,
 * so slotted ha-list-item rows are never selectable there), while an older Material
 * ha-select reads slotted ha-list-item children. The markup carries both: the
 * children from selectItems() and the JSON attribute _wire() turns into the property.
 */
const selectItems = (opts) =>
  opts
    .map(
      (o) =>
        `<ha-list-item${o.disabled ? ' disabled' : ''} value="${esc(o.value)}">${esc(o.label)}</ha-list-item>`
    )
    .join('');
const selectOptions = (opts) => ` data-options="${esc(JSON.stringify(opts))}"`;

/** Zigbee2MQTT publishes -1 for "never asked the OTA index". That is not a version. */
const fwVersion = (v) =>
  v === null || v === undefined || String(v) === '-1' ? '\u2014' : esc(String(v));

/**
 * Plain English for the Zigbee cluster names, which are the vocabulary of binding and
 * reporting and are otherwise unreadable.
 *
 * The identifier is always shown as well: it is what Zigbee2MQTT, the device's own
 * documentation and every forum post use, so hiding it would make the screen harder
 * to act on, not easier.
 */
const CLUSTER_NAMES = {
  genOnOff: 'On/off',
  genLevelCtrl: 'Brightness',
  genScenes: 'Scenes',
  genGroups: 'Groups',
  genIdentify: 'Identify',
  genPowerCfg: 'Battery and power',
  genBasic: 'Device information',
  genOta: 'Firmware updates',
  lightingColorCtrl: 'Colour',
  closuresWindowCovering: 'Covers',
  closuresDoorLock: 'Locks',
  hvacThermostat: 'Thermostat',
  hvacFanCtrl: 'Fan',
  msIlluminanceMeasurement: 'Light level',
  msTemperatureMeasurement: 'Temperature',
  msRelativeHumidity: 'Humidity',
  msPressureMeasurement: 'Pressure',
  msOccupancySensing: 'Occupancy',
  msSoilMoisture: 'Soil moisture',
  msCO2: 'CO\u2082',
  ssIasZone: 'Alarms',
  seMetering: 'Energy metering',
  haElectricalMeasurement: 'Electrical measurement',
  touchlink: 'Touchlink',
};

/** A cluster as the operator should read it: what it does, and what it is called. */
const clusterLabel = (c) => {
  const friendly = CLUSTER_NAMES[c];
  return friendly ? `${friendly} (${c})` : c;
};

const card = (body, cls = 'nav-card') =>
  `<ha-card class="${cls}"><div class="card-content">${body}</div></ha-card>`;

const rowButton = (label, act, appearance = 'plain') =>
  `<ha-button appearance="${appearance}" size="s" slot="end" data-act="${esc(act)}">${esc(
    label
  )}</ha-button>`;

/* Response-time wording. The panel never says "latency", "p95" or "round trip":
 * "typical" is the middle value (p50) and "worst" is the largest one seen. */
const LAT_WINDOWS = [
  { key: '1h', label: 'Last hour', phrase: 'the last hour', ago: 'an hour ago', sec: 3600 },
  { key: '24h', label: '24 hours', phrase: 'the last 24 hours', ago: '24 hours ago', sec: 86400 },
  { key: '7d', label: '7 days', phrase: 'the last 7 days', ago: '7 days ago', sec: 604800 },
  { key: '14d', label: '14 days', phrase: 'the last 14 days', ago: '14 days ago', sec: 1209600 },
];
const latWindow = (key) => LAT_WINDOWS.find((w) => w.key === key) || LAT_WINDOWS[1];

/* Diagnostics visuals. Small inline SVGs painted with currentColor and the theme's own
 * variables, so every theme and both colour schemes carry them. Shape always repeats
 * what colour says: attention is a ring with "!" (amber), worth a look a ring with "i"
 * (neutral), fine a ring with a tick (green, only in the headline and the stops). */
const DG_LABEL = { attn: 'Needs attention', look: 'Worth a look', ok: 'Fine', none: 'Not measured yet' };
const DG_MARK = {
  attn: '<path d="M12 7v6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><circle cx="12" cy="16.6" r="1.3" fill="currentColor"/>',
  look: '<circle cx="12" cy="7.9" r="1.3" fill="currentColor"/><path d="M12 11v6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
  none: '<path d="M8 12h8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
  ok: '<path d="M7.6 12.3l3 3 5.8-6.2" stroke="currentColor" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
};
/** `label` true gives the glyph its own text alternative; rows name themselves instead. */
const dgGlyph = (kind, size, label) => `<svg class="dg-g ${kind}${size ? ` ${size}` : ''}" viewBox="0 0 24 24"${
  label ? ` role="img" aria-label="${DG_LABEL[kind]}"` : ' aria-hidden="true"'
}><circle cx="12" cy="12" r="10" class="dg-gf"/><circle cx="12" cy="12" r="10" class="dg-gr"/>${DG_MARK[kind]}</svg>`;

/** Four rising bars; `n` filled ones (1 is weak). Nothing when the signal is unknown. */
const dgBars = (n, weak) => (n === null || n === undefined ? '' : `<svg class="dg-bars${weak ? ' weak' : ''}" viewBox="0 0 20 16" aria-hidden="true">${
  [0, 1, 2, 3].map((i) => `<rect class="${i < n ? 'f' : ''}" x="${i * 5}" y="${12 - i * 4}" width="3.4" height="${4 + i * 4}" rx="1"/>`).join('')
}</svg>`);

/** One cell per slot of a timeline string: '.' nothing heard, 'o' ordinary, 'x' trouble. */
const dgCells = (s, h) => {
  const n = s.length;
  if (!n) return '';
  const W = 238;
  const gap = n > 48 ? 1 : 2;
  const cw = (W - gap * (n - 1)) / n;
  const sq = Math.min(cw, h * 0.5);
  const out = [];
  for (let i = 0; i < n; i++) {
    const c = s[i];
    const x = (i * (cw + gap) + (cw - sq) / 2).toFixed(2);
    if (c === 'x') {
      out.push(`<rect class="t" x="${(i * (cw + gap) + (cw - Math.min(cw, 7)) / 2).toFixed(2)}" y="0" width="${Math.min(cw, 7).toFixed(2)}" height="${h}" rx="2"/>`);
    } else if (c === 'o') {
      out.push(`<rect class="o" x="${x}" y="${((h - sq) / 2).toFixed(2)}" width="${sq.toFixed(2)}" height="${sq.toFixed(2)}" rx="2"/>`);
    } else {
      out.push(`<rect class="n" x="${x}" y="${((h - sq) / 2 + 0.5).toFixed(2)}" width="${(sq - 1).toFixed(2)}" height="${(sq - 1).toFixed(2)}" rx="2"/>`);
    }
  }
  return `<svg class="dg-cells" viewBox="0 0 ${W} ${h}" preserveAspectRatio="none" style="height:${h}px" aria-hidden="true">${out.join('')}</svg>`;
};

/** Devices in trouble per slot: amber bars, a dim dash where there is none. */
const dgFleet = (trouble) => {
  const n = trouble.length;
  if (!n) return '';
  const W = 238;
  const H = 22;
  const gap = n > 48 ? 1 : 2;
  const cw = (W - gap * (n - 1)) / n;
  const max = Math.max(1, ...trouble);
  return `<svg class="dg-cells fleet" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="height:${H}px" aria-hidden="true">${
    trouble.map((v, i) => {
      const x = (i * (cw + gap)).toFixed(2);
      const hh = v > 0 ? 4 + (v / max) * (H - 4) : 2;
      return `<rect class="${v > 0 ? 't' : 'n'}" x="${x}" y="${(H - hh).toFixed(2)}" width="${cw.toFixed(2)}" height="${hh.toFixed(2)}" rx="1.5"/>`;
    }).join('')}</svg>`;
};

/** A 44 px bar that is full at 10 %. */
const dgLostBar = (pct, hot) => {
  const w = pct < 0.05 ? 0 : Math.max(3, Math.min(1, pct / 10) * 44);
  return `<svg class="dg-lb${hot ? ' hot' : ''}" width="44" height="8" viewBox="0 0 44 8" aria-hidden="true"><rect class="tr" width="44" height="8" rx="4"/>${
    w ? `<rect class="fl" width="${w.toFixed(1)}" height="8" rx="4"/>` : ''}</svg>`;
};

/** The Diagnostics screen's three stops, in the order they are walked. */
const DG_STOPS = ['devices', 'relays', 'system'];
const DG_SIGNAL = [null, 'weak', 'fair', 'good', 'strong'];
const dgPct = (v) => `${Math.round(v * 10) / 10}%`;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many || `${one}s`}`;

/** A finite number, or null. A missing figure must never turn into a zero. */
const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Milliseconds as a person reads them: "38 ms", "1.2 s". Null when unknown. */
const fmtMs = (v) => {
  const n = num(v);
  if (n === null || n < 0) return null;
  if (n < 1) return 'under 1 ms';
  if (n < 999.5) return `${Math.round(n)} ms`;
  if (n < 9950) return `${Math.round(n / 100) / 10} s`;
  return `${Math.round(n / 1000)} s`;
};

const timesText = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);

/** "every five minutes", for the background-check sentence. */
const latEvery = (sec) => {
  const m = Math.max(1, Math.round((num(sec) || 300) / 60));
  const words = { 1: 'minute', 2: 'two minutes', 3: 'three minutes', 5: 'five minutes',
    10: 'ten minutes', 15: 'fifteen minutes', 30: 'half an hour', 60: 'hour' };
  return `every ${words[m] || `${m} minutes`}`;
};

/** What a failed test message says, without the error codes. */
const LAT_ERRORS = {
  no_route: 'no route found',
  no_ack: 'not acknowledged',
  expired: 'waited too long in the queue',
  busy: 'the radio was busy',
};

/* What each kind of failed command means and the first thing to try, in everyday words.
 * Wording adapted from the SMLIGHT ZeroStack diagnostics catalogue (Apache-2.0). Keys are
 * the backend's rt.errors buckets; anything else is read as "other". */
const LAT_FAIL_HELP = {
  timeout: {
    meaning: 'The device never answered, even though the message was sent.',
    mains: 'Check that it has power and is not too far from the coordinator; a plug-in repeater halfway between them often fixes it.',
    battery: 'Check its battery and wake it by pressing its button; if it keeps happening, re-pair it close to a plugged-in device.',
  },
  no_route: {
    meaning: 'The coordinator could not find a path to the device, so the message never left.',
    mains: 'Make sure it and the plugged-in devices around it have power; if they do, add a plug-in repeater nearby to close the gap.',
    battery: 'Check its battery and wake it with its button; if that does not help, re-pair it close to a plugged-in device.',
  },
  no_ack: {
    meaning: 'The next device on its path did not confirm that it heard the message.',
    mains: 'The neighbour it talks through is not hearing it well, so add or move a plug-in repeater between them.',
    battery: 'The plugged-in neighbour it talks through is not hearing it well, so put a plug-in repeater close to where it lives or re-pair it next to one.',
  },
  expired: {
    meaning: 'The message waited for the device to wake up and collect it, but it never did.',
    mains: 'A plugged-in device should always be awake, so check that it has power and signal, then switch it off and on again.',
    battery: 'It is not waking to collect messages, so check the battery and re-pair it close to where it lives.',
  },
  busy: {
    meaning: 'The coordinator\u2019s radio was too busy to send the message, usually because of radio noise or heavy traffic.',
    mains: 'This is about the coordinator, not this device, and it affects other devices too, so look at the channel scan on the Diagnostics page.',
    battery: 'This is about the coordinator, not this device, and it affects other devices too, so look at the channel scan on the Diagnostics page.',
  },
  other: {
    meaning: 'The message failed for a reason the coordinator did not name.',
    mains: 'Check that it has power and signal, and switch it off and on again if it keeps failing.',
    battery: 'Check its battery and wake it with its button; if it keeps failing, re-pair it close to where it lives.',
  },
};

const LAT_MISSING = 'This version of the Zigbee integration cannot measure response times yet. '
  + 'Update it to see them here.';

/* Exposes of these types are already represented by an HA entity on the Controls
 * card, so their whole feature subtree is invisible to the Settings classifier
 * (§3.2.1): a plain Set stays a constant-time lookup instead of an array scan on
 * every device page render. */
/* light gets narrower treatment (§2.1 amendment): only these five feature
 * names are excluded from Settings; the composite's other features (e.g.
 * `color_temp_startup`) are ordinary Settings rows, one level up. */
const SETTINGS_CONTROL_TYPES = new Set(['switch', 'lock', 'cover', 'climate', 'fan']);
const LIGHT_CONTROL_FEATURES = new Set(['state', 'brightness', 'color_temp', 'color_xy', 'color_hs']);

/**
 * Zigbee2MQTT hands a converter-authored setting a label by titlecasing the raw
 * property (`DimmingSpeedUpRemote`), while a hand-written one already reads as a
 * sentence ("Energy reset"). This only touches the first kind: a label with no
 * spaces but an interior capital is split before each capital, every word but the
 * first is lowercased, and a run that is ALL CAPS (an acronym) is left alone.
 */
const deCamel = (s) => {
  const str = String(s || '');
  if (!str || /\s/.test(str) || !/[A-Z]/.test(str.slice(1))) return str;
  const words = str
    .replace(/([a-z0-9])([A-Z])/g, '$1\u0000$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1\u0000$2')
    .split('\u0000');
  return words
    .map((w, i) => {
      if (/^[A-Z]+$/.test(w)) return w;
      return i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w.toLowerCase();
    })
    .join(' ');
};

/**
 * One button, gated the same way as every other settings editor: HA's own
 * component when it is registered, a plain button when it is not.
 */
const ctlButton = (label, attrs, appearance) =>
  customElements.get('ha-button')
    ? `<ha-button appearance="${appearance || 'plain'}" size="s"${attrs || ''}>${esc(
        label
      )}</ha-button>`
    : `<button type="button" class="fallback-btn"${attrs || ''}>${esc(label)}</button>`;

/** Chip text and colour class for every write/value state that is not silence. */
const SETTINGS_CHIP = {
  notread: ['Not read yet', ''],
  notreported: ['Not reported yet', ''],
  writeonly: ['Write only', ''],
  pending: ['Sending\u2026', ''],
  confirmed: ['Saved', 'ok'],
  sent: ['Sent', 'ok'],
  queued: ['At next wake-up', 'warn'],
  unconfirmed: ['No reply', 'warn'],
  failed: ['Failed', 'off'],
};

/* --------------------------------------------------------- light: colour math */
//
// Every function below is normative from the light/colour specification's §4.8:
// the anchors, the matrices, and the gamma constants are copied verbatim, not
// approximated. Kept as plain functions (not methods) because none of them
// touch panel state -- they are exercised through the rendered swatches, hex
// readouts and write payloads the same way the rest of this file is tested.

const clamp255 = (n) => Math.max(0, Math.min(255, Math.round(n)));

const hexToRgb = (hex) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return { r: 0, g: 0, b: 0 };
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
};
const rgbToHex = (r, g, b) =>
  `#${[r, g, b].map((c) => clamp255(c).toString(16).padStart(2, '0')).join('')}`;

/** HSV with h in 0-360, s/v in 0-1; returns 0-255 channels. */
const hsvToRgb = (h, s, v) => {
  const hue = ((h % 360) + 360) % 360;
  const c = v * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = v - c;
  const [r, g, b] =
    hue < 60 ? [c, x, 0]
    : hue < 120 ? [x, c, 0]
    : hue < 180 ? [0, c, x]
    : hue < 240 ? [0, x, c]
    : hue < 300 ? [x, 0, c]
    : [c, 0, x];
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
};
const rgbToHsv = (r, g, b) => {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = 60 * (((gn - bn) / d) % 6);
    else if (max === gn) h = 60 * ((bn - rn) / d + 2);
    else h = 60 * ((rn - gn) / d + 4);
  }
  if (h < 0) h += 360;
  return { h, s: max === 0 ? 0 : d / max, v: max };
};
const hsToHex = (hue, sat) => {
  const rgb = hsvToRgb(hue, (sat || 0) / 100, 1);
  return rgbToHex(rgb.r, rgb.g, rgb.b);
};

const gammaEncode = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const gammaDecode = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** xy -> RGB (displaying xy-mode state): Y=1, sRGB D65 matrix, negatives
 * clamped to 0, scaled so the max channel is 1, then gamma-encoded. No
 * per-vendor gamut: the bulb's own clamping is what the echo shows. */
const xyToRgb = (x, y) => {
  if (!y) return { r: 0, g: 0, b: 0 };
  const X = x / y;
  const Y = 1;
  const Z = (1 - x - y) / y;
  let r = Math.max(0, 3.2406 * X - 1.5372 * Y - 0.4986 * Z);
  let g = Math.max(0, -0.9689 * X + 1.8758 * Y + 0.0415 * Z);
  let b = Math.max(0, 0.0557 * X - 0.204 * Y + 1.057 * Z);
  const max = Math.max(r, g, b, 1e-9);
  r /= max;
  g /= max;
  b /= max;
  return { r: clamp255(gammaEncode(r) * 255), g: clamp255(gammaEncode(g) * 255), b: clamp255(gammaEncode(b) * 255) };
};
const xyToHex = (x, y) => {
  const rgb = xyToRgb(x, y);
  return rgbToHex(rgb.r, rgb.g, rgb.b);
};

/** hs -> xy, for writing to xy-only bulbs: hsv -> sRGB -> linear -> XYZ -> xy,
 * rounded to 4 decimals. */
const hsToXy = (hue, sat) => {
  const rgb = hsvToRgb(hue, (sat || 0) / 100, 1);
  const r = gammaDecode(rgb.r / 255);
  const g = gammaDecode(rgb.g / 255);
  const b = gammaDecode(rgb.b / 255);
  const X = 0.4124 * r + 0.3576 * g + 0.1805 * b;
  const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const Z = 0.0193 * r + 0.1192 * g + 0.9505 * b;
  const sum = X + Y + Z || 1e-9;
  return { x: Math.round((X / sum) * 10000) / 10000, y: Math.round((Y / sum) * 10000) / 10000 };
};

/** Kelvin -> RGB, two piecewise-linear tables (§4.8). `swatchRGB` is the
 * honest blackbody chromaticity; `trackRGB` matches it up to 5000 K, then
 * bends toward a cool direction cue that real bulb light does not actually
 * reach. Deliberate, and the two tables must stay separate. */
const KELVIN_SWATCH_STOPS = [
  [2000, '#ff890e'], [2200, '#ff9227'], [2700, '#ffa757'], [3000, '#ffb16e'],
  [3500, '#ffc18d'], [4000, '#ffcea6'], [4500, '#ffdabb'], [5000, '#ffe4ce'],
  [5500, '#ffedde'], [6500, '#fffefa'],
];
const KELVIN_TRACK_STOPS = [
  [2000, '#ff890e'], [2200, '#ff9227'], [2700, '#ffa757'], [3000, '#ffb16e'],
  [3500, '#ffc18d'], [4000, '#ffcea6'], [4500, '#ffdabb'], [5000, '#ffe4ce'],
  [5500, '#f4e5de'], [6000, '#e8e5ef'], [6500, '#dde6ff'],
];
/**
 * Interpolated in MIRED space, not kelvin space: the whole point of this
 * track is "mired-linear, not kelvin-linear" (§4.6), and a table walked in
 * kelvin would reintroduce exactly the non-perceptual spacing that decision
 * exists to avoid. Anchors are still labelled by kelvin (the table above,
 * and every caller) because kelvin is what the operator reads.
 */
const interpKelvinStops = (stops, kelvin) => {
  const mired = 1e6 / kelvin;
  const first = stops[0];
  if (mired >= 1e6 / first[0]) return hexToRgb(first[1]);
  const last = stops[stops.length - 1];
  if (mired <= 1e6 / last[0]) return hexToRgb(last[1]);
  for (let i = 1; i < stops.length; i += 1) {
    const [k1, hex1] = stops[i - 1];
    const [k2, hex2] = stops[i];
    const m1 = 1e6 / k1;
    const m2 = 1e6 / k2;
    if (mired < m2) continue;
    const t = (m1 - mired) / (m1 - m2);
    const c1 = hexToRgb(hex1);
    const c2 = hexToRgb(hex2);
    return { r: c1.r + (c2.r - c1.r) * t, g: c1.g + (c2.g - c1.g) * t, b: c1.b + (c2.b - c1.b) * t };
  }
  return hexToRgb(last[1]);
};
const swatchRGB = (kelvin) => interpKelvinStops(KELVIN_SWATCH_STOPS, kelvin);
const trackRGB = (kelvin) => interpKelvinStops(KELVIN_TRACK_STOPS, kelvin);
const swatchHex = (kelvin) => {
  const c = swatchRGB(kelvin);
  return rgbToHex(c.r, c.g, c.b);
};

/** Display kelvin rounds to the nearest 100; writes stay exact mireds. */
const miredToKelvinDisplay = (mired) => Math.round(1e6 / mired / 100) * 100;
const kelvinToMired = (kelvin) => Math.round(1e6 / kelvin);

/** Hue names (§4.8), for the state line, aria text, adjusted chips, and the
 * L editor's meta fallback. Saturation under 15 always reads White. */
const HUE_NAME_RANGES = [
  [345, 360, 'Red'], [0, 15, 'Red'], [15, 40, 'Orange'], [40, 70, 'Yellow'],
  [70, 150, 'Green'], [150, 200, 'Cyan'], [200, 255, 'Blue'], [255, 290, 'Purple'],
  [290, 330, 'Magenta'], [330, 345, 'Pink'],
];
const hueName = (hue, sat) => {
  if (sat !== undefined && sat !== null && sat < 15) return 'White';
  const h = ((Number(hue) % 360) + 360) % 360;
  const hit = HUE_NAME_RANGES.find(([lo, hi]) => h >= lo && h < hi);
  return hit ? hit[2] : 'Red';
};

/** Brightness wire<->display (§4.4), roundtrip-stable at 25/50/75/100. */
const brightnessMax = (expose) => (expose && expose.value_max !== undefined ? expose.value_max : 254);
const brightnessToPct = (wire, max) => Math.max(1, Math.round((wire / max) * 100));
const pctToBrightness = (pct, max) => Math.max(1, Math.min(max, Math.round((pct * max) / 100)));
const BRIGHTNESS_CHIPS = [25, 50, 75, 100];

/** Temperature position<->mired (§4.6): position space is 0-1000, warm at 0. */
const tempPositionToMired = (pos, min, max) => Math.round(max + (min - max) * (pos / 1000));
const miredToTempPosition = (mired, min, max) => Math.round(((mired - max) / (min - max)) * 1000);

/** Curated commercial temperature presets (§4.6), independent of whatever a
 * converter's own `presets` array happens to call warm/cool. */
const TEMP_CHIPS = [
  { name: 'Candle', kelvin: 2000, dot: '#ff890e' },
  { name: 'Warm', kelvin: 2700, dot: '#ffa757' },
  { name: 'Neutral', kelvin: 4000, dot: '#ffcea6' },
  { name: 'Cool', kelvin: 5000, dot: '#ffe4ce' },
  { name: 'Daylight', kelvin: 6500, dot: '#dde6ff' },
];

/** The nine canonical Inovelli LED-colour detents (§5.2), independent of a
 * row's own `presets` array (which supplies names, not the detent points). */
const L_DETENTS = [0, 21, 42, 85, 127, 170, 212, 234, 255];
const l255ToDeg = (v) => (v / 255) * 360;

/** Capitalizes the first letter only: converter preset names arrive lowercase
 * ("coolest", "cool"), and this is what "sentence-cased" (§5.1/§5.3) means for
 * a single word. Never forces the rest lower, so an embedded acronym survives. */
const sentenceCase = (s) => {
  const str = String(s || '');
  return str ? str.charAt(0).toUpperCase() + str.slice(1) : str;
};

/** Editor M's wire encoding (§6.3), verbatim from the expose description:
 * 1-60 seconds; 61-120 minutes (v-60); 121-254 hours (v-120); 255 indefinite. */
const DURATION_UNITS = ['Seconds', 'Minutes', 'Hours', 'Forever'];
const durationDecode = (wire) => {
  const v = Number(wire);
  if (v === 255) return { unit: 'Forever', val: 0 };
  if (v >= 61 && v <= 120) return { unit: 'Minutes', val: v - 60 };
  if (v >= 121 && v <= 254) return { unit: 'Hours', val: v - 120 };
  return { unit: 'Seconds', val: Math.max(0, v) };
};
const durationEncode = (unit, val) => {
  const n = Math.max(0, Math.round(Number(val) || 0));
  if (unit === 'Forever') return 255;
  if (unit === 'Minutes') return 60 + n;
  if (unit === 'Hours') return 120 + n;
  return n;
};
const durationHuman = (wire) => {
  const v = Number(wire);
  if (v === 255) return 'until cleared';
  const { unit, val } = durationDecode(v);
  if (unit === 'Hours') return `${val} h`;
  if (unit === 'Minutes') return `${val} min`;
  return `${val} s`;
};
const durationBounds = (unit) => (unit === 'Hours' ? { min: 1, max: 134 } : { min: 1, max: 60 });

/* The coordinator board's own entities, owned by the smlight integration. Hardcoded
 * ids on purpose: this panel manages one household's mesh, and the card simply skips
 * whatever Home Assistant does not currently provide. */
const COORD_HOST = 'The SLZB coordinator at 192.168.1.104';
const COORD_SENSORS = [
  ['sensor.z_coordinator_core_chip_temp', 'Core chip temp'],
  ['sensor.z_coordinator_zigbee_chip_temp', 'Zigbee chip temp'],
  ['sensor.z_coordinator_zigbee_chip_temp_2', 'Zigbee chip temp 2'],
  ['sensor.z_coordinator_core_uptime', 'Core uptime'],
  ['sensor.z_coordinator_zigbee_uptime', 'Zigbee uptime'],
  ['sensor.z_coordinator_ram_usage', 'RAM usage'],
];
/* The coordinator card shows its chip temperatures in Celsius regardless of the
 * household's unit system: these are electronics thermals read against datasheet
 * limits quoted in C, and the operator asked for C here specifically, without
 * re-uniting the entities across the rest of Home Assistant. */
const COORD_CELSIUS = new Set(COORD_SENSORS.map(([eid]) => eid).filter((e) => e.includes('_temp')));
const COORD_BINARY = [
  ['binary_sensor.z_coordinator_ethernet', 'Ethernet'],
  ['binary_sensor.z_coordinator_internet', 'Internet'],
];
const COORD_MODE = 'sensor.z_coordinator_connection_mode';
const COORD_FIRMWARE = [
  ['update.z_coordinator_core_firmware', 'Core firmware'],
  ['update.z_coordinator_zigbee_firmware', 'Zigbee firmware'],
  ['update.z_coordinator_z_wave_firmware', 'Z-Wave firmware'],
];
const COORD_SWITCHES = [
  ['switch.z_coordinator_disable_leds', 'Disable LEDs'],
  ['switch.z_coordinator_led_night_mode', 'LED night mode'],
];

/** This panel's own root, and the page above it: the integration's own page, where
 * the panel is opened from Settings. Back from the dashboard lands there when the
 * browser has no earlier entry to go back to. */
const ROUTE_BASE = '/z2m';
const INTEGRATION_PAGE = '/config/integrations/integration/z2m';
/** Marks the history entry the pairing dialog pushed. Deliberately not `dialog`, the
 * key Home Assistant's own dialog manager owns. */
const DIALOG_MARK = 'z2mDialog';

/** What the panel last saw, kept in this browser so a page opened while Home
 * Assistant is unreachable still shows the mesh. */
const CACHE_KEY = 'z2m-panel:last-known';
const CACHE_VERSION = 1;
const CACHE_WRITE_MS = 2000;
/** How long to wait for the first answer before saying so. */
const WAIT_NOTICE_MS = 4000;

/**
 * Navigate the way Home Assistant's own `navigate()` does, for hosts that do not hand
 * the panel that function: the same history entry (`from` is the page it was opened
 * from, which is what its Back logic reads; a replace keeps it) and then the
 * `location-changed` event its router listens for.
 */
function navigateHa(path, { replace = false, data } = {}) {
  const current = history.state || {};
  let state;
  if (replace) {
    const kept = current.root ? { root: true } : data;
    state = current.from === undefined ? kept || null : { ...kept, from: current.from };
  } else {
    state = { ...data, from: window.location.pathname };
  }
  if (replace) history.replaceState(state, '', path);
  else history.pushState(state, '', path);
  window.dispatchEvent(new CustomEvent('location-changed', { detail: { replace } }));
}

/* Panel routing (round 2). Every top-level view maps to one path segment under
 * this panel's own /z2m root, so the browser's address bar -- and its
 * Back/Forward buttons -- walk the same history a tap through the UI would.
 * `options` keeps its internal view name (it is what _bodyFor's switch and
 * every existing `_go({name:'options'})` call already say) but is addressed
 * as /z2m/settings: "Options" is the page title, "Settings" is what belongs
 * in a URL that now sits next to a per-device Settings card of its own. */
const ROUTE_PATH = {
  dashboard: () => '',
  devices: () => 'devices',
  device: (v) => `device/${encodeURIComponent(v.ieee)}`,
  groups: () => 'groups',
  group: (v) => `group/${encodeURIComponent(v.group)}`,
  map: () => 'map',
  diagnostics: (v) => (v.stop && v.stop !== 'devices' ? `diagnostics/${v.stop}` : 'diagnostics'),
  options: () => 'settings',
  logs: () => 'logs',
  ota: () => 'ota',
  network: () => 'network',
  binds: (v) => `binds/${encodeURIComponent(v.ieee)}`,
  bindsall: () => 'bindsall',
};

class Z2MPanel extends HTMLElement {
  constructor() {
    super();
    this._view = { name: 'dashboard' };
    this._summary = null;
    this._devices = [];
    this._groups = [];
    this._feedErrors = { info: null, devices: null, groups: null };
    this._feedVersions = { info: 0, devices: 0, groups: 0 };
    this._feedRequests = { info: 0, devices: 0, groups: 0 };
    // Which feeds have answered in THIS session. What is on screen before that may
    // have come from the last session's cache and is not to be presented as live.
    this._live = { info: false, devices: false, groups: false };
    this._pendingScroll = null;
    this._filter = '';
    // Recorded on every keystroke in the devices search box (§5.2): the source of
    // truth for the caret when a real push forces a full re-render mid-word, since
    // a freshly focused web-component host's own selectionStart cannot be trusted.
    this._filterCaret = null;
    // Same idea, for the Settings card's own filter box (§3.6).
    this._setFilterCaret = null;
    // Group writes report locally: a refused rename must not blank the dashboard.
    this._groupError = null;
    this._groupNotice = null;
    this._busy = false;
    this._subs = {};
    this._logs = [];
    this._logMin = 'all';
    this._logPinned = true;
    this._logTimer = null;
    this._resetMap();
    this._resetPairing();
    this._resetBinds();

    // Settings card (§3): state values arrive over z2m/device/state/subscribe and
    // are never baked into _markup (§1) -- everything below is keyed by ieee and
    // patched onto the page by _syncSettings, never rendered into the page string.
    this._settingsState = {}; // ieee -> merged property map from the state mirror
    // ieee -> a message, while the devstate subscribe promise is rejected: the
    // light block's own card-scoped feed alert and degraded path (§4.10).
    this._deviceStateError = {};
    // ieee -> { n -> {phase, message, token} }: the light block's own write
    // lifecycle (§4.9), separate from Settings' because the block shows one
    // chip per block, not one per control.
    this._lightWrite = {};
    this._lightCache = {}; // ieee -> { n -> last-painted block HTML }, for _syncLight's diff
    this._lightUI = {}; // ieee -> { n -> {editing: 'bright'|'temp'|'hex'|null} }, hex/readout tap-to-edit
    this._settingsWrite = {}; // ieee -> { rowKey -> {phase, message, echoed, token} }
    this._settingsDraft = {}; // ieee -> { compositeKey -> {featureProp -> value} }
    this._settingsOpen = {}; // ieee -> { groupKey -> expanded }, kept for the session
    this._settingsFilterOpen = {}; // ieee -> Set of group keys the filter itself opened
    this._settingsConfirming = {}; // `${ieee}|${prop}` -> confirm-window timeout id
    this._settingsReading = {}; // ieee -> true while Read from device is in flight
    this._settingsCache = {}; // ieee -> {ctl, meta} last-painted HTML, for _syncSettings' diff
    this._settingsListDraft = {}; // `${ieee}|${rowKey}` -> in-progress array, editor I
    // The Settings card's own filter text (§3.6). Kept apart from the devices
    // list's _filter: the two boxes are never open at once, but sharing one field
    // would make that coincidence load-bearing instead of incidental.
    this._setFilter = '';

    this._diag = {
      // The coordinator's routing table.
      checked: false,
      checking: false,
      routers: null,
      error: null,
      // Zigbee2MQTT's retained health report: { received_at, health }.
      mesh: null,
      meshLoaded: false,
      meshError: null,
      // The on-demand z2m/health_check verdict, shown as a chip.
      verify: null,
      verifying: false,
      // Channel energy scans: the saved records, and the run in flight.
      scans: null,
      scansLoaded: false,
      scansError: null,
      scanSel: null,
      scan: { running: false, confirm: false, stage: 'idle', detail: null, error: null },
    };
    this._lat = this._newLat();
    this._energyTimer = null;
    this._ticker = null;
    this._counts = '';
  }

  /**
   * Live `ha-form` state, keyed by what the form is editing.
   *
   * The form owns the operator's edits between renders -- a retained push arriving
   * mid-typing must not reset a field -- so the spec, including its `data`, outlives
   * the markup that hosts it. Keys carry the subject (`opts:<ieee>`) so moving to
   * another device is a different form, not the same one with stale values.
   */
  _formSpec(key, make) {
    if (!this._forms) this._forms = {};
    if (!this._forms[key]) this._forms[key] = make();
    return this._forms[key];
  }

  /**
   * One text field, rendered by `ha-form`.
   *
   * `ha-textfield` is NOT registered in the frontend bundle this panel loads into --
   * measured on 2026.8.3, where `customElements.get('ha-textfield')` is undefined and
   * stays that way, so a page built on it renders an empty row. `ha-form` IS
   * registered, and it brings its own text field with HA's metrics and its own
   * narrow-screen behaviour, so a one-field form is the reliable native control.
   */
  _textField(key, o) {
    const spec = this._formSpec(key, () => ({
      schema: [{ name: 'value', selector: { text: {} } }],
      data: { value: o.value || '' },
      label: () => o.label,
      helper: () => o.helper,
    }));
    spec.label = () => o.label;
    spec.helper = () => o.helper;
    // A value that arrived from the bridge replaces what is on screen only while the
    // operator has not typed into it.
    if (!spec.touched && (o.value || '') !== spec.data.value) spec.data = { value: o.value || '' };
    return `<ha-form data-form="${esc(key)}"></ha-form>`;
  }

  /* ------------------------------------------------------------- bindings */
  //
  // A bind is what makes a remote control a light directly, radio to radio, without
  // the coordinator relaying anything. Zigbee2MQTT reports binds per SOURCE ENDPOINT,
  // so that is how they are shown: an endpoint is the thing that owns a bind.

  _resetBinds() {
    this._binds = {
      ieee: null,
      loading: false,
      error: null,
      notice: null,
      // Z2M's answer to a bind can be a partial success: some clusters bound, others
      // refused. `failed` is that list, and it has to stay on screen.
      failed: [],
      clusters: null,
      binds: null,
      // The mesh-wide edge list: what controls what, in both directions.
      overview: null,
      busy: false,
    };
    this._bindsAll = {
      loading: false,
      error: null,
      data: null,
      // The overview's own create form: which device will be the source, and that
      // device's endpoint/cluster projection once it has been read.
      create: false,
      source: null,
      clusters: null,
      clustersError: null,
    };
  }

  async _openBinds(ieee) {
    const b = this._binds;
    if (b.loading) return;
    b.ieee = ieee;
    b.loading = true;
    b.error = null;
    this._render();
    try {
      const [clusters, binds, overview] = await Promise.all([
        this._call('z2m/device/clusters', { device: ieee }),
        this._call('z2m/device/binds', { device: ieee }),
        this._call('z2m/binds/overview'),
      ]);
      if (this._binds.ieee !== ieee) return;
      b.clusters = clusters;
      b.binds = binds;
      b.overview = overview;
    } catch (err) {
      if (this._binds.ieee !== ieee) return;
      b.error = this._feedMessage(err, 'Could not read this device\u2019s bindings');
    } finally {
      if (this._binds.ieee === ieee) {
        b.loading = false;
        this._render();
      }
    }
  }

  /** Re-read after a write: Z2M is the authority on what is actually bound now. */
  async _reloadBinds() {
    const ieee = this._binds.ieee;
    if (!ieee) return;
    try {
      const [clusters, binds, overview] = await Promise.all([
        this._call('z2m/device/clusters', { device: ieee }),
        this._call('z2m/device/binds', { device: ieee }),
        this._call('z2m/binds/overview'),
      ]);
      if (this._binds.ieee !== ieee) return;
      this._binds.clusters = clusters;
      this._binds.binds = binds;
      this._binds.overview = overview;
    } catch (_) {
      /* the write already reported its own outcome; a stale list is not a new error */
    }
    this._render();
  }

  async _openBindsAll() {
    const s = this._bindsAll;
    if (s.loading) return;
    s.loading = true;
    s.error = null;
    this._render();
    try {
      s.data = await this._call('z2m/binds/overview');
    } catch (err) {
      s.error = this._feedMessage(err, 'Could not read the mesh\u2019s bindings');
    } finally {
      s.loading = false;
      this._render();
    }
  }

  /** Clusters as capabilities a person can read: "On/off, Brightness". */
  _caps(clusters) {
    return (clusters || []).map((c) => CLUSTER_NAMES[c] || c).join(', ');
  }

  /** A bind target as a name, never an address, with its kind only when it matters. */
  _targetPhrase(t) {
    if (!t) return 'an unknown target';
    if (t.type === 'group') {
      if (t.default_bind_group) return 'Zigbee2MQTT\u2019s default group';
      return `${t.name || `Group ${t.id}`} (group)`;
    }
    if (t.coordinator) return 'Zigbee2MQTT';
    return `${t.name || t.ieee_address}${t.name === null ? ' (no longer on the network)' : ''}`;
  }

  /**
   * Merge raw one-cluster edges into one row per source-target pair, which is the
   * unit the operator thinks in: "the remote controls the kitchen lights", not four
   * separate cluster rows. Cluster order follows Z2M's candidate order.
   */
  _mergeEdges(edges) {
    const byKey = new Map();
    for (const e of edges) {
      const t = e.target || {};
      const tKey = t.type === 'group' ? `g:${t.id}` : `d:${t.ieee_address}:${t.endpoint}`;
      const key = `${e.source.ieee_address}|${e.source.endpoint}|${tKey}`;
      if (!byKey.has(key)) byKey.set(key, { source: e.source, target: t, clusters: [] });
      if (!byKey.get(key).clusters.includes(e.cluster)) byKey.get(key).clusters.push(e.cluster);
    }
    return [...byKey.values()];
  }

  /** Everything a bind can point at: the coordinator, a group, or another endpoint. */
  _bindTargets() {
    const self = this._binds.ieee;
    const out = [];
    (this._groups || []).forEach((g) => {
      out.push({ value: `g:${g.id}`, label: `${g.friendly_name || `Group ${g.id}`} (group)` });
    });
    this._devices.forEach((d) => {
      if (d.ieee_address === self) return;
      const eps = (d.endpoints || []).length ? d.endpoints : [1];
      const coordinator = d.type === 'Coordinator';
      eps.forEach((ep) => {
        const epId = typeof ep === 'object' ? ep.endpoint : ep;
        out.push({
          value: `d:${d.ieee_address}:${epId}`,
          label: `${d.friendly_name || d.ieee_address}${
            coordinator ? ' (coordinator)' : eps.length > 1 ? `, endpoint ${epId}` : ''
          }`,
        });
      });
    });
    return out;
  }

  _bindsView(ieee) {
    const b = this._binds;
    const d = this._dev(ieee) || {};
    if (b.error) {
      return `<ha-alert alert-type="error">${esc(b.error)}</ha-alert>` +
        card('<div class="note">Nothing was changed.</div>');
    }
    if (!b.clusters || !b.binds) {
      return card('<div class="note">Reading this device\u2019s endpoints\u2026</div>');
    }

    const endpoints = b.clusters.endpoints || [];
    const name = d.friendly_name || ieee;
    const raw = (b.binds.binds || []).map((x) => ({
      source: { ieee_address: ieee, name, endpoint: x.endpoint },
      cluster: x.cluster,
      target: x.target,
    }));
    const merged = this._mergeEdges(raw);
    const controls = merged.filter((e) => !(e.target || {}).coordinator);
    const reports = merged.filter((e) => (e.target || {}).coordinator);
    const multiEp = new Set(raw.map((e) => e.source.endpoint)).size > 1;

    // Incoming edges: who controls THIS device. Only the overview knows.
    const incoming = this._mergeEdges(
      ((b.overview || {}).edges || []).filter(
        (e) => (e.target || {}).type === 'endpoint' && e.target.ieee_address === ieee
      )
    );

    const controlRow = (e, removable) => {
      const t = e.target || {};
      const from = multiEp ? ` from endpoint ${e.source.endpoint}` : '';
      return row({
        icon: MDI.link,
        headline: `Sends ${esc(this._caps(e.clusters))} to ${esc(this._targetPhrase(t))}`,
        text: `Radio to radio${from}. Works even when Home Assistant is down.`,
        end: removable
          ? `<ha-button slot="end" appearance="plain" size="s" data-act="unbind"
               data-from="${esc(e.source.ieee_address)}"
               data-endpoint="${esc(String(e.source.endpoint))}"
               data-clusters="${esc(e.clusters.join(','))}"
               data-target="${esc(
                 t.type === 'group' ? `g:${t.id}` : `d:${t.ieee_address}:${t.endpoint}`
               )}">Remove</ha-button>`
          : undefined,
      });
    };

    const controlsCard = `<ha-card class="nav-card">
        <div class="card-header">This device controls</div>
        <div class="note">A bind sends commands straight to the other device, radio to
        radio, so it keeps working when Home Assistant is down and it responds faster.</div>
        <div class="card-content">${
          controls.length
            ? list(controls.map((e) => controlRow(e, true)).join(''))
            : '<div class="empty">Nothing yet. Add one below.</div>'
        }</div>
      </ha-card>`;

    const controlledCard = incoming.length
      ? `<ha-card class="nav-card">
          <div class="card-header">Controlled by</div>
          <div class="card-content">${list(
            incoming
              .map((e) =>
                row({
                  icon: MDI.link,
                  headline: `${esc(e.source.name || e.source.ieee_address)} sends ${esc(
                    this._caps(e.clusters)
                  )} to this device`,
                  end: `<ha-button slot="end" appearance="plain" size="s" data-act="unbind"
                          data-from="${esc(e.source.ieee_address)}"
                          data-endpoint="${esc(String(e.source.endpoint))}"
                          data-clusters="${esc(e.clusters.join(','))}"
                          data-target="d:${esc(ieee)}:${esc(String(e.target.endpoint))}"
                        >Remove</ha-button>`,
                })
              )
              .join('')
          )}</div>
        </ha-card>`
      : '';

    const reportsCard = reports.length
      ? `<ha-card class="nav-card">
          <div class="card-header">Reports to Zigbee2MQTT</div>
          <div class="note">These keep Home Assistant updated: the device sends its state
          changes to the coordinator. They are created automatically and removing one
          stops those updates.</div>
          <div class="card-content">${list(
            reports
              .map((e) =>
                row({
                  icon: MDI.info,
                  headline: `Sends ${esc(this._caps(e.clusters))}${
                    multiEp ? ` from endpoint ${esc(String(e.source.endpoint))}` : ''
                  }`,
                  end: `<ha-button slot="end" appearance="plain" size="s" data-act="unbind"
                          data-guard="report"
                          data-from="${esc(e.source.ieee_address)}"
                          data-endpoint="${esc(String(e.source.endpoint))}"
                          data-clusters="${esc(e.clusters.join(','))}"
                          data-target="d:${esc(e.target.ieee_address)}:${esc(
                            String(e.target.endpoint)
                          )}">Remove</ha-button>`,
                })
              )
              .join('')
          )}</div>
        </ha-card>`
      : '';

    return (
      (b.notice ? `<ha-alert alert-type="success">${esc(b.notice)}</ha-alert>` : '') +
      (b.failed.length
        ? `<ha-alert alert-type="warning">Zigbee2MQTT reported the bind as done, but these
           clusters were refused: ${esc(b.failed.map(clusterLabel).join(', '))}. That usually
           means the device does not speak them, or it was asleep.</ha-alert>`
        : '') +
      controlsCard +
      this._bindCreateCard(endpoints) +
      controlledCard +
      reportsCard
    );
  }
  /**
   * The endpoint / cluster / target selectors, shared verbatim by the device page
   * and the mesh overview: the overview only puts a source picker in front of them.
   * `overview` supplies every device's accepted clusters, so only targets that can
   * take what is being sent are offered.
   */
  _bindCreateFields(ieee, endpoints, overview) {
    const bindable = (endpoints || []).filter((ep) => (ep.bindable || []).length);
    if (!bindable.length) {
      return `<div class="note">None of this device\u2019s endpoints expose a cluster that can be
         bound. Sensors that only report values are the usual case.</div>`;
    }

    // An endpoint means nothing as a number, so it is described by what it can send.
    const epLabel = (ep) => {
      const sends = (ep.output || []).filter((c) => (ep.bindable || []).includes(c));
      const what = this._caps(sends.length ? sends : ep.bindable);
      return `Endpoint ${ep.endpoint}${what ? ` (${what})` : ''}${
        ep.name && ep.name !== String(ep.endpoint) ? `, ${ep.name}` : ''
      }`;
    };

    const key = `bind:${ieee}`;
    const spec = this._formSpec(key, () => ({
      schema: [],
      data: { endpoint: String(bindable[0].endpoint), target: '', clusters: [] },
      label: (s) =>
        ({ endpoint: 'From', target: 'To', clusters: 'Send' })[s.name],
      helper: (s) =>
        ({
          endpoint: 'The side of this device whose commands will be sent',
          target: 'The device or group that should follow it',
          clusters: 'What gets sent. Only what both sides speak is offered',
        })[s.name],
    }));

    const chosen =
      bindable.find((ep) => String(ep.endpoint) === String(spec.data.endpoint)) || bindable[0];

    // Offer only targets that can actually accept what is being sent: the overview
    // knows every device's accepted clusters. Groups accept anything their members
    // speak, so they are always offered.
    const chosenClusters = (spec.data.clusters || []).length
      ? spec.data.clusters
      : chosen.bindable || [];
    const targets = [];
    (this._groups || []).forEach((g) => {
      targets.push({ value: `g:${g.id}`, label: `${g.friendly_name || `Group ${g.id}`} (group)` });
    });
    const capDevices = ((overview || {}).devices || []);
    capDevices.forEach((dev) => {
      if (dev.ieee_address === ieee) return;
      const eps = (dev.endpoints || []).filter((ep) =>
        (ep.accepts || []).some((c) => chosenClusters.includes(c)));
      eps.forEach((ep) => {
        targets.push({
          value: `d:${dev.ieee_address}:${ep.endpoint}`,
          label: `${dev.name || dev.ieee_address}${
            eps.length > 1 ? `, endpoint ${ep.endpoint} (${this._caps(ep.accepts)})` : ''
          }`,
        });
      });
    });

    spec.schema = [
      ...(bindable.length > 1
        ? [{
            name: 'endpoint',
            selector: {
              select: {
                mode: 'dropdown',
                options: bindable.map((ep) => ({
                  value: String(ep.endpoint),
                  label: epLabel(ep),
                })),
              },
            },
          }]
        : []),
      {
        name: 'clusters',
        selector: {
          select: {
            multiple: true,
            options: (chosen.bindable || []).map((c) => ({ value: c, label: clusterLabel(c) })),
          },
        },
      },
      {
        name: 'target',
        selector: { select: { mode: 'dropdown', options: targets } },
      },
    ];

    return `<div class="card-content pad"><ha-form data-form="${esc(key)}"></ha-form></div>
        <div class="note">A sleeping battery device cannot be bound until it wakes, so a
        refusal here often just means "try again while pressing a button on it".</div>
        <div class="actions">
          <ha-button appearance="filled" size="s" data-act="bind" data-source="${esc(ieee)}"${
            this._binds.busy ? ' disabled' : ''
          }>${this._binds.busy ? 'Binding\u2026' : 'Bind'}</ha-button>
        </div>`;
  }

  _bindCreateCard(endpoints) {
    const b = this._binds;
    return `<ha-card class="nav-card">
        <div class="card-header">Add a binding</div>
        <div class="note">Reads as a sentence: this device sends the chosen commands to
        the target, directly over the radio.</div>
        ${this._bindCreateFields(b.ieee, endpoints, b.overview)}
      </ha-card>`;
  }

  /* ------------------------------------------------- mesh-wide bindings view */

  _bindsAllView() {
    const s = this._bindsAll;
    if (s.error) {
      return `<ha-alert alert-type="error">${esc(s.error)}</ha-alert>`;
    }
    if (!s.data) return card('<div class="note">Reading the mesh\u2019s bindings\u2026</div>');

    const merged = this._mergeEdges(s.data.edges || []);
    const controls = merged.filter((e) => !(e.target || {}).coordinator);
    const reports = merged.filter((e) => (e.target || {}).coordinator);
    const epCount = Object.fromEntries(
      (s.data.devices || []).map((d) => [d.ieee_address, (d.endpoints || []).length])
    );

    const bySource = new Map();
    controls.forEach((e) => {
      const k = e.source.ieee_address;
      if (!bySource.has(k)) bySource.set(k, []);
      bySource.get(k).push(e);
    });

    const groupsHtml = [...bySource.values()]
      .sort((a, b2) => (a[0].source.name || '').localeCompare(b2[0].source.name || ''))
      .map((edges) => {
        const src = edges[0].source;
        const rows = edges
          .map((e) =>
            row({
              icon: MDI.link,
              headline: `Sends ${esc(this._caps(e.clusters))} to ${esc(this._targetPhrase(e.target))}`,
              text: (epCount[src.ieee_address] || 1) > 1
                ? `From endpoint ${esc(String(e.source.endpoint))}` : '',
              end: `<ha-button slot="end" appearance="plain" size="s" data-act="unbind"
                      data-from="${esc(src.ieee_address)}"
                      data-endpoint="${esc(String(e.source.endpoint))}"
                      data-clusters="${esc(e.clusters.join(','))}"
                      data-target="${esc(
                        e.target.type === 'group'
                          ? `g:${e.target.id}`
                          : `d:${e.target.ieee_address}:${e.target.endpoint}`
                      )}">Remove</ha-button>`,
            })
          )
          .join('');
        return `<div class="ota-group">
            <span>${esc(src.name || src.ieee_address)}</span>
            <ha-button appearance="plain" size="s" data-act="gotobinds"
              data-fromieee="${esc(src.ieee_address)}">Manage</ha-button>
          </div>${list(rows)}`;
      })
      .join('');

    const reportRows = [...this._mergeReportsBySource(reports).entries()]
      .sort((a, b2) => a[0].localeCompare(b2[0]))
      .map(([name2, clusters]) =>
        row({
          icon: MDI.info,
          headline: `${esc(name2)} sends ${esc(this._caps(clusters))}`,
        })
      )
      .join('');

    const b = this._binds;
    return (
      (b.notice ? `<ha-alert alert-type="success">${esc(b.notice)}</ha-alert>` : '') +
      (b.failed.length
        ? `<ha-alert alert-type="warning">Zigbee2MQTT reported the bind as done, but these
           clusters were refused: ${esc(b.failed.map(clusterLabel).join(', '))}. That usually
           means the device does not speak them, or it was asleep.</ha-alert>`
        : '') +
      (b.error ? `<ha-alert alert-type="error">${esc(b.error)}</ha-alert>` : '') +
      (s.create ? this._bindsAllCreate() : '') +
      `<ha-card class="nav-card">
        <div class="card-header">Direct control
          <span class="header-actions">
            <ha-button appearance="plain" size="s" data-act="bindnew">${
              s.create ? 'Close' : `${icon(MDI.plus)}Add binding`
            }</ha-button>
          </span>
        </div>
        <div class="note">A bind sends one device\u2019s commands straight to another,
        radio to radio, with nothing relaying in between. These keep working when Home
        Assistant is down.</div>
        ${
          controls.length
            ? groupsHtml
            : `<div class="empty">No device controls another directly yet. Add a binding
               here, or open a device and use its Bindings page.</div>`
        }
      </ha-card>` +
      (reports.length
        ? `<ha-card class="nav-card">
            <ha-expansion-panel header="Reporting to Zigbee2MQTT (${reports.length})">
              <div class="note">Created automatically so Home Assistant sees state
              changes. Manage them from each device\u2019s own Bindings page.</div>
              ${list(reportRows)}
            </ha-expansion-panel>
          </ha-card>`
        : '')
    );
  }

  /** The overview's create card: pick a source device, then bind like the device page. */
  _bindsAllCreate() {
    const s = this._bindsAll;
    const devices = this._devices
      .filter((d) => d.type !== 'Coordinator')
      .slice()
      .sort((a, b) =>
        (a.friendly_name || a.ieee_address).localeCompare(b.friendly_name || b.ieee_address)
      );
    // The picker is an ha-form selector like every other field in the bind flow:
    // a bare ha-select in a settings row rendered as an unlabelled sliver.
    const spec = this._formSpec('bindsrc', () => ({
      schema: [],
      data: { source: s.source || '' },
      label: () => 'Source device',
      helper: () => 'The device whose commands will be sent',
      changed: (data) => this._pickBindSource(data.source),
    }));
    spec.data = { source: s.source || '' };
    spec.schema = [
      {
        name: 'source',
        selector: {
          select: {
            mode: 'dropdown',
            options: devices.map((d) => ({
              value: d.ieee_address,
              label: d.friendly_name || d.ieee_address,
            })),
          },
        },
      },
    ];
    let body = '';
    if (s.clustersError) {
      body = `<div class="card-content"><ha-alert alert-type="error">${esc(
        s.clustersError
      )}</ha-alert></div>`;
    } else if (s.source && !s.clusters) {
      body = '<div class="note">Reading this device\u2019s endpoints\u2026</div>';
    } else if (s.source && s.clusters) {
      body = this._bindCreateFields(s.source, s.clusters.endpoints || [], s.data);
    }
    return `<ha-card class="nav-card">
        <div class="card-header">Add a binding</div>
        <div class="note">Pick the device that will send its commands, then what it sends
        and where it goes. The bind is radio to radio, like the ones below.</div>
        <div class="card-content pad"><ha-form data-form="bindsrc"></ha-form></div>
        ${body}
      </ha-card>`;
  }

  /** A source was picked on the overview: read that device's endpoints and clusters. */
  async _pickBindSource(ieee) {
    const s = this._bindsAll;
    if (!ieee || s.source === ieee) return;
    s.source = ieee;
    s.clusters = null;
    s.clustersError = null;
    this._render();
    try {
      const clusters = await this._call('z2m/device/clusters', { device: ieee });
      if (this._bindsAll.source !== ieee) return;
      s.clusters = clusters;
    } catch (err) {
      if (this._bindsAll.source !== ieee) return;
      s.clustersError = this._feedMessage(err, 'Could not read this device\u2019s endpoints');
    }
    this._render();
  }

  /** Coordinator reports collapsed to one row per device. */
  _mergeReportsBySource(reports) {
    const out = new Map();
    for (const e of reports) {
      const name = e.source.name || e.source.ieee_address;
      if (!out.has(name)) out.set(name, []);
      for (const c of e.clusters) if (!out.get(name).includes(c)) out.get(name).push(c);
    }
    return out;
  }

  /** One bind or unbind, with Z2M's partial-failure list kept. */
  async _bindWrite(type, payload) {
    const b = this._binds;
    if (b.busy) return;
    b.busy = true;
    b.error = null;
    b.notice = null;
    b.failed = [];
    this._render();
    try {
      const res = await this._call(type, payload);
      const failed = (res && res.failed) || [];
      const done = (res && res.clusters) || [];
      b.failed = failed;
      if (done.length) {
        b.notice = `${type === 'z2m/device/bind' ? 'Bound' : 'Unbound'} ${done
          .map(clusterLabel)
          .join(', ')}.`;
      } else if (!failed.length) {
        b.notice = 'Zigbee2MQTT reported no change.';
      }
    } catch (err) {
      b.error = this._feedMessage(err, 'Zigbee2MQTT refused the change');
    } finally {
      b.busy = false;
      // Writes made from the overview refresh the overview; writes made from a
      // device's page refresh that page. Both re-read Z2M as the authority.
      if (this._view.name === 'bindsall') {
        this._bindsAll.data = null;
        await this._openBindsAll();
      } else {
        await this._reloadBinds();
      }
    }
  }

  /**
   * Turn a picker value back into Zigbee2MQTT's own addressing.
   *
   * A group target is the group id and takes no endpoint; a device target is an ieee
   * address plus the endpoint on that device that should receive the commands.
   */
  _bindTarget(value) {
    const [kind, a, b] = String(value || '').split(':');
    if (kind === 'g') return { to: Number(a) };
    return { to: a, to_endpoint: Number(b) };
  }

  /**
   * What the operator typed into a one-field form, trimmed and de-curled.
   *
   * Every caller is a name that becomes an MQTT topic, so the normalisation
   * belongs here rather than at each call site.
   */
  _textValue(key) {
    const spec = (this._forms || {})[key];
    return spec ? typedName(spec.data.value) : '';
  }

  /**
   * The map's own state. `el` outlives every re-render -- it owns the physics, the
   * pinned layout and the selection -- and `scan` is the single object the element
   * reads its age and progress from.
   */
  _resetMap() {
    this._map = {
      el: null,
      topology: null,
      error: null,
      first: true,
      focusIeee: null,
      scan: { generated: null, scanning: false, phase: null, done: 0, total: 0 },
    };
  }

  _resetPairing() {
    const old = this._pairing;
    if (old && old.wait) clearTimeout(old.wait);
    this._pairing = {
      run: ((old && old.run) || 0) + 1,
      // The dialog is open, which means we are watching. The radio is a separate
      // question: `ownsPermit` is the only field that says the network is open.
      open: false,
      active: false,
      opening: false,
      subscribed: false,
      ownsPermit: false,
      closing: false,
      pairing: null,
      target: null,
      phase: 'idle',
      supported: null,
      definition: null,
      logs: [],
      // Auto-scroll: on until the operator wants to read something.
      follow: true,
      // Lines that arrived while paused: shown on the Jump to latest control so
      // coming back tells the operator how much they missed, not just that
      // something did.
      unread: 0,
      // The log level itself is the backend's business: it is the only side that is
      // reliably told when this view goes away, including on a closed tab.
      error: null,
      notice: null,
      // How long to hold the window open, and which router to join through.
      // `via` is an ieee address, or null for "any router will do".
      duration: PAIR_OPEN_SECONDS,
      via: null,
      startedAt: null,
      setup: { saving: false, completed: false, device: null },
      wait: null,
      // Set while the dialog's own history entry (marked with DIALOG_MARK) is still
      // unpopped, so _closePairDialog knows whether a button-driven close
      // owes the browser a Back of its own (§ routing).
      historyPushed: false,
    };
  }

  /* ------------------------------------------------------------ HA plumbing */

  set hass(hass) {
    const first = !this._hass;
    const wasDown = this._linkDown();
    this._hass = hass;
    if (first) {
      this._boot();
      return;
    }
    if (this._linkDown() !== wasDown) {
      this._onLinkChange();
      return;
    }
    // HA re-sets `hass` on every state change, and the registry collections it
    // carries are how the delegation rows are counted. Patch what reads from it
    // rather than re-rendering: a full render would clobber typing, the log scroll
    // position and the map's own physics.
    if (this._map.el) this._map.el.hass = hass;
    // The label is applied asynchronously after setup, so the counts legitimately
    // change under us once. Re-render only when they actually move.
    if (this._view.name === 'dashboard' && this._countKey() !== this._counts) {
      this._render();
      return;
    }
    this._syncFw();
    this._syncLive();
    this._syncCoord();
  }

  set narrow(v) {
    this._narrow = v;
    if (this._hass) this._render();
  }

  /**
   * Home Assistant's own router calls this whenever the panel's URL changes --
   * a sidebar link, the operator's own Back/Forward, and the very first mount,
   * on top of the native `popstate` listener below (which some hosting paths,
   * such as a cold load straight onto the panel URL before HA's own chrome has
   * registered -- see CHROME above -- never reach on their own). `v.path` is
   * already stripped of this panel's own /z2m prefix.
   */
  set route(v) {
    this._syncRouteView(v && typeof v.path === 'string' ? v.path : this._locationSubpath());
  }

  set panel(v) {
    this._panel = v;
  }

  /** The browser's own URL, with this panel's /z2m root stripped and no
   * leading slash: what `route.path` would say if Home Assistant's router had
   * already set it. Used as the cold-boot fallback and by `_onPopState`,
   * which gets no route object of its own. */
  _locationSubpath() {
    const path = (typeof window !== 'undefined' && window.location && window.location.pathname) || '';
    return path.replace(/^\/?z2m\/?/, '');
  }

  /** A subpath (no leading/trailing slash needed) to a view object, the
   * `_view` shape `_go`/`_bodyFor`/`_title` already speak. Unrecognised or
   * empty subpaths fall back to the dashboard -- the same page a bare /z2m
   * load always showed before routing existed. */
  _parseRoute(subpath) {
    const parts = String(subpath || '')
      .replace(/^\/+|\/+$/g, '')
      .split('/')
      .filter(Boolean);
    const [head, arg] = parts;
    switch (head) {
      case undefined:
        return { name: 'dashboard' };
      case 'devices':
        return { name: 'devices' };
      case 'device':
        return arg ? { name: 'device', ieee: decodeURIComponent(arg) } : { name: 'devices' };
      case 'groups':
        return { name: 'groups' };
      case 'group':
        return arg ? { name: 'group', group: decodeURIComponent(arg) } : { name: 'groups' };
      case 'map':
        return { name: 'map' };
      case 'diagnostics':
        return { name: 'diagnostics', stop: DG_STOPS.includes(arg) ? arg : 'devices' };
      case 'settings':
        return { name: 'options' };
      case 'logs':
        return { name: 'logs' };
      case 'ota':
        return { name: 'ota' };
      case 'network':
        return { name: 'network' };
      case 'binds':
        return arg ? { name: 'binds', ieee: decodeURIComponent(arg) } : { name: 'devices' };
      case 'bindsall':
        return { name: 'bindsall' };
      default:
        return { name: 'dashboard' };
    }
  }

  /** The inverse of `_parseRoute`, via the ROUTE_PATH table above. */
  _routePath(view) {
    const fn = ROUTE_PATH[view && view.name];
    return fn ? fn(view) : '';
  }

  /** Same view, for deciding whether a route echo is a no-op: same name, and
   * same identifying param for the views that carry one. */
  _viewsEqual(a, b) {
    if (!a || !b || a.name !== b.name) return false;
    if (a.name === 'device' || a.name === 'binds') return a.ieee === b.ieee;
    if (a.name === 'group') return String(a.group) === String(b.group);
    if (a.name === 'diagnostics') return (a.stop || 'devices') === (b.stop || 'devices');
    return true;
  }

  /**
   * Applies whatever subpath the browser or Home Assistant's router now says
   * is current. Never pushes a history entry -- the address bar already says
   * this, whether it is HA's `route` setter echoing our own push or the
   * operator's own Back/Forward -- and is a no-op when the parsed view is
   * already on screen, which is what makes that echo harmless.
   */
  _syncRouteView(subpath) {
    const view = this._parseRoute(subpath);
    if (this._viewsEqual(view, this._view)) return;
    if (view.name === 'diagnostics' && this._view.name === 'diagnostics' && this._hass && this.shadowRoot) {
      // Back or Forward between stops: the same page, so no new render.
      const stop = view.stop || 'devices';
      if (stop !== 'devices') this._lat.ui.stopPushed = (this._view.stop || 'devices') === 'devices' || this._lat.ui.stopPushed;
      this._diagShowStop(stop);
      return;
    }
    if (!this._hass || !this.shadowRoot) {
      // Boot has not run yet: hand the parsed view to _boot()'s first render
      // instead of leaving/entering a page that was never on screen.
      this._view = view;
      this._routeApplied = true;
      return;
    }
    this._navigate(view, false);
  }

  /**
   * The native Back/Forward event: the iOS edge swipe, the Android back button and
   * the browser's own buttons all arrive here, and HA's router hears the same event
   * and echoes the route. Whichever speaks first applies the view; the other finds
   * it on screen and does nothing.
   *
   * A dialog owns the one entry it pushed on open; the press that pops it closes the
   * dialog and is not also a view change. Landing on that entry with no dialog open
   * (Forward, or a reload) would show a page that looks unchanged but eats a Back
   * press, so it is stepped over.
   */
  _onPopState() {
    if (this._pairing.open) {
      this._closePairDialog(true);
    } else if (this._lat.ui.layer && this._lat.ui.pushed) {
      this._diagLayerClose({ fromPop: true });
    } else if (this._onStaleDialogEntry()) {
      history.back();
      return;
    }
    // Back past the panel's first entry lands on another Home Assistant page: that
    // is the router's to show, and nothing here to repaint.
    if (!/^\/z2m(\/|$)/.test(window.location.pathname || '')) return;
    this._syncRouteView(this._locationSubpath());
  }

  connectedCallback() {
    if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
    if (!this._onPopStateBound) this._onPopStateBound = () => this._onPopState();
    if (!this._onResizeBound) {
      this._onResizeBound = () => {
        this._detectSafeArea();
        this._pinHost();
      };
    }
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('popstate', this._onPopStateBound);
      window.addEventListener('resize', this._onResizeBound);
      window.addEventListener('orientationchange', this._onResizeBound);
    }
    this._detectSafeArea();
    this._pinHost();
  }

  disconnectedCallback() {
    this._leavePairing();
    Object.keys(this._subs).forEach((k) => this._unsub(k));
    this._latWakeStop();
    this._stopTicker();
    this._stopEnergyPoll();
    this._clearWaitTimer();
    if (this._persistTimer) {
      clearTimeout(this._persistTimer);
      this._persistTimer = null;
      this._persist();
    }
    if (this._logTimer) {
      clearTimeout(this._logTimer);
      this._logTimer = null;
    }
    if (typeof window !== 'undefined' && window.removeEventListener) {
      if (this._onPopStateBound) window.removeEventListener('popstate', this._onPopStateBound);
      if (this._onResizeBound) {
        window.removeEventListener('resize', this._onResizeBound);
        window.removeEventListener('orientationchange', this._onResizeBound);
      }
    }
    this._unwatchBox();
  }

  /**
   * The nearest ancestor that lays out as a block box, looking through shadow roots.
   * Home Assistant puts the panel inside `ha-panel-custom`, which is `display:inline`
   * (it has no box of its own), so the box that really sizes the panel -- the one that
   * shrinks when the sidebar opens -- is the `partial-panel-resolver` above it. When
   * Home Assistant pads the panel by the safe areas, `ha-panel-custom` is itself made
   * a block and is the box.
   */
  _layoutBox() {
    if (typeof getComputedStyle !== 'function') return null;
    const up = (n) => n.parentElement || (n.getRootNode && n.getRootNode().host) || null;
    for (let n = up(this); n; n = up(n)) {
      const d = getComputedStyle(n).display;
      if (d !== 'inline' && d !== 'contents') return n;
    }
    return null;
  }

  /**
   * Pin the host to what the user can see of the area Home Assistant gives the panel.
   *
   * Left and width are the container's content box (so an expanded, collapsed, hidden
   * or modal sidebar, left-to-right or right-to-left, is whatever the container
   * measures). Top and bottom are the VISIBLE viewport's -- `position:fixed` -- plus
   * the container's own padding, because the container's bottom edge is only as high
   * as `html { height:100vh }`, and on a phone or tablet 100vh is taller than the
   * visible page while the browser's toolbars are showing. The on-screen keyboard,
   * which shrinks only the visual viewport, lifts the bottom edge above it unless the
   * page is pinch-zoomed.
   */
  _pinHost() {
    if (!this.style || typeof window === 'undefined') return;
    const box = this._layoutBox();
    this._watchBox(box);
    if (!box || !box.getBoundingClientRect) return;
    const r = box.getBoundingClientRect();
    const cs = getComputedStyle(box);
    const px = (v) => parseFloat(v) || 0;
    const width = r.width - px(cs.paddingLeft) - px(cs.paddingRight);
    // A box that is not displayed (a hidden panel) measures nothing: keep the last fit.
    if (!(width > 0)) return;
    let bottom = px(cs.paddingBottom);
    const vv = window.visualViewport;
    if (vv && vv.scale <= 1.01) {
      const covered = Math.round(window.innerHeight - vv.height - vv.offsetTop);
      if (covered > 0) bottom += covered;
    }
    const fit = {
      '--z2m-left': `${r.left + px(cs.paddingLeft)}px`,
      '--z2m-width': `${width}px`,
      '--z2m-top': `${Math.max(0, r.top + (window.scrollY || 0)) + px(cs.paddingTop)}px`,
      '--z2m-bottom': `${bottom}px`,
    };
    for (const k of Object.keys(fit)) {
      if (this.style.getPropertyValue(k) !== fit[k]) this.style.setProperty(k, fit[k]);
    }
  }

  /** Re-pin whenever the container resizes (the sidebar animates its width) or the
   * visible viewport changes (rotation, toolbars, keyboard). */
  _watchBox(box) {
    if (typeof window === 'undefined') return;
    if (!this._pinBound) {
      this._pinBound = () => this._pinHost();
      this._pinObserver =
        typeof ResizeObserver === 'function' ? new ResizeObserver(this._pinBound) : null;
      const vv = window.visualViewport;
      if (vv && vv.addEventListener) {
        vv.addEventListener('resize', this._pinBound);
        vv.addEventListener('scroll', this._pinBound);
      }
    }
    if (box !== this._pinBox && this._pinObserver) {
      if (this._pinBox) this._pinObserver.unobserve(this._pinBox);
      if (box) this._pinObserver.observe(box);
    }
    this._pinBox = box;
  }

  _unwatchBox() {
    if (this._pinObserver) this._pinObserver.disconnect();
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (vv && vv.removeEventListener && this._pinBound) {
      vv.removeEventListener('resize', this._pinBound);
      vv.removeEventListener('scroll', this._pinBound);
    }
    this._pinObserver = null;
    this._pinBound = null;
    this._pinBox = null;
  }

  /**
   * Does the container around this panel already pad for the device's safe areas?
   *
   * Home Assistant's `ha-panel-custom` pads its content with the safe-area insets
   * unless the panel was registered with `handle_safe_area`. Registered that way
   * (what this integration does) the panel draws under the status bar and its header
   * pads for it. A release that ignores the option, or an older one that predates it,
   * pads the container instead, and then padding again here would count the inset
   * twice: the empty band above the header. So the panel looks, and sets
   * `data-safe` on itself to `own` (it handles the insets) or `padded` (the container
   * did; the insets are zero inside, and the panel is sized to the padded box).
   */
  _detectSafeArea() {
    const box = this.parentElement;
    let padded = false;
    if (box && box.style) {
      const inline = `${box.style.paddingTop || ''}${box.style.paddingBottom || ''}${
        box.style.paddingLeft || ''
      }${box.style.paddingRight || ''}`;
      padded = /safe-area/.test(inline);
      if (!padded && typeof getComputedStyle === 'function' && typeof document !== 'undefined') {
        // The container may pad by a stylesheet rule rather than inline: compare its
        // real padding with what the inset resolves to, measured with a probe.
        try {
          const probe = document.createElement('div');
          probe.style.cssText =
            'position:absolute;visibility:hidden;pointer-events:none;' +
            'padding-top:var(--safe-area-inset-top,0px);padding-bottom:var(--safe-area-inset-bottom,0px)';
          box.appendChild(probe);
          const inset = getComputedStyle(probe);
          const outer = getComputedStyle(box);
          const top = parseFloat(inset.paddingTop) || 0;
          const bottom = parseFloat(inset.paddingBottom) || 0;
          padded =
            (top > 0 || bottom > 0) &&
            Math.abs((parseFloat(outer.paddingTop) || 0) - top) < 0.5 &&
            Math.abs((parseFloat(outer.paddingBottom) || 0) - bottom) < 0.5;
          box.removeChild(probe);
        } catch (_) {
          /* an unmeasurable container is treated as unpadded */
        }
      }
    }
    const mode = padded ? 'padded' : 'own';
    if (this.getAttribute('data-safe') !== mode) this.setAttribute('data-safe', mode);
  }

  _boot() {
    if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
    // A deep link (/z2m/device/0x...) has to be the very first paint, not a
    // dashboard frame that then jumps: derive the opening view from the URL
    // before that first _render() call below, unless Home Assistant's own
    // `route` setter already got here first -- it can arrive before `hass`
    // does, and _syncRouteView already applied it when it did.
    if (!this._routeApplied) {
      this._view = this._parseRoute(this._locationSubpath());
      this._routeApplied = true;
    }
    // A reload or a cold start can land on the entry a pairing dialog left behind.
    if (this._onStaleDialogEntry()) history.back();

    // What was last seen, so a page opened during an outage is not an empty one, and
    // a normal open does not flash "0 devices" while the first answer is on its way.
    this._loadCache();
    this._startWaitTimer();

    // Paint before any network or helper work. A cold panel is useful immediately,
    // even while the individual feeds are still being read.
    this._render();
    this._warmUp();

    // Retained feeds make command responses authoritative without a guessed delay.
    this._subscribeFeeds();
    this._refresh();
  }

  /**
   * Warm-up must be wholly nonblocking. Late component definitions simply request a
   * new render; neither a missing custom element nor a never-settling card-helper
   * promise is allowed to stand between the operator and the panel.
   */
  _warmUp() {
    try {
      const warm =
        typeof window !== 'undefined' && window.loadCardHelpers && window.loadCardHelpers();
      Promise.resolve(warm).catch(() => {});
    } catch (_) {
      /* helper warm-up is optional */
    }
    HA_ELEMENTS.forEach((name) => {
      Promise.resolve(customElements.whenDefined(name))
        .then(() => {
          if (this._hass) this._render();
        })
        .catch(() => {});
    });
  }

  _has(name) {
    return !!customElements.get(name);
  }

  async _call(type, extra = {}) {
    return this._hass.connection.sendMessagePromise({ type, ...extra });
  }

  _sub(key, msg, cb) {
    this._unsub(key);
    try {
      const subscription = Promise.resolve(this._hass.connection.subscribeMessage(cb, msg));
      this._subs[key] = subscription;
      return subscription;
    } catch (err) {
      const failed = Promise.reject(err);
      // Keep a rejected subscription observable to callers without letting a
      // fire-and-forget global feed create an unhandled rejection.
      failed.catch(() => {});
      this._subs[key] = failed;
      return failed;
    }
  }

  _unsub(key) {
    const p = this._subs[key];
    if (!p) return;
    delete this._subs[key];
    Promise.resolve(p)
      .then((u) => u && u())
      .catch(() => {});
  }

  _feedMessage(err, fallback) {
    return (err && (err.message || err.code)) || fallback;
  }

  _applyFeed(key, value) {
    if (key === 'info') this._summary = value || null;
    else if (key === 'devices') this._devices = Array.isArray(value) ? value : [];
    else if (key === 'groups') this._groups = Array.isArray(value) ? value : [];
    this._live[key] = true;
    if (key === 'info') this._clearWaitTimer();
    this._persistSoon();
    // The pairing dialog paints itself outside the normal render loop (see
    // _paintPairDialog), so a summary push -- the only way the debug chip's
    // log_level ever changes while the dialog is open -- needs its own nudge.
    // _paintPairDialog no-ops when it is not open and dedupes on markup, so this
    // is free the rest of the time.
    if (key === 'info' && this._pairing.open) this._paintPairDialog();
    this._feedVersions[key] += 1;
    this._feedErrors[key] = null;
    this._renderFeedUpdate();
    // A map scan starting or ending changes what the device test can do.
    if (key === 'info' && this._lat.ui && this._lat.ui.layer) this._syncLatDevice();
  }

  _failFeed(key, err) {
    this._feedErrors[key] = this._feedMessage(err, `Could not load ${key}`);
    this._renderFeedUpdate();
  }

  /* ------------------------------------------------------- connection and cache */

  /**
   * Home Assistant's websocket is down. The frontend keeps `hass.connected` current;
   * a host that never reports it counts as up, so only an explicit `false` is a loss.
   */
  _linkDown() {
    return !!this._hass && this._hass.connected === false;
  }

  /** The link went down or came back. Coming back re-subscribes and re-reads on its
   * own, so nothing needs a manual refresh and a missed push cannot stay missed. */
  _onLinkChange() {
    if (this._map.el) this._map.el.hass = this._hass;
    if (!this._linkDown()) {
      this._subscribeFeeds();
      this._refresh();
      this._reenterView();
    }
    this._render();
  }

  /** The three retained feeds, independent of each other: one unavailable bridge
   * topic never blanks the others. Safe to call again; each replaces its own
   * subscription. */
  _subscribeFeeds() {
    this._sub('summary', { type: 'z2m/subscribe' }, (ev) => {
      if (!ev || !ev.summary) return;
      this._applyFeed('info', ev.summary);
    }).catch((err) => this._failFeed('info', err));
    this._sub('devices', { type: 'z2m/devices/subscribe' }, (ev) => {
      this._receiveDevices(ev);
    }).catch((err) => this._failFeed('devices', err));
    this._sub('groups', { type: 'z2m/groups/subscribe' }, (ev) => {
      this._receiveGroups(ev);
    }).catch((err) => this._failFeed('groups', err));
  }

  /** Re-open the view-scoped subscriptions that a lost connection drops. The map
   * keeps its own: it is a canvas with state of its own, and its feed is replayed by
   * the websocket client. */
  _reenterView() {
    this._unsub('logs');
    this._unsub('devstate');
    this._enter();
  }

  /** The browser's storage, or null where it is blocked. It holds what this panel last
   * saw: one integration instance, so one record. */
  _storage() {
    try {
      return (typeof window !== 'undefined' && window.localStorage) || null;
    } catch (_) {
      return null; // storage can be blocked outright
    }
  }

  /** Fill the feeds from the last session, until the live ones arrive. */
  _loadCache() {
    const store = this._storage();
    if (!store) return;
    try {
      const saved = JSON.parse(store.getItem(CACHE_KEY) || 'null');
      if (!saved || saved.v !== CACHE_VERSION) return;
      if (!this._live.info && saved.summary && typeof saved.summary === 'object') {
        this._summary = saved.summary;
      }
      if (!this._live.devices && Array.isArray(saved.devices)) this._devices = saved.devices;
      if (!this._live.groups && Array.isArray(saved.groups)) this._groups = saved.groups;
    } catch (_) {
      /* an unreadable cache is no cache */
    }
  }

  _persistSoon() {
    if (this._persistTimer || !this._storage()) return;
    this._persistTimer = setTimeout(() => {
      this._persistTimer = null;
      this._persist();
    }, CACHE_WRITE_MS);
  }

  _persist() {
    const store = this._storage();
    // Only what Zigbee2MQTT said this session is worth keeping: writing back what was
    // read from the cache would keep an old picture looking fresh forever. A feed that
    // has not answered yet keeps whatever the last session stored for it.
    if (!store || !this._live.info) return;
    try {
      let before = null;
      try {
        before = JSON.parse(store.getItem(CACHE_KEY) || 'null');
      } catch (_) {
        before = null;
      }
      before = before && before.v === CACHE_VERSION ? before : {};
      store.setItem(
        CACHE_KEY,
        JSON.stringify({
          v: CACHE_VERSION,
          at: Date.now(),
          summary: this._summary,
          devices: this._live.devices ? this._devices : before.devices || [],
          groups: this._live.groups ? this._groups : before.groups || [],
        })
      );
    } catch (_) {
      /* quota or a blocked store: the cache is a convenience, never an error */
    }
  }

  /** If nothing has answered for a few seconds, say so instead of looking empty. */
  _startWaitTimer() {
    if (this._waitTimer || this._live.info) return;
    this._waitTimer = setTimeout(() => {
      this._waitTimer = null;
      this._waitedLong = true;
      this._render();
    }, WAIT_NOTICE_MS);
  }

  _clearWaitTimer() {
    clearTimeout(this._waitTimer);
    this._waitTimer = null;
    this._waitedLong = false;
  }

  /** Is there anything on screen to call "last known"? */
  _haveData() {
    return this._summary !== null || this._devices.length > 0 || this._groups.length > 0;
  }

  /** A feed that has neither answered this session nor failed: its absence means
   * "not here yet", which a page must not word as "does not exist". */
  _feedPending(key) {
    return !this._live[key] && !this._feedErrors[key];
  }

  /**
   * The notice above the page when what is shown is not live.
   *
   * "Offline" is reserved for Zigbee2MQTT itself saying so; not being able to reach
   * Home Assistant, or not having been answered yet, is a different fact and says
   * a different thing.
   */
  _linkBanner() {
    const last = this._haveData() ? 'Showing the last data this page received. ' : '';
    if (this._linkDown()) {
      return `<ha-alert alert-type="warning" title="Reconnecting to Home Assistant">${last}It
          updates by itself when the connection is back.</ha-alert>`;
    }
    if (this._waitedLong && !this._live.info && !this._feedErrors.info) {
      return `<ha-alert alert-type="info" title="Waiting for Zigbee2MQTT">${last}This
          page updates as soon as it answers.</ha-alert>`;
    }
    return '';
  }

  /**
   * The bridge's state as the status card tells it: `online` and `offline` are what
   * Zigbee2MQTT reported, `pending` is everything we do not know yet (no answer, a
   * lost connection, or a bridge that has not announced itself).
   */
  _bridgeStatus() {
    const state = (this._summary || {}).state;
    if (this._linkDown()) return 'pending';
    if (state === 'online' || state === 'offline') return state;
    return 'pending';
  }

  _renderFeedUpdate() {
    // The map and standalone log viewer own live DOM that a feed refresh cannot
    // improve. Pairing and group views, on the other hand, need retained updates.
    if (this._view.name !== 'map' && this._view.name !== 'logs') this._render();
  }

  _arrayPayload(ev, key) {
    if (Array.isArray(ev)) return ev;
    return ev && Array.isArray(ev[key]) ? ev[key] : null;
  }

  _receiveDevices(ev) {
    const devices = this._arrayPayload(ev, 'devices');
    if (!devices) return;
    this._applyFeed('devices', devices);
    this._onPairDevices(devices);
  }

  _receiveGroups(ev) {
    const groups = this._arrayPayload(ev, 'groups');
    if (!groups) return;
    this._applyFeed('groups', groups);
    // The retained list is the authoritative answer to a write, so a stale refusal
    // must not sit on screen next to membership that has since changed.
    this._groupError = null;
  }

  _refresh() {
    return Promise.allSettled([
      this._refreshFeed('info', 'z2m/info'),
      this._refreshFeed('devices', 'z2m/devices'),
      this._refreshFeed('groups', 'z2m/groups'),
    ]);
  }

  async _refreshFeed(key, type) {
    const request = ++this._feedRequests[key];
    const version = this._feedVersions[key];
    try {
      const value = await this._call(type);
      if (request !== this._feedRequests[key] || version !== this._feedVersions[key]) return;
      this._applyFeed(key, value);
    } catch (err) {
      if (request !== this._feedRequests[key] || version !== this._feedVersions[key]) return;
      this._failFeed(key, err);
    }
  }

  /* ---------------------------------------------------------------- helpers */

  _dev(ieee) {
    return this._devices.find((d) => d.ieee_address === ieee);
  }

  /** Z2M reports when joining ends, not how long is left. */
  _joinLeft() {
    const end = Number((this._summary || {}).permit_join_end);
    if (!end) return null;
    return Math.max(0, Math.round((end - Date.now()) / 1000));
  }

  /**
   * Counts for the two delegation rows. Both of HA's tables filter on the row's OWN
   * registry labels -- no device-to-entity inheritance anywhere in the filter path --
   * so count exactly the same way the linked page does. A row that disagrees with the
   * page it opens is worse than a missing row, because it looks authoritative.
   */
  _labelled() {
    const label = (this._summary || {}).label_id;
    if (!label) return null;
    const h = this._hass || {};
    const count = (m) => Object.values(m || {}).filter((x) => (x.labels || []).includes(label)).length;
    return { label, devices: count(h.devices), entities: count(h.entities) };
  }

  _countKey() {
    const l = this._labelled();
    return l ? `${l.label}:${l.devices}:${l.entities}` : '';
  }

  /* ----------------------------------------------------------------- styles */

  _styles() {
    // This shadow root deliberately uses HA's public design tokens instead of a
    // panel-local palette. That keeps density, contrast, type and dark mode aligned
    // with the surrounding Settings surfaces.
    return `
      /* The panel owns its viewport. Ambient height chains (ha-drawer et al) hold
       * on desktop but NOT inside the companion apps, where a plain height:100%
       * host grows to its content: the document scrolls, a sticky toolbar binds to
       * a scrollport that never moves, and hass-subpage's narrow position:fixed
       * lands at a pushed-down static position. Pinning the host to the visible
       * viewport (below) sidesteps all of it: the host never scrolls, and scrolling
       * lives in the chrome's own content region (hass-subpage .content, or #scroll
       * in the fallback).
       *
       * The host is pinned to the visible viewport, not left in the document flow.
       * Home Assistant sizes html to 100vh, which on Android Chrome and iOS Safari is
       * the LARGE viewport (toolbars hidden), so the document can scroll by the toolbar
       * height and a host in flow would slide its header off the top while the bottom
       * of the screen showed nothing. A fixed box ignores document scrolling: top and
       * bottom are the visible viewport's, left and width come from the container Home
       * Assistant gives the panel (the sidebar changes them), measured in _pinHost()
       * into the --z2m-* properties; the 0 / 100% defaults only cover the instant
       * before the first measure.
       *
       * Safe areas (the notch, Dynamic Island, home indicator) are counted once.
       * data-safe="own": the panel was registered to handle them itself, the
       * container is not padded, and the header and content pad for the insets.
       * data-safe="padded": the container already padded by them (a Home Assistant
       * that ignores the registration option); _pinHost() insets the fixed box by that
       * padding, and inside the panel the insets are zero. */
      :host { display:block; position:fixed; box-sizing:border-box;
              top:var(--z2m-top, 0px); bottom:var(--z2m-bottom, 0px);
              left:var(--z2m-left, 0px); width:var(--z2m-width, 100%);
              overflow:hidden;
              /* No background here: since 2026.11 Home Assistant paints one theme
               * background behind every panel (--ha-panel-background, which defaults
               * to --primary-background-color), and a host fill would cover it. */
              color:var(--primary-text-color);
              font-family:var(--ha-font-family-body, var(--paper-font-body1_-_font-family, sans-serif)); }
      :host([data-safe="padded"]) #app { --safe-area-inset-top:0px; --safe-area-inset-right:0px;
              --safe-area-inset-bottom:0px; --safe-area-inset-left:0px;
              --safe-area-content-inset-left:0px; --safe-area-content-inset-right:0px; }
      /* The chrome's flex column lives on #app, the wrapper _ensureApp keeps as
       * the shadow root's only child -- :host flex would style the wrapper, not
       * the toolbar and scroller inside it. */
      #app { display:flex; flex-direction:column; height:100%; min-height:0;
             container:z2m / inline-size; }
      /* hass-subpage is position:fixed (and so sized by the viewport, not by this
       * box) when narrow. Relative keeps it inside the panel, whichever way the
       * insets are handled. */
      hass-subpage { position:relative; flex:1; min-height:0; }
      #scrollwrap { position:relative; flex:1; min-height:0; display:flex; flex-direction:column; }
      #scroll { flex:1; min-height:0; overflow:auto; -webkit-overflow-scrolling:touch;
                padding-right:var(--safe-area-inset-right, 0px);
                padding-bottom:var(--safe-area-inset-bottom, 0px); }
      #scrollwrap.narrow #scroll { padding-left:var(--safe-area-inset-left, 0px); }
      /* The bottom inset is the chrome's to pad (hass-subpage's content does, #scroll
       * does above), so the page's own padding never adds it a second time. */
      .container { padding:var(--ha-space-2, 8px) var(--ha-space-4, 16px) var(--ha-space-16, 64px); }
      /* Room for the floating button, so the last row is never behind it. */
      .container.hasfab { padding-bottom:calc(var(--ha-space-16, 64px) + var(--ha-space-8, 32px)); }
      /* The width a page's content column may grow to, per page kind (data-layout on
       * the chrome): a narrow column for forms and short lists; masonry columns for
       * card pages (grid: up to three, duo: up to two, for pages with a few cards); the
       * wide column for tables and long lists. */
      hass-subpage, #scrollwrap { --z2m-colw:600px; }
      @container z2m (min-width:760px) {
        hass-subpage[data-layout="table"], #scrollwrap[data-layout="table"] { --z2m-colw:1400px; }
      }
      @container z2m (min-width:780px) {
        hass-subpage[data-layout="grid"], #scrollwrap[data-layout="grid"],
        hass-subpage[data-layout="duo"], #scrollwrap[data-layout="duo"] { --z2m-colw:1240px; }
      }
      @container z2m (min-width:1200px) {
        hass-subpage[data-layout="grid"], #scrollwrap[data-layout="grid"] { --z2m-colw:1860px; }
      }
      ha-card { display:block; max-width:var(--z2m-colw, 600px); margin:var(--ha-space-4, 16px) auto 0; }
      .nav-card { overflow:hidden; }
      .card-header { display:flex; align-items:center; justify-content:space-between;
                     gap:var(--ha-space-2, 8px); padding:var(--ha-space-3, 12px) var(--ha-space-4, 16px);
                     color:var(--ha-card-header-color, var(--primary-text-color));
                     font-size:var(--ha-font-size-xl, 20px);
                     font-weight:var(--ha-font-weight-normal, 400);
                     line-height:var(--ha-line-height-condensed, 1.2); }
      .nav-card > .card-header { padding-bottom:var(--ha-space-2, 8px); }
      .card-content { padding:var(--ha-space-4, 16px); }
      .nav-card .card-content { padding:0; }
      /* Row cards zero their padding because the list rows pad themselves. A card
       * whose content is a form or free text opts back in with .pad -- the missing
       * side padding here is exactly what made settings fields sit flush against the
       * card edge on a phone. */
      .nav-card .card-content.pad { padding:var(--ha-space-2, 8px) var(--ha-space-4, 16px)
                                    var(--ha-space-4, 16px); }
      .card-content.pad ha-form { display:block; }

      /* Extended FAB, drawn by hand because ha-fab is not in this bundle. Under
       * hass-subpage it sits in the chrome's own fab slot, which anchors it above the
       * home indicator; in the fallback chrome it is anchored to the scroll area. One
       * elevation style (the theme's), no shadows of its own. */
      .fab { z-index:6;
             display:inline-flex; align-items:center; gap:var(--ha-space-2, 8px);
             height:56px; padding:0 var(--ha-space-5, 20px) 0 var(--ha-space-4, 16px);
             border:none; border-radius:var(--ha-border-radius-lg, 16px);
             background:var(--primary-color); color:var(--text-primary-color);
             font-family:inherit; font-size:var(--ha-font-size-m, 14px);
             font-weight:var(--ha-font-weight-medium, 500); letter-spacing:.1px;
             cursor:pointer;
             box-shadow:var(--ha-box-shadow-l, var(--ha-card-box-shadow, none)); }
      #scrollwrap > .fab { position:absolute;
             right:calc(var(--ha-space-4, 16px) + var(--safe-area-inset-right, 0px));
             bottom:calc(var(--ha-space-4, 16px) + var(--safe-area-inset-bottom, 0px)); }
      /* On a wide screen the button belongs to the content, not to the far corner of
       * the window: it moves in by however much the centred column is narrower than the
       * panel. cqw is the panel's own width; --z2m-colw is the column's maximum. */
      .fab { translate:calc(0px - max(0px, (100cqw - min(var(--z2m-colw, 600px), 100cqw
                    - var(--ha-space-8, 32px))) / 2 - var(--ha-space-4, 16px))); }
      .fab:hover { filter:brightness(1.08); }
      .fab:focus-visible { outline:var(--ha-outline-width, 2px) solid var(--primary-color);
                           outline-offset:var(--ha-space-1, 4px); }
      .fab ha-svg-icon { width:var(--ha-icon-size-m, 24px); height:var(--ha-icon-size-m, 24px); }

      /* Card pages (dashboard, device, diagnostics, options): masonry columns. Cards
       * flow down each column and the columns balance themselves, which a fixed
       * two-column grid could not: a remote with one battery sensor left half the
       * screen empty while the other half scrolled. break-inside keeps every card
       * whole. How many columns, and how wide the block may grow, follow the width of
       * the panel itself (container queries on #app), not the screen: the sidebar takes
       * 256px of a laptop and none of a phone, so a screen width says nothing about
       * the room there is. */
      .cardgrid { max-width:var(--z2m-colw, 600px); margin:var(--ha-space-4, 16px) auto 0; }
      .cardgrid > * { display:inline-block; width:100%; vertical-align:top;
                      break-inside:avoid; margin:0 0 var(--ha-space-4, 16px); }
      .cardgrid > ha-alert { display:block; column-span:all;
                      margin-bottom:var(--ha-space-3, 12px); }
      .cardgrid ha-card { max-width:none; }
      @container z2m (min-width:780px) {
        .cardgrid { columns:2; column-gap:var(--ha-space-6, 24px); }
      }
      @container z2m (min-width:1200px) {
        [data-layout="grid"] .cardgrid { columns:3; }
      }
      .devchips { display:flex; flex-wrap:wrap; gap:var(--ha-space-2, 8px);
                  padding:var(--ha-space-3, 12px) var(--ha-space-4, 16px) 0; }
      /* Home Assistant's own card CSS pulls a .card-content that is not the first
       * child up by 8px, assuming a .card-header with bottom padding sits above it.
       * After a chips row -- which has no bottom padding to give back -- that
       * negative margin lands the content ON TOP of the chips. Give it a real gap. */
      .devchips + .card-content { margin-top:var(--ha-space-2, 8px); }
      /* Same rule, same assumption: a .nav-card header is deliberately trimmed to
       * 8px of bottom padding, which is precisely what the pull takes back, leaving
       * the content flush against the heading. Give it nothing to take. */
      .nav-card > .card-header + .card-content { margin-top:0; }
      .chip2 { display:inline-flex; align-items:center; gap:var(--ha-space-1, 4px);
               padding:2px 10px; border-radius:999px;
               border:1px solid var(--divider-color);
               color:var(--secondary-text-color);
               font-size:var(--ha-font-size-s, 12px); line-height:1.8; }
      .chip2.ok { color:var(--success-color); border-color:var(--success-color); }
      .chip2.bad { color:var(--error-color); border-color:var(--error-color); }
      .chip2.warn { color:var(--warning-color); border-color:var(--warning-color); }

      /* One control row per controllable entity: name and state on the left, HA's
       * own tile controls on the right, brightness on its own line. */
      .ctl { display:flex; align-items:center; gap:var(--ha-space-3, 12px);
             padding:var(--ha-space-2, 8px) var(--ha-space-4, 16px); }
      .ctl + .ctl, .ctl + .ctl-slider, .ctl-slider + .ctl {
             border-top:1px solid var(--divider-color); }
      .ctl-info { flex:1; min-width:0; }
      .ctl-name { font-size:var(--ha-font-size-m, 14px); }
      .ctl-state { color:var(--secondary-text-color); font-size:var(--ha-font-size-s, 12px); }
      .ctl ha-control-switch { width:72px; height:36px; flex:none; }
      .ctl .ctl-btns { display:flex; gap:var(--ha-space-2, 8px); flex:none; }
      .ctl-slider { padding:0 var(--ha-space-4, 16px) var(--ha-space-3, 12px); }
      .ctl-slider ha-control-slider { height:36px; width:100%; }
      .ctl-slider-cap { color:var(--secondary-text-color);
                        font-size:var(--ha-font-size-s, 12px);
                        padding-bottom:var(--ha-space-1, 4px); }
      .ctl.off ha-control-switch { --control-switch-on-color:var(--primary-color); }

      /* Sensor readings: value prominent, label quiet, freshness quieter. */
      .sens-grid { display:grid; gap:var(--ha-space-2, 8px);
                   grid-template-columns:repeat(auto-fill, minmax(150px, 1fr));
                   padding:var(--ha-space-2, 8px) var(--ha-space-4, 16px) var(--ha-space-4, 16px); }
      .sens { padding:var(--ha-space-2, 8px) var(--ha-space-3, 12px);
              border-radius:var(--ha-border-radius-md, 8px);
              background:var(--secondary-background-color); }
      /* A reading is normally a number and a unit. Some converters expose a text
         blob instead -- Aqara's FP300 packs 17 zone booleans into one state that
         HA truncates at its 255 character limit -- and an unclamped one of those
         takes over the card. _sensReading trims the text; this keeps a single long
         token from widening the column even so. */
      .sens-v { font-size:var(--ha-font-size-xl, 20px); line-height:1.3;
                color:var(--primary-text-color); overflow-wrap:anywhere; }
      .sens-v span { font-size:var(--ha-font-size-s, 12px);
                     color:var(--secondary-text-color); }
      /* The unit is the small grey part; a clamped text reading is still the reading. */
      .sens-v span.txt { font-size:inherit; color:inherit; }
      .sens-v.on { color:var(--primary-color); }
      .sens-l { color:var(--secondary-text-color); font-size:var(--ha-font-size-s, 12px);
                white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .sens-t { color:var(--disabled-text-color, var(--secondary-text-color));
                font-size:var(--ha-font-size-xs, 11px); }
      .sens-grid .diag { opacity:.75; }
      ha-expansion-panel { --expansion-panel-summary-padding:0 var(--ha-space-4, 16px);
                           --expansion-panel-content-padding:0; }
      ha-md-list, ha-list-base, .mdlist { display:block; padding:0; background:none; }
      ha-list-base { --ha-list-padding:0; }
      ha-md-list-item { --md-item-overflow:visible; }
      /* A row's text wraps when the column is narrow: the row's own box clips, with no
       * ellipsis, so a long description simply lost its tail next to a button. */
      [slot="headline"], [slot="supporting-text"] { white-space:normal; overflow-wrap:anywhere; }
      /* 2026.11 rows. ha-row-item's own defaults (16px sides, 12px top and bottom, 48px
       * one-line height, 14px headline over 12px supporting text) are the md rows'
       * numbers, so only what HA's own pages also set is carried over: the quiet colour
       * on the start and end parts and on the chevron. */
      ha-list-item-button ha-icon-next { color:var(--secondary-text-color);
                                         --mdc-icon-size:24px; }
      ha-list-item-button::part(start), ha-list-item-base::part(start),
      ha-list-item-button::part(end), ha-list-item-base::part(end) {
        color:var(--secondary-text-color); }
      /* An ha-select with nothing chosen is otherwise a sliver the width of its arrow. */
      ha-select { min-width:10rem; }
      /* ha-button's small size is 32px tall, under the 44px a finger needs. */
      ha-button { --ha-button-height:44px; }
      ha-alert { display:block; margin-bottom:var(--ha-space-3, 12px); }
      /* Page-level notices sit in the same column as the cards under them. */
      .container > ha-alert { max-width:var(--z2m-colw, 600px); margin-inline:auto;
                              box-sizing:border-box; }
      .header-actions { display:flex; flex-wrap:wrap; align-items:center; justify-content:flex-end;
                        gap:var(--ha-space-2, 8px); }
      .network-status .heading { display:flex; align-items:center; column-gap:var(--ha-space-4, 16px); }
      .network-status .heading .icon { display:flex; align-items:center; justify-content:center;
              position:relative; flex-shrink:0; width:var(--ha-touch-target-min-size, 40px);
              height:var(--ha-touch-target-min-size, 40px); overflow:hidden;
              border-radius:var(--ha-border-radius-2xl, 28px); --icon-color:var(--primary-color); }
      .network-status .heading .icon.success { --icon-color:var(--success-color); }
      .network-status .heading .icon.error { --icon-color:var(--error-color); }
      .network-status .heading .icon.pending { --icon-color:var(--secondary-text-color); }
      .network-status .heading .icon:before { position:absolute; inset:0; display:block;
              content:""; background-color:var(--icon-color); opacity:var(--ha-opacity-disabled, .2); }
      .network-status .heading .icon ha-svg-icon { z-index:1; width:var(--ha-icon-size-m, 24px);
              height:var(--ha-icon-size-m, 24px); color:var(--icon-color); }
      .network-status .details { flex:1; min-width:0; color:var(--primary-text-color);
              font-size:var(--ha-font-size-xl, 20px); line-height:var(--ha-line-height-condensed, 1.2); }
      .network-status small, .supporting { color:var(--secondary-text-color);
              font-size:var(--ha-font-size-m, 14px); line-height:var(--ha-line-height-condensed, 1.2); }
      .network-status small.offline { color:var(--error-color); }
      .network-status .heading .logo { height:48px; width:auto; flex-shrink:0; align-self:center; }
      .kv { display:flex; gap:var(--ha-space-4, 16px); padding:var(--ha-space-3, 12px) var(--ha-space-4, 16px);
            font-size:var(--ha-font-size-m, 14px); }
      .kv + .kv { border-top:var(--ha-border-width, 1px) solid var(--divider-color); }
      .kv .k { flex:0 0 45%; color:var(--secondary-text-color); }
      .kv .v { flex:1; min-width:0; overflow-wrap:anywhere; font-family:var(--ha-font-family-code, monospace); }
      .empty { padding:var(--ha-space-8, 32px) var(--ha-space-4, 16px); text-align:center;
               color:var(--secondary-text-color); }
      .note { padding:var(--ha-space-3, 12px) var(--ha-space-4, 16px);
              color:var(--secondary-text-color); font-size:var(--ha-font-size-m, 14px); }
      .actions { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:var(--ha-space-2, 8px);
                 padding:var(--ha-space-2, 8px) var(--ha-space-4, 16px) var(--ha-space-4, 16px); }
      .search { display:flex; align-items:center; gap:var(--ha-space-3, 12px);
                padding:var(--ha-space-2, 8px) var(--ha-space-4, 16px);
                border-bottom:var(--ha-border-width, 1px) solid var(--divider-color); }
      .search input { flex:1; min-width:0; padding:var(--ha-space-2, 8px) 0; border:0; outline:0;
                background:transparent; color:var(--primary-text-color); font:inherit;
                font-size:var(--ha-font-size-l, 16px); }
      .search .grow { flex:1; font-size:var(--ha-font-size-m, 14px); }
      .search .count { flex:none; color:var(--secondary-text-color);
                        font-size:var(--ha-font-size-s, 13px);
                        font-variant-numeric:tabular-nums; white-space:nowrap; }
      .search ha-svg-icon { color:var(--secondary-text-color); }
      /* A no-match state reads as a centered notice, so its Clear action centers too
         rather than inheriting the right-aligned rhythm .actions uses everywhere else. */
      .empty .actions { justify-content:center; padding-top:var(--ha-space-2, 8px); }
      .chip { display:inline-block; padding:0 var(--ha-space-2, 8px); border:var(--ha-border-width, 1px) solid;
              border-radius:var(--ha-border-radius-pill, 999px); color:var(--secondary-text-color);
              font-size:var(--ha-font-size-xs, 12px); line-height:var(--ha-line-height-normal, 1.5);
              white-space:nowrap; }
      .chip.off { color:var(--error-color); }
      .chip.warn { color:var(--warning-color); }
      .chip.ok { color:var(--success-color); }
      .chip[hidden] { display:none; }
      /* Devices as a real table at tablet width, HA's config/devices look. Hidden on
       * phones, where the compact two-line rows remain; the breakpoint below decides
       * which of the two is visible. */
      .dtab { display:none; }
      .dtab-row { display:grid; align-items:center; min-height:56px;
                  grid-template-columns:minmax(0, 5fr) minmax(0, 5fr) minmax(0, 3fr) 112px
                                        minmax(112px, 2fr);
                  gap:var(--ha-space-4, 16px); padding:0 var(--ha-space-4, 16px); }
      .dtab-row[data-ieee] { cursor:pointer; }
      .dtab-row[data-ieee]:hover { background-color:var(--secondary-background-color); }
      .dtab-row[data-ieee]:focus-visible { outline:var(--ha-outline-width, 2px) solid var(--primary-color);
                  outline-offset:-2px; }
      .dtab-head { min-height:40px; color:var(--secondary-text-color);
                   font-size:var(--ha-font-size-s, 12px);
                   border-bottom:var(--ha-border-width, 1px) solid var(--divider-color); }
      .dtab-name, .dtab-dim { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .dtab-dim { color:var(--secondary-text-color); }
      /* Wide views: the devices table and the bindings overview use the room the panel
       * has instead of a phone column between dead gutters (the column's width is
       * --z2m-colw, set per page kind above). */
      @container z2m (min-width:760px) {
        .dtab { display:block; }
        .dlist { display:none; }
      }
      /* Each line of the device page and pane is a block that wraps, so a phone never
       * scrolls sideways; the response-time figures use tabular digits. */
      .lat-when, .lat-line.quiet { color:var(--secondary-text-color);
               font-size:var(--ha-font-size-s, 13px); }
      .lat-when { padding:var(--ha-space-2, 8px) var(--ha-space-4, 16px) 0; }
      .lat-act { display:flex; flex-wrap:wrap; align-items:center; min-width:0;
                 gap:var(--ha-space-2, 8px) var(--ha-space-3, 12px);
                 padding:var(--ha-space-3, 12px) var(--ha-space-4, 16px) 0; }
      .lat-act ha-button.lat-primary { --ha-button-height:44px; --wa-form-control-height:44px;
                 min-height:44px; flex:none; }
      .lat-hint { flex:1 1 12rem; min-width:0; color:var(--secondary-text-color);
                  font-size:var(--ha-font-size-s, 13px); }
      .lat-line { padding:var(--ha-space-2, 8px) var(--ha-space-4, 16px) 0;
                  overflow-wrap:anywhere; }
      .lat-alerts { padding:var(--ha-space-3, 12px) var(--ha-space-4, 16px) 0;
                    min-width:0; max-width:100%; overflow-wrap:anywhere; }
      .lat-alerts ha-alert div + div { margin-top:var(--ha-space-1, 4px); }
      .lsub { padding:var(--ha-space-4, 16px) var(--ha-space-4, 16px) var(--ha-space-1, 4px);
              font-size:var(--ha-font-size-m, 14px);
              font-weight:var(--ha-font-weight-medium, 500); }
      .lat-prog { padding:var(--ha-space-3, 12px) var(--ha-space-4, 16px) 0; min-width:0; }
      .lat-prog-head { display:flex; align-items:center; justify-content:space-between;
                       gap:var(--ha-space-2, 8px); min-width:0; }
      .lat-prog-bar { height:6px; margin-top:var(--ha-space-2, 8px); overflow:hidden;
                      border-radius:var(--ha-border-radius-pill, 999px);
                      background:var(--divider-color); }
      .lat-prog-fill { height:100%; background:var(--primary-color);
                       transition:width .3s ease; }
      @media (prefers-reduced-motion: reduce) { .lat-prog-fill { transition:none; } }
      .lres { display:flex; justify-content:space-between; gap:var(--ha-space-3, 12px);
              min-width:0; padding:var(--ha-space-1, 4px) 0;
              font-size:var(--ha-font-size-s, 13px); }
      .lres-name { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .lres-val { flex:0 1 auto; min-width:0; text-align:right; overflow-wrap:anywhere;
                  color:var(--secondary-text-color); font-variant-numeric:tabular-nums; }
      .lres-val.warn { color:var(--warning-color); }
      .lhelp { color:var(--secondary-text-color); line-height:1.5; overflow-wrap:anywhere;
               font-size:var(--ha-font-size-s, 13px); }
      .lat-bg { margin-top:var(--ha-space-3, 12px);
                border-top:var(--ha-border-width, 1px) solid var(--divider-color); }
      .lat-bg ha-control-switch { height:44px; min-width:44px; }
      .lchart { padding:var(--ha-space-3, 12px) var(--ha-space-4, 16px) 0; min-width:0; }
      .lchart svg { display:block; width:100%; max-width:100%; height:auto; }
      .lchart-key { margin-top:var(--ha-space-1, 4px); color:var(--secondary-text-color);
                    font-size:var(--ha-font-size-s, 13px); }
      .lc-grid { stroke:var(--divider-color); stroke-width:1; }
      .lc-txt { fill:var(--secondary-text-color); font-size:9px; }
      .lc-p50 { fill:none; stroke:var(--primary-color); stroke-width:2; }
      .lc-dot { fill:var(--primary-color); }
      .lc-max { fill:none; stroke:var(--secondary-text-color); stroke-width:1.5;
                stroke-dasharray:4 3; }
      .lc-fail { fill:var(--error-color); }
      .lpings { margin:0; padding:var(--ha-space-2, 8px) var(--ha-space-4, 16px) 0
                var(--ha-space-8, 40px); font-variant-numeric:tabular-nums; }
      .lpings li.warn { color:var(--warning-color); }
      /* ---- Diagnostics. Amber means a person must act, the accent is only for the
       * selected control and the primary button, and every colour comes from the theme.
       * Under 680px the screen is a phone, 680-899 a tablet (no Answers column), and
       * 900 and over a desktop; the pane is a bottom sheet on a phone. */
      .dg { --z2m-colw:1240px; max-width:1240px; margin:var(--ha-space-4, 16px) auto 0; min-width:0;
            padding:0 var(--ha-space-4, 16px); box-sizing:border-box; }
      .dg h2, .dg h3, .dg p { margin:0; }
      .dg button { font:inherit; color:inherit; }
      .dg-top { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between;
                gap:var(--ha-space-3, 12px) var(--ha-space-4, 16px); min-width:0; }
      .dg-headbox { flex:1 1 16rem; min-width:0; }
      .dg-hl { display:flex; align-items:center; gap:var(--ha-space-3, 12px); min-width:0; min-height:56px; }
      .dg-hl h2 { font-size:var(--ha-font-size-2xl, 22px); font-weight:var(--ha-font-weight-medium, 500); line-height:1.25; }
      .dg-hl p { color:var(--secondary-text-color); font-size:var(--ha-font-size-m, 14px); margin-top:2px; }
      .dg-ctl, .dg-btns { display:flex; align-items:center; gap:var(--ha-space-2, 8px); flex-wrap:wrap; min-width:0; }
      .dg-test { --ha-button-height:44px; --wa-form-control-height:44px; min-height:44px; }
      .dg-seg { display:inline-flex; padding:3px; gap:2px; border-radius:var(--ha-border-radius-pill, 999px);
                background:var(--secondary-background-color); }
      .dg-seg button { min-width:44px; min-height:44px; padding:0 var(--ha-space-3, 12px); border:0; cursor:pointer;
                background:transparent; border-radius:var(--ha-border-radius-pill, 999px);
                color:var(--secondary-text-color); white-space:nowrap; }
      .dg-seg button[aria-pressed="true"] { background:var(--card-background-color); color:var(--primary-text-color);
                box-shadow:0 0 0 1px var(--divider-color); }
      .dg-cog, .dg-close, .dg-fx { display:inline-flex; align-items:center; justify-content:center; width:44px; height:44px;
                border-radius:50%; border:var(--ha-border-width, 1px) solid var(--divider-color); background:transparent;
                cursor:pointer; padding:0; color:var(--secondary-text-color); }
      .dg-close { border:0; flex:none; }
      .dg-fx { border:0; }
      .dg-fx[disabled], .dg-fb[disabled] { opacity:.5; cursor:default; }
      .dg-fx ha-svg-icon { transition:transform .2s ease; }
      .dg-fx[aria-expanded="true"] ha-svg-icon { transform:rotate(90deg); }
      .dg button:focus-visible, .dg [role="button"]:focus-visible, .dg-layer button:focus-visible, .dg input:focus-visible,
      .dg-layer .dg-panel:focus-visible { outline:var(--ha-outline-width, 2px) solid var(--primary-color); outline-offset:2px; }
      .dg-g { width:22px; height:22px; flex:none; }
      .dg-g.big { width:40px; height:40px; }
      .dg-gf { fill:currentColor; opacity:.14; }
      .dg-gr { fill:none; stroke:currentColor; stroke-width:1.6; }
      .dg-g.attn { color:var(--warning-color); }
      .dg-g.look { color:var(--secondary-text-color); }
      .dg-g.ok { color:var(--success-color); }
      .dg-g.none { color:var(--secondary-text-color); opacity:.7; }
      .dg-sk { display:block; height:12px; border-radius:6px; background:var(--divider-color); opacity:.6;
               animation:dgpulse 1.6s ease-in-out infinite alternate; }
      .dg-sk.dot { width:28px; height:28px; border-radius:50%; flex:none; }
      .dg-sk.line { width:11rem; max-width:60vw; margin:6px 0; }
      .dg-sk.line.s { width:7rem; }
      @keyframes dgpulse { from { opacity:.25; } to { opacity:.6; } }
      .dg-stops { display:flex; align-items:stretch; margin-top:var(--ha-space-4, 16px); min-width:0; }
      .dg-stop { flex:1 1 0; min-width:0; display:flex; align-items:center; gap:var(--ha-space-3, 12px);
                 padding:var(--ha-space-3, 12px) var(--ha-space-4, 16px); min-height:64px; box-sizing:border-box; text-align:left;
                 background:var(--card-background-color); border:var(--ha-border-width, 1px) solid var(--divider-color);
                 border-radius:var(--ha-border-radius-lg, 12px); cursor:pointer; }
      .dg-stop[aria-current="page"] { background:color-mix(in srgb, var(--primary-color) 14%, var(--card-background-color));
                 border-color:color-mix(in srgb, var(--primary-color) 55%, transparent); }
      .dg-stop .st { display:flex; flex-direction:column; min-width:0; gap:2px; }
      .dg-stop b { font-weight:var(--ha-font-weight-medium, 500); overflow-wrap:anywhere; }
      .dg-stop small { color:var(--secondary-text-color); font-size:var(--ha-font-size-s, 13px); overflow-wrap:anywhere; }
      .dg-conn { flex:0 0 24px; align-self:center; height:2px; background:var(--divider-color); }
      .dg-ticks { display:inline-flex; flex:none; }
      .dg-ticks .dg-g + .dg-g { margin-left:-10px; }
      .dg-stage { position:relative; margin-top:var(--ha-space-4, 16px); min-width:0; }
      .dg-in { min-width:0; }
      .dg-in.stale { opacity:.55; transition:opacity .15s ease; }
      .dg-in.fade { animation:dgfade .2s ease both; }
      .dg-in .cardgrid, .dg-in ha-card { max-width:none; }
      .dg-in > ha-alert { display:block; margin-bottom:var(--ha-space-3, 12px); }
      @keyframes dgfade { from { opacity:0; } to { opacity:1; } }
      .dg-card { background:var(--card-background-color); border:var(--ha-border-width, 1px) solid var(--divider-color);
                 border-radius:var(--ha-border-radius-lg, 12px); overflow:hidden; min-width:0; }
      .dg-note { padding:var(--ha-space-4, 16px); color:var(--secondary-text-color); }
      .dg-gh { padding:var(--ha-space-3, 12px) var(--ha-space-4, 16px) var(--ha-space-1, 4px); font-weight:var(--ha-font-weight-medium, 500);
               font-size:var(--ha-font-size-s, 13px); color:var(--secondary-text-color); text-transform:none; }
      .dg-gh span { margin-left:var(--ha-space-1, 4px); }
      .dg-r { display:flex; align-items:center; gap:var(--ha-space-3, 12px); min-height:46px; box-sizing:border-box; min-width:0;
              padding:0 var(--ha-space-4, 16px); }
      .dg-r[role="button"] { cursor:pointer; border-top:var(--ha-border-width, 1px) solid transparent; }
      .dg-r[role="button"]:hover { background:var(--secondary-background-color); }
      .dg-r[role="button"] + .dg-r[role="button"] { border-top-color:var(--divider-color); }
      .dg-r.dg-th { min-height:60px; color:var(--secondary-text-color); font-size:var(--ha-font-size-s, 13px);
                    border-bottom:var(--ha-border-width, 1px) solid var(--divider-color); }
      .dg-r span { min-width:0; }
      .c-g { flex:0 0 22px; display:inline-flex; }
      .c-n { flex:0 1 190px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .dg-r.fine .c-n { padding-left:0; }
      .dg-th .c-w { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
      .dg-r[aria-current="true"] { background:color-mix(in srgb, var(--primary-color) 12%, transparent);
                                   box-shadow:inset 3px 0 0 var(--primary-color); }
      .c-w { flex:1 1 140px; color:var(--secondary-text-color); font-size:var(--ha-font-size-s, 13px); overflow-wrap:anywhere; }
      .c-c { flex:0 1 220px; min-width:120px; }
      .c-c .axis { display:flex; justify-content:space-between; margin-top:2px; font-size:11px; }
      .c-a { flex:0 0 84px; text-align:right; }
      .c-s { flex:0 0 56px; display:inline-flex; justify-content:center; }
      .c-l { flex:0 0 140px; display:inline-flex; align-items:center; gap:var(--ha-space-2, 8px); }
      .c-x { flex:0 0 24px; display:inline-flex; justify-content:flex-end; color:var(--secondary-text-color); }
      .c-r, .c-u { display:none; }
      .dg-r.rel .c-u { display:inline-flex; flex:1 1 200px; align-items:center; gap:var(--ha-space-3, 12px); }
      .dg-r.dg-th .c-u { display:block; flex:1 1 200px; }
      .dg-relay-group + .dg-relay-group { border-top:var(--ha-border-width, 1px) solid var(--divider-color); }
      .dg-relay { display:flex; align-items:center; padding-right:var(--ha-space-2, 8px); }
      .dg-rel-toggle { flex:1; width:100%; border:0; background:transparent; text-align:left; cursor:pointer; }
      .dg-rel-toggle:hover { background:var(--secondary-background-color); }
      .dg-rel-toggle[aria-expanded="true"] .c-x { transform:rotate(90deg); }
      .dg-relay .dg-fx { flex:none; }
      .dg-fx[aria-current="true"] { background:color-mix(in srgb, var(--primary-color) 12%, transparent); }
      .rels > .dg-th { padding-right:68px; }
      .dg-rel-devices { border-top:var(--ha-border-width, 1px) solid var(--divider-color); }
      .dg-rel-table { width:100%; table-layout:fixed; border-collapse:collapse; }
      .dg-rel-table th, .dg-rel-table td { padding:var(--ha-space-2, 8px) var(--ha-space-3, 12px);
                 text-align:right; overflow-wrap:anywhere; }
      .dg-rel-table th { font-weight:var(--ha-font-weight-medium, 500); }
      .dg-rel-table th:first-child { width:40%; text-align:left; }
      .dg-rel-table thead th { color:var(--secondary-text-color); font-size:var(--ha-font-size-s, 13px); }
      .dg-rel-table tbody tr + tr { border-top:var(--ha-border-width, 1px) solid var(--divider-color); }
      .dg .dg-rel-name { display:block; width:100%; min-height:44px; padding:0; border:0; background:transparent;
                 color:var(--primary-color); cursor:pointer; text-align:left; overflow-wrap:anywhere; }
      .dg .num { font-variant-numeric:tabular-nums; }
      .dg .num.hot, .dg .hot { color:color-mix(in srgb, var(--warning-color) 70%, var(--primary-text-color)); }
      .dg .q { color:var(--secondary-text-color); font-size:var(--ha-font-size-s, 13px); }
      .dg-up { font-size:11px; color:var(--secondary-text-color); }
      .dg-up.hot { color:color-mix(in srgb, var(--warning-color) 70%, var(--primary-text-color)); }
      .dg-chip { display:inline-block; margin-left:var(--ha-space-2, 8px); font-size:12px; white-space:nowrap;
                 color:var(--secondary-text-color); opacity:.8; }
      .dg-chip::before { content:"\\00b7\\00a0"; }
      .dg-bars rect { fill:var(--divider-color); }
      .dg-bars rect.f { fill:var(--secondary-text-color); }
      .dg-bars { width:20px; height:16px; }
      .dg-bars.weak rect.f { fill:var(--warning-color); }
      .dg-cells { display:block; width:100%; }
      .dg-cells rect.o { fill:var(--secondary-text-color); opacity:.45; }
      .dg-cells rect.t { fill:var(--warning-color); }
      .dg-cells rect.n { fill:none; stroke:var(--divider-color); stroke-width:1; }
      .dg-cells.fleet rect.n { fill:var(--divider-color); stroke:none; }
      .dg-lb .tr { fill:var(--divider-color); }
      .dg-lb .fl { fill:var(--secondary-text-color); }
      .dg-lb.hot .fl { fill:var(--warning-color); }
      .dg-ub { display:block; flex:1 1 auto; height:8px; border-radius:4px; background:var(--divider-color); overflow:hidden; }
      .dg-ub i { display:block; height:100%; background:var(--secondary-text-color); border-radius:4px; transform-origin:left; }
      .dg-ub.hot i { background:var(--warning-color); }
      .dg-fold { display:flex; flex-wrap:wrap; align-items:center; gap:var(--ha-space-2, 8px) var(--ha-space-4, 16px);
                 min-height:56px; padding:var(--ha-space-1, 4px) var(--ha-space-4, 16px); box-sizing:border-box;
                 border-top:var(--ha-border-width, 1px) solid var(--divider-color); }
      .dg-fb { display:inline-flex; align-items:center; gap:var(--ha-space-2, 8px); min-height:44px; padding:0; border:0; background:transparent; cursor:pointer; }
      .dg-fb span { color:var(--secondary-text-color); }
      .dg-key { display:flex; align-items:center; gap:var(--ha-space-2, 8px); padding:var(--ha-space-2, 8px) var(--ha-space-4, 16px);
                color:var(--secondary-text-color); font-size:12px; flex-wrap:wrap; border-bottom:var(--ha-border-width, 1px) solid var(--divider-color); }
      .dg-key i { display:inline-block; width:10px; height:10px; border-radius:3px; margin-left:var(--ha-space-2, 8px); }
      .dg-key i:first-child { margin-left:0; }
      .dg-key i.o { background:var(--secondary-text-color); opacity:.45; }
      .dg-key i.t { background:var(--warning-color); width:6px; height:14px; }
      .dg-key i.n { border:1px solid var(--divider-color); }
      .dg-more { cursor:pointer; color:var(--secondary-text-color); }
      .dg-card.no-tl { max-width:900px; }
      .dg-q { display:inline-flex; align-items:center; gap:var(--ha-space-2, 8px); flex:0 1 220px; min-height:44px; padding:0 var(--ha-space-3, 12px);
              box-sizing:border-box; border-radius:var(--ha-border-radius-pill, 999px); background:var(--secondary-background-color);
              color:var(--secondary-text-color); }
      .dg-q input { flex:1; min-width:0; border:0; background:transparent; color:var(--primary-text-color); font:inherit; outline-offset:6px; }
      .dg-q ha-svg-icon { width:20px; height:20px; flex:none; }
      .dg-fact { display:flex; align-items:center; flex-wrap:wrap; gap:var(--ha-space-3, 12px) var(--ha-space-4, 16px);
                 padding:var(--ha-space-4, 16px); margin-bottom:var(--ha-space-3, 12px);
                 background:var(--card-background-color); border:var(--ha-border-width, 1px) solid var(--divider-color);
                 border-radius:var(--ha-border-radius-lg, 12px); }
      .dg-fact > div { flex:1 1 16rem; min-width:0; }
      .dg-fact h3 { font-size:var(--ha-font-size-l, 16px); font-weight:var(--ha-font-weight-medium, 500); }
      .dg-fact p { margin-top:4px; color:var(--secondary-text-color); }
      .dg-foot { padding:var(--ha-space-3, 12px) var(--ha-space-4, 16px); color:var(--secondary-text-color);
                 border-top:var(--ha-border-width, 1px) solid var(--divider-color); font-size:var(--ha-font-size-s, 13px); }
      .dg-flow { display:flex; flex-wrap:wrap; align-items:center; gap:var(--ha-space-2, 8px); padding:var(--ha-space-3, 12px) var(--ha-space-4, 16px) 0; }
      .dg-node { display:flex; align-items:center; gap:var(--ha-space-2, 8px); }
      .dg-hop { display:flex; align-items:center; gap:var(--ha-space-2, 8px); color:var(--secondary-text-color); font-size:var(--ha-font-size-s, 13px); }
      .dg-hop i { width:24px; height:2px; background:var(--divider-color); }
      .dg-hop small { display:block; }
      .dg-how { padding:var(--ha-space-2, 8px) 0; }
      .dg-how summary { min-height:44px; display:flex; align-items:center; cursor:pointer; }
      /* The pane (wide) and the sheet (narrow). */
      .dg-layer .dg-panel { background:var(--card-background-color); color:var(--primary-text-color); box-sizing:border-box;
                            display:flex; flex-direction:column; min-width:0; outline:none; }
      .dg-layer.pane { position:absolute; top:0; right:0; bottom:0; width:min(400px, 100%); pointer-events:none; z-index:5; }
      .dg-layer.pane .dg-scrim { display:none; }
      .dg-layer.pane .dg-panel { position:sticky; top:8px; max-height:calc(100dvh - 176px); pointer-events:auto;
                 border:var(--ha-border-width, 1px) solid var(--divider-color); border-radius:var(--ha-border-radius-lg, 12px);
                 box-shadow:0 8px 28px color-mix(in srgb, black 30%, transparent); overflow:hidden; }
      .dg-layer.sheet { position:absolute; inset:0; z-index:30; }
      .dg-layer.sheet .dg-scrim { position:absolute; inset:0; background:color-mix(in srgb, var(--primary-background-color) 35%, black); opacity:.7; }
      .dg-layer.sheet .dg-panel { position:absolute; left:0; right:0; bottom:0; max-height:90%; min-height:50%;
                 border-radius:16px 16px 0 0; box-shadow:0 -8px 28px color-mix(in srgb, black 30%, transparent);
                 padding-bottom:var(--safe-area-inset-bottom, 0px); }
      .dg-ph { display:flex; align-items:center; gap:var(--ha-space-3, 12px); padding:var(--ha-space-3, 12px) var(--ha-space-3, 12px) var(--ha-space-2, 8px) var(--ha-space-4, 16px); flex:none; }
      .dg-ph h2 { flex:1; min-width:0; font-size:var(--ha-font-size-l, 16px); font-weight:var(--ha-font-weight-medium, 500); overflow-wrap:anywhere; }
      .dg-pbody { overflow:auto; padding:0 var(--ha-space-4, 16px) var(--ha-space-4, 16px); min-height:0; overscroll-behavior:contain; }
      .dg-layer.enter.pane .dg-panel { animation:dgslide .22s ease both; }
      .dg-layer.enter.sheet .dg-panel { animation:dgrise .24s ease both; }
      .dg-layer.enter.sheet .dg-scrim { animation:dgfade .2s ease both; }
      .dg-layer.leave.pane .dg-panel { animation:dgslide .18s ease reverse both; }
      .dg-layer.leave.sheet .dg-panel { animation:dgrise .18s ease reverse both; }
      .dg-layer.leave.sheet .dg-scrim { animation:dgfade .18s ease reverse both; }
      @keyframes dgslide { from { transform:translateX(24px); opacity:0; } to { transform:none; opacity:1; } }
      @keyframes dgrise { from { transform:translateY(40px); opacity:0; } to { transform:none; opacity:1; } }
      .dg-cause { margin:0 0 var(--ha-space-3, 12px); line-height:1.5; overflow-wrap:anywhere; }
      .dg-sec { margin-top:var(--ha-space-4, 16px); min-width:0; }
      .dg-sec h3 { font-size:var(--ha-font-size-m, 14px); font-weight:var(--ha-font-weight-medium, 500); }
      .dg-sech { display:flex; justify-content:space-between; align-items:baseline; gap:var(--ha-space-2, 8px); margin-bottom:var(--ha-space-2, 8px); }
      .dg-sech span, .dg-axis { color:var(--secondary-text-color); font-size:12px; }
      .dg-axis { display:flex; justify-content:space-between; margin-top:2px; }
      .dg-path { margin-top:var(--ha-space-2, 8px); }
      .dg-st { display:flex; align-items:flex-start; gap:var(--ha-space-3, 12px); }
      .dg-st .dot { flex:none; box-sizing:border-box; width:14px; height:14px; margin:3px 5px 0; border-radius:50%;
                     background:var(--primary-text-color); }
      .dg-st.relay .dot { background:transparent; border:2px solid var(--secondary-text-color); }
      .dg-st.coord .dot { background:transparent; border:2px solid var(--primary-color); }
      .dg-st b { font-weight:var(--ha-font-weight-medium, 500); overflow-wrap:anywhere; }
      .dg-st small { display:block; color:var(--secondary-text-color); font-size:var(--ha-font-size-s, 13px); }
      .dg-ln { display:flex; align-items:center; gap:var(--ha-space-3, 12px); min-height:36px; margin-left:11px; }
      .dg-ln .sg { flex:none; align-self:stretch; width:0; border-left:2px solid var(--divider-color); margin:0 11px 0 0; }
      .dg-ln.weak .sg { border-left-style:dashed; border-left-color:var(--warning-color); }
      .dg-ln > span { display:flex; align-items:center; gap:var(--ha-space-2, 8px); min-width:0; font-size:var(--ha-font-size-s, 13px); overflow-wrap:anywhere; }
      .dg-also { margin-top:var(--ha-space-2, 8px); color:var(--secondary-text-color); font-size:var(--ha-font-size-s, 13px); }
      .dg-kvs { border-top:var(--ha-border-width, 1px) solid var(--divider-color); }
      .dg-kv { display:flex; justify-content:space-between; gap:var(--ha-space-3, 12px); min-height:44px; align-items:center;
               border-bottom:var(--ha-border-width, 1px) solid var(--divider-color); }
      .dg-kv span { color:var(--secondary-text-color); }
      .dg-kv b { font-weight:var(--ha-font-weight-medium, 500); text-align:right; font-variant-numeric:tabular-nums; }
      .dg-acts { display:flex; flex-wrap:wrap; gap:var(--ha-space-2, 8px); margin-top:var(--ha-space-4, 16px); }
      .dg-pbody .dg-acts { position:sticky; bottom:0; background:var(--card-background-color); padding:var(--ha-space-3, 12px) 0 var(--ha-space-4, 16px); margin-bottom:calc(-1 * var(--ha-space-4, 16px)); }
      .dg-acts ha-button { --ha-button-height:44px; --wa-form-control-height:44px; min-height:44px; }
      .dg-test { flex:1 1 100%; display:grid; gap:var(--ha-space-2, 8px); min-width:0; }
      .dg-slots { display:flex; flex-wrap:wrap; gap:var(--ha-space-2, 8px); }
      .dg-slot { display:inline-flex; align-items:center; justify-content:center; min-width:76px; height:32px; box-sizing:border-box;
                 padding:0 var(--ha-space-3, 12px); border-radius:var(--ha-border-radius-pill, 999px); font-variant-numeric:tabular-nums;
                 font-size:var(--ha-font-size-s, 13px); background:var(--secondary-background-color); color:var(--primary-text-color); }
      .dg-slot.wait { color:var(--secondary-text-color); background:transparent;
                 box-shadow:inset 0 0 0 var(--ha-border-width, 1px) var(--divider-color); }
      .dg-slot.now { color:var(--primary-color); box-shadow:inset 0 0 0 var(--ha-border-width, 1px) var(--primary-color);
                 animation:dgpulse .8s ease-in-out infinite alternate; }
      .dg-slot.bad { color:var(--warning-color); box-shadow:inset 0 0 0 var(--ha-border-width, 1px) var(--warning-color); }
      .dg-tl { font-size:var(--ha-font-size-m, 14px); }
      .dg-tl.hot { color:var(--warning-color); }
      .dg-tl small { display:block; color:var(--secondary-text-color); font-size:var(--ha-font-size-s, 13px); }
      .dg-adv { margin:0; color:var(--secondary-text-color); font-size:var(--ha-font-size-s, 13px); line-height:1.45; }
      .dg-layer .lat-line, .dg-in .lat-line { padding-left:0; padding-right:0; }
      /* The first paint: bars and cells grow once, a little apart, never in a loop. */
      .dg-card.grow .dg-r[role="button"] .dg-cells, .dg-card.grow .dg-lb .fl, .dg-card.grow .dg-ub i {
                 animation:dggrow .5s ease both; animation-delay:calc(var(--i, 0) * 30ms); }
      .dg-card.grow .dg-r[role="button"] .dg-cells { transform-origin:left; }
      .dg-card.grow .dg-lb .fl { transform-box:fill-box; transform-origin:left; }
      @keyframes dggrow { from { transform:scaleX(.1); opacity:0; } to { transform:none; opacity:1; } }
      @container z2m (max-width:899px) {
        .c-a, .dg-r:not(.rel) .c-s, .dg-r:not(.rel) .c-l { display:none; }
        .dg-r:not(.rel) { display:grid; grid-template-columns:22px minmax(150px, 1fr) 150px auto 24px;
                grid-template-areas:"g n c r x" "g w c r x"; column-gap:var(--ha-space-3, 12px); align-content:center;
                min-height:60px; padding-top:var(--ha-space-2, 8px); padding-bottom:var(--ha-space-2, 8px); }
        .dg-r:not(.rel) .c-g { grid-area:g; align-self:center; }
        .dg-r:not(.rel) .c-n { grid-area:n; flex:none; }
        .dg-r:not(.rel) .c-w { grid-area:w; flex:none; }
        .dg-r:not(.rel) .c-c { grid-area:c; align-self:center; min-width:0; }
        .dg-r:not(.rel) .c-x { grid-area:x; align-self:center; }
        .dg-r:not(.rel) .c-r { grid-area:r; display:inline-flex; align-items:center; gap:var(--ha-space-2, 8px); align-self:center; justify-content:flex-start; }
        .dg-r.dg-th:not(.rel) { min-height:60px; }
        .dg-r.dg-th .c-w { display:none; }
        .dg-r.dg-th .c-r { display:block; }
        .dg-r.dg-more { display:flex; min-height:46px; }
      }
      @container z2m (max-width:359px) { .dg-ctl, .dg-btns { flex-wrap:wrap; } }
      @container z2m (max-width:679px) {
        .dg { padding:0 var(--ha-space-3, 12px); }
        .dg-top { align-items:flex-start; }
        .dg-ctl { width:100%; flex-wrap:nowrap; }
        #dgwin { flex:1 1 auto; min-width:0; }
        .dg-seg { display:flex; }
        .dg-seg button { flex:1 1 0; min-width:0; padding:0 4px; }
        .dg-btns { flex-wrap:nowrap; flex:none; }
        .dg-stops { display:grid; grid-template-columns:repeat(3, minmax(0, 1fr)); gap:var(--ha-space-1, 4px);
                    padding:var(--ha-space-2, 8px); box-sizing:border-box; background:var(--card-background-color);
                    border:var(--ha-border-width, 1px) solid var(--divider-color); border-radius:var(--ha-border-radius-lg, 12px); }
        .dg-stop { flex-direction:column; align-items:center; justify-content:center; text-align:center; gap:var(--ha-space-1, 4px);
                   min-height:0; padding:var(--ha-space-2, 8px) var(--ha-space-1, 4px); background:transparent; border-color:transparent; }
        .dg-stop[aria-current="page"] { background:color-mix(in srgb, var(--primary-color) 14%, transparent);
                   border-color:color-mix(in srgb, var(--primary-color) 55%, transparent); }
        .dg-stop .st { align-items:center; }
        .dg-stop b { font-size:var(--ha-font-size-s, 13px); line-height:1.25; }
        .dg-stop small { display:none; }
        .dg-conn { display:none; }
        .dg-r:not(.rel) { min-height:60px; display:grid; grid-template-columns:22px minmax(0, 1fr) auto 24px;
                grid-template-areas:"g n r x" "g w r x"; column-gap:var(--ha-space-3, 12px); align-content:center; padding-top:var(--ha-space-2, 8px); padding-bottom:var(--ha-space-2, 8px); }
        .dg .dg-r.dg-th { display:none; }
        .dg-r:not(.rel) .c-g { grid-area:g; align-self:center; }
        .dg-r:not(.rel) .c-n { grid-area:n; flex:none; }
        .dg-r:not(.rel) .c-w { grid-area:w; flex:none; }
        .dg-r:not(.rel) .c-x { grid-area:x; align-self:center; }
        .dg-r .c-c, .dg-r .c-a, .dg-r .c-s, .dg-r .c-l { display:none; }
        .dg-r.rel .c-a { display:none; }
        .dg-r:not(.rel) .c-r { grid-area:r; display:inline-flex; align-items:center; gap:var(--ha-space-2, 8px); align-self:center; }
        .dg-r.rel { display:grid; grid-template-areas:"g n s x" "g u s x"; grid-template-columns:22px minmax(0, 1fr) auto 24px;
                min-height:60px; column-gap:var(--ha-space-3, 12px); row-gap:var(--ha-space-1, 4px); align-content:center;
                padding-top:var(--ha-space-2, 8px); padding-bottom:var(--ha-space-2, 8px); }
        .dg-r.rel .c-g { grid-area:g; align-self:center; }
        .dg-r.rel .c-n { grid-area:n; flex:none; }
        .dg-r.rel .c-x { grid-area:x; align-self:center; }
        .dg-r.rel .c-s { grid-area:s; display:inline-flex; align-self:center; }
        .dg-r.rel .c-u { grid-area:u; display:flex; }
        .dg-r.rel .c-r { display:none; }
        .dg-r.dg-more { display:grid; grid-template-areas:"g n x"; grid-template-columns:22px minmax(0, 1fr) 24px; min-height:46px; }
        .dg-r.dg-more .c-n { grid-area:n; }
        .dg-r.dg-more .c-x { grid-area:x; }
        .dg-key { display:none; }
        .dg-fold { padding-left:var(--ha-space-3, 12px); padding-right:var(--ha-space-3, 12px); }
        .dg-q { flex:1 1 10rem; }
        .dg-fact > ha-button { margin-left:0; }
      }
      @media (prefers-reduced-motion: reduce) {
        .dg-sk, .dg-in.fade, .dg-layer .dg-panel, .dg-layer .dg-scrim, .dg-card.grow *, .dg-slot.now { animation:none !important; }
        .dg-fx ha-svg-icon { transition:none; }
      }
      /* Channel energy scan: the staged progress row and the bar chart. */
      .scan-steps { display:flex; flex-wrap:wrap; align-items:center;
                    gap:var(--ha-space-2, 8px) var(--ha-space-6, 24px);
                    padding:var(--ha-space-2, 8px) var(--ha-space-4, 16px); }
      .scan-step { display:inline-flex; align-items:center; gap:var(--ha-space-2, 8px);
                   color:var(--secondary-text-color); font-size:var(--ha-font-size-m, 14px); }
      .scan-step.active { color:var(--primary-text-color); }
      .scan-step.done { color:var(--success-color); }
      .scan-step ha-svg-icon { width:18px; height:18px; }
      .scan-dot { width:8px; height:8px; border-radius:50%; background:var(--divider-color); }
      .echart { padding:var(--ha-space-2, 8px) var(--ha-space-4, 16px) 0; }
      .echart svg { display:block; width:100%; height:auto; }
      .ec-val { font-size:11px; fill:var(--primary-text-color); }
      .ec-ch { font-size:11px; fill:var(--secondary-text-color); }
      .ec-use { font-size:10px; font-weight:600; letter-spacing:.04em;
                text-transform:uppercase; fill:var(--primary-color); }
      /* The only bare control left: the device search, and only while HA has not
       * registered ha-textfield. Metrics copied from HA's own text field so the
       * substitution is not visible. */
      input.fallback { box-sizing:border-box; flex:1; min-width:0;
              min-height:max(44px, var(--ha-touch-target-min-size, 44px));
              padding:var(--ha-space-2, 8px);
              border:var(--ha-border-width, 1px) solid var(--divider-color);
              border-radius:var(--ha-border-radius-md, 8px);
              background:var(--card-background-color); color:var(--primary-text-color);
              font:inherit; font-size:var(--ha-font-size-m, 14px); }
      input.fallback:focus-visible { outline:var(--ha-outline-width, 2px) solid var(--primary-color);
              outline-offset:var(--ha-space-1, 4px); }
      /* Every control the operator edits is one of HA's own components, which brings
       * its own metrics, focus ring and narrow-screen behaviour. Hand-rolled controls
       * in HA's row slot are what collapsed the labels and inflated the rows. */
      ha-form { display:block; }
      /* Deliberately NO width on HA's controls. Forcing a full-width control inside
       * ha-settings-row collapses the row's heading to zero -- the same fault that
       * made these screens unusable on a phone, one component later. HA's own
       * components size themselves, and the row is told when it is narrow. */
      ha-settings-row { padding:0 var(--ha-space-4, 16px); }
      ha-button:focus-visible, ha-icon-button:focus-visible {
              outline:var(--ha-outline-width, 2px) solid var(--primary-color);
              outline-offset:var(--ha-space-1, 4px); }
      /* Firmware progress. A determinate bar fills; an indeterminate one sweeps,
       * because Zigbee2MQTT reports nothing for the first stretch of a transfer and
       * drawing 0% there reads as "stuck". */
      .ota-group { padding:var(--ha-space-3, 12px) var(--ha-space-4, 16px) 0;
                   color:var(--secondary-text-color);
                   font-size:var(--ha-font-size-s, 13px); text-transform:uppercase;
                   letter-spacing:.04em; }
      .ota-cell { display:flex; align-items:center; gap:var(--ha-space-2, 8px); }
      /* Firmware on a wide panel: two columns of rows, each section header kept with the
       * rows under it. */
      @container z2m (min-width:960px) {
        #otalist { columns:2; column-gap:0; column-rule:1px solid var(--divider-color); }
        #otalist .ota-group { break-after:avoid; }
        #otalist ha-md-list-item, #otalist ha-list-item-button, #otalist ha-list-item-base {
          break-inside:avoid; }
      }
      .ota-bar { position:relative; width:72px; height:6px; overflow:hidden;
                 border-radius:var(--ha-border-radius-pill, 999px);
                 background:var(--divider-color); }
      .ota-fill { height:100%; background:var(--warning-color);
                  transition:width .3s ease; }
      .ota-bar.unknown .ota-fill { width:40%; animation:otasweep 1.2s ease-in-out infinite; }
      @keyframes otasweep {
        0% { transform:translateX(-100%); }
        100% { transform:translateX(250%); }
      }
      @media (prefers-reduced-motion: reduce) {
        .ota-bar.unknown .ota-fill { animation:none; width:100%; opacity:.4; }
      }
      .pair-identity { padding:var(--ha-space-3, 12px) var(--ha-space-4, 16px);
                       border:var(--ha-border-width, 1px) solid var(--divider-color);
                       border-radius:var(--ha-border-radius-md, 8px); }
      .pair-identity strong, .pair-identity code { display:block; overflow-wrap:anywhere; }

      /* ---------------------------------------------------------- settings */
      /* One vertical rhythm, the .kv convention: a top divider between siblings,
       * no padding on the row itself so a composite/group's ha-expansion-panel
       * (which pads its own summary/content) never doubles up. */
      .setrow { min-height:48px; box-sizing:border-box; }
      .setrow + .setrow { border-top:var(--ha-border-width, 1px) solid var(--divider-color); }
      details.setrow > summary { list-style:none; cursor:pointer; }
      details.setrow > summary::-webkit-details-marker { display:none; }
      .setrow-top { display:flex; flex-wrap:wrap; align-items:center;
                    gap:var(--ha-space-4, 16px); padding:var(--ha-space-3, 12px) var(--ha-space-4, 16px); }
      .setrow-label { flex:1; min-width:0; }
      .setrow-name, .setgroup-title { font-size:var(--ha-font-size-m, 14px); color:var(--primary-text-color); }
      .setgroup-title { flex:1; text-transform:uppercase; letter-spacing:.04em;
                         font-size:var(--ha-font-size-s, 13px); color:var(--secondary-text-color); }
      .setgroup-note { padding:0 var(--ha-space-4, 16px) var(--ha-space-2, 8px);
                        color:var(--secondary-text-color); font-size:var(--ha-font-size-s, 13px); }
      .setrow-desc { padding:0 var(--ha-space-4, 16px); margin-top:var(--ha-space-1, 4px);
                     color:var(--secondary-text-color); font-size:var(--ha-font-size-s, 13px);
                     line-height:1.4; display:-webkit-box; -webkit-line-clamp:2;
                     -webkit-box-orient:vertical; overflow:hidden; max-height:calc(1.4em * 2); }
      .setrow-desc.expanded { -webkit-line-clamp:unset; overflow:visible; max-height:none; }
      /* A trailing block, never inline inside the clamped text: an inline button
       * sharing the clamped box's line count is exactly what made -webkit-line-
       * clamp's reported height unreliable and let the second line bleed into
       * the meta row below it. */
      .setrow-more { padding:0 var(--ha-space-4, 16px); margin-top:var(--ha-space-1, 4px); }
      .setrow-meta:empty { display:none; }
      .setrow-meta { padding:0 var(--ha-space-4, 16px) var(--ha-space-3, 12px);
                     margin-top:var(--ha-space-1, 4px);
                     color:var(--secondary-text-color); font-size:var(--ha-font-size-s, 12px);
                     font-variant-numeric:tabular-nums; }
      .seterr { padding:0 var(--ha-space-4, 16px) var(--ha-space-3, 12px);
                margin-top:var(--ha-space-2, 8px);
                color:var(--error-color); font-size:var(--ha-font-size-s, 13px); }
      .seterr[hidden] { display:none; }
      .setrow-summary { color:var(--secondary-text-color); font-size:var(--ha-font-size-s, 13px); }
      .linklike { all:unset; cursor:pointer; position:relative; color:var(--primary-color);
                  font-size:var(--ha-font-size-s, 13px); }
      /* A text button is a line of text tall; the invisible box around it brings the
       * touch target to 44px without moving anything. */
      .linklike::after { content:""; position:absolute; inset:-15px -8px; }
      .setrow-ctl { flex:none; max-width:60%; }
      @container z2m (min-width:700px) { .setrow-ctl { max-width:320px; } }
      .setrow[data-etype="text"] .setrow-ctl, .setrow[data-etype="list"] .setrow-ctl { width:100%; max-width:none; }
      @container z2m (max-width:600px) {
        .setrow[data-etype="text"] .setrow-top, .setrow[data-etype="list"] .setrow-top {
          flex-direction:column; align-items:stretch; }
      }
      .setnumwrap { display:inline-flex; align-items:center; gap:var(--ha-space-2, 8px); }
      .setnumwrap input.fallback { width:136px; }
      .setunit { color:var(--secondary-text-color); font-size:var(--ha-font-size-s, 13px); }
      input.fallback.invalid { border-color:var(--error-color); }
      select.fallback { box-sizing:border-box; min-height:max(44px, var(--ha-touch-target-min-size, 44px));
                         padding:var(--ha-space-2, 8px);
                         border:var(--ha-border-width, 1px) solid var(--divider-color);
                         border-radius:var(--ha-border-radius-md, 8px);
                         background:var(--card-background-color); color:var(--primary-text-color);
                         font:inherit; font-size:var(--ha-font-size-m, 14px); }
      select.fallback.compact, input.fallback.compact { min-height:44px;
                         padding:var(--ha-space-1, 4px) var(--ha-space-2, 8px); width:96px; }
      .setseg { display:inline-flex; gap:var(--ha-space-2, 8px); }
      .fallback-btn { box-sizing:border-box; min-height:max(44px, var(--ha-touch-target-min-size, 44px));
                      padding:0 var(--ha-space-4, 16px);
                      border:var(--ha-border-width, 1px) solid var(--divider-color);
                      border-radius:var(--ha-border-radius-md, 8px);
                      background:var(--card-background-color); color:var(--primary-color);
                      font:inherit; font-size:var(--ha-font-size-m, 14px); cursor:pointer; }
      .setpreset { display:inline-flex; flex-wrap:wrap; align-items:center; gap:var(--ha-space-2, 8px); }
      .setpreset-custom[hidden] { display:none; }
      .setlist { display:flex; flex-direction:column; gap:var(--ha-space-2, 8px); align-items:flex-end; }
      .setlist-chips { display:flex; flex-wrap:wrap; gap:var(--ha-space-1, 4px); justify-content:flex-end; }
      .setlist-empty { color:var(--secondary-text-color); font-size:var(--ha-font-size-s, 13px); }
      .chipx { all:unset; cursor:pointer; margin-inline-start:var(--ha-space-1, 4px); }
      .setlist-add { display:flex; align-items:center; gap:var(--ha-space-2, 8px); }
      .setlist-add input.fallback, .setlist-add ha-textfield { width:88px; }
      .set-actions { display:flex; flex-wrap:wrap; gap:var(--ha-space-3, 12px);
                     padding:var(--ha-space-3, 12px) var(--ha-space-4, 16px);
                     border-bottom:var(--ha-border-width, 1px) solid var(--divider-color); }
      .setaction { display:flex; flex-direction:column; gap:var(--ha-space-1, 4px); }
      .setcomposite-body { padding-bottom:var(--ha-space-3, 12px); }
      .setfeature { display:flex; align-items:center; justify-content:space-between;
                    gap:var(--ha-space-3, 12px);
                    padding:var(--ha-space-1, 4px) var(--ha-space-4, 16px) var(--ha-space-1, 4px)
                      calc(var(--ha-space-4, 16px) * 2); }
      .setfeature-label { flex:1; min-width:0; font-size:var(--ha-font-size-s, 13px); color:var(--primary-text-color); }
      .setfeature-ctl { flex:none; }
      .setcomposite-apply { display:flex; justify-content:flex-end; padding:var(--ha-space-2, 8px) var(--ha-space-4, 16px) 0; }

      /* ------------------------------------------------- gslider primitive */
      .gslider { -webkit-appearance:none; appearance:none; display:block; width:100%;
                 height:44px; margin:0; background:transparent; touch-action:pan-y;
                 /* Plain K sliders carry no gradient class, so the track needs a real default. */
                 --gs-track:var(--divider-color);
                 cursor:pointer; }
      .gslider::-webkit-slider-runnable-track { height:12px; border-radius:6px; background:var(--gs-track); }
      .gslider::-moz-range-track { height:12px; border-radius:6px; background:var(--gs-track); }
      .gslider::-webkit-slider-thumb { -webkit-appearance:none; width:22px; height:22px;
                 margin-top:-5px; border-radius:50%; background:var(--card-background-color);
                 border:2px solid var(--divider-color); box-shadow:var(--ha-box-shadow-s, none); }
      .gslider::-moz-range-thumb { width:22px; height:22px; border-radius:50%;
                 background:var(--card-background-color);
                 border:2px solid var(--divider-color); box-shadow:var(--ha-box-shadow-s, none); }
      .gslider:focus-visible::-webkit-slider-thumb, .gslider:focus-visible::-moz-range-thumb {
                 outline:2px solid var(--primary-color); outline-offset:2px; }
      .gslider.mini { width:132px; height:44px; }
      .gslider.mini::-webkit-slider-runnable-track, .gslider.mini::-moz-range-track { height:8px; border-radius:4px; }
      .gslider.mini::-webkit-slider-thumb { width:18px; height:18px; margin-top:-5px; }
      .gslider.mini::-moz-range-thumb { width:18px; height:18px; }
      /* Fixed tracks: the rainbow used by the light block's own hue slider,
       * and the same rainbow with L's white cap at 254/255 (§4.7, §5.2). */
      .gslider.hue360 { --gs-track:linear-gradient(to right, hsl(0,100%,50%), hsl(60,100%,50%) 16.7%,
                 hsl(120,100%,50%) 33.3%, hsl(180,100%,50%) 50%, hsl(240,100%,50%) 66.7%,
                 hsl(300,100%,50%) 83.3%, hsl(360,100%,50%)); }
      .gslider.hue255 { --gs-track:linear-gradient(to right, hsl(0,100%,50%), hsl(60,100%,50%) 16.7%,
                 hsl(120,100%,50%) 33.3%, hsl(180,100%,50%) 50%, hsl(240,100%,50%) 66.7%,
                 hsl(300,100%,50%) 83.3%, hsl(358.6,100%,50%) 99.6%, #fff 99.6% 100%); }

      /* ---------------------------------------------------- pchip and seg */
      .pchip { display:inline-flex; align-items:center; gap:6px; min-height:44px;
               padding:0 var(--ha-space-3, 12px); border-radius:var(--ha-border-radius-pill, 999px);
               border:var(--ha-border-width,1px) solid var(--divider-color);
               background:none; color:var(--primary-text-color);
               font:inherit; font-size:var(--ha-font-size-s, 13px); cursor:pointer; }
      .pchip[aria-pressed="true"], .pchip[aria-checked="true"] { background:var(--primary-color);
               border-color:var(--primary-color); color:var(--text-primary-color); }
      .pchip .dot { width:10px; height:10px; border-radius:50%; flex:none; border:1px solid var(--divider-color); }
      .pchips { display:flex; flex-wrap:wrap; gap:var(--ha-space-2, 8px); margin-top:var(--ha-space-2, 8px); }
      .seg { display:flex; border:var(--ha-border-width,1px) solid var(--divider-color);
             border-radius:var(--ha-border-radius-pill, 999px); padding:2px; gap:2px; }
      .seg button { flex:1; min-height:44px; border:0; border-radius:inherit;
             background:none; color:var(--secondary-text-color); font:inherit;
             font-size:var(--ha-font-size-s, 13px); cursor:pointer; }
      .seg button[aria-selected="true"] { background:var(--primary-color); color:var(--text-primary-color); }

      /* ------------------------------------------------------- K, L, N, M */
      .setk, .setn { display:flex; flex-direction:column; align-items:flex-end; gap:var(--ha-space-1, 4px); }
      .setslidewrap { display:flex; align-items:center; gap:var(--ha-space-2, 8px); }
      .setl { display:flex; align-items:center; gap:var(--ha-space-2, 8px); }
      .setl input.fallback, .setl ha-textfield { width:64px; }
      .setrow[data-editor="k"] .setrow-ctl, .setrow[data-editor="l"] .setrow-ctl,
      .setrow[data-editor="n"] .setrow-ctl, .setrow[data-editor="m"] .setrow-ctl { width:100%; max-width:none; }
      @container z2m (max-width:600px) {
        .setrow[data-editor="k"] .setrow-top, .setrow[data-editor="l"] .setrow-top,
        .setrow[data-editor="n"] .setrow-top, .setrow[data-editor="m"] .setrow-top {
          flex-direction:column; align-items:stretch; }
      }
      .cswatch { width:24px; height:24px; border-radius:6px; flex:none;
                 border:1px solid var(--divider-color); display:inline-flex;
                 align-items:center; justify-content:center; }
      .cswatch-sync { background:var(--secondary-background-color); }
      .cswatch-sync ha-svg-icon { width:16px; height:16px; color:var(--secondary-text-color); }
      .cswatch-unknown { background:var(--secondary-background-color); border-style:dashed; }
      .setfeature-slide { display:flex; align-items:center; gap:var(--ha-space-2, 8px); }
      .setdur { display:flex; align-items:center; gap:var(--ha-space-2, 8px); flex-wrap:wrap; }
      .setdur-meta { color:var(--secondary-text-color); font-size:var(--ha-font-size-s, 12px);
                     font-variant-numeric:tabular-nums; margin-top:var(--ha-space-1, 4px); }

      /* --------------------------------------------------- light block */
      .lt-hero { display:flex; align-items:center; gap:var(--ha-space-3, 12px);
                 padding:var(--ha-space-2, 8px) var(--ha-space-4, 16px); }
      .lt-swatch { width:44px; height:44px; border-radius:50%; flex:none; }
      .lt-info { flex:1; min-width:0; }
      .lt-name { font-size:var(--ha-font-size-m, 14px); }
      .lt-state { display:flex; align-items:center; gap:var(--ha-space-2, 8px);
                  color:var(--secondary-text-color); font-size:var(--ha-font-size-s, 12px); }
      .lt ha-control-switch { width:72px; height:36px; flex:none; }
      .lt-row { padding:var(--ha-space-2, 8px) var(--ha-space-4, 16px); }
      .lt-row:last-child { padding-bottom:var(--ha-space-3, 12px); }
      .lt-cap { display:flex; align-items:center; justify-content:space-between;
                color:var(--secondary-text-color); font-size:var(--ha-font-size-s, 13px);
                padding-bottom:var(--ha-space-1, 4px); }
      .lt-readout { font-variant-numeric:tabular-nums; }
      .lt ha-control-slider { height:48px; width:100%; }
      .lt-panel[hidden] { display:none; }
      .lt-hex { display:flex; justify-content:flex-end; padding-top:var(--ha-space-1, 4px);
                font-family:var(--ha-font-family-code, monospace); font-size:var(--ha-font-size-s, 12px); }
      .lt-hex button.linklike { font-family:inherit; }
      .lt-hexfield { width:96px; min-height:44px; font-family:var(--ha-font-family-code, monospace); text-align:right; }
      .lt-err { padding:0 var(--ha-space-4, 16px) var(--ha-space-3, 12px);
                color:var(--error-color); font-size:var(--ha-font-size-s, 13px); }
      .lt-err[hidden] { display:none; }
      .lt + .ctl, .ctl + .lt, .lt + .lt { border-top:1px solid var(--divider-color); }

      /* Viewport-proportional, not a fixed box: an interview emits dozens of lines
       * and the old 168px strip showed nine of them. height (not max-height)
       * claims the space immediately so the box does not jump around as lines
       * arrive; dvh tracks a phone's URL bar, with the plain vh line right
       * above it as the fallback for engines that do not know dvh yet. */
      .pair-log { height:clamp(160px, 32vh, 480px);
                  height:clamp(160px, 32dvh, 480px);
                  overflow:auto; overscroll-behavior:contain;
                  border-top:var(--ha-border-width, 1px) solid var(--divider-color); }
      .pair-log .log { padding-inline:var(--ha-space-3, 12px); }
      .pair-log:empty::after { content:"Waiting for Zigbee2MQTT\u2026"; display:block;
                  padding:var(--ha-space-3, 12px); color:var(--secondary-text-color);
                  font-size:var(--ha-font-size-s, 13px);
                  line-height:var(--ha-line-height-normal, 1.5); }

      /* ------------------------------------------------------------ dialog */
      /* A window everywhere, sized for the surface. 2026.8's ha-dialog is built on
       * wa-dialog and sizes itself with --ha-dialog-width-md / -full; on a phone HA's
       * global styles push those to 100vw, which is the full-screen takeover the
       * operator asked to remove. The --mdc-dialog-* names are dead in this
       * implementation -- overriding them does nothing -- but
       * --dialog-surface-margin-top IS read by wa-dialog::part(dialog), and a value of
       * auto on both margins is what centres the surface. It only reaches the surface
       * because the element is not type="standard"; see _ensurePairDialog. */
      ha-dialog { --ha-dialog-width-md:min(92vw, 33rem); }
      @media (min-width: 900px) {
        /* Widen the dialog once there is room, so log lines stop wrapping
           constantly during an interview. */
        ha-dialog { --ha-dialog-width-md:min(92vw, 40rem); }
      }
      @media (max-width: 450px), (max-height: 500px) {
        ha-dialog { --ha-dialog-width-md:calc(100vw - var(--ha-space-8, 32px));
                    --ha-dialog-width-full:calc(100vw - var(--ha-space-8, 32px));
                    --ha-dialog-max-height:min(88vh, 720px);
                    --ha-dialog-min-height:auto;
                    --dialog-surface-margin-top:auto;
                    --ha-dialog-border-radius:var(--ha-border-radius-2xl, 28px); }
        .pair-log { height:clamp(128px, 28vh, 320px);
                    height:clamp(128px, 28dvh, 320px); }
      }
      .dlg { display:grid; gap:var(--ha-space-4, 16px);
             padding:var(--ha-space-2, 8px) 0 var(--ha-space-4, 16px); }
      .dlg .form-row { padding:0; }
      .dlg-lead { color:var(--primary-text-color); }
      .dlg-hint { color:var(--secondary-text-color);
                  font-size:var(--ha-font-size-s, 13px);
                  line-height:var(--ha-line-height-normal, 1.5); }
      .dlg-actions { display:flex; align-items:center; justify-content:flex-end;
                     flex-wrap:wrap; gap:var(--ha-space-2, 8px); }
      .dlg-actions .supporting { margin-inline-end:auto; }
      .pair-hero { display:flex; align-items:center; gap:var(--ha-space-4, 16px); }
      .dlg-title { margin:0; padding-inline-start:var(--ha-space-2, 8px);
                   font-size:var(--ha-font-size-xl, 20px);
                   font-weight:var(--ha-font-weight-normal, 400);
                   color:var(--primary-text-color); }
      .pair-hero ha-svg-icon { --mdc-icon-size:32px; color:var(--warning-color); }
      .pair-hero.ok ha-svg-icon { color:var(--success-color); }
      .pair-hero > div:nth-child(2) { flex:1; min-width:0; }
      .pair-left { flex:none; font-variant-numeric:tabular-nums;
                   font-size:var(--ha-font-size-2xl, 24px);
                   color:var(--secondary-text-color); }
      /* A ring that turns, rather than a progress bar that would imply progress we
       * cannot measure: nothing here knows when a device will decide to join. */
      .pair-spin { flex:none; width:28px; height:28px; border-radius:50%;
                   border:3px solid var(--divider-color);
                   border-top-color:var(--primary-color);
                   animation:pairspin 1s linear infinite; }
      @keyframes pairspin { to { transform:rotate(360deg); } }
      @media (prefers-reduced-motion: reduce) {
        .pair-spin { animation:none; }
      }
      .pair-logbox { display:grid; gap:var(--ha-space-2, 8px);
                     border:var(--ha-border-width, 1px) solid var(--divider-color);
                     border-radius:var(--ha-border-radius-md, 8px);
                     padding-block:var(--ha-space-2, 8px); }
      .pair-logtop { display:flex; align-items:center; justify-content:space-between;
                     gap:var(--ha-space-2, 8px);
                     padding-inline:var(--ha-space-3, 12px);
                     color:var(--secondary-text-color);
                     font-size:var(--ha-font-size-s, 13px); }
      .pair-logbox .dlg-hint { padding-inline:var(--ha-space-3, 12px); }
      /* The label is two words and the control beside it is one: let the row give way
       * before the heading breaks across lines on a phone. */
      .pair-logtop > span:first-child { white-space:nowrap; }

      /* Stand-in for ha-dialog on a cold load, before HA's components arrive. It only
       * has to be honest and usable -- it is on screen for a moment. */
      .pairdlg { position:fixed; inset:0; z-index:9; display:grid; place-items:center; }
      .pairdlg-scrim { position:absolute; inset:0;
                       background:color-mix(in srgb, var(--primary-text-color) 32%, transparent); }
      .pairdlg-sheet { position:relative; width:min(92vw, 33rem);
                       max-height:86vh; overflow:auto;
                       box-sizing:border-box; padding:var(--ha-space-5, 20px);
                       background:var(--card-background-color);
                       border-radius:var(--ha-border-radius-lg, 12px);
                       box-shadow:var(--ha-box-shadow-l, var(--ha-card-box-shadow, none)); }
      .pairdlg-head { display:flex; align-items:center; gap:var(--ha-space-3, 12px); }
      .pairdlg-head h2 { flex:1; margin:0;
                         font-size:var(--ha-font-size-xl, 20px);
                         font-weight:var(--ha-font-weight-normal, 400); }
      .pairdlg-head .close { all:unset; cursor:pointer; padding:var(--ha-space-2, 8px);
                             line-height:1; font-size:var(--ha-font-size-xl, 20px);
                             color:var(--secondary-text-color); }
      .recovery { border-top:var(--ha-border-width, 1px) solid var(--divider-color); }
      /* The scroller (#scroll or hass-subpage's .content) already has the exact
       * height below the toolbar, safe-area inset included, so the map fills it
       * with a plain 100% chain. Viewport math here would double-count the
       * inset: 100dvh minus a bare --header-height leaves the toolbar's
       * safe-area padding hanging out of the scroller on a notched phone. */
      .container.mapview { padding:0; height:100%; box-sizing:border-box; }
      .stage { height:100%; min-height:360px; }
      /* The log fills what the page has left: the container is the scroller's full
       * height, the card takes all of it, and the log takes the card's remainder. No
       * viewport arithmetic, so nothing here depends on how the insets are handled. */
      .container.logsview { height:100%; box-sizing:border-box; display:flex;
                            flex-direction:column; min-height:360px; }
      .logcard { flex:1; min-height:0; display:flex; flex-direction:column; width:100%;
                 box-sizing:border-box; }
      .logwrap { flex:1; min-height:200px; overflow:auto;
                 border-top:var(--ha-border-width, 1px) solid var(--divider-color); }
      .log { display:flex; gap:var(--ha-space-2, 8px); padding:var(--ha-space-1, 4px) var(--ha-space-4, 16px);
             font-family:var(--ha-font-family-code, monospace); font-size:var(--ha-font-size-s, 12px);
             white-space:pre-wrap; overflow-wrap:anywhere; }
      .log .l { flex:0 0 var(--ha-log-level-width, 60px); text-transform:uppercase; }
      .log.error .l { color:var(--error-color); }
      .log.warning .l { color:var(--warning-color); }
      .log.info .l { color:var(--info-color, var(--primary-color)); }
      .log.debug .l { color:var(--secondary-text-color); }
      .log .m { flex:1; min-width:0; }
      .toolbar { flex:none; z-index:2; display:flex; align-items:center;
                 gap:var(--ha-space-2, 8px); box-sizing:border-box;
                 height:calc(var(--header-height, 56px) + var(--safe-area-inset-top, 0px));
                 padding:calc(var(--ha-space-2, 8px) + var(--safe-area-inset-top, 0px))
                         calc(var(--ha-space-3, 12px) + var(--safe-area-inset-right, 0px))
                         var(--ha-space-2, 8px) var(--ha-space-3, 12px);
                 background-color:var(--app-header-background-color, var(--primary-color));
                 color:var(--app-header-text-color, var(--primary-text-color));
                 border-bottom:var(--app-header-border-bottom, none); }
      .toolbar.narrow { padding-left:calc(var(--ha-space-3, 12px) + var(--safe-area-inset-left, 0px)); }
      .toolbar ha-icon-button { color:var(--app-header-text-color, var(--primary-text-color)); }
      .maintitle { flex:1; min-width:0; margin-inline-start:var(--ha-space-2, 8px);
                   overflow-wrap:anywhere; font-size:var(--ha-font-size-xl, 20px);
                   font-weight:var(--ha-font-weight-normal, 400); line-height:var(--ha-line-height-normal, 1.4); }
      @container z2m (max-width:600px) {
        .container { padding:var(--ha-space-1, 4px) var(--ha-space-2, 8px) var(--ha-space-12, 48px); }
        /* Give the title the full width and let the actions take their own row,
           rather than squeezing a two-word heading into two lines. */
        .card-header { align-items:flex-start; flex-wrap:wrap; }
        .header-actions { justify-content:flex-start; width:100%; }
        /* The network card keeps its pill beside the heading on a phone, the way
           the Z-Wave dashboard does; the wrap rule above is for headers whose
           actions genuinely do not fit. */
        .card-header.nowrap { flex-wrap:nowrap; align-items:center; }
        .card-header.nowrap .header-actions { width:auto; justify-content:flex-end; }
        .kv { flex-direction:column; gap:var(--ha-space-1, 4px); }
        .kv .k { flex:none; }
        .form-row { align-items:stretch; flex-direction:column; }
        input[type=text], input[type=number], select { max-width:none; width:100%; }
      }
      /* A short screen (a smart display held sideways, a phone on its side): the page
       * keeps its chrome, so everything that eats height gives some back. Viewport
       * height is the right measure here; the panel's width says nothing about it. */
      @media (max-height:520px) {
        .container { padding-top:var(--ha-space-1, 4px); }
        .container.hasfab { padding-bottom:calc(var(--ha-space-12, 48px) + var(--ha-space-8, 32px)); }
        ha-card, .cardgrid { margin-top:var(--ha-space-2, 8px); }
        .fab { height:48px; }
      }
    `;
  }

  /* ----------------------------------------------------------------- render */

  /**
   * Which failed feeds this view actually depends on. The old panel read all three
   * in one Promise.all and put a single "Unknown error" above every page, so one
   * broken command made the whole integration look dead. A feed the current view
   * does not use is not this view's error.
   */
  _feedAlert() {
    // While Home Assistant itself is unreachable every read fails for the same reason,
    // and the reconnect notice already says it; a red alert per feed would only repeat
    // it in worse words.
    if (this._linkDown()) return '';
    const relevant = { info: true };
    // The dialog reads the inventory too: it is where the list of routers to join
    // through comes from.
    if (
      this._pairing.open ||
      ['dashboard', 'devices', 'device', 'ota', 'group'].includes(this._view.name)
    )
      relevant.devices = true;
    if (['dashboard', 'groups', 'group'].includes(this._view.name)) relevant.groups = true;

    const failed = Object.keys(relevant).filter((k) => this._feedErrors[k]);
    if (!failed.length) return '';
    return failed
      .map(
        (k) =>
          `<ha-alert alert-type="error" title="${
            k === 'info' ? 'Bridge unavailable' : `Could not read Zigbee ${k}`
          }">${esc(this._feedErrors[k])}</ha-alert>`
      )
      .join('');
  }

  /**
   * The element the page is rendered into.
   *
   * Rendering used to replace the shadow root's contents wholesale, which also
   * detached the pair dialog -- and `mwc-dialog` treats being detached as being
   * hidden, so it fired `closed` and the dialog shut itself the instant any retained
   * push caused a render. The page now lives in its own container and the dialog is
   * its sibling, so nothing the page does can take the dialog off the tree.
   */
  _ensureApp() {
    if (this._app && this._app.parentNode === this.shadowRoot) return this._app;
    const app = document.createElement('div');
    app.id = 'app';
    this.shadowRoot.appendChild(app);
    this._app = app;
    return app;
  }

  _render() {
    if (!this.shadowRoot) return;

    this._counts = this._countKey();
    const body = `<div class="container${this._view.name === 'map' ? ' mapview' : ''}${
      this._view.name === 'logs' ? ' logsview' : ''
    }${this._hasFab() ? ' hasfab' : ''}">
        ${this._error ? `<ha-alert alert-type="error">${esc(this._error)}</ha-alert>` : ''}
        ${this._linkBanner()}
        ${this._feedAlert()}
        ${this._bodyFor()}
      </div>`;

    const markup = `<style>${this._styles()}</style>${
      this._has(CHROME) ? this._subpageChrome(body) : this._plainChrome(body)
    }`;

    // Pushes arrive on every retained bridge topic change, and per-device
    // availability across a 45-device mesh means most of them change nothing on
    // screen. Rebuilding anyway would recreate HA's components, drop the scroll
    // position and steal the caret, so a render that would produce identical markup
    // is simply not performed.
    if (markup === this._markup) {
      this._pendingScroll = null;
      return;
    }
    this._markup = markup;

    // The operator may be mid-word in the devices or settings search when a push
    // lands. ha-textfield is a web component: its caret lives on an inner input
    // the host itself does not reliably expose through selectionStart, so these
    // two ids trust the value their own input handler already recorded instead
    // of a fresh read here, which is what _restoreCaret is for.
    const focused = this.shadowRoot.activeElement;
    const focusId = focused && focused.id;
    const tracked = focusId === 'q' ? this._filterCaret
      : focusId === 'setfilter' ? this._setFilterCaret
      : null;
    let caret = tracked;
    if (caret === null) {
      try {
        caret = focused ? focused.selectionStart : null;
      } catch (_) {
        caret = null; // inputs that do not support selection throw on read
      }
    }

    // Whatever scroll position was asked for (a Back arrival) or is current (a push
    // changed what is shown): a page that rebuilds because a feed moved must not jump
    // to the top.
    const scroller = this._scroller();
    const keep = this._pendingScroll !== null
      ? this._pendingScroll
      : scroller ? scroller.scrollTop : 0;
    this._pendingScroll = null;
    this._ensureApp().innerHTML = markup;
    this._hydrate();
    this._setScroll(keep);
    // _syncFw/_syncCoord also call _hydrate() after a scoped box patch, while
    // the device page's own settings boxes already hold real content -- forcing
    // a fresh sync there would blow the per-row memo away and repaint every row
    // on every firmware tick. A genuine full render is the one place the
    // skeleton is truly empty (render discipline, §1) and a forced sync is safe.
    if (this._view.name === 'device') this._syncSettings(true);

    if (focusId) {
      const again = this.shadowRoot.getElementById(focusId);
      if (again && again.focus) {
        again.focus();
        this._restoreCaret(again, caret);
      }
    }

    // The dialog is retained across renders, so it has to be put back on top of the
    // markup that just replaced it.
    this._hostPairDialog();
    this._diagLayerHost();
    this._enter();
  }

  /**
   * Best-effort caret restore after the element that had it was just recreated.
   *
   * A plain `<input>` exposes `setSelectionRange` directly. A web-component text
   * field (`ha-textfield`) may not: its caret lives on a native input behind its
   * own shadow root, reachable only once the component has finished updating --
   * hence the `updateComplete` branch, which real LitElement-based components
   * (HA's own) provide and a plain object simply will not have.
   */
  _restoreCaret(el, caret) {
    if (caret === null) return;
    try {
      if (el.setSelectionRange) {
        el.setSelectionRange(caret, caret);
        return;
      }
    } catch (_) {
      /* fall through to the web-component path below */
    }
    const ready = el.updateComplete;
    if (ready && typeof ready.then === 'function') {
      ready
        .then(() => {
          const inner = el.shadowRoot && el.shadowRoot.querySelector('input');
          if (inner && inner.setSelectionRange) inner.setSelectionRange(caret, caret);
        })
        .catch(() => {});
    }
  }

  /** HA's own page chrome: header, back arrow and refresh action. */
  _subpageChrome(body) {
    return `<hass-subpage id="page" header="${esc(this._title())}" back-path="${esc(
      this._parentPath(this._view)
    )}"${this._narrow ? ' narrow' : ''} data-layout="${this._layoutKind()}">
        <ha-icon-button id="reload" slot="toolbar-icon" data-act="refresh"
          data-path="${MDI.refresh}" data-label="Refresh"></ha-icon-button>
        ${body}
        ${this._fab(true)}
      </hass-subpage>`;
  }

  /**
   * Chrome for a cold load straight onto the panel URL, where hass-subpage's chunk
   * has not been fetched. The content and action hierarchy stay the same; only the
   * native page shell is temporarily unavailable.
   */
  _plainChrome(body) {
    return `<div class="toolbar${this._narrow ? ' narrow' : ''}">
        <ha-icon-button id="back" data-act="back" data-path="${MDI.back}"
          data-label="Back"></ha-icon-button>
        <div class="maintitle" id="maintitle">${esc(this._title())}</div>
        <ha-icon-button id="reload" data-act="refresh" data-path="${MDI.refresh}"
          data-label="Refresh"></ha-icon-button>
      </div>
      <div id="scrollwrap"${this._narrow ? ' class="narrow"' : ''} data-layout="${this._layoutKind()}">
        <div id="scroll">${body}</div>
        ${this._fab(false)}
      </div>`;
  }

  /**
   * How the page uses the width it has (see --z2m-colw in the styles): `duo` for the
   * dashboard and diagnostics (up to two card columns), `grid` for the device page (up
   * to three), `table` for the long lists that become tables, `column` for short forms
   * and lists, which stay one comfortable column.
   */
  _layoutKind() {
    switch (this._view.name) {
      case 'dashboard':
      case 'diagnostics':
        return 'duo';
      case 'device':
        return 'grid';
      case 'devices':
      case 'bindsall':
      case 'ota':
      case 'logs':
        return 'table';
      default:
        return 'column';
    }
  }

  _title() {
    switch (this._view.name) {
      case 'devices':
        return 'Devices';
      case 'device':
        return (this._dev(this._view.ieee) || {}).friendly_name || 'Device';
      case 'groups':
        return 'Groups';
      case 'group':
        return (this._group(this._view.group) || {}).friendly_name || 'Group';
      case 'network':
        return 'Network information';
      case 'ota':
        return 'Firmware';
      case 'map':
        return 'Network map';
      case 'logs':
        return 'Logs';
      case 'binds':
        return 'Bindings';
      case 'bindsall':
        return 'Bindings';
      case 'diagnostics':
        return 'Diagnostics';
      case 'options':
        return 'Options';
      default:
        return 'Zigbee';
    }
  }

  /**
   * The floating action button for "Add device", hand-drawn because `ha-fab` is not
   * registered in the bundle this panel loads into (verified on 2026.8.3, same story
   * as ha-textfield). Only where adding a device is the primary action.
   *
   * It is not `position:fixed`: inside hass-subpage it goes into the shell's own `fab`
   * slot, which places it above the home indicator and beside the right inset; in the
   * fallback chrome it is positioned against the scroller's wrapper. Either way it
   * stays inside the panel's own box, whatever the container around the panel did.
   * `.container.hasfab` reserves the room that keeps the last row clear of it.
   */
  _hasFab() {
    return this._view.name === 'dashboard' || this._view.name === 'devices';
  }

  _fab(slotted) {
    if (!this._hasFab()) return '';
    return `<button class="fab"${slotted ? ' slot="fab"' : ''} data-act="pair" aria-label="Add device">
        ${icon(MDI.plus)}<span>Add device</span>
      </button>`;
  }

  _bodyFor() {
    switch (this._view.name) {
      case 'devices':
        return this._devicesView();
      case 'device':
        return this._deviceView(this._view.ieee);
      case 'groups':
        return this._groupsView();
      case 'group':
        return this._groupView(this._view.group);
      case 'network':
        return this._networkView();
      case 'ota':
        return this._otaView();
      case 'map':
        return this._mapView();
      case 'logs':
        return this._logsView();
      case 'binds':
        return this._bindsView(this._view.ieee);
      case 'bindsall':
        return this._bindsAllView();
      case 'diagnostics':
        return this._diagView();
      case 'options':
        return this._optionsView();
      default:
        return this._dashboard();
    }
  }

  /**
   * The delegations that any rendered fragment needs.
   *
   * Split out from `_hydrate` because the pair dialog lives outside the rendered
   * markup and has to wire its own contents with exactly the same rules.
   */
  _wire(r) {
    r.querySelectorAll('[data-path]').forEach((el) => {
      el.path = el.dataset.path;
      if (el.dataset.label) el.label = el.dataset.label;
    });

    // `ha-form` is driven entirely by properties -- hass, schema, data and the two
    // label callbacks -- so markup can only mark the spot. `_forms` is rebuilt by
    // whichever view is being rendered, and holds the live value: the form owns the
    // operator's edits between renders, and Save reads them from here.
    r.querySelectorAll('[data-form]').forEach((el) => {
      const spec = this._forms[el.dataset.form];
      if (!spec) return;
      el.hass = this._hass;
      el.schema = spec.schema;
      el.data = spec.data;
      el.computeLabel = spec.label || ((s) => s.name);
      el.computeHelper = spec.helper || (() => undefined);
      if (el._z2mForm) return;
      el._z2mForm = true;
      el.addEventListener('value-changed', (ev) => {
        ev.stopPropagation();
        // Typed-in values outrank anything the bridge republishes underneath them.
        spec.touched = true;
        spec.data = { ...spec.data, ...(ev.detail || {}).value };
        el.data = spec.data;
        if (spec.changed) spec.changed(spec.data);
      });
    });

    // ha-select and ha-textfield take their value as a property too. Current ha-select
    // is a Web Awesome dropdown: it builds its menu from an `options` property only
    // (slotted ha-list-item children are not selectable there), fires `selected` with
    // the pick in detail.value and does not write it back to .value itself. An older
    // Material ha-select ignores `options` and reads its slotted children instead.
    r.querySelectorAll('[data-options]').forEach((el) => {
      try {
        el.options = JSON.parse(el.dataset.options);
      } catch (_) {
        /* unreadable choices leave the slotted children in charge */
      }
    });
    r.querySelectorAll('[data-value]').forEach((el) => {
      el.value = el.dataset.value;
    });
    // `selected` also fires when the value was set from here, which is why the handler
    // compares before acting.
    r.querySelectorAll('[data-selected]').forEach((el) => {
      if (el._z2mSelect) return;
      el._z2mSelect = true;
      el.addEventListener('selected', (ev) => {
        const picked = ev && ev.detail && ev.detail.value;
        if (picked !== undefined && picked !== null) el.value = picked;
        if (String(el.value) === String(el.dataset.value)) return;
        el.dataset.value = String(el.value);
        this._change(el.dataset.selected, el);
      });
    });
    // Rows inside the neutral list wrapper have no ha-list-base to give them a roving
    // tabindex, so row() marks them focusable and this answers Enter and Space.
    r.querySelectorAll('[data-kbd]').forEach((el) => {
      el.onkeydown = (ev) => {
        if (ev.target !== el || (ev.key !== 'Enter' && ev.key !== ' ')) return;
        ev.preventDefault();
        if (typeof el.activate === 'function') el.activate();
        else el.click();
      };
    });
    r.querySelectorAll('[data-go]').forEach((el) => {
      el.onclick = () => this._go({ name: el.dataset.go });
    });
    r.querySelectorAll('[data-ieee]').forEach((el) => {
      el.onclick = () => this._go({ name: 'device', ieee: el.dataset.ieee });
      // The devices table rows are grid rows rather than native buttons, so give
      // the keyboard what a button would have provided.
      el.onkeydown = (ev) => {
        if (ev.key !== 'Enter' && ev.key !== ' ') return;
        ev.preventDefault();
        this._go({ name: 'device', ieee: el.dataset.ieee });
      };
    });
    r.querySelectorAll('[data-group]').forEach((el) => {
      el.onclick = () => this._go({ name: 'group', group: el.dataset.group });
    });
    r.querySelectorAll('[data-scan]').forEach((el) => {
      el.onclick = () => {
        this._diag.scanSel = el.dataset.scan;
        this._render();
      };
    });
    r.querySelectorAll('[data-act]').forEach((el) => {
      el.onclick = (ev) => {
        // A button inside a tappable row acts alone; the row must not also fire.
        if (ev && ev.stopPropagation) ev.stopPropagation();
        return this._dispatch(el.dataset.act, el);
      };
    });

    // Live device controls. All of them talk to HA's own service bus, not to Z2M:
    // toggling a light is exactly what tapping it in HA does, so the whole state
    // pipeline (optimistic update, retained echo) behaves identically.
    r.querySelectorAll('[data-svc]').forEach((el) => {
      if (el._z2mSvc) return;
      el._z2mSvc = true;
      el.addEventListener('click', () => {
        const [call, eid] = el.dataset.svc.split('|');
        const [domain, service] = call.split('.');
        this._hass.callService(domain, service, { entity_id: eid });
      });
    });
    r.querySelectorAll('[data-ctltoggle]').forEach((el) => {
      const st = this._hass && this._hass.states && this._hass.states[el.dataset.ctltoggle];
      if (st) el.checked = st.state === 'on';
      if (el._z2mCtl) return;
      el._z2mCtl = true;
      el.addEventListener('change', () => {
        const eid = el.dataset.ctltoggle;
        this._hass.callService(eid.split('.')[0], el.checked ? 'turn_on' : 'turn_off', {
          entity_id: eid,
        });
      });
    });
    r.querySelectorAll('[data-ctlbright]').forEach((el) => {
      const st = this._hass && this._hass.states && this._hass.states[el.dataset.ctlbright];
      if (st) {
        const b = (st.attributes || {}).brightness;
        el.value = st.state === 'on' && b ? Math.max(1, Math.round((b / 255) * 100)) : 0;
      }
      if (el._z2mCtl) return;
      el._z2mCtl = true;
      el.addEventListener('value-changed', (ev) => {
        const pct = Number((ev.detail || {}).value);
        if (!Number.isFinite(pct)) return;
        this._hass.callService('light', pct === 0 ? 'turn_off' : 'turn_on',
          pct === 0
            ? { entity_id: el.dataset.ctlbright }
            : { entity_id: el.dataset.ctlbright, brightness_pct: Math.round(pct) });
      });
    });

    // The light block (§4). Reads/writes the state mirror via z2m/device/set,
    // never hass.callService -- see §4.2 for why.
    r.querySelectorAll('[data-ltswitch]').forEach((el) => {
      if (el._z2mLt) return;
      el._z2mLt = true;
      el.addEventListener('change', () => {
        const [ieee, n] = el.dataset.ltswitch.split('|');
        this._lightCommit(ieee, Number(n), { state: el.checked ? 'ON' : 'OFF' });
      });
    });
    const lightPayload = (ieee, n, extra) => {
      const d = this._dev(ieee);
      const expose = d && this._lightExposes(d)[Number(n)];
      const s = expose && this._lightState(d, expose);
      return s && s.on === false ? { state: 'ON', ...extra } : extra;
    };
    r.querySelectorAll('[data-ltbar]').forEach((el) => {
      if (el._z2mLt) return;
      el._z2mLt = true;
      const commit = (pct) => {
        const [ieee, n] = el.dataset.ltbar.split('|');
        const d = this._dev(ieee);
        const expose = d && this._lightExposes(d)[Number(n)];
        if (!expose) return;
        if (pct <= 0) return void this._lightCommit(ieee, Number(n), { state: 'OFF' });
        const brightF = this._lightFeature(expose, 'brightness');
        const wire = pctToBrightness(pct, brightnessMax(brightF || {}));
        this._lightCommit(ieee, Number(n), lightPayload(ieee, n, { brightness: wire }));
      };
      el.addEventListener('value-changed', (ev) => commit(Number((ev.detail || {}).value)));
      el.onchange = () => commit(Number(el.value));
    });
    r.querySelectorAll('[data-ltbchip]').forEach((el) => {
      el.onclick = () => {
        const [ieee, n, wire] = el.dataset.ltbchip.split('|');
        this._lightCommit(ieee, Number(n), lightPayload(ieee, n, { brightness: Number(wire) }));
      };
    });
    r.querySelectorAll('[data-ltseg]').forEach((el) => {
      el.onclick = () => {
        const [ieee, n, which] = el.dataset.ltseg.split('|');
        const r2 = this.shadowRoot;
        const tPanel = r2.getElementById(`lt${n}-temppanel`);
        const cPanel = r2.getElementById(`lt${n}-colorpanel`);
        const seg = r2.getElementById(`lt${n}-seg`);
        if (tPanel) tPanel.hidden = which !== 'temp';
        if (cPanel) cPanel.hidden = which === 'temp';
        if (seg) {
          const btns = seg.querySelectorAll('[data-ltseg]');
          btns.forEach((b) => b.setAttribute('aria-selected', String(b.dataset.ltseg.endsWith(which))));
        }
      };
    });
    r.querySelectorAll('[data-lttchip]').forEach((el) => {
      el.onclick = () => {
        const [ieee, n, mired] = el.dataset.lttchip.split('|');
        this._lightCommit(ieee, Number(n), lightPayload(ieee, n, { color_temp: Number(mired) }));
      };
    });
    r.querySelectorAll('[data-lthue]').forEach((el) => {
      const stampHot = () => { el._z2mHot = Date.now(); };
      el.onpointerdown = stampHot;
      el.oninput = () => {
        stampHot();
        const [ieee, n] = el.dataset.lthue.split('|');
        const sat = this.shadowRoot.getElementById(`lt${n}-sat`);
        if (sat) sat.style.setProperty('--gs-track', `linear-gradient(to right, #fff, hsl(${el.value},100%,50%))`);
      };
      el.onchange = () => {
        const [ieee, n] = el.dataset.lthue.split('|');
        const sat = this.shadowRoot.getElementById(`lt${n}-sat`);
        const satVal = sat ? Number(sat.value) : 100;
        const d = this._dev(ieee);
        const expose = d && this._lightExposes(d)[Number(n)];
        if (!expose) return;
        this._lightCommit(ieee, Number(n), lightPayload(ieee, n, this._lightColorPayload(expose, Number(el.value), satVal)));
      };
    });
    r.querySelectorAll('[data-ltsat]').forEach((el) => {
      const stampHot = () => { el._z2mHot = Date.now(); };
      el.onpointerdown = stampHot;
      el.oninput = stampHot;
      el.onchange = () => {
        const [ieee, n] = el.dataset.ltsat.split('|');
        const hue = this.shadowRoot.getElementById(`lt${n}-hue`);
        const hueVal = hue ? Number(hue.value) : 0;
        const d = this._dev(ieee);
        const expose = d && this._lightExposes(d)[Number(n)];
        if (!expose) return;
        this._lightCommit(ieee, Number(n), lightPayload(ieee, n, this._lightColorPayload(expose, hueVal, Number(el.value))));
      };
    });
    // The hex readout (§4.7): tap swaps it for an inline field; Enter/blur
    // commits through the same hue/saturation-or-xy write path the sliders
    // use, Escape or an empty blur just restores the readout.
    r.querySelectorAll('[data-lthexedit]').forEach((el) => {
      el.onclick = () => {
        const [ieee, n] = el.dataset.lthexedit.split('|');
        this._lightSetHexEditing(ieee, Number(n), true);
        const field = this.shadowRoot.getElementById(`lt${n}-hexfield`);
        if (field) {
          field.focus();
          if (field.setSelectionRange) field.setSelectionRange(0, field.value.length);
        }
      };
    });
    r.querySelectorAll('[data-lthexcommit]').forEach((el) => {
      const [ieee, n] = el.dataset.lthexcommit.split('|');
      const cancel = () => this._lightSetHexEditing(ieee, Number(n), false);
      const commit = () => {
        const raw = el.value.trim();
        if (raw === '') return cancel();
        if (!/^#?[0-9a-f]{6}$/i.test(raw)) {
          if (el.classList) el.classList.add('invalid');
          this._lightShowError(Number(n), 'Use six hex digits, like #ff8800');
          return;
        }
        if (el.classList) el.classList.remove('invalid');
        this._lightClearError(Number(n));
        const d = this._dev(ieee);
        const expose = d && this._lightExposes(d)[Number(n)];
        if (!expose) return cancel();
        const rgb = hexToRgb(raw.startsWith('#') ? raw : `#${raw}`);
        const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
        this._lightSetHexEditing(ieee, Number(n), false);
        this._lightCommit(ieee, Number(n), lightPayload(ieee, n, this._lightColorPayload(expose, hsv.h, hsv.s * 100)));
      };
      el.onkeydown = (ev) => {
        if (ev.key === 'Enter') { ev.preventDefault(); commit(); }
        else if (ev.key === 'Escape') { ev.preventDefault(); cancel(); }
      };
      el.onblur = commit;
    });
    r.querySelectorAll('[data-lttemp]').forEach((el) => {
      const stampHot = () => { el._z2mHot = Date.now(); };
      el.onpointerdown = stampHot;
      el.oninput = () => {
        stampHot();
        const [ieee, n] = el.dataset.lttemp.split('|');
        const d = this._dev(ieee);
        const expose = d && this._lightExposes(d)[Number(n)];
        const tempF = expose && this._lightFeature(expose, 'color_temp');
        if (!tempF) return;
        const mired = tempPositionToMired(Number(el.value), tempF.value_min, tempF.value_max);
        const readout = this.shadowRoot.getElementById(`lt${n}-tk`);
        if (readout) readout.textContent = `${miredToKelvinDisplay(mired)} K`;
      };
      el.onchange = () => {
        const [ieee, n] = el.dataset.lttemp.split('|');
        const d = this._dev(ieee);
        const expose = d && this._lightExposes(d)[Number(n)];
        const tempF = expose && this._lightFeature(expose, 'color_temp');
        if (!tempF) return;
        const mired = tempPositionToMired(Number(el.value), tempF.value_min, tempF.value_max);
        this._lightCommit(ieee, Number(n), lightPayload(ieee, n, { color_temp: mired }));
      };
    });
    r.querySelectorAll('[data-change]').forEach((el) => {
      el.onchange = () => this._change(el.dataset.change, el);
    });

    // Settings editors (§3.3). Every commit ultimately calls _settingsCommit,
    // which routes an expose to z2m/device/set and a converter option to
    // z2m/device/options and drives the row's write-lifecycle chip either way.
    r.querySelectorAll('[data-setswitch]').forEach((el) => {
      el.onchange = () => {
        const [ieee, key] = el.dataset.setswitch.split('|');
        const d = this._dev(ieee);
        const entry = d && this._settingsFindEntry(d, key);
        if (!entry) return;
        const e = entry.expose;
        this._settingsCommit(ieee, entry, el.checked
          ? (e.value_on === undefined ? true : e.value_on)
          : (e.value_off === undefined ? false : e.value_off));
      };
    });
    r.querySelectorAll('[data-setseg]').forEach((el) => {
      el.onclick = () => {
        const [ieee, key, which] = el.dataset.setseg.split('|');
        const d = this._dev(ieee);
        const entry = d && this._settingsFindEntry(d, key);
        if (!entry) return;
        const e = entry.expose;
        this._settingsCommit(ieee, entry, which === 'on'
          ? (e.value_on === undefined ? true : e.value_on)
          : (e.value_off === undefined ? false : e.value_off));
      };
    });
    r.querySelectorAll('[data-setenum]').forEach((el) => {
      const commit = () => {
        if (el.value === '') return;
        const [ieee, key] = el.dataset.setenum.split('|');
        const d = this._dev(ieee);
        const entry = d && this._settingsFindEntry(d, key);
        if (entry) this._settingsCommit(ieee, entry, el.value);
      };
      // ha-select's own change never fires; the native fallback has no `selected`
      // event -- assigning both this way needs no per-kind branch and, unlike
      // `addEventListener` here, is safe to redo on every _wire() pass. The pick is in
      // detail.value (current ha-select does not write .value back), so it is applied
      // before committing.
      el.onchange = commit;
      if (!el._z2mSetEnum) {
        el._z2mSetEnum = true;
        el.addEventListener('selected', (ev) => {
          const picked = ev && ev.detail && ev.detail.value;
          if (picked !== undefined && picked !== null) el.value = picked;
          commit();
        });
      }
    });
    r.querySelectorAll('[data-setnum]').forEach((el) => {
      const [ieee, key] = el.dataset.setnum.split('|');
      const commit = () => this._settingsCommitNumber(ieee, key, el);
      el.onkeydown = (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          commit();
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          el.value = el.dataset.value;
          if (el.classList) el.classList.remove('invalid');
        }
      };
      el.onblur = () => {
        commit();
        // The row may have settled (adjusted/confirmed) while this field still
        // had focus, in which case _settingsPaintCtl skipped it; blur is
        // exactly the resync point §3.4 calls for.
        const d = this._dev(ieee);
        const entry = d && this._settingsFindEntry(d, key);
        if (entry) this._settingsPaintCtl(ieee, entry);
      };
    });
    r.querySelectorAll('[data-settext]').forEach((el) => {
      const [ieee, key] = el.dataset.settext.split('|');
      const commit = () => this._settingsCommitText(ieee, key, el);
      el.onkeydown = (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          commit();
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          el.value = el.dataset.value;
        }
      };
      el.onblur = () => {
        commit();
        const d = this._dev(ieee);
        const entry = d && this._settingsFindEntry(d, key);
        if (entry) this._settingsPaintCtl(ieee, entry);
      };
    });
    r.querySelectorAll('[data-gs]').forEach((el) => {
      const stampHot = () => { el._z2mHot = Date.now(); };
      el.onpointerdown = stampHot;
      el.oninput = () => { stampHot(); this._gsliderInput(el); };
      el.onchange = () => this._gsliderCommit(el);
      el.onkeydown = (ev) => {
        stampHot();
        if (!ev || !/^Arrow/.test(ev.key)) return;
        clearTimeout(el._z2mKeyTimer);
        el._z2mKeyTimer = setTimeout(() => this._gsliderCommit(el), 400);
      };
    });
    r.querySelectorAll('[data-setpresetchip]').forEach((el) => {
      el.onclick = () => {
        const [ieee, key, idx] = el.dataset.setpresetchip.split('|');
        const d = this._dev(ieee);
        const entry = d && this._settingsFindEntry(d, key);
        const preset = entry && (entry.expose.presets || [])[Number(idx)];
        if (preset) this._settingsCommit(ieee, entry, preset.value);
      };
    });
    r.querySelectorAll('[data-setntemp]').forEach((el) => {
      const [ieee, key] = el.dataset.setntemp.split('|');
      const commit = () => this._settingsCommitNTemp(ieee, key, el);
      el.onkeydown = (ev) => {
        if (ev.key === 'Enter') { ev.preventDefault(); commit(); }
        else if (ev.key === 'Escape') { ev.preventDefault(); el.value = el.dataset.value; }
      };
      el.onblur = commit;
    });
    r.querySelectorAll('[data-setdurval]').forEach((el) => {
      const [ieee, key] = el.dataset.setdurval.split('|');
      const commit = () => this._settingsCommitDuration(ieee, key, el);
      el.onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); commit(); } };
      el.onblur = commit;
    });
    r.querySelectorAll('[data-setdurunit]').forEach((el) => {
      el.onclick = () => {
        const [ieee, key, unit] = el.dataset.setdurunit.split('|');
        this._settingsDurationSetUnit(ieee, key, unit);
      };
    });
    r.querySelectorAll('[data-setfeatchip]').forEach((el) => {
      el.onclick = () => {
        const [ieee, key, prop, val] = el.dataset.setfeatchip.split('|');
        const store = (this._settingsDraft[ieee] = this._settingsDraft[ieee] || {});
        (store[key] = store[key] || {})[prop] = val;
        this._settingsRepaintFeature(ieee, key, prop);
      };
    });
    r.querySelectorAll('[data-setfeatdurval]').forEach((el) => {
      el.onchange = () => {
        const [ieee, key, prop] = el.dataset.setfeatdurval.split('|');
        this._settingsFeatureDurationSetVal(ieee, key, prop, el);
      };
    });
    r.querySelectorAll('[data-setfeatdurunit]').forEach((el) => {
      el.onclick = () => {
        const [ieee, key, prop, unit] = el.dataset.setfeatdurunit.split('|');
        this._settingsFeatureDurationSetUnit(ieee, key, prop, unit);
      };
    });
    r.querySelectorAll('[data-setfeatslider]').forEach((el) => {
      el.onpointerdown = () => { el._z2mHot = Date.now(); };
      el.oninput = () => { el._z2mHot = Date.now(); };
    });
    r.querySelectorAll('[data-setlistdel]').forEach((el) => {
      el.onclick = () => {
        const [ieee, key, idx] = el.dataset.setlistdel.split('|');
        const arr = this._settingsListDraft[`${ieee}|${key}`];
        if (!arr) return;
        arr.splice(Number(idx), 1);
        this._settingsRepaintControl(ieee, key);
      };
    });
    r.querySelectorAll('[data-setlistadd]').forEach((el) => {
      el.onclick = () => {
        const [ieee, key] = el.dataset.setlistadd.split('|');
        const d = this._dev(ieee);
        const entry = d && this._settingsFindEntry(d, key);
        if (!entry) return;
        const input = r.getElementById(`setlistval-${this._settingsDomId(entry)}`);
        const n = input && Number(input.value);
        if (!input || input.value === '' || !Number.isFinite(n)) return;
        const draftKey = `${ieee}|${key}`;
        const arr = (this._settingsListDraft[draftKey] = this._settingsListDraft[draftKey] || []);
        arr.push(n);
        input.value = '';
        this._settingsRepaintControl(ieee, key);
      };
    });
    r.querySelectorAll('[data-setlistapply]').forEach((el) => {
      el.onclick = () => {
        const [ieee, key] = el.dataset.setlistapply.split('|');
        const d = this._dev(ieee);
        const entry = d && this._settingsFindEntry(d, key);
        if (!entry) return;
        this._settingsCommit(ieee, entry, (this._settingsListDraft[`${ieee}|${key}`] || []).slice());
      };
    });
    // Composite (J) nested features: touching one records it in the draft and
    // makes it definite; only Apply actually writes anything.
    r.querySelectorAll('[data-setfeat]').forEach((el) => {
      el.onchange = () => {
        const [ieee, key, prop] = el.dataset.setfeat.split('|');
        const store = (this._settingsDraft[ieee] = this._settingsDraft[ieee] || {});
        const draft = (store[key] = store[key] || {});
        const kind = el.dataset.setfeatkind;
        draft[prop] = kind === 'binary' ? !!el.checked : kind === 'numeric' ? Number(el.value) : el.value;
        if (el.indeterminate !== undefined) el.indeterminate = false;
      };
    });
    r.querySelectorAll('[data-indeterminate]').forEach((el) => {
      el.indeterminate = true;
    });
    r.querySelectorAll('[data-setapply]').forEach((el) => {
      el.onclick = () => {
        const [ieee, key] = el.dataset.setapply.split('|');
        this._settingsApplyComposite(ieee, key);
      };
    });
    r.querySelectorAll('[data-setaction]').forEach((el) => {
      el.onclick = () => {
        const [ieee, prop] = el.dataset.setaction.split('|');
        this._settingsActionClick(ieee, prop);
      };
    });
    // Converter options / Diagnostic groups and every composite row remember
    // their own open state (§3.6) so a session revisit, or the filter clearing,
    // can put them back the way the operator left them.
    r.querySelectorAll('[data-setgrouptoggle]').forEach((el) => {
      if (el._z2mGroupToggle) return;
      el._z2mGroupToggle = true;
      const [ieee, key] = el.dataset.setgrouptoggle.split('|');
      const remember = (open) => {
        const store = (this._settingsOpen[ieee] = this._settingsOpen[ieee] || {});
        store[key] = open;
      };
      el.addEventListener('expanded-changed', (ev) => remember(!!(ev.detail || {}).expanded));
      el.addEventListener('toggle', () => remember(!!el.open));
    });
    r.querySelectorAll('[data-descmore]').forEach((el) => {
      el.onclick = () => {
        const id = el.dataset.descmore;
        const box = r.getElementById(`setdesc-${id}`);
        if (!box || !box.classList) return;
        const expanded = box.classList.toggle('expanded');
        el.textContent = expanded ? 'Less' : 'More';
      };
    });

    const pairLog = r.querySelector('#pairlog');
    if (pairLog) {
      // Scrolling up is itself a request to stop following; scrolling back to the
      // bottom resumes it. Only the button is re-labelled here: a full repaint
      // would replace this very element, and that is what used to throw the
      // operator back to the top of the buffer mid-read.
      pairLog.onscroll = () => {
        const atBottom = pairLog.scrollHeight - pairLog.scrollTop - pairLog.clientHeight < 24;
        if (this._pairing.follow !== atBottom) {
          this._pairing.follow = atBottom;
          if (atBottom) this._pairing.unread = 0;
          this._syncPairFollow();
        }
      };
      // A repaint replaces this element, so the pin has to be re-applied.
      if (this._pairing.follow) pairLog.scrollTop = pairLog.scrollHeight;
    }
  }

  /** Assign the JS properties and listeners markup cannot carry. */
  _hydrate() {
    const r = this.shadowRoot;
    this._wire(r);

    const page = r.getElementById('page');
    if (page) {
      page.hass = this._hass;
      // The arrow is the same from every entry point: it runs `_back()`, which is also
      // what the browser's Back does. `back-path` (set in the markup) keeps it an arrow
      // -- without one HA shows the menu button when the app opened this page as a
      // root entry -- and names the parent for open-in-new-tab. The callback wins
      // over the path on every release this integration supports.
      page.backCallback = () => this._back();
    }

    const q = r.getElementById('q');
    const qclear = r.getElementById('qclear');
    if (qclear) qclear.hidden = !this._filter;
    // Typing must never run _render(): that rebuilds every HA component in the
    // results list and takes the caret with it. _patchDeviceSearch rewrites only
    // the results region and the live count; this row's value is read back by
    // _render's own focus/caret restore whenever a real push causes a full one.
    if (q) {
      q.oninput = () => {
        this._filter = q.value;
        try {
          this._filterCaret = q.selectionStart;
        } catch (_) {
          this._filterCaret = null; // some hosts do not expose a selection range
        }
        this._patchDeviceSearch();
      };
      q.onkeydown = (ev) => {
        if (ev.key !== 'Escape' || !this._filter) return;
        ev.preventDefault();
        this._clearDeviceSearch();
      };
    }

    const setfilter = r.getElementById('setfilter');
    const setfilterclear = r.getElementById('setfilterclear');
    if (setfilterclear) setfilterclear.hidden = !this._setFilter;
    if (setfilter) {
      setfilter.oninput = () => {
        this._setFilter = setfilter.value;
        try {
          this._setFilterCaret = setfilter.selectionStart;
        } catch (_) {
          this._setFilterCaret = null;
        }
        this._settingsApplyFilter();
        if (setfilterclear) setfilterclear.hidden = !this._setFilter;
      };
      setfilter.onkeydown = (ev) => {
        if (ev.key !== 'Escape' || !this._setFilter) return;
        ev.preventDefault();
        this._clearSettingsFilter();
      };
    }

    const scroll = r.getElementById('logscroll');
    if (scroll) {
      scroll.onscroll = () => {
        this._logPinned = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 48;
        const chip = this.shadowRoot.getElementById('logpaused');
        if (chip) chip.hidden = this._logPinned;
      };
    }

    const stage = r.getElementById('mapstage');
    if (stage && !stage._z2mWired) {
      stage._z2mWired = true;
      // The Re-scan control lives inside the map's own canvas, and so does the node
      // detail panel it opens on a selection -- there is nothing for the shell to
      // draw, so it listens for the one event it acts on.
      stage.addEventListener('z2m-rescan', () => this._startScan());
    }

    if (this._view.name === 'device') {
      this._lastFw = this._fwInner(this._dev(this._view.ieee) || {});
      this._paintSettingsReadButton(this._view.ieee);
    }
    if (this._view.name === 'diagnostics') this._lastCoord = this._coordInner();
    this._wireLatency();
    this._startTicker();
  }

  /* ------------------------------------------------------------- navigation */

  /**
   * Back, from every entry point: the header arrow, the fallback chrome's arrow, the
   * browser's Back, the iOS edge swipe and the Android back button.
   *
   * The last three never reach this method -- the browser pops the entry and
   * `popstate` / HA's route echo apply the view -- so this one does the same thing a
   * browser would. Going Back therefore never pushes: the history only ever shrinks.
   * Home Assistant marks every entry it creates with `from` (the page it was opened
   * from); an entry without one is the first in this tab, a deep link or a cold
   * start, where Back has nowhere to go and the arrow must still lead somewhere:
   * the logical parent, put in place of the current entry so the stack does not
   * grow and a second Back does not undo the first.
   */
  _back() {
    if (this._pairing.open) {
      this._closePairDialog();
      return;
    }
    // The Diagnostics pane or sheet is one level above its screen, and a stop other than
    // Devices is one above the Devices stop. The browser's own Back never comes here: it
    // pops the entry the pane pushed, or leaves, as the history says.
    if (this._view.name === 'diagnostics') {
      if (this._lat.ui.layer) {
        this._diagLayerClose();
        return;
      }
      if (this._view.stop && this._view.stop !== 'devices') {
        this._diagStop('devices');
        return;
      }
    }
    if (this._canGoBack()) {
      history.back();
      return;
    }
    const parent = this._parentOf(this._view);
    if (parent) this._navigate(parent, true, { replace: true });
    else this._haNavigate(INTEGRATION_PAGE, { replace: true });
  }

  /** Home Assistant's own rule (`canGoBack` in its navigate helper). */
  _canGoBack() {
    return typeof history !== 'undefined' && !!history.state && history.state.from !== undefined;
  }

  /**
   * Where "up" is for a view: a device returns to the list it is in, its bindings to
   * the device, the dashboard's sub-pages to the dashboard. The dashboard itself has
   * no parent inside the panel; its parent is the integration page it is configured
   * from, so it is `null` here.
   */
  _parentOf(view) {
    switch (view.name) {
      case 'dashboard':
        return null;
      case 'device':
        return { name: 'devices' };
      case 'binds':
        return { name: 'device', ieee: view.ieee };
      case 'group':
        return { name: 'groups' };
      default:
        return { name: 'dashboard' };
    }
  }

  /** The parent's URL, for the header arrow's `back-path` (also what a middle-click
   * or "open in new tab" on the arrow opens). */
  _parentPath(view) {
    const parent = this._parentOf(view);
    return parent ? this._viewPath(parent) : INTEGRATION_PAGE;
  }

  /**
   * Leave a view that no longer has a reason to exist (the group or device that was
   * just deleted). When the entry underneath already is the destination, step back
   * onto it; otherwise replace this entry. Either way Back from the destination does
   * not return to a page for something that is gone.
   */
  _leaveTo(view) {
    const target = this._viewPath(view);
    if (typeof history !== 'undefined' && history.state && history.state.from === target) {
      history.back();
      return;
    }
    this._navigate(view, true, { replace: true });
  }

  _go(view) {
    // A second tap on the same row, or a route echo racing a tap, must not stack an
    // identical entry.
    if (this._viewsEqual(view, this._view)) return;
    this._navigate(view, true);
  }

  /**
   * Every panel-internal navigation funnels through here. `push` is false
   * only when the URL already says this -- Home Assistant's `route` setter or
   * a native `popstate` -- so the two never fight over the same history
   * entry (§ routing). `replace` puts the new view in place of the current entry.
   *
   * The view changes first and the URL second, so the screen answers a tap at once;
   * HA's route echo for the URL then finds the view already on screen and does nothing.
   */
  _navigate(view, push, { replace = false } = {}) {
    // The dialog's own entry, if one is on top, is the one the new view replaces:
    // leaving it behind would put a dead entry under the new page.
    const ownsDialog = this._ownsDialogEntry();
    if (push && !replace && !ownsDialog) this._rememberScroll();
    this._leave();
    this._view = view;
    this._filter = '';
    this._filterCaret = null;
    this._setFilter = '';
    this._setFilterCaret = null;
    if (push) this._pushRoute(view, replace || ownsDialog);
    // A page reached by Back or Forward returns to where it was left; a new page
    // starts at the top.
    const saved = !push && history.state && history.state.z2mScroll;
    this._pendingScroll = typeof saved === 'number' ? saved : 0;
    this._render();
  }

  /** Pushes a real history entry for `view`, so the browser's own Back walks
   * panel views one at a time instead of leaving the panel on the first press. */
  _pushRoute(view, replace = false) {
    this._haNavigate(this._viewPath(view), { replace });
  }

  /** The URL of a view, with the panel's prefix. */
  _viewPath(view) {
    const path = this._routePath(view);
    return `${ROUTE_BASE}${path ? `/${path}` : ''}`;
  }

  /** The address bar's path and query, without the fragment. */
  _currentPath() {
    const loc = (typeof window !== 'undefined' && window.location) || {};
    return `${loc.pathname || ROUTE_BASE}${loc.search || ''}`;
  }

  /**
   * Navigate through Home Assistant's own router, so the history entry carries what
   * HA's Back logic reads (`from`) and its route state updates the normal way.
   *
   * `ha-panel-custom` exposes the router's `navigate`; it is used when this panel
   * lives inside one. Without it (a test, or a host that does not offer it) the same
   * entry is made by hand: HA's own state shape, then the `location-changed` event
   * its router listens for.
   */
  _haNavigate(path, { replace = false, data } = {}) {
    const host = this.closest ? this.closest('ha-panel-custom') : null;
    if (host && typeof host.navigate === 'function') {
      Promise.resolve(host.navigate(path, { replace, data })).catch(() => {});
      return;
    }
    navigateHa(path, { replace, data });
  }

  _ownsDialogEntry() {
    return !!(
      (this._pairing && this._pairing.open && this._pairing.historyPushed) ||
      (this._lat && this._lat.ui.layer && this._lat.ui.pushed)
    );
  }

  /** The history entry the pairing dialog pushed is still the current one but the
   * dialog is not open: Forward or a reload landed on it. */
  _onStaleDialogEntry() {
    return (
      typeof history !== 'undefined' &&
      !!history.state &&
      !!history.state[DIALOG_MARK] &&
      !this._pairing.open &&
      !(this._lat && this._lat.ui.layer)
    );
  }

  /* ------------------------------------------------------------------ scroll */

  /** The chrome's content region: hass-subpage's .content when the native shell is
   * up, the fallback's #scroll otherwise. The host itself never scrolls. */
  _scroller() {
    const r = this.shadowRoot;
    if (!r) return null;
    const fallback = r.getElementById('scroll');
    if (fallback) return fallback;
    const page = r.getElementById('page');
    return (page && page.shadowRoot && page.shadowRoot.querySelector('.content')) || null;
  }

  /** Leaving a page by a forward navigation records where it was scrolled to, in
   * the entry that is being left, so Back can return to it. The rest of the entry's
   * state is Home Assistant's and is carried over untouched. */
  _rememberScroll() {
    const el = this._scroller();
    if (!el || typeof history === 'undefined' || !history.replaceState) return;
    try {
      history.replaceState({ ...(history.state || {}), z2mScroll: el.scrollTop }, '');
    } catch (_) {
      /* a webview that refuses replaceState only loses the scroll position */
    }
  }

  /**
   * Scroll the content region. The native shell renders its scroller a moment after
   * the element is created, and a list may still be filling, so a non-zero position
   * is applied again once the shell has rendered and once more on the next frame.
   */
  _setScroll(top) {
    const apply = () => {
      const el = this._scroller();
      if (el) el.scrollTop = top;
    };
    apply();
    if (!top) return;
    const page = this.shadowRoot.getElementById('page');
    if (page && page.updateComplete && typeof page.updateComplete.then === 'function') {
      page.updateComplete.then(apply).catch(() => {});
    }
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(apply);
  }

  /** Tear down whatever the view being left had running. */
  _leave() {
    if (this._view.name === 'logs') this._unsub('logs');
    if (this._view.name === 'device') this._unsub('devstate');
    // The dialog floats above whatever view is beneath it, and navigating out
    // from under it would leave the network open with nothing on screen
    // saying so. `_navigate` is about to put its own entry in place of the
    // dialog's (see _ownsDialogEntry), so the dialog's close must not pop it --
    // see _closePairDialog.
    if (this._pairing.open) this._closePairDialog(true);
    if (this._view.name === 'map') {
      this._unsub('map');
      this._unsub('scan');
      this._map.scan.scanning = false;
      this._map.scan.phase = null;
    }
    if (this._view.name === 'diagnostics') this._stopEnergyPoll();
    if (this._view.name === 'diagnostics') this._leaveLatency();
    if (this._view.name === 'diagnostics') this._diagLayerClose({ fromPop: true, quiet: true });
    if (this._view.name === 'map') this._unsub('latency');
    if (this._view.name === 'device') {
      this._latWakeStop();
      this._lat.dev = this._newLatDev(null);
    }
    this._stopTicker();
  }

  /** Start whatever the freshly rendered view needs. */
  _enter() {
    if (this._view.name === 'logs' && !this._subs.logs) this._openLogs();
    // Re-hosting on every render matters: the element instance is retained, so a
    // render caused by (say) a scan error has to put it back where it was.
    if (this._view.name === 'map') {
      if (this._subs.map) this._mountMap();
      else this._openMap();
      this._latEnter();
    }
    if (this._view.name === 'diagnostics') {
      if (!this._diag.checked) this._runCoordinatorCheck();
      if (!this._diag.meshLoaded) this._loadMeshHealth();
      if (!this._diag.scansLoaded) this._loadScans();
      // Coming back mid-scan: the run's own promise is still in flight; the status
      // polling is view-local and restarts here.
      if (this._diag.scan.running) this._startEnergyPoll();
    }
    if (this._view.name === 'diagnostics') {
      this._latEnter();
      // Arrived from the map's "Open in diagnostics": show that device's pane.
      if (this._pendingPane) {
        const ieee = this._pendingPane;
        this._pendingPane = null;
        this._diagLayerOpen({ kind: 'device', ieee });
      }
    }
    if (this._view.name === 'binds' && this._binds.ieee !== this._view.ieee) {
      this._openBinds(this._view.ieee);
    }
    if (this._view.name === 'bindsall' && !this._bindsAll.data && !this._bindsAll.loading) {
      this._openBindsAll();
    }
    // Freshen what the device page shows, the way Z2M's own UI does with its
    // per-field refresh arrows -- except all at once and unprompted. One MQTT get
    // covers every readable attribute, so for a powered device this is a burst of
    // unicast reads to that one device: negligible, and worth it for the operator
    // never seeing a stale toggle. Sleeping battery devices are skipped -- they
    // would only queue until wake-up; the Refresh button covers them honestly.
    if (this._view.name === 'device') {
      const d = this._dev(this._view.ieee);
      // The state mirror (§1) is server-side and refcounted per device; watching
      // it is what lets Settings show values without ever baking one into the
      // page markup (see the settings section preamble).
      if (d && !this._subs.devstate) {
        this._sub('devstate', { type: 'z2m/device/state/subscribe', device: d.ieee_address }, (ev) =>
          this._onDeviceState(d.ieee_address, ev)
        )
          .then(() => {
            if (!this._deviceStateError[d.ieee_address]) return;
            delete this._deviceStateError[d.ieee_address];
            this._render();
          })
          .catch((err) => {
            this._deviceStateError[d.ieee_address] = this._feedMessage(err, 'Could not read live values');
            this._render();
          });
      }
      this._readValues = this._readValues || {};
      if (d && d.availability !== 'offline' && d.power_source === 'Mains (single phase)'
          && !this._readValues[d.ieee_address]) {
        this._readValues[d.ieee_address] = true;
        this._readDeviceValues(d.ieee_address);
      }
      this._latDevEnter();
    }
  }

  /* ---------------------------------------------------------------- ticker */

  /** One second tick, only while something on screen actually counts. */
  _needsTicker() {
    if (this._view.name === 'map') return true;
    // The dialog counts down whatever is underneath it.
    if (this._pairing.open) return true;
    return this._view.name === 'dashboard' && !!(this._summary || {}).permit_join;
  }

  _startTicker() {
    this._stopTicker();
    if (!this._needsTicker()) return;
    this._ticker = setInterval(() => this._tick(), 1000);
  }

  _stopTicker() {
    if (this._ticker) {
      clearInterval(this._ticker);
      this._ticker = null;
    }
  }

  _tick() {
    const r = this.shadowRoot;
    if (!r) return;
    const join = r.getElementById('joinstate');
    if (join) join.textContent = this._joinText();
    if (this._pairing.open) this._tickPairing();
    if (this._view.name === 'map') this._syncScan();
  }

  /**
   * Count the window down, and notice when it runs out.
   *
   * The expiry is Zigbee2MQTT's, not ours: it closes the window by itself after the
   * time we asked for. Watching for that is what turns a silent dead end into a
   * screen that says nothing joined and offers to try again.
   */
  _tickPairing() {
    const p = this._pairing;
    const left = this._pairingCountdown();
    const box = this.shadowRoot.querySelector('#pairleft');
    if (box) box.textContent = left === null ? '' : `${left}s`;

    const searching = p.phase === 'waiting' && p.ownsPermit;
    if (searching && !(this._summary || {}).permit_join) {
      // Z2M closed it, so there is nothing left for us to close.
      p.ownsPermit = false;
      p.phase = 'timeout';
      this._paintPairDialog();
      this._startTicker();
    }
  }

  /* -------------------------------------------------------------- dashboard */

  _joinText() {
    const s = this._summary || {};
    if (!s.permit_join) return 'Joining closed';
    const left = this._joinLeft();
    return left ? `Joining open, ${left}s left` : 'Joining open';
  }

  _dashboard() {
    return `<div class="cardgrid">${
      this._statusCard() + this._networkCard() + this._toolsCard() + this._backupCard()
    }</div>`;
  }

  _statusCard() {
    const s = this._summary || {};
    const status = this._bridgeStatus();
    const known = this._summary !== null;
    const offline = s.offline_count || 0;
    const c = s.coordinator || {};
    const rev = (c.meta && (c.meta.revision || c.meta.version)) || null;
    // `Offline` is Zigbee2MQTT's own report. Home Assistant being unreachable, or no
    // answer yet, is shown as what it is, never as an outage of the Zigbee network.
    const head = {
      online: ['success', MDI.check, 'Online'],
      offline: ['error', MDI.alert, 'Offline'],
      pending: [
        'pending',
        MDI.refresh,
        this._linkDown() ? 'Reconnecting' : known ? 'Checking' : 'Waiting for Zigbee2MQTT',
      ],
    }[status];
    return `
      <ha-card class="content network-status">
        ${
          s.restart_required
            ? `<ha-alert alert-type="warning" title="Restart required">
                 Zigbee2MQTT is holding pending changes until it restarts.
                 <ha-button slot="action" appearance="plain" size="s" data-act="restart">Restart</ha-button>
               </ha-alert>`
            : ''
        }
        <div class="card-content">
          <div class="heading">
            <div class="icon ${head[0]}">
              ${icon(head[1], '')}
            </div>
            <div class="details">
              ${head[2]}
              ${
                known
                  ? `<br><small>${s.device_count || 0} device${
                      (s.device_count || 0) === 1 ? '' : 's'
                    }</small>
              ${offline ? `<small class="offline">(${offline} offline)</small>` : ''}
              <br><small id="joinstate">${esc(this._joinText())}</small>
              ${rev ? `<br><small>Coordinator ${esc(c.type || '')} ${esc(String(rev))}</small>` : ''}
              ${s.version ? `<br><small>Zigbee2MQTT ${esc(String(s.version))}</small>` : ''}`
                  : ''
              }
            </div>
            <img class="logo" alt="Zigbee2MQTT" src="/api/panel_custom/z2m/brand-logo.png">
          </div>
        </div>
      </ha-card>`;
  }

  _networkCard() {
    const s = this._summary || {};
    // Before the first answer there is no count to give, and "0 devices" would be a
    // claim; the row says what it is until it can say how many.
    const count = (n, one, many, none) =>
      this._summary === null ? none : `${n || 0} ${(n || 0) === 1 ? one : many}`;
    const rows = [
      // The panel's own device list, not HA's device table: the Zigbee side of each
      // device -- rename, reconfigure, re-interview, remove, per-device settings --
      // is what this panel exists for. HA's table is one filter away for anyone who
      // wants it, so it does not need a row here.
      row({
        icon: MDI.devices,
        headline: count(s.device_count, 'device', 'devices', 'Devices'),
        text: s.offline_count
          ? `${s.offline_count} offline \u00b7 settings and firmware`
          : 'Settings, firmware and removal',
        go: 'devices',
      }),
      row({
        icon: MDI.groups,
        headline: count(s.group_count, 'group', 'groups', 'Groups'),
        go: 'groups',
      }),
    ].join('');

    // Add device lives in the floating action button, the way HA's own device pages
    // do it. The first FAB here was removed for two faults that no longer exist: it
    // was a hand-styled ha-button that overlapped content (the container now reserves
    // bottom space for it), and it toggled the radio directly with nothing on screen
    // (it now opens the pairing dialog, which watches before it touches the radio).
    return `
      <ha-card class="nav-card">
        <div class="card-header nowrap">My network
          <span class="header-actions">
            <ha-button appearance="filled" size="s" data-act="map">${icon(MDI.map)}Show map</ha-button>
          </span>
        </div>
        <div class="card-content">${list(rows)}</div>
      </ha-card>`;
  }

  _toolsCard() {
    const s = this._summary || {};
    const cap = this._devices.filter((d) => d.update_entity);
    const avail = cap.filter((d) => (this._fw(d) || {}).available).length;
    const unassessed = cap.filter((d) => !(this._fw(d) || {}).assessed).length;
    const fwText = !cap.length
      ? // Nothing to count yet (or nothing that can update): "0 devices, all up to date"
        // would be a claim about a list that has not arrived.
        this._devices.length
        ? 'No device offers firmware updates'
        : 'Check for firmware updates'
      : avail
        ? `${avail} update${avail === 1 ? '' : 's'} available`
        : unassessed
          ? `${unassessed} of ${cap.length} not assessed yet`
          : `${cap.length} devices, all up to date`;

    return card(
      list(
        row({
          icon: MDI.options,
            headline: 'Options',
            // One line on a phone: the list row clips what does not fit.
            text: `Permit join, logging, restart${s.log_level ? ` \u00b7 ${esc(s.log_level)}` : ''}`,
            go: 'options',
          }) +
          row({
            icon: MDI.link,
            headline: 'Bindings',
            text: 'Direct device-to-device control',
            go: 'bindsall',
          }) +
          row({
            icon: MDI.diagnostics,
            headline: 'Diagnostics',
            text: 'Mesh, coordinator, energy scan',
            go: 'diagnostics',
          }) +
          row({
            icon: MDI.logs,
            headline: 'Logs',
            go: 'logs',
          }) +
          row({
            icon: MDI.firmware,
            headline: 'Firmware',
            text: fwText,
            go: 'ota',
          }) +
          row({
            icon: MDI.info,
            headline: 'Network information',
            text: 'Coordinator, channel and PAN ID',
            go: 'network',
          })
      )
    );
  }

  _backupCard() {
    return card(
      list(
        row({
          icon: MDI.download,
          headline: 'Download backup',
          text: 'Asks Zigbee2MQTT for a fresh coordinator backup and saves the archive',
          act: 'backup',
          end: rowButton('Download', 'backup'),
        })
      )
    );
  }

  /* ---------------------------------------------------------------- devices */

  /** The devices search predicate, shared by the initial render and the typed patch. */
  _deviceSearchMatches() {
    const f = this._filter.toLowerCase();
    return this._devices.filter(
      (d) =>
        !f ||
        (d.friendly_name || '').toLowerCase().includes(f) ||
        (d.model || '').toLowerCase().includes(f) ||
        (d.vendor || '').toLowerCase().includes(f)
    );
  }

  /**
   * The results region alone: the table, the compact list, or the no-match state.
   * Split out so typing can rewrite just this element (`#devrows`) instead of
   * running `_render()`, which is what used to steal the caret on every keystroke.
   */
  _devRowsHtml(matches) {
    if (!this._devices.length && !this._filter) {
      return this._feedPending('devices')
        ? `<div class="empty">Loading devices\u2026</div>`
        : `<div class="empty">No devices yet. Add one with the Add device button.</div>`;
    }
    if (!matches.length) {
      return `<div class="empty">No devices match &ldquo;${esc(this._filter)}&rdquo;.
          <div class="actions"><ha-button appearance="plain" size="s"
            data-act="devsearchclear">Clear search</ha-button></div>
        </div>`;
    }
    const rows = matches
      .map((d) => {
        const off = d.availability === 'offline';
        const batt = d.power_source && d.power_source !== 'Mains (single phase)';
        return row({
          icon: batt ? MDI.battery : MDI.devices,
          headline: esc(d.friendly_name || d.ieee_address),
          text: esc([d.vendor, d.model].filter(Boolean).join(' \u00b7 ') || 'Unknown model'),
          data: ` data-ieee="${esc(d.ieee_address)}"`,
          tap: true,
          end: `${
            off ? '<span slot="end" class="chip off">offline</span>' : ''
          }<ha-icon-next slot="end"></ha-icon-next>`,
        });
      })
      .join('');
    return `${this._devicesTable(matches)}<div class="dlist">${list(rows)}</div>`;
  }

  /** Rewrites the results region and the live count in place, never the search row. */
  _patchDeviceSearch() {
    const r = this.shadowRoot;
    if (!r) return;
    const box = r.getElementById('devrows');
    if (!box) return;
    const matches = this._deviceSearchMatches();
    box.innerHTML = this._devRowsHtml(matches);
    this._wire(box);
    const count = r.getElementById('qcount');
    if (count) count.textContent = `${matches.length} of ${this._devices.length}`;
    const clearBtn = r.getElementById('qclear');
    if (clearBtn) clearBtn.hidden = !this._filter;
  }

  /** Same patch path as typing, so clearing returns focus without a render. */
  _clearDeviceSearch() {
    this._filter = '';
    this._filterCaret = null;
    const q = this.shadowRoot.getElementById('q');
    if (q) {
      q.value = '';
      q.focus();
    }
    this._patchDeviceSearch();
  }

  _devicesView() {
    const matches = this._deviceSearchMatches();
    return `<ha-card class="nav-card">
        <div class="search">${icon(MDI.search, '')}
          ${
            this._has('ha-textfield')
              ? `<ha-textfield id="q" type="search" data-value="${esc(this._filter)}"
                   placeholder="Search ${this._devices.length} devices"></ha-textfield>`
              : // Live filtering is not a settings field, and `ha-form` would put a
                // label and a helper around it. `ha-textfield` is the right component
                // and it is used the moment the frontend registers it; until then this
                // is a search box that works, styled to HA's own metrics.
                `<input id="q" class="fallback" type="search" value="${esc(this._filter)}"
                   placeholder="Search ${this._devices.length} devices">`
          }
          <span class="count" id="qcount" aria-live="polite">${matches.length} of ${
            this._devices.length
          }</span>
          <ha-icon-button id="qclear" data-act="devsearchclear" data-path="${MDI.close}"
            data-label="Clear search" aria-label="Clear search"></ha-icon-button>
        </div>
        <div class="card-content"><div id="devrows">${this._devRowsHtml(matches)}</div></div>
      </ha-card>`;
  }

  /**
   * The same devices as a real table for tablet width: name, model, area,
   * availability and mesh role, the way HA's own device table reads. The compact
   * rows stay in the markup for phones; the stylesheet decides which is visible.
   * There is deliberately no LQI column: this fleet's linkquality entities are
   * disabled by choice, so it could only ever render a column of dashes.
   */
  _devicesTable(matches) {
    const h = this._hass || {};
    // ieee -> HA registry device, in one pass over the registry rather than one
    // scan per row.
    const byTag = {};
    Object.values(h.devices || {}).forEach((dev) => {
      (dev.identifiers || []).forEach((pair) => {
        const tag = String((pair || [])[1] || '').toLowerCase();
        if (tag.startsWith('zigbee2mqtt_')) byTag[tag.slice(12)] = dev;
      });
    });
    const cells = matches
      .map((d) => {
        const haDev = byTag[String(d.ieee_address).toLowerCase()];
        const areaId = this._areaOf(haDev);
        const area = areaId ? (((h.areas || {})[areaId] || {}).name || areaId) : '';
        const role =
          d.type === 'Router'
            ? 'Router'
            : d.type === 'Coordinator'
              ? 'Coordinator'
              : d.power_source === 'Battery'
                ? 'Battery device'
                : 'End device';
        const off = d.availability === 'offline';
        return `<div class="dtab-row" role="button" tabindex="0" data-ieee="${esc(d.ieee_address)}">
            <span class="dtab-name">${esc(d.friendly_name || d.ieee_address)}</span>
            <span class="dtab-dim">${esc(
              [d.vendor, d.model].filter(Boolean).join(' \u00b7 ') || 'Unknown model'
            )}</span>
            <span class="dtab-dim">${esc(area || '\u2014')}</span>
            <span><span class="chip ${off ? 'off' : 'ok'}">${off ? 'offline' : 'online'}</span></span>
            <span class="dtab-dim">${esc(role)}</span>
          </div>`;
      })
      .join('');
    return `<div class="dtab">
        <div class="dtab-row dtab-head"><span>Name</span><span>Model</span><span>Area</span><span>Availability</span><span>Type</span></div>
        ${cells}
      </div>`;
  }

  /* ----------------------------------------------------------- device detail */

  _deviceView(ieee) {
    const d = this._dev(ieee);
    if (!d) {
      if (this._feedPending('devices')) return `<div class="empty">Loading\u2026</div>`;
      return `<div class="empty">Device not found.
          <div class="actions"><ha-button appearance="plain" size="s"
            data-go="devices">Back to devices</ha-button></div>
        </div>`;
    }

    const live = this._liveEntities(ieee);
    const offline = d.availability === 'offline';

    // The freshen affordance rides the first live card, so it sits beside what it
    // refreshes.
    const refreshBtn = `<ha-button appearance="plain" size="s" data-act="readvalues">
        ${icon(MDI.refresh)}Refresh</ha-button>`;
    live.refreshBtn = live.controls.length || live.sensors.length || live.diags.length
      ? refreshBtn : '';
    const feed = this._feedMsg
      ? `<ha-alert alert-type="success">${esc(this._feedMsg)}</ha-alert>`
      : '';
    // Live things first -- what the device is doing and the controls to change it --
    // because that is what the operator opens the page for. One flat sequence of
    // cards: the masonry columns flow and balance them on a tablet, and the identity
    // table stays folded away.
    return `<div class="cardgrid">${
      offline
        ? `<ha-alert alert-type="warning" title="Offline">
             Zigbee2MQTT has not heard from this device within its availability
             window. Controls will queue or fail until it is heard again.
           </ha-alert>`
        : ''
    }${feed}${this._controlsCard(d, live)}${this._sensorsCard(live)}${this._latDeviceCard(d)}${this._settingsCard(
      d
    )}<ha-card class="nav-card"><div id="fwbox">${this._fwInner(
      d
    )}</div></ha-card><ha-card class="nav-card">
          <div class="devchips">${this._deviceChips(d, live)}</div>
          <ha-expansion-panel header="Device details">${this._kvs([
            ['Friendly name', d.friendly_name],
            ['IEEE address', d.ieee_address],
            ['Network address', d.network_address],
            ['Vendor', d.vendor],
            ['Model', d.model],
            ['Description', d.description],
            ['Type', d.type],
            ['Power source', d.power_source],
            ['Firmware build', d.software_build_id],
            ['Firmware date', d.date_code],
          ])}</ha-expansion-panel>
        </ha-card><ha-card class="nav-card">
          <div class="card-header">Rename</div>
          <div class="card-content pad">
            ${this._textField(`rename:${d.ieee_address}`, {
              label: 'Friendly name',
              helper: 'Moves the MQTT topic. Existing entity IDs keep their old name',
              value: d.friendly_name || '',
            })}
          </div>
          <div class="actions">
            <ha-button appearance="filled" size="s" data-act="rename">Rename</ha-button>
          </div>
        </ha-card><ha-card class="nav-card">
          <div class="card-header">Maintenance</div>
          <div class="card-content">${list(
            row({
              icon: MDI.link,
              headline: 'Bindings',
              text: 'Send this device\u2019s commands straight to another device or group',
              act: 'openbinds',
              tap: true,
            }) +
            row({
              icon: MDI.wrench,
              headline: 'Reconfigure',
              text: 'Re-apply reporting configuration and bindings',
              end: rowButton('Reconfigure', 'configure'),
            }) +
              row({
                icon: MDI.radar,
                headline: 'Re-interview',
                text: 'Rebuild what Zigbee2MQTT knows about this device',
                end: rowButton('Interview', 'interview'),
              }) +
              row({
                icon: MDI.remove,
                headline: 'Remove from network',
                text:
                  'Force removal does not tell the device to leave, so it needs a factory reset before it can pair again',
                end: rowButton('Remove', 'remove'),
              })
          )}</div>
        </ha-card></div>`;
  }

  /* ------------------------------------------------- live entities on the page */

  /** The HA device that MQTT discovery created for this Zigbee device. */
  _haDeviceFor(ieee) {
    const devs = (this._hass && this._hass.devices) || {};
    const tag = `zigbee2mqtt_${String(ieee || '').toLowerCase()}`;
    for (const id in devs) {
      for (const pair of devs[id].identifiers || []) {
        if (String((pair || [])[1] || '').toLowerCase() === tag) return devs[id];
      }
    }
    return null;
  }

  /**
   * The device's HA entities, classified for the page. Hidden and disabled entities
   * stay out -- the operator hid them deliberately, and a disabled entity has no
   * state to show. `update` is carried by the firmware card, not repeated here.
   */
  _liveEntities(ieee) {
    const out = { haDevice: null, controls: [], sensors: [], diags: [] };
    const h = this._hass;
    if (!h || !h.entities || !h.states) return out;
    const haDev = this._haDeviceFor(ieee);
    if (!haDev) return out;
    out.haDevice = haDev;
    const CONTROL = { light: 1, switch: 1, fan: 1, lock: 1, cover: 1, valve: 1, siren: 1 };
    for (const eid in h.entities) {
      const e = h.entities[eid];
      if (e.device_id !== haDev.id || e.hidden) continue;
      const st = h.states[eid];
      if (!st) continue;
      const domain = eid.split('.')[0];
      const item = { eid, domain, st, category: e.entity_category || null };
      if (CONTROL[domain] && !item.category) out.controls.push(item);
      else if (domain === 'sensor' || domain === 'binary_sensor') {
        (item.category ? out.diags : out.sensors).push(item);
      }
    }
    const name = (x) => this._entityName(x);
    out.controls.sort((a, b) => name(a).localeCompare(name(b)));
    out.sensors.sort((a, b) => name(a).localeCompare(name(b)));
    out.diags.sort((a, b) => name(a).localeCompare(name(b)));
    return out;
  }

  /** The entity's own name, without the device name it is prefixed with. */
  _entityName(item) {
    // 2026.11 composes display names from device and entity parts and keeps the
    // friendly_name attribute only for compatibility. formatEntityName's `entity` part
    // is the entity's own name, which is what this helper is after; a frontend without
    // it falls through to the attribute. The device-prefix strip below still runs, so
    // one that answers with the full name behaves exactly as before.
    let own = '';
    const hass = this._hass;
    if (item.eid && item.st.entity_id && hass && typeof hass.formatEntityName === 'function') {
      try {
        own = String(hass.formatEntityName(item.st, [{ type: 'entity' }]) || '').trim();
      } catch (_) {
        own = '';
      }
    }
    const full = own || (item.st.attributes || {}).friendly_name || item.eid;
    const d = this._dev(this._view.ieee) || {};
    const prefix = d.friendly_name || '';
    if (prefix && full.toLowerCase().startsWith(prefix.toLowerCase())) {
      const rest = full.slice(prefix.length).trim();
      if (rest) return rest;
    }
    return full;
  }

  _deviceChips(d, live) {
    const chips = [];
    const off = d.availability === 'offline';
    chips.push(`<span class="chip2 ${off ? 'bad' : 'ok'}">${off ? 'Offline' : 'Online'}</span>`);
    if (d.type) chips.push(`<span class="chip2">${esc(d.type)}</span>`);
    const batt = (live.diags || []).find((x) => (x.st.attributes || {}).device_class === 'battery');
    if (batt && batt.st.state !== 'unavailable' && batt.st.state !== 'unknown') {
      const pct = Number(batt.st.state);
      chips.push(`<span class="chip2${pct <= 20 ? ' warn' : ''}">Battery ${esc(batt.st.state)}%</span>`);
    } else if (d.power_source && d.power_source !== 'Mains (single phase)') {
      chips.push(`<span class="chip2">${esc(d.power_source)}</span>`);
    }
    // _deviceArea answers with the area_id (that is what the registry write takes);
    // a chip is read by a person, so it gets the area's name.
    const areaId = this._areaOf(live.haDevice);
    const area = areaId && (((this._hass.areas || {})[areaId] || {}).name || areaId);
    if (area) chips.push(`<span class="chip2">${esc(area)}</span>`);
    if (d.supported === false) {
      chips.push('<span class="chip2 warn">Not supported, needs a custom converter</span>');
    }
    return chips.join('');
  }

  _controlsCard(d, live) {
    // Light rows are replaced by the light block (§4) when the state feed is
    // up; every other row, and light itself when the feed is down, keeps the
    // entity-driven row unchanged (§2.7/§4.10's degraded path). A light
    // expose renders its block even with no HA entity paired yet -- MQTT
    // discovery can lag the Zigbee2MQTT inventory this page already has.
    const lightExposes = this._lightExposes(d);
    const lightEntities = live.controls.filter((item) => item.domain === 'light');
    const feedUp = !this._deviceStateError[d.ieee_address];
    if (!live.controls.length && !(feedUp && lightExposes.length)) return '';
    const seen = new Set();
    const rows = live.controls
      .map((item) => {
        if (item.domain !== 'light' || !feedUp) return this._controlRow(item);
        const n = lightEntities.indexOf(item);
        const expose = lightExposes[n];
        if (!expose) return this._controlRow(item);
        seen.add(n);
        return `<div class="lt" id="lt${n}" data-lt="${n}">${this._lightBlockHtml(d, expose, n, item)}</div>`;
      })
      .join('');
    const extra = feedUp
      ? lightExposes
          .map((expose, n) => (seen.has(n) ? '' : `<div class="lt" id="lt${n}" data-lt="${n}">${this._lightBlockHtml(d, expose, n, this._lightFallbackEntity(d))}</div>`))
          .join('')
      : '';
    const alert = !feedUp
      ? `<ha-alert alert-type="warning">Live values are unavailable, so lights fall back to Home Assistant's own controls.</ha-alert>`
      : '';
    return `<ha-card class="nav-card">
        <div class="card-header">Controls${live.refreshBtn
          ? `<span class="header-actions">${live.refreshBtn}</span>` : ''}</div>
        <div class="card-content">${alert}${rows}${extra}</div>
      </ha-card>`;
  }

  /** A stand-in entity item for `_entityName`, when a light expose has no
   * paired HA entity yet (MQTT discovery lag, or a headless test fixture). */
  _lightFallbackEntity(d) {
    return { eid: null, domain: 'light', st: { attributes: { friendly_name: d.friendly_name } } };
  }

  /**
   * One row per controllable entity, driven by HA's own tile controls
   * (ha-control-switch / ha-control-slider are registered in this bundle; verified
   * the same way ha-textfield was verified absent). Everything is wired by
   * data-attributes in _wire, and patched in place by _syncLive on hass pushes, so
   * a state change never re-renders the page under the operator.
   */
  _controlRow(item) {
    const st = item.st;
    const unavailable = st.state === 'unavailable' || st.state === 'unknown';
    const name = esc(this._entityName(item));
    const stateText = st.state;
    const info = `<div class="ctl-info">
        <div class="ctl-name">${name}</div>
        <div class="ctl-state" data-ctlstate="${esc(item.eid)}">${esc(stateText)}</div>
      </div>`;

    if (item.domain === 'light' || item.domain === 'switch' || item.domain === 'fan'
        || item.domain === 'siren') {
      const sw = `<ha-control-switch data-ctltoggle="${esc(item.eid)}"${
        unavailable ? ' disabled' : ''
      }></ha-control-switch>`;
      let slider = '';
      if (item.domain === 'light'
          && Array.isArray((st.attributes || {}).supported_color_modes)
          && st.attributes.supported_color_modes.some((m) => m !== 'onoff')) {
        slider = `<div class="ctl-slider">
            <div class="ctl-slider-cap">Brightness</div>
            <ha-control-slider data-ctlbright="${esc(item.eid)}" min="1" max="100" step="1"${
              unavailable ? ' disabled' : ''
            }></ha-control-slider>
          </div>`;
      }
      return `<div class="ctl">${info}${sw}</div>${slider}`;
    }

    if (item.domain === 'lock') {
      return `<div class="ctl">${info}
          <span class="ctl-btns">
            <ha-button appearance="plain" size="s" data-svc="lock.unlock|${esc(item.eid)}">Unlock</ha-button>
            <ha-button appearance="filled" size="s" data-svc="lock.lock|${esc(item.eid)}">Lock</ha-button>
          </span>
        </div>`;
    }

    // cover and valve: explicit verbs, because toggle on a half-open cover is a guess.
    const domain = item.domain;
    const open = domain === 'cover' ? 'open_cover' : 'open_valve';
    const close = domain === 'cover' ? 'close_cover' : 'close_valve';
    const stop = domain === 'cover' ? `<ha-button appearance="plain" size="s"
          data-svc="cover.stop_cover|${esc(item.eid)}">Stop</ha-button>` : '';
    return `<div class="ctl">${info}
        <span class="ctl-btns">
          <ha-button appearance="plain" size="s" data-svc="${domain}.${close}|${esc(item.eid)}">Close</ha-button>
          ${stop}
          <ha-button appearance="filled" size="s" data-svc="${domain}.${open}|${esc(item.eid)}">Open</ha-button>
        </span>
      </div>`;
  }

  /* --------------------------------------------------------- light block */

  _lightExposes(d) {
    return (d.exposes || []).filter((e) => e && e.type === 'light');
  }

  _lightFeature(expose, name) {
    return (expose.features || []).find((f) => f && f.name === name);
  }

  /** Composed light state (§4.2), read from the same state mirror Settings
   * uses -- one subscription, two consumers (`_syncSettings`, `_syncLight`). */
  _lightState(d, expose) {
    const raw = this._settingsState[d.ieee_address] || {};
    const stateF = this._lightFeature(expose, 'state');
    const brightF = this._lightFeature(expose, 'brightness');
    const tempF = this._lightFeature(expose, 'color_temp');
    const hsF = this._lightFeature(expose, 'color_hs');
    const xyF = this._lightFeature(expose, 'color_xy');
    const hasStateVal = !!stateF && Object.prototype.hasOwnProperty.call(raw, stateF.property);
    const on = hasStateVal ? raw[stateF.property] === (stateF.value_on === undefined ? true : stateF.value_on) : null;
    const briKnown = !!brightF && Object.prototype.hasOwnProperty.call(raw, brightF.property);
    const briMax = brightnessMax(brightF || {});
    const briWire = briKnown ? Number(raw[brightF.property]) : null;
    const pct = briKnown ? brightnessToPct(briWire, briMax) : null;
    const tempKnown = !!tempF && Object.prototype.hasOwnProperty.call(raw, tempF.property);
    const mired = tempKnown ? Number(raw[tempF.property]) : null;
    const color = raw.color || {};
    const rawHue = typeof color.hue === 'number' ? color.hue : null;
    const rawSat = typeof color.saturation === 'number' ? color.saturation : null;
    const x = typeof color.x === 'number' ? color.x : null;
    const y = typeof color.y === 'number' ? color.y : null;
    const rawMode = raw.color_mode;
    const inTemp = rawMode === 'color_temp' || (!rawMode && tempKnown && rawHue === null && x === null);
    // Display hue/saturation: the bulb's own hs state when it has one,
    // otherwise derived from xy (rgbToHsv(xyToRgb(x,y))) so an xy-only bulb
    // (no color_hs feature at all) still drives the color panel's thumbs
    // and the state line's hue name (§4.2 amendment for xy-only fixtures).
    let hue = rawHue;
    let sat = rawSat;
    if (hue === null && sat === null && x !== null && y !== null) {
      const rgb = xyToRgb(x, y);
      const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
      hue = hsv.h;
      sat = hsv.s * 100;
    }
    let hex = null;
    if (inTemp && tempKnown) hex = swatchHex(1e6 / mired);
    else if (hue !== null && sat !== null) hex = hsToHex(hue, sat);
    return {
      known: hasStateVal || briKnown || tempKnown || hue !== null || x !== null,
      on,
      pct,
      briWire,
      briMax,
      colorMode: inTemp ? 'color_temp' : rawHue !== null ? 'hs' : x !== null ? 'xy' : null,
      mired,
      hue,
      sat,
      x,
      y,
      hex,
      hasTemp: !!tempF,
      hasColor: !!(hsF || xyF),
      hasHs: !!hsF,
      hasXy: !!xyF,
      hasBright: !!brightF,
      tempF,
      brightF,
      stateF,
    };
  }

  _lightAlphaRgb(hex, alpha) {
    const c = hexToRgb(hex);
    return `rgba(${c.r},${c.g},${c.b},${alpha})`;
  }

  /** The one write shape for any hue/saturation the operator picked --
   * slider, chip, or the hex field: `{color:{hue,saturation}}` when the
   * bulb exposes color_hs, else converted to `{color:{x,y}}` for an xy-only
   * bulb, so the echo the write lifecycle compares against is in the same
   * shape the device itself reports (never a phantom "Device set"). */
  _lightColorPayload(expose, hue, sat) {
    if (this._lightFeature(expose, 'color_hs')) return { color: { hue, saturation: sat } };
    const xy = hsToXy(hue, sat);
    return { color: { x: xy.x, y: xy.y } };
  }

  _lightHexEditing(ieee, n) {
    return !!(((this._lightUI[ieee] || {})[n] || {}).editingHex);
  }

  _lightSetHexEditing(ieee, n, editing) {
    this._lightUI[ieee] = this._lightUI[ieee] || {};
    this._lightUI[ieee][n] = this._lightUI[ieee][n] || {};
    this._lightUI[ieee][n].editingHex = editing;
    this._paintLightHex(ieee, n);
  }

  /** The hex readout (§4.7): a plain button, or -- tapped -- a 96px field
   * prefilled without the leading #, matching the brightness/kelvin
   * readouts' own tap-to-edit affordance. */
  _lightHexWrapHtml(ieee, n, s) {
    if (this._lightHexEditing(ieee, n)) {
      const val = (s.hex || '').replace(/^#/, '');
      return `<input type="text" class="fallback lt-hexfield" id="lt${n}-hexfield"
          data-lthexcommit="${esc(ieee)}|${n}" value="${esc(val)}" maxlength="6" placeholder="rrggbb">`;
    }
    return `<button type="button" class="linklike" id="lt${n}-hex" data-lthexedit="${esc(ieee)}|${n}">${
      s.hex || '\u2014'
    }</button>`;
  }

  /** Repaints only the hex wrap -- entering/leaving edit mode is a UI-local
   * toggle, not a value the device echoed, so it does not wait for _syncLight. */
  _paintLightHex(ieee, n) {
    const r = this.shadowRoot;
    const wrap = r && r.getElementById(`lt${n}-hexwrap`);
    const d = this._dev(ieee);
    const expose = d && this._lightExposes(d)[n];
    if (!wrap || !expose) return;
    wrap.innerHTML = this._lightHexWrapHtml(ieee, n, this._lightState(d, expose));
    this._wire(wrap);
  }

  _lightShowError(n, message) {
    const err = this.shadowRoot && this.shadowRoot.getElementById(`lt${n}-err`);
    if (!err) return;
    err.hidden = false;
    err.textContent = message;
  }

  _lightClearError(n) {
    const err = this.shadowRoot && this.shadowRoot.getElementById(`lt${n}-err`);
    if (!err) return;
    err.hidden = true;
    err.textContent = '';
  }

  /** The block's one lifecycle chip (§4.3/§4.9): pending stays silent for
   * the first 400ms (`write.slow` flips once that timer fires). */
  _lightChipHtml(write) {
    if (!write || !write.phase) return '';
    if (write.phase === 'pending') return write.slow ? 'Sending\u2026' : '';
    if (write.phase === 'adjusted') return `Device set ${esc(write.message || '')}`;
    const spec = SETTINGS_CHIP[write.phase];
    return spec ? spec[0] : '';
  }

  /** The curated temperature chips (§4.6), snapped to the device's own
   * bounds when within 5 mired and hidden entirely outside them. */
  _lightTempChipsHtml(ieee, n, s) {
    const min = s.tempF.value_min;
    const max = s.tempF.value_max;
    return TEMP_CHIPS.map((c) => {
      let mired = kelvinToMired(c.kelvin);
      if (Math.abs(mired - min) <= 5) mired = min;
      if (Math.abs(mired - max) <= 5) mired = max;
      if (mired < min || mired > max) return '';
      const active = s.mired !== null && Math.abs(s.mired - mired) <= 5;
      return `<button type="button" class="pchip" aria-pressed="${active}"
          data-lttchip="${esc(ieee)}|${n}|${mired}"><span class="dot" style="background:${c.dot}"></span>${
        c.name
      }</button>`;
    }).join('');
  }

  /**
   * The light block (§4): one per light expose, replacing that entity's row.
   * Current values are safe to bake into this string -- like every Settings
   * control, it is diffed by `_syncLight` against its own per-block memo,
   * never against the page-level `_markup` `_render()` compares.
   */
  _lightBlockHtml(d, expose, n, entity) {
    const ieee = d.ieee_address;
    const s = this._lightState(d, expose);
    const name = esc(this._entityName(entity));
    const write = (this._lightWrite[ieee] || {})[n] || {};
    const dis = d.disabled ? ' disabled' : '';

    let swatchStyle;
    let swatchClass = 'lt-swatch';
    if (!s.known) {
      swatchStyle = 'background:var(--secondary-background-color);border:1px dashed var(--divider-color)';
    } else if (s.on === false) {
      swatchStyle = s.hex ? `background:${s.hex};opacity:.35;border:1px solid var(--divider-color)` : 'opacity:.35';
    } else if (s.hex) {
      const a = 0.15 + 0.4 * ((s.pct || 0) / 100);
      swatchStyle = `background:${s.hex};box-shadow:0 0 16px 2px ${this._lightAlphaRgb(s.hex, a)}`;
    } else {
      swatchStyle = 'background:#ffa757';
    }

    let stateText;
    if (!s.known) stateText = '\u2014';
    else if (s.on === false) stateText = 'Off';
    else {
      const bits = ['On'];
      if (s.pct !== null) bits.push(`${s.pct}%`);
      if (s.colorMode === 'color_temp' && s.mired !== null) bits.push(`${miredToKelvinDisplay(s.mired)} K`);
      else if (s.hue !== null && s.sat !== null) bits.push(hueName(s.hue, s.sat));
      stateText = bits.join(' \u00b7 ');
    }
    const chip = this._lightChipHtml(write);

    const switchHtml = this._has('ha-control-switch')
      ? `<ha-control-switch id="lt${n}-switch" data-ltswitch="${esc(ieee)}|${n}"${s.on ? ' checked' : ''}${dis}></ha-control-switch>`
      : `<input type="checkbox" class="fallback-check" id="lt${n}-switch" data-ltswitch="${esc(
          ieee
        )}|${n}"${s.on ? ' checked' : ''}${dis}>`;

    let brightHtml = '';
    if (s.hasBright) {
      const pct = s.pct === null ? 0 : s.pct;
      const ghost = s.on === false;
      const tint = s.hex ? (ghost ? this._lightAlphaRgb(s.hex, 0.35) : s.hex) : 'var(--primary-color)';
      const barHtml = this._has('ha-control-slider')
        ? `<ha-control-slider id="lt${n}-bar" data-ltbar="${esc(
            ieee
          )}|${n}" min="0" max="100" step="1" value="${pct}" style="--control-slider-color:${tint}"${dis}></ha-control-slider>`
        : `<input type="range" class="gslider" id="lt${n}-bar" data-ltbar="${esc(
            ieee
          )}|${n}" min="0" max="100" step="1" value="${pct}"
              style="--gs-track:linear-gradient(to right, ${tint} 0 ${pct}%, var(--divider-color) ${pct}% 100%)"${dis}>`;
      const chips = BRIGHTNESS_CHIPS.map((c) => {
        const wire = pctToBrightness(c, s.briMax);
        const active = s.pct !== null && s.pct === c;
        return `<button type="button" class="pchip" aria-pressed="${active}" data-ltbchip="${esc(
          ieee
        )}|${n}|${wire}">${c}%</button>`;
      }).join('');
      brightHtml = `<div class="lt-row">
          <div class="lt-cap">Brightness<span class="lt-readout" id="lt${n}-barpct">${
        s.pct === null ? '\u2014' : `${s.pct}%`
      }</span></div>
          ${barHtml}
          <div class="pchips" id="lt${n}-bchips">${chips}</div>
        </div>`;
    }

    const hasSeg = s.hasTemp && s.hasColor;
    const showTemp = s.hasTemp && !(hasSeg && (s.colorMode === 'hs' || s.colorMode === 'xy'));
    let segHtml = '';
    if (hasSeg) {
      segHtml = `<div class="lt-row"><div class="seg" id="lt${n}-seg" role="tablist">
          <button type="button" role="tab" aria-selected="${showTemp}" data-ltseg="${esc(
        ieee
      )}|${n}|temp">Temperature</button>
          <button type="button" role="tab" aria-selected="${!showTemp}" data-ltseg="${esc(
        ieee
      )}|${n}|color">Color</button>
        </div></div>`;
    }

    let tempHtml = '';
    if (s.hasTemp) {
      const min = s.tempF.value_min;
      const max = s.tempF.value_max;
      const pos = s.mired !== null ? miredToTempPosition(s.mired, min, max) : 500;
      const label = hasSeg ? '' : '<span>Temperature</span>';
      tempHtml = `<div class="lt-row lt-panel" id="lt${n}-temppanel"${showTemp ? '' : ' hidden'}>
          <div class="lt-cap">${label}<span class="lt-readout" id="lt${n}-tk">${
        s.mired !== null ? `${miredToKelvinDisplay(s.mired)} K` : '\u2014'
      }</span></div>
          <input type="range" class="gslider" id="lt${n}-temp" data-lttemp="${esc(
        ieee
      )}|${n}" min="0" max="1000" step="1"
              value="${pos}" style="--gs-track:${this._tempTrackCss(min, max)}" aria-label="Color temperature"${dis}>
          <div class="pchips" id="lt${n}-tchips">${this._lightTempChipsHtml(ieee, n, s)}</div>
        </div>`;
    }

    let colorHtml = '';
    if (s.hasColor) {
      const hue = s.hue !== null ? s.hue : 30;
      const sat = s.sat !== null ? s.sat : 100;
      colorHtml = `<div class="lt-row lt-panel" id="lt${n}-colorpanel"${showTemp ? ' hidden' : ''}>
          <div class="lt-cap"><span>Hue</span></div>
          <input type="range" class="gslider hue360" id="lt${n}-hue" data-lthue="${esc(
        ieee
      )}|${n}" min="0" max="360" step="1" value="${hue}" aria-label="Hue"${dis}>
          <div class="lt-cap" style="margin-top:var(--ha-space-2, 8px)"><span>Saturation</span></div>
          <input type="range" class="gslider" id="lt${n}-sat" data-ltsat="${esc(
        ieee
      )}|${n}" min="0" max="100" step="1" value="${sat}"
              style="--gs-track:linear-gradient(to right, #fff, hsl(${hue},100%,50%))" aria-label="Saturation"${dis}>
          <div class="lt-hex" id="lt${n}-hexwrap">${this._lightHexWrapHtml(ieee, n, s)}</div>
        </div>`;
    }

    const errHtml = write.message && write.phase === 'failed' ? esc(write.message) : '';
    return `<div class="lt-hero">
          <div class="${swatchClass}" id="lt${n}-swatch" style="${swatchStyle}" aria-hidden="true"></div>
          <div class="lt-info">
            <div class="lt-name">${name}</div>
            <div class="lt-state"><span id="lt${n}-state">${esc(stateText)}</span><span class="chip" id="lt${n}-chip"${
      chip ? '' : ' hidden'
    }>${esc(chip)}</span></div>
          </div>
          ${switchHtml}
        </div>
        ${brightHtml}${segHtml}${tempHtml}${colorHtml}
        <div class="lt-err" id="lt${n}-err"${errHtml ? '' : ' hidden'}>${errHtml}</div>`;
  }

  _sensorsCard(live) {
    if (!live.sensors.length && !live.diags.length) return '';
    const tile = (item, extra) => {
      const st = item.st;
      const on = item.domain === 'binary_sensor' && st.state === 'on';
      return `<div class="sens${extra || ''}" data-sens="${esc(item.eid)}">
          <div class="sens-v${on ? ' on' : ''}">${this._sensReading(item)}</div>
          <div class="sens-l" title="${esc(this._entityName(item))}">${esc(this._entityName(item))}</div>
          <div class="sens-t">${esc(this._age(st.last_changed))}</div>
        </div>`;
    };
    return `<ha-card class="nav-card">
        <div class="card-header">Sensors${live.refreshBtn && !live.controls.length
          ? `<span class="header-actions">${live.refreshBtn}</span>` : ''}</div>
        <div class="sens-grid">
          ${live.sensors.map((i) => tile(i)).join('')}
          ${live.diags.map((i) => tile(i, ' diag')).join('')}
        </div>
      </ha-card>`;
  }

  /** Round with the registry's display precision, the way HA's own cards do. */
  _fmtState(st, item) {
    const e = this._hass && this._hass.entities && this._hass.entities[item.eid];
    const n = Number(st.state);
    if (!Number.isFinite(n)) return st.state;
    if (e && e.display_precision !== undefined && e.display_precision !== null) {
      return n.toFixed(e.display_precision);
    }
    return String(n);
  }

  _age(iso) {
    if (!iso) return '';
    const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return `${Math.round(s / 86400)} d ago`;
  }

  /** One reading as its tile shows it: value plus unit, honestly degraded. */
  _sensReading(item) {
    const st = item.st;
    const a = st.attributes || {};
    if (st.state === 'unavailable' || st.state === 'unknown') return esc(st.state);
    if (COORD_CELSIUS.has(item.eid) && a.unit_of_measurement === '\u00b0F') {
      const f = Number(st.state);
      if (Number.isFinite(f)) {
        return `${esc(((f - 32) * (5 / 9)).toFixed(1))} <span>\u00b0C</span>`;
      }
    }
    if (item.domain === 'binary_sensor') return st.state === 'on' ? 'Detected' : 'Clear';
    // A timestamp sensor's state is a moment -- an uptime sensor reports its boot
    // time -- and the reading a person wants is the duration since.
    if (a.device_class === 'timestamp') {
      const t = Date.parse(st.state);
      return Number.isFinite(t) ? esc(this._dur((Date.now() - t) / 1000)) : esc(st.state);
    }
    const unit = item.domain === 'sensor' && a.unit_of_measurement
      ? ` <span>${esc(a.unit_of_measurement)}</span>` : '';
    const text = String(this._fmtState(st, item));
    // A value this long is prose, not a reading, so the tile shows the opening of
    // it and hands the rest to the tooltip. Clamping here rather than in the tile
    // covers the device page and the coordinator card at once.
    if (text.length > SENS_TEXT_MAX) {
      return `<span class="txt" title="${esc(text)}">${esc(text.slice(0, SENS_TEXT_MAX))}\u2026</span>${unit}`;
    }
    return `${esc(text)}${unit}`;
  }

  /** Seconds as a person says them: "3d 4h", "2h 10m", "5 min". */
  _dur(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d) return h ? `${d}d ${h}h` : `${d}d`;
    if (h) return m ? `${h}h ${m}m` : `${h}h`;
    if (m) return `${m} min`;
    return `${s}s`;
  }

  /**
   * Patch the live parts of the device page from a fresh `hass` without a render,
   * the same bargain _syncFw makes: a state change never steals the caret from the
   * rename field or resets the settings form.
   */
  _syncLive() {
    // The device page and the diagnostics coordinator card both host live tiles
    // and switches.
    if (
      (this._view.name !== 'device' && this._view.name !== 'diagnostics') ||
      !this.shadowRoot
    ) return;
    const states = (this._hass && this._hass.states) || {};
    const r = this.shadowRoot;
    r.querySelectorAll('[data-ctltoggle]').forEach((el) => {
      const st = states[el.dataset.ctltoggle];
      if (!st) return;
      el.checked = st.state === 'on';
      el.disabled = st.state === 'unavailable' || st.state === 'unknown';
    });
    r.querySelectorAll('[data-ctlbright]').forEach((el) => {
      const st = states[el.dataset.ctlbright];
      if (!st || r.activeElement === el) return;
      const b = (st.attributes || {}).brightness;
      el.value = st.state === 'on' && b ? Math.max(1, Math.round((b / 255) * 100)) : 0;
    });
    r.querySelectorAll('[data-ctlstate]').forEach((el) => {
      const st = states[el.dataset.ctlstate];
      if (st) el.textContent = st.state;
    });
    r.querySelectorAll('[data-sens]').forEach((el) => {
      const st = states[el.dataset.sens];
      if (!st) return;
      const item = { eid: el.dataset.sens, domain: el.dataset.sens.split('.')[0], st };
      const v = el.querySelector('.sens-v');
      if (v) {
        v.innerHTML = this._sensReading(item);
        v.classList.toggle('on', item.domain === 'binary_sensor' && st.state === 'on');
      }
      const t = el.querySelector('.sens-t');
      if (t) t.textContent = this._age(st.last_changed);
    });
  }

  _kvs(pairs) {
    return pairs
      .filter(([k, v]) => k && v !== undefined && v !== null && v !== '')
      .map(
        ([k, v]) =>
          `<div class="kv"><div class="k">${esc(k)}</div><div class="v">${esc(String(v))}</div></div>`
      )
      .join('');
  }

  /* --------------------------------------------------------------- settings */
  //
  // The Settings card (design spec §3) walks the SAME exposes[]/options[] Z2M
  // already sends with every device; nothing here is per-model. Render
  // discipline is load-bearing throughout this section: a row's skeleton
  // (label, description, the empty setctl-/setmeta- boxes) is the only part
  // that is ever part of `_markup`, because that string is what `_render()`
  // diffs to decide whether to touch the DOM at all. Values, chips and write
  // states are assigned afterwards by `_syncSettings`, which diffs and patches
  // each row's own small boxes the same way `_syncFw` patches the firmware
  // card -- so a state echo can never force the whole-page rebuild that would
  // steal the caret from a field the operator is mid-edit on.

  /** Every settable exposes[]/options[] entry, sorted into where §3.2 puts it. */
  _settingsClassify(d) {
    const actions = [];
    const main = [];
    const diagnostic = [];
    const options = [];
    (d.exposes || []).forEach((e) => {
      if (!e) return;
      if (e.type === 'light') {
        // §2.1 amendment: only the control feature set is excluded; every
        // other feature of a light composite (color_temp_startup and
        // friends) is classified normally, one level up -- the light block
        // (§4) is what owns state/brightness/color_temp/color_xy/color_hs.
        (e.features || []).forEach((f) => {
          if (!f || LIGHT_CONTROL_FEATURES.has(f.name)) return;
          this._settingsClassifyOne(f, actions, main, diagnostic);
        });
        return;
      }
      if (SETTINGS_CONTROL_TYPES.has(e.type)) return; // a Controls-card entity owns this
      this._settingsClassifyOne(e, actions, main, diagnostic);
    });
    (d.options || []).forEach((o) => {
      if (!o || !o.property || o.property === 'friendly_name') return; // Rename owns this one
      options.push({
        source: 'option',
        expose: o,
        prop: o.property,
        key: `option:${o.property}`,
        label: deCamel(o.label || o.name || o.property || ''),
        description: o.description || '',
      });
    });
    return { actions, main, diagnostic, options };
  }

  /** One expose (or light feature) sorted into where §3.2 puts it. Shared by
   * the top-level exposes[] walk and the light composite's narrowed walk. */
  _settingsClassifyOne(e, actions, main, diagnostic) {
    if (!(e.access & 2)) return; // not settable: Readings owns it, not Settings
    const entry = {
      source: 'expose',
      expose: e,
      prop: e.property,
      key: `expose:${e.property}`,
      label: deCamel(e.label || e.name || e.property || ''),
      description: e.description || '',
    };
    if (e.type === 'enum' && Array.isArray(e.values) && e.values.length === 1) {
      entry.isAction = true;
      actions.push(entry);
      return;
    }
    if (e.category === 'diagnostic') {
      diagnostic.push(entry);
      return;
    }
    if (e.type === 'numeric') entry.editor = this._numericEditorKind(e);
    if (e.type === 'composite') {
      entry.features = (e.features || [])
        .filter((f) => f && f.property && (f.access & 2))
        .map((f) => ({
          expose: f,
          prop: f.property,
          label: deCamel(f.label || f.name || f.property || ''),
          editor: f.type === 'numeric' ? this._numericEditorKind(f) : undefined,
        }));
    }
    main.push(entry);
  }

  /**
   * Settings editor matrix v2 (§5): which editor a numeric expose gets,
   * checked in this fixed order. M and N read the expose's own units/name;
   * L is a value-shape predicate (0-255, "color" in the name); K is anything
   * else with a track-worthy number of positions; everything left is F.
   */
  _numericEditorKind(e) {
    if (!e || e.type !== 'numeric') return 'F';
    if (e.name === 'duration' && e.value_max === 255 && /minutes calculated/i.test(e.description || '')) {
      return 'M';
    }
    if (e.unit === 'mired') return 'N';
    if (e.value_min === 0 && e.value_max === 255 && /color/i.test(e.name || '')) return 'L';
    if (e.value_min !== undefined && e.value_max !== undefined) {
      const positions = (e.value_max - e.value_min) / (e.value_step || 1);
      if (positions >= 5 && positions <= 1000) return 'K';
    }
    return 'F';
  }

  /** Every classified entry, flattened, for the write-commit handlers to look one up by key. */
  _settingsFindEntry(d, key) {
    const cls = this._settingsClassify(d);
    return [...cls.main, ...cls.diagnostic, ...cls.options].find((e) => e.key === key) || null;
  }

  /** A DOM-id-safe token for a row: property names are the only variable part. */
  _settingsDomId(entry) {
    return entry.key.replace(/[^a-zA-Z0-9_-]/g, '_');
  }

  /** At least one expose is worth asking Zigbee2MQTT to report (§3.5's gate for the header button). */
  _settingsHasReadable(d) {
    const scan = (list) =>
      (list || []).some((e) => (e ? !!(e.access & 4) || scan(e.features) : false));
    return scan(d.exposes);
  }

  /** Where a row's current value lives: the state mirror, or option_values. */
  _settingsValue(d, entry) {
    const map = entry.source === 'option' ? d.option_values || {} : this._settingsState[d.ieee_address] || {};
    return { known: Object.prototype.hasOwnProperty.call(map, entry.prop), value: map[entry.prop] };
  }

  /** A composite feature's value inherits from the parent's own state object (§3.3 J notes). */
  _settingsFeatureValue(d, entry, f) {
    const parent = this._settingsValue(d, entry);
    if (!parent.known || !parent.value || typeof parent.value !== 'object') {
      return { known: false, value: undefined };
    }
    const has = Object.prototype.hasOwnProperty.call(parent.value, f.prop);
    return { known: has, value: parent.value[f.prop] };
  }

  /** §3.4's value states, from access bits and whether the value is known. */
  _settingsValueState(entry, known) {
    if (known) return 'known';
    if (entry.source === 'option') return 'default';
    if (entry.expose.access === 2) return 'writeonly';
    if (entry.expose.access & 4) return 'notread';
    return 'notreported'; // access has the state bit but not the get bit (the Tuya access-3 trio)
  }

  /** A binary's wire value as a boolean, honouring value_on/value_off when they are not just true/false. */
  _settingsBoolOf(expose, v) {
    if (typeof v === 'boolean') return v;
    if (expose && v === expose.value_on) return true;
    if (expose && v === expose.value_off) return false;
    return !!v;
  }

  /**
   * Loose equality for "did the device echo back what was written" (§3.4): numbers
   * compare as numbers, binaries via value_on/value_off, composites key by key
   * (order-independent -- the echo's key order owes us nothing), everything else
   * as strings.
   */
  _settingsValuesEqual(expose, a, b) {
    if (a === b) return true;
    if (a === undefined || b === undefined) return false;
    if (expose && expose.type === 'binary') return this._settingsBoolOf(expose, a) === this._settingsBoolOf(expose, b);
    if (Array.isArray(a) && Array.isArray(b)) {
      return a.length === b.length && a.every((v, i) => this._settingsValuesEqual(null, v, b[i]));
    }
    if (a && typeof a === 'object' && b && typeof b === 'object') {
      const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
      return [...keys].every((k) => this._settingsValuesEqual(null, a[k], b[k]));
    }
    const na = Number(a);
    const nb = Number(b);
    if (Number.isFinite(na) && Number.isFinite(nb)) return na === nb;
    return String(a) === String(b);
  }

  /** A value as the chip.adjusted copy shows it: the wire value, verbatim for non-binaries. */
  _settingsDisplayValue(entry, v) {
    const e = entry.expose;
    if (e.type === 'binary') {
      const on = this._settingsBoolOf(e, v);
      return on ? (typeof e.value_on === 'string' ? e.value_on : 'on') : typeof e.value_off === 'string' ? e.value_off : 'off';
    }
    if (v && typeof v === 'object') return JSON.stringify(v);
    return String(v);
  }

  /** The one chip a row shows right now: a write in flight outranks the plain value state. */
  _settingsChipHtml(d, entry) {
    const w = (this._settingsWrite[d.ieee_address] || {})[entry.key];
    if (w && w.phase) {
      if (w.phase === 'adjusted') {
        return `<span class="chip warn">Device set ${esc(this._settingsDisplayValue(entry, w.echoed))}</span>`;
      }
      const spec = SETTINGS_CHIP[w.phase];
      if (spec) return `<span class="chip ${spec[1]}">${spec[0]}</span>`;
    }
    const { known } = this._settingsValue(d, entry);
    const spec = SETTINGS_CHIP[this._settingsValueState(entry, known)];
    return spec ? `<span class="chip ${spec[1]}">${spec[0]}</span>` : '';
  }

  /** Range (numerics with declared bounds) plus the state chip, the row's whole meta line. */
  _settingsMetaHtml(d, entry) {
    const e = entry.expose;
    const parts = [];
    if (e.type === 'numeric' && entry.editor === 'N' && e.value_min !== undefined && e.value_max !== undefined) {
      parts.push(`${miredToKelvinDisplay(e.value_max)}-${miredToKelvinDisplay(e.value_min)} K`);
    } else if (e.type === 'numeric' && entry.editor === 'L') {
      const { known, value } = this._settingsValue(d, entry);
      const name = known ? this._settingsLName(e, entry.description, value) : '';
      parts.push(name ? `0-255 \u00b7 ${name}` : '0-255');
    } else if (e.type === 'numeric' && e.value_min !== undefined && e.value_max !== undefined) {
      parts.push(`${e.value_min}-${e.value_max}`);
    }
    const chip = this._settingsChipHtml(d, entry);
    if (chip) parts.push(chip);
    return parts.join(' \u00b7 ');
  }

  /* ------------------------------------------------------- the editor matrix */

  /** Dispatches to A-J. Safe to bake the current value into THIS string: unlike
   * the row skeleton, it is diffed by _syncSettings against its own per-row
   * memo, never against the page-level _markup _render() compares. */
  _settingsControlHtml(d, entry) {
    if (entry.expose.type === 'composite') return this._settingsCompositeSummaryHtml(d, entry);
    const { known, value } = this._settingsValue(d, entry);
    const ctx = { entry, known, value, disabled: !!d.disabled, ieee: d.ieee_address, id: this._settingsDomId(entry) };
    switch (entry.expose.type) {
      case 'binary':
        return this._settingsBinaryHtml(ctx);
      case 'enum':
        return this._settingsEnumHtml(ctx);
      case 'numeric':
        return this._settingsNumericDispatch(ctx);
      case 'list':
        return this._settingsListHtml(ctx);
      default:
        return this._settingsTextHtml(ctx); // text, and the safest honest fallback for anything else
    }
  }

  /** A: known binary -> switch. B: unknown or write-only -> a two-button segment. */
  _settingsBinaryHtml(ctx) {
    const { entry, known, value, disabled, ieee, id } = ctx;
    const e = entry.expose;
    const dis = disabled ? ' disabled' : '';
    if (known) {
      const checked = this._settingsBoolOf(e, value) ? ' checked' : '';
      return this._has('ha-switch')
        ? `<ha-switch data-setrow="${id}" data-setswitch="${esc(ieee)}|${esc(entry.key)}"${checked}${dis}></ha-switch>`
        : `<input type="checkbox" class="fallback-check" data-setrow="${id}" data-setswitch="${esc(ieee)}|${esc(entry.key)}"${checked}${dis}>`;
    }
    const onLabel = typeof e.value_on === 'string' ? e.value_on : 'Turn on';
    const offLabel = typeof e.value_off === 'string' ? e.value_off : 'Turn off';
    return `<span class="setseg" data-setrow="${id}">${ctlButton(
      offLabel,
      ` data-setseg="${esc(ieee)}|${esc(entry.key)}|off"${dis}`
    )}${ctlButton(onLabel, ` data-setseg="${esc(ieee)}|${esc(entry.key)}|on"${dis}`)}</span>`;
  }

  /** C: known-value enum -> select. D: write-only -> the same select, unselected, with a placeholder. */
  _settingsEnumHtml(ctx) {
    const { entry, known, value, disabled, ieee, id } = ctx;
    const e = entry.expose;
    const values = e.values || [];
    // Converter options never have a get bit: they are write-only by nature, so
    // an unknown one gets the D placeholder even on a schema that omits `access`
    // (Z2M's own samples always set it to 2; this covers the ones that do not).
    const placeholder = (e.access === 2 || entry.source === 'option') && !known;
    const selected = known ? String(value) : '';
    const dis = disabled ? ' disabled' : '';
    const choices = (placeholder ? [{ value: '', label: 'Choose\u2026', disabled: true }] : []).concat(
      values.map((v) => ({ value: String(v), label: String(v) }))
    );
    const opts = values.map((v) => `<option value="${esc(String(v))}">${esc(String(v))}</option>`).join('');
    return this._has('ha-select')
      ? `<ha-select data-setrow="${id}" naturalMenuWidth fixedMenuPosition data-value="${esc(
          selected
        )}" data-setenum="${esc(ieee)}|${esc(entry.key)}"${selectOptions(choices)}${dis}>${selectItems(
          choices
        )}</ha-select>`
      : `<select class="fallback" data-setrow="${id}" data-value="${esc(selected)}" data-setenum="${esc(
          ieee
        )}|${esc(entry.key)}"${dis}>${placeholder ? '<option value="" disabled>Choose\u2026</option>' : ''}${opts}</select>`;
  }

  /** F: a bounded or unbounded number, suffixed with its unit. */
  _settingsNumericHtml(ctx) {
    const { entry, known, value, disabled, ieee, id } = ctx;
    const e = entry.expose;
    const min = e.value_min !== undefined ? ` min="${esc(e.value_min)}"` : '';
    const max = e.value_max !== undefined ? ` max="${esc(e.value_max)}"` : '';
    const step = e.value_step !== undefined ? esc(e.value_step) : 'any';
    const val = known ? esc(String(value)) : '';
    // K/N park an out-of-range known value (§5.1's 65535 "previous" case) by
    // asking this box to render empty with the matching preset's name in
    // place of the usual "Z2M default" placeholder.
    const placeholder = ctx.presetPlaceholder
      ? ` placeholder="${esc(ctx.presetPlaceholder)}"`
      : entry.source === 'option' && !known
        ? ' placeholder="Z2M default"'
        : '';
    const tag = `data-setrow="${id}" data-setnum="${esc(ieee)}|${esc(entry.key)}" data-value="${val}"${min}${max} step="${step}"${
      disabled ? ' disabled' : ''
    }${placeholder}`;
    return this._has('ha-textfield')
      ? `<span class="setnumwrap"><ha-textfield type="number" ${tag}${e.unit ? ` suffix="${esc(e.unit)}"` : ''}></ha-textfield></span>`
      : `<span class="setnumwrap"><input type="number" class="fallback" ${tag}>${
          e.unit ? `<span class="setunit">${esc(e.unit)}</span>` : ''
        }</span>`;
  }

  /** H: free text, same commit rule as F. §2.5 amendment: a description that
   * mentions "hex" (the Hue `effect_color`) grows a 24px live swatch, tinted
   * when the field currently parses as #RRGGBB, neutral otherwise. */
  _settingsTextHtml(ctx) {
    const { entry, known, value, disabled, ieee, id } = ctx;
    const val = known ? esc(String(value)) : '';
    const placeholder = entry.source === 'option' && !known ? ' placeholder="Z2M default"' : '';
    const tag = `data-setrow="${id}" data-settext="${esc(ieee)}|${esc(entry.key)}" data-value="${val}"${
      disabled ? ' disabled' : ''
    }${placeholder}`;
    const field = this._has('ha-textfield')
      ? `<ha-textfield type="text" ${tag}></ha-textfield>`
      : `<input type="text" class="fallback" ${tag}>`;
    if (!/hex/i.test(entry.description || '')) return field;
    const hex = known && /^#?[0-9a-f]{6}$/i.test(String(value)) ? this._hexNormalize(String(value)) : null;
    return `<span class="setl"><span class="cswatch" id="settextswatch-${id}" style="background:${
      hex || 'var(--secondary-background-color)'
    }"></span>${field}</span>`;
  }

  _hexNormalize(s) {
    return s.startsWith('#') ? s : `#${s}`;
  }

  /** Numeric dispatch (§5): `entry.editor`, computed once at classify time,
   * picks M, N, L, K, or the F fallback -- exactly the fixed order §5's
   * table runs in, without re-deriving it here. */
  _settingsNumericDispatch(ctx) {
    switch (ctx.entry.editor) {
      case 'M':
        return this._settingsMHtml(ctx);
      case 'N':
        return this._settingsNHtml(ctx);
      case 'L':
        return this._settingsLHtml(ctx);
      case 'K':
        return this._settingsKHtml(ctx);
      default:
        return this._settingsNumericHtml(ctx);
    }
  }

  /** K/N's preset row (§5.1): sentence-cased names, description as title,
   * exact-match active state, tap commits that value. */
  _settingsPresetChipsHtml(ieee, entry, presets, value) {
    const chips = presets
      .map((p, i) => {
        const active = value !== undefined && this._settingsValuesEqual(entry.expose, p.value, value);
        return `<button type="button" class="pchip" aria-pressed="${active}" title="${esc(
          p.description || ''
        )}" data-setpresetchip="${esc(ieee)}|${esc(entry.key)}|${i}">${esc(sentenceCase(p.name))}</button>`;
      })
      .join('');
    return `<div class="pchips">${chips}</div>`;
  }

  /** The warm-left, mired-linear temperature track (§4.6), shared by the
   * light block's own temperature slider and every N editor: 9 stops across
   * the given mired bounds, painted from `trackRGB`. */
  _tempTrackCss(min, max) {
    const stops = [];
    for (let i = 0; i <= 8; i += 1) {
      const mired = tempPositionToMired(i * 125, min, max);
      const rgb = trackRGB(1e6 / mired);
      stops.push(`${rgbToHex(rgb.r, rgb.g, rgb.b)} ${i * 12.5}%`);
    }
    return `linear-gradient(to right, ${stops.join(', ')})`;
  }

  /**
   * Editor K, exact (§5.1): `.gslider.mini` with a theme-tokened two-stop
   * fill, the F number box, and preset chips when the expose has any. An
   * unknown value hides the slider outright rather than fabricate a thumb
   * position (this rule -- and the out-of-range park below -- is shared with
   * L and N).
   */
  _settingsKHtml(ctx) {
    const { entry, known, value, disabled, ieee, id } = ctx;
    const e = entry.expose;
    const dis = disabled ? ' disabled' : '';
    const min = e.value_min;
    const max = e.value_max;
    const step = e.value_step || 1;
    const presets = e.presets || [];
    const outOfRange = known && (Number(value) < min || Number(value) > max);
    let sliderHtml = '';
    let boxCtx = ctx;
    if (known && !outOfRange) {
      const v = Number(value);
      const pct = max > min ? ((v - min) / (max - min)) * 100 : 0;
      sliderHtml = `<input type="range" class="gslider mini" data-gs="setk|${esc(ieee)}|${esc(
        entry.key
      )}" min="${esc(min)}" max="${esc(max)}" step="${esc(step)}" value="${v}" style="--gs-fill:${pct}%"
          aria-label="${esc(entry.label)}" aria-valuetext="${esc(v)}${
        e.unit ? ` ${esc(e.unit)}` : ''
      }"${dis}>`;
    } else if (outOfRange) {
      const parkedMax = Math.abs(Number(value) - max) <= Math.abs(Number(value) - min);
      sliderHtml = `<input type="range" class="gslider mini" data-gs="setk|${esc(ieee)}|${esc(
        entry.key
      )}" min="${esc(min)}" max="${esc(max)}" step="${esc(step)}" value="${parkedMax ? max : min}"
          style="--gs-fill:${parkedMax ? 100 : 0}%" aria-label="${esc(entry.label)}"${dis}>`;
      const preset = presets.find((p) => this._settingsValuesEqual(e, p.value, value));
      boxCtx = { ...ctx, known: false, presetPlaceholder: preset ? sentenceCase(preset.name) : undefined };
    }
    const box = this._settingsNumericHtml(boxCtx);
    const chips = presets.length ? this._settingsPresetChipsHtml(ieee, entry, presets, known ? value : undefined) : '';
    return `<div class="setk"><div class="setslidewrap">${sliderHtml}${box}</div>${chips}</div>`;
  }

  /** L's meta name (§5.2): the converter's own preset name on an exact
   * match, else the hue name, else White (255, preset rows) or Synced to all
   * LEDs (255, sync rows -- description mentions synchronization). */
  _settingsLName(expose, description, value) {
    if (value === undefined || value === null) return '';
    const preset = (expose.presets || []).find((p) => this._settingsValuesEqual(expose, p.value, value));
    if (preset) return preset.name;
    const v = Number(value);
    if (v === 255) return /synchroni/i.test(description || '') ? 'Synced to all LEDs' : 'White';
    return hueName(l255ToDeg(v));
  }

  /**
   * Editor L, the hue trio (§5.2): `.gslider.mini` on the fixed rainbow-plus-
   * white-cap track, a 24px swatch, and the F number box (64px, §5.2). No
   * preset chips ever -- the nine converter presets are absorbed as detents
   * and the meta name instead (§5.2's own rule, independent of K's).
   */
  _settingsLHtml(ctx) {
    const { entry, known, value, disabled, ieee, id } = ctx;
    const dis = disabled ? ' disabled' : '';
    let sliderHtml = '';
    let swatchHtml = `<span class="cswatch cswatch-unknown"></span>`;
    if (known) {
      const v = Number(value);
      sliderHtml = `<input type="range" class="gslider mini hue255" data-gs="setl|${esc(ieee)}|${esc(
        entry.key
      )}" min="0" max="255" step="1" value="${v}" aria-label="${esc(entry.label)}"
          aria-valuetext="${esc(this._settingsLName(entry.expose, entry.description, v))}"${dis}>`;
      if (v === 255) {
        swatchHtml = /synchroni/i.test(entry.description || '')
          ? `<span class="cswatch cswatch-sync" title="Synced to all LEDs">${icon(MDI.link, '')}</span>`
          : `<span class="cswatch" style="background:#fff"></span>`;
      } else {
        swatchHtml = `<span class="cswatch" style="background:${esc(hsToHex(l255ToDeg(v), 100))}"></span>`;
      }
    }
    const box = this._settingsNumericHtml(ctx);
    return `<div class="setl">${sliderHtml}${swatchHtml}${box}</div>`;
  }

  /**
   * Editor N, the temperature trio (§5.3): `.gslider.mini` on the same
   * device-range mired-linear track the light block generates, a kelvin
   * box, and the converter's own preset chips verbatim. No mired anywhere.
   */
  _settingsNHtml(ctx) {
    const { entry, known, value, disabled, ieee, id } = ctx;
    const e = entry.expose;
    const dis = disabled ? ' disabled' : '';
    const min = e.value_min;
    const max = e.value_max;
    const presets = e.presets || [];
    const outOfRange = known && (Number(value) < min || Number(value) > max);
    let sliderHtml = '';
    let kelvinVal = '';
    let placeholder = '';
    if (known && !outOfRange) {
      const v = Number(value);
      const pos = miredToTempPosition(v, min, max);
      sliderHtml = `<input type="range" class="gslider mini" data-gs="setn|${esc(ieee)}|${esc(
        entry.key
      )}" min="0" max="1000" step="1" value="${pos}" style="--gs-track:${this._tempTrackCss(min, max)}"
          aria-label="${esc(entry.label)}" aria-valuetext="${miredToKelvinDisplay(v)} K"${dis}>`;
      kelvinVal = String(miredToKelvinDisplay(v));
    } else {
      if (outOfRange) {
        const preset = presets.find((p) => this._settingsValuesEqual(e, p.value, value));
        placeholder = preset ? sentenceCase(preset.name) : '';
      }
      const parkedMax = outOfRange && Math.abs(Number(value) - max) <= Math.abs(Number(value) - min);
      sliderHtml = `<input type="range" class="gslider mini" data-gs="setn|${esc(ieee)}|${esc(
        entry.key
      )}" min="0" max="1000" step="1" value="${parkedMax ? 0 : 1000}" style="--gs-track:${this._tempTrackCss(
        min,
        max
      )}" aria-label="${esc(entry.label)}"${outOfRange ? '' : ' hidden'}${dis}>`;
    }
    const boxTag = `data-setrow="${id}" data-setntemp="${esc(ieee)}|${esc(entry.key)}" data-value="${esc(
      kelvinVal
    )}" min="${miredToKelvinDisplay(max)}" max="${miredToKelvinDisplay(min)}" step="1"${dis}${
      placeholder ? ` placeholder="${esc(placeholder)}"` : ''
    }`;
    const box = this._has('ha-textfield')
      ? `<ha-textfield type="number" ${boxTag} suffix="K"></ha-textfield>`
      : `<span class="setnumwrap"><input type="number" class="fallback" ${boxTag}><span class="setunit">K</span></span>`;
    const chips = presets.length ? this._settingsPresetChipsHtml(ieee, entry, presets, known ? value : undefined) : '';
    return `<div class="setn"><div class="setslidewrap">${sliderHtml}${box}</div>${chips}</div>`;
  }

  /** Editor M, the duration editor (§6.3): a number box plus a four-segment
   * unit picker, with the wire byte kept visible in the meta line -- the one
   * place this document shows a raw wire value on purpose. Composite-only in
   * the real fleet (`entry.editor === 'M'` never fires on a top-level
   * expose), but the markup and encode/decode pair are generic. */
  _settingsMHtml(ctx) {
    const { entry, known, value, disabled, ieee, id } = ctx;
    const dis = disabled ? ' disabled' : '';
    const decoded = known ? durationDecode(value) : { unit: 'Seconds', val: '' };
    const bounds = durationBounds(decoded.unit);
    const forever = decoded.unit === 'Forever';
    const boxTag = `id="setdurbox-${id}" data-setdurval="${esc(ieee)}|${esc(entry.key)}" min="${bounds.min}" max="${bounds.max}" step="1"${dis}`;
    const box = this._has('ha-textfield')
      ? `<ha-textfield type="number" ${boxTag} data-value="${known ? esc(decoded.val) : ''}"${forever ? ' hidden' : ''}></ha-textfield>`
      : `<input type="number" class="fallback compact" ${boxTag} value="${known ? esc(decoded.val) : ''}"${forever ? ' hidden' : ''}>`;
    const seg = DURATION_UNITS.map(
      (u) =>
        `<button type="button" role="tab" aria-selected="${u === decoded.unit}" data-setdurunit="${esc(
          ieee
        )}|${esc(entry.key)}|${u}">${u}</button>`
    ).join('');
    const meta = known
      ? `Writes ${esc(value)} \u00b7 runs ${esc(durationHuman(value))}`
      : '';
    return `<div class="setm" data-setrow="${id}"><div class="setdur">${box}<span class="seg" id="setdurseg-${id}" role="tablist">${seg}</span></div><div class="setdur-meta" id="setdurmeta-${id}">${meta}</div></div>`;
  }

  /** I: a list of numbers as removable chips, with an explicit Apply for the whole array. */
  _settingsListHtml(ctx) {
    const { entry, known, value, disabled, ieee, id } = ctx;
    const draftKey = `${ieee}|${entry.key}`;
    if (!(draftKey in this._settingsListDraft)) {
      this._settingsListDraft[draftKey] = known && Array.isArray(value) ? value.slice() : [];
    }
    const items = this._settingsListDraft[draftKey];
    const dis = disabled ? ' disabled' : '';
    const chips = items
      .map(
        (v, i) =>
          `<span class="chip">${esc(String(v))}<button type="button" class="chipx" data-setlistdel="${esc(
            ieee
          )}|${esc(entry.key)}|${i}" aria-label="Remove ${esc(String(v))}">\u00d7</button></span>`
      )
      .join('');
    const numTag = `data-setrow="${id}" id="setlistval-${id}" min="0" step="1"`;
    const addField = this._has('ha-textfield')
      ? `<ha-textfield type="number" ${numTag}></ha-textfield>`
      : `<input type="number" class="fallback" ${numTag}>`;
    return `<div class="setlist" data-setrow="${id}">
        <div class="setlist-chips">${chips || '<span class="setlist-empty">No values yet.</span>'}</div>
        <div class="setlist-add">${addField}${ctlButton(
          'Add',
          ` data-setlistadd="${esc(ieee)}|${esc(entry.key)}"${dis}`
        )}${ctlButton('Apply', ` data-setlistapply="${esc(ieee)}|${esc(entry.key)}"${dis}`, 'filled')}</div>
      </div>`;
  }

  /** J's collapsed row: a one-line summary of known feature values, or the unknown chip. */
  _settingsCompositeSummaryHtml(d, entry) {
    const parent = this._settingsValue(d, entry);
    const stateObj = parent.known && parent.value && typeof parent.value === 'object' ? parent.value : null;
    const bits = stateObj
      ? entry.features
          .filter((f) => Object.prototype.hasOwnProperty.call(stateObj, f.prop))
          .map((f) => `${stateObj[f.prop]}${f.expose.unit || ''}`)
      : [];
    return bits.length ? `<span class="setrow-summary">${esc(bits.join(' \u00b7 '))}</span>` : '<span class="chip">Not read yet</span>';
  }

  /** J's nested compact row for one feature: value inherited from the parent's state object. */
  _settingsFeatureControlHtml(d, entry, f, id) {
    const ieee = d.ieee_address;
    const draft = (this._settingsDraft[ieee] || {})[entry.key] || {};
    const touched = Object.prototype.hasOwnProperty.call(draft, f.prop);
    const parentVal = this._settingsFeatureValue(d, entry, f);
    const known = touched || parentVal.known;
    const value = touched ? draft[f.prop] : parentVal.value;
    const tag = `data-setrow="${id}" data-setfeat="${esc(ieee)}|${esc(entry.key)}|${esc(f.prop)}"`;
    if (f.expose.type === 'binary') {
      const checked = known && this._settingsBoolOf(f.expose, value);
      return `<input type="checkbox" class="setfeature-check" ${tag} data-setfeatkind="binary"${
        checked ? ' checked' : ''
      }${known ? '' : ' data-indeterminate="1"'}>`;
    }
    if (f.expose.type === 'enum') {
      const values = f.expose.values || [];
      if (values.length <= 7) {
        // §2.6: a composite-body enum with 7 or fewer values is a
        // single-select chip row; the Inovelli `led` picker is the case.
        const chips = values
          .map((v) => {
            const active = known && String(value) === String(v);
            return `<button type="button" class="pchip" role="radio" aria-checked="${active}"
                data-setfeatchip="${esc(ieee)}|${esc(entry.key)}|${esc(f.prop)}|${esc(String(v))}">${esc(
              String(v)
            )}</button>`;
          })
          .join('');
        return `<div class="pchips" role="radiogroup" ${tag}>${chips}</div>`;
      }
      const opts = values.map((v) => `<option value="${esc(String(v))}">${esc(String(v))}</option>`).join('');
      return `<select class="fallback compact" ${tag} data-setfeatkind="enum" data-value="${
        known ? esc(String(value)) : ''
      }">${known ? '' : '<option value="" disabled>Choose\u2026</option>'}${opts}</select>`;
    }
    if (f.expose.type === 'numeric' && f.editor === 'M') return this._settingsFeatureDurationHtml(d, entry, f, id, known, value);
    if (f.expose.type === 'numeric' && (f.editor === 'K' || f.editor === 'L')) {
      return this._settingsFeatureSliderHtml(d, entry, f, id, known, value);
    }
    return `<input type="number" class="fallback compact" ${tag} data-setfeatkind="numeric" data-value="${
      known ? esc(String(value)) : ''
    }"${f.expose.value_min !== undefined ? ` min="${esc(f.expose.value_min)}"` : ''}${
      f.expose.value_max !== undefined ? ` max="${esc(f.expose.value_max)}"` : ''
    }>`;
  }

  /** K/L inside a composite body (§6): the same slider+box (+swatch for L)
   * as the top-level editors, but the slider writes into the draft on
   * change (like every other feature) instead of committing on its own --
   * only Apply writes anything from inside a composite. */
  _settingsFeatureSliderHtml(d, entry, f, id, known, value) {
    const ieee = d.ieee_address;
    const e = f.expose;
    const dataKey = `${esc(ieee)}|${esc(entry.key)}|${esc(f.prop)}`;
    const boxTag = `data-setfeat="${dataKey}" data-setfeatkind="numeric" data-value="${known ? esc(String(value)) : ''}"`;
    const box = `<input type="number" class="fallback compact" ${boxTag}${
      e.value_min !== undefined ? ` min="${esc(e.value_min)}"` : ''
    }${e.value_max !== undefined ? ` max="${esc(e.value_max)}"` : ''}>`;
    if (f.editor === 'L') {
      let swatch = `<span class="cswatch cswatch-unknown"></span>`;
      let slider = '';
      if (known) {
        const v = Number(value);
        slider = `<input type="range" class="gslider mini hue255" data-setfeat="${dataKey}" data-setfeatkind="numeric"
            data-setfeatslider="l" min="0" max="255" step="1" value="${v}" aria-label="${esc(f.label)}"
            aria-valuetext="${esc(this._settingsLName(e, e.description, v))}">`;
        swatch =
          v === 255
            ? /synchroni/i.test(e.description || '')
              ? `<span class="cswatch cswatch-sync" title="Synced to all LEDs">${icon(MDI.link, '')}</span>`
              : `<span class="cswatch" style="background:#fff"></span>`
            : `<span class="cswatch" style="background:${esc(hsToHex(l255ToDeg(v), 100))}"></span>`;
      }
      return `<div class="setl setfeature-slide" data-setrow="${id}">${slider}${swatch}${box}</div>`;
    }
    let slider = '';
    if (known && e.value_min !== undefined && e.value_max !== undefined) {
      const v = Number(value);
      const pct = e.value_max > e.value_min ? ((v - e.value_min) / (e.value_max - e.value_min)) * 100 : 0;
      slider = `<input type="range" class="gslider mini" data-setfeat="${dataKey}" data-setfeatkind="numeric"
          data-setfeatslider="k" min="${esc(e.value_min)}" max="${esc(e.value_max)}" step="${esc(
        e.value_step || 1
      )}" value="${v}" style="--gs-fill:${pct}%" aria-label="${esc(f.label)}">`;
    }
    return `<div class="setk setfeature-slide" data-setrow="${id}">${slider}${box}</div>`;
  }

  /** M inside a composite body (§6.3): identical box+seg to the top-level
   * editor, writing into the draft instead of committing directly. */
  _settingsFeatureDurationHtml(d, entry, f, id, known, value) {
    const ieee = d.ieee_address;
    const decoded = known ? durationDecode(value) : { unit: 'Seconds', val: '' };
    const bounds = durationBounds(decoded.unit);
    const forever = decoded.unit === 'Forever';
    const dataKey = `${esc(ieee)}|${esc(entry.key)}|${esc(f.prop)}`;
    const boxTag = `id="setdurbox-${id}" data-setfeatdurval="${dataKey}" min="${bounds.min}" max="${bounds.max}" step="1"`;
    const box = `<input type="number" class="fallback compact" ${boxTag} value="${
      known ? esc(decoded.val) : ''
    }"${forever ? ' hidden' : ''}>`;
    const seg = DURATION_UNITS.map(
      (u) =>
        `<button type="button" role="tab" aria-selected="${u === decoded.unit}" data-setfeatdurunit="${dataKey}|${u}">${u}</button>`
    ).join('');
    const meta = known ? `Writes ${esc(value)} \u00b7 runs ${esc(durationHuman(value))}` : '';
    return `<div class="setm" data-setrow="${id}"><div class="setdur">${box}<span class="seg" id="setdurseg-${id}" role="tablist">${seg}</span></div><div class="setdur-meta" id="setdurmeta-${id}">${meta}</div></div>`;
  }

  /* ----------------------------------------------------------- row skeletons */

  /**
   * The helper line under a label (§3.7): clamped to 2 lines, with More/Less as
   * its own trailing block -- never inline inside the clamped text, which is
   * what let the clamp's reported height go wrong and overlap the meta line
   * that follows it.
   */
  _settingsDescHtml(id, description) {
    if (!description) return '';
    const more = description.length > 140
      ? `<div class="setrow-more"><button type="button" class="linklike" data-descmore="${id}">More</button></div>`
      : '';
    return `<div class="setrow-desc" id="setdesc-${id}">${esc(description)}</div>${more}`;
  }

  /** A-I's row: label and control side by side, description clamped, meta below. Values are
   * assigned by _syncSettings, never here -- see the section preamble. */
  _settingsRowHtml(d, entry) {
    const id = this._settingsDomId(entry);
    const e = entry.expose;
    return `<div class="setrow" id="setrow-${id}" data-prop="${esc(entry.prop)}" data-etype="${esc(e.type)}" data-editor="${esc((entry.editor || '').toLowerCase())}">
        <div class="setrow-top">
          <div class="setrow-label"><div class="setrow-name">${esc(entry.label)}</div></div>
          <div class="setrow-ctl" id="setctl-${id}"></div>
        </div>
        ${this._settingsDescHtml(id, entry.description)}
        <div class="setrow-meta" id="setmeta-${id}"></div>
        <div class="seterr" id="seterr-${id}" hidden></div>
      </div>`;
  }

  /** J's row: the same header shape, expandable into its nested features plus Apply. */
  _settingsCompositeRowHtml(d, entry) {
    const id = this._settingsDomId(entry);
    const ieee = d.ieee_address;
    const descHtml = this._settingsDescHtml(id, entry.description);
    const header = `<div class="setrow-top">
          <div class="setrow-label"><div class="setrow-name">${esc(entry.label)}</div></div>
          <div class="setrow-ctl" id="setctl-${id}"></div>
        </div>
        ${descHtml}
        <div class="setrow-meta" id="setmeta-${id}"></div>`;
    const body = `<div class="setcomposite-body">${entry.features
      .map((f) => this._settingsFeatureRowHtml(entry, f))
      .join('')}<div class="setcomposite-apply">${ctlButton(
      'Apply',
      ` data-setapply="${esc(ieee)}|${esc(entry.key)}"`,
      'filled'
    )}</div></div>`;
    const open = !!(this._settingsOpen[ieee] || {})[entry.key];
    const toggle = `data-setgrouptoggle="${esc(ieee)}|${esc(entry.key)}"`;
    return this._has('ha-expansion-panel')
      ? `<ha-expansion-panel class="setrow setcomposite" id="setrow-${id}" data-prop="${esc(
          entry.prop
        )}" data-etype="composite" ${toggle}${open ? ' expanded' : ''}><div slot="header">${header}</div>${body}</ha-expansion-panel>`
      : `<details class="setrow setcomposite" id="setrow-${id}" data-prop="${esc(entry.prop)}" data-etype="composite" ${toggle}${
          open ? ' open' : ''
        }><summary>${header}</summary>${body}</details>`;
  }

  _settingsFeatureRowHtml(entry, f) {
    const id = `${this._settingsDomId(entry)}-${f.prop.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    return `<div class="setfeature"><div class="setfeature-label">${esc(f.label)}</div><div class="setfeature-ctl" id="setfeat-${id}"></div></div>`;
  }

  /** The Converter options / Diagnostic groups: same anatomy, same collapse component as J. */
  _settingsGroupHtml(d, key, title, entries, note) {
    const ieee = d.ieee_address;
    const rows = entries.map((entry) => this._settingsRowHtml(d, entry)).join('');
    const noteHtml = note ? `<div class="setgroup-note">${esc(note)}</div>` : '';
    const header = `<div class="setrow-top"><div class="setgroup-title">${esc(title)} \u00b7 ${entries.length}</div></div>`;
    const body = `${noteHtml}<div class="setgroup-body">${rows}</div>`;
    const open = !!(this._settingsOpen[ieee] || {})[`group:${key}`];
    const toggle = `data-setgrouptoggle="${esc(ieee)}|group:${key}"`;
    return this._has('ha-expansion-panel')
      ? `<ha-expansion-panel class="setrow" id="setrow-group-${key}" ${toggle}${
          open ? ' expanded' : ''
        }><div slot="header">${header}</div>${body}</ha-expansion-panel>`
      : `<details class="setrow" id="setrow-group-${key}" ${toggle}${open ? ' open' : ''}><summary>${header}</summary>${body}</details>`;
  }

  /** The actions row (§3.2.3): single-value settable enums, as a small toolbar. */
  _settingsActionsHtml(d, actions) {
    if (!actions.length) return '';
    const ieee = d.ieee_address;
    const buttons = actions
      .map((entry) => {
        const id = this._settingsDomId(entry);
        return `<span class="setaction">${ctlButton(entry.label, ` id="setact-${id}" data-setaction="${esc(
          ieee
        )}|${esc(entry.prop)}"`)}<div class="seterr" id="seterr-${id}" hidden></div></span>`;
      })
      .join('');
    return `<div class="set-actions">${buttons}</div>`;
  }

  /** The filter row (§3.6), shown only past 12 main-list rows. Reuses the devices search recipe. */
  _settingsFilterRowHtml() {
    return `<div class="search">${icon(MDI.search, '')}
        ${
          this._has('ha-textfield')
            ? `<ha-textfield id="setfilter" type="search" data-value="${esc(this._setFilter)}" placeholder="Filter settings"></ha-textfield>`
            : `<input id="setfilter" class="fallback" type="search" value="${esc(this._setFilter)}" placeholder="Filter settings">`
        }
        <span class="count" id="setfiltercount" aria-live="polite"></span>
        <ha-icon-button id="setfilterclear" data-act="setfilterclear" data-path="${MDI.close}"
          data-label="Clear filter" aria-label="Clear filter"></ha-icon-button>
      </div>`;
  }

  /* ------------------------------------------------------------- the card */

  /** The Settings card itself (§3.1): omitted for a device with nothing settable at all. */
  _settingsCard(d) {
    const cls = this._settingsClassify(d);
    const nothing = !cls.actions.length && !cls.main.length && !cls.diagnostic.length && !cls.options.length;
    if (nothing) return ''; // the Wyze lock case: no empty furniture

    // Converter options only (no settable exposes at all): they ARE the card body,
    // expanded, without a group header of their own (§3.1).
    if (!cls.actions.length && !cls.main.length && !cls.diagnostic.length) {
      return `<ha-card class="nav-card">
          <div class="card-header">Settings</div>
          <div class="card-content" id="setrows">${cls.options.map((entry) => this._settingsRowHtml(d, entry)).join('')}</div>
        </ha-card>`;
    }

    const headerAction = this._settingsHasReadable(d)
      ? `<span class="header-actions"><ha-button appearance="plain" size="s" id="setread" data-act="readvalues">Read from device</ha-button></span>`
      : '';
    const filterHtml = cls.main.length > 12 ? this._settingsFilterRowHtml() : '';
    const rowsHtml = cls.main
      .map((entry) => (entry.expose.type === 'composite' ? this._settingsCompositeRowHtml(d, entry) : this._settingsRowHtml(d, entry)))
      .join('');
    const optionsGroup = cls.options.length
      ? this._settingsGroupHtml(d, 'options', 'Converter options', cls.options, 'Applied by Zigbee2MQTT, not stored on the device.')
      : '';
    const diagGroup = cls.diagnostic.length ? this._settingsGroupHtml(d, 'diagnostic', 'Diagnostic', cls.diagnostic, '') : '';
    const emptyHtml = filterHtml
      ? `<div class="empty" id="setfilterempty" hidden>No settings match &ldquo;<span id="setfilterq"></span>&rdquo;.
          <div class="actions"><ha-button appearance="plain" size="s" data-act="setfilterclear">Clear filter</ha-button></div>
        </div>`
      : '';
    const disabledNote = d.disabled ? '<div class="note">This device is disabled in Zigbee2MQTT.</div>' : '';
    return `<ha-card class="nav-card">
        <div class="card-header">Settings${headerAction}</div>
        ${this._settingsActionsHtml(d, cls.actions)}
        ${filterHtml}
        ${disabledNote}
        <div class="card-content" id="setrows">${rowsHtml}${optionsGroup}${diagGroup}${emptyHtml}</div>
      </ha-card>`;
  }

  /* --------------------------------------------------------------- syncing */

  /** Is the element the operator is focused in part of row `id`? Guards every patch below. */
  _settingsRowFocused(r, id) {
    const el = r.activeElement;
    return !!(el && el.dataset && el.dataset.setrow === id);
  }

  /** Is a `.gslider` inside `box` mid-drag, or within 1s of its last input
   * (§3.2)? The slider-specific form of the guard above: a range input does
   * not reliably become `activeElement` on every pointer path. */
  _settingsRowHot(box) {
    if (!box || !box.querySelectorAll) return false;
    // NodeList has no .some in real browsers (the test stub returns arrays); spread first.
    return [...box.querySelectorAll('[data-gs]')].some((el) => el._z2mHot && Date.now() - el._z2mHot < 1000);
  }

  /**
   * The sibling of `_syncLive`/`_syncFw`: patches every row's control and meta box
   * from the state mirror and the write-lifecycle table, in place.
   *
   * `fresh` is passed after a full render, whose skeleton always starts every box
   * empty (render discipline, see the section preamble): the per-row memo has to
   * be thrown away then, or an unchanged value would leave a freshly-rebuilt box
   * permanently blank. A live state push, by contrast, patches only what changed.
   */
  _syncSettings(fresh) {
    if (this._view.name !== 'device' || !this.shadowRoot) return;
    const d = this._dev(this._view.ieee);
    if (!d) return;
    const ieee = d.ieee_address;
    const r = this.shadowRoot;
    if (fresh || !this._settingsCache[ieee]) this._settingsCache[ieee] = { ctl: {}, meta: {} };
    const cache = this._settingsCache[ieee];
    const cls = this._settingsClassify(d);

    const paintCtl = (entry) => this._settingsPaintCtl(ieee, entry);
    const paintMeta = (entry) => {
      const id = this._settingsDomId(entry);
      const box = r.getElementById(`setmeta-${id}`);
      if (!box) return;
      const html = this._settingsMetaHtml(d, entry);
      if (cache.meta[entry.key] === html) return;
      cache.meta[entry.key] = html;
      box.innerHTML = html;
    };

    [...cls.main, ...cls.diagnostic, ...cls.options].forEach((entry) => {
      paintCtl(entry);
      paintMeta(entry);
      if (entry.features) entry.features.forEach((f) => this._syncCompositeFeature(r, cache, d, entry, f));
    });
    cls.actions.forEach((entry) => this._paintSettingsRow(ieee, entry));
  }

  _syncCompositeFeature(r, cache, d, entry, f) {
    const id = `${this._settingsDomId(entry)}-${f.prop.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    const box = r.getElementById(`setfeat-${id}`);
    if (!box || this._settingsRowFocused(r, id)) return;
    const html = this._settingsFeatureControlHtml(d, entry, f, id);
    const cacheKey = `${entry.key}.${f.prop}`;
    if (cache.ctl[cacheKey] === html) return;
    cache.ctl[cacheKey] = html;
    box.innerHTML = html;
    this._wire(box);
  }

  /**
   * Repaint one row's control from the state mirror, the same memoized-diff
   * bargain _syncFw makes. Skipped while a write for this row is in flight
   * (pending keeps showing what the operator set, §3.4) and while the row has
   * focus (it resyncs on blur instead of being yanked out from under typing).
   */
  _settingsPaintCtl(ieee, entry) {
    const r = this.shadowRoot;
    const d = this._dev(ieee);
    if (!r || !d) return;
    const w = (this._settingsWrite[ieee] || {})[entry.key];
    if (w && w.phase === 'pending') return;
    const id = this._settingsDomId(entry);
    const box = r.getElementById(`setctl-${id}`);
    if (!box || this._settingsRowFocused(r, id) || this._settingsRowHot(box)) return;
    const html = this._settingsControlHtml(d, entry);
    const cache = this._settingsCache[ieee] || (this._settingsCache[ieee] = { ctl: {}, meta: {} });
    if (cache.ctl[entry.key] === html) return;
    cache.ctl[entry.key] = html;
    box.innerHTML = html;
    this._wire(box);
  }

  /** A list editor's Add/remove buttons change the draft, not the server, so the
   * control repaints unconditionally rather than waiting for _syncSettings' diff. */
  _settingsRepaintControl(ieee, key) {
    const r = this.shadowRoot;
    const d = this._dev(ieee);
    const entry = d && this._settingsFindEntry(d, key);
    if (!r || !entry) return;
    const id = this._settingsDomId(entry);
    const box = r.getElementById(`setctl-${id}`);
    if (!box) return;
    const html = this._settingsControlHtml(d, entry);
    box.innerHTML = html;
    this._wire(box);
    if (this._settingsCache[ieee]) this._settingsCache[ieee].ctl[entry.key] = html;
  }

  /* --------------------------------------------------------- write lifecycle */

  _paintSettingsRow(ieee, entry) {
    if (entry.isAction) return this._paintSettingsAction(ieee, entry);
    return this._paintSettingsWrite(ieee, entry);
  }

  /** Patches only the meta chip and the inline error: the control keeps whatever
   * the operator set, per §3.4's "control not disabled" rule for a pending write. */
  _paintSettingsWrite(ieee, entry) {
    const r = this.shadowRoot;
    if (!r || this._view.name !== 'device' || this._view.ieee !== ieee) return;
    const d = this._dev(ieee);
    if (!d) return;
    const id = this._settingsDomId(entry);
    const w = (this._settingsWrite[ieee] || {})[entry.key];
    // Confirmed or adjusted both mean the state mirror now holds the device's
    // real value (merged in _settingsCommitExpose): the control adopts it here
    // unless it is what the operator is still focused in, which resyncs on
    // blur instead (§3.4's cross-cutting rule).
    if (w && (w.phase === 'confirmed' || w.phase === 'adjusted')) this._settingsPaintCtl(ieee, entry);
    const metaBox = r.getElementById(`setmeta-${id}`);
    if (metaBox) {
      const html = this._settingsMetaHtml(d, entry);
      metaBox.innerHTML = html;
      if (this._settingsCache[ieee]) this._settingsCache[ieee].meta[entry.key] = html;
    }
    const err = r.getElementById(`seterr-${id}`);
    if (!err) return;
    if (w && w.phase === 'failed' && w.message) {
      err.hidden = false;
      err.textContent = w.message;
    } else if (w && w.phase === 'unconfirmed') {
      err.hidden = false;
      err.textContent = 'Sent, but the device did not confirm. Check the log if it did not apply.';
    } else {
      err.hidden = true;
      err.textContent = '';
    }
  }

  _settingsClearError(ieee, entry) {
    const r = this.shadowRoot;
    const id = this._settingsDomId(entry);
    const err = r && r.getElementById(`seterr-${id}`);
    if (err) {
      err.hidden = true;
      err.textContent = '';
    }
  }

  _settingsShowError(ieee, entry, message) {
    const r = this.shadowRoot;
    const id = this._settingsDomId(entry);
    const err = r && r.getElementById(`seterr-${id}`);
    if (err) {
      err.hidden = false;
      err.textContent = message;
    }
  }

  /** Every commit lands here: an expose write goes to z2m/device/set, a converter
   * option to the existing z2m/device/options -- whose response IS the
   * confirmation, so it only ever reaches confirmed or failed (§3.4). */
  _settingsCommit(ieee, entry, value) {
    this._settingsClearError(ieee, entry);
    if (entry.source === 'option') return this._settingsCommitOption(ieee, entry, value);
    return this._settingsCommitExpose(ieee, entry, value);
  }

  async _settingsCommitExpose(ieee, entry, value) {
    const store = (this._settingsWrite[ieee] = this._settingsWrite[ieee] || {});
    const token = ((store[entry.key] || {}).token || 0) + 1;
    const w = (store[entry.key] = { phase: 'pending', message: null, token });
    this._paintSettingsRow(ieee, entry);
    try {
      const res = await this._call('z2m/device/set', { device: ieee, payload: { [entry.prop]: value } });
      if (store[entry.key] !== w) return; // superseded: latest write wins (§3.4)
      if (res && res.confirmed) {
        const echoed = (res.state || {})[entry.prop];
        const adjusted = !this._settingsValuesEqual(entry.expose, echoed, value);
        w.phase = adjusted ? 'adjusted' : 'confirmed';
        w.echoed = echoed;
        // The control adopts what the device actually holds (§3.4): merge the
        // echo into the mirror now, rather than wait on the separate state
        // subscription to report the identical fact a moment later.
        if (echoed !== undefined) {
          this._settingsState[ieee] = { ...(this._settingsState[ieee] || {}), [entry.prop]: echoed };
        }
        if (!adjusted) this._settingsFadeWrite(ieee, entry, token);
      } else if (res && Object.prototype.hasOwnProperty.call(res, 'sleeping')) {
        w.phase = res.sleeping ? 'queued' : 'unconfirmed';
      } else {
        w.phase = 'sent'; // write-only: no error surfaced within the backend's grace window
        this._settingsFadeWrite(ieee, entry, token);
      }
    } catch (err) {
      if (store[entry.key] !== w) return;
      w.phase = 'failed';
      w.message = this._feedMessage(err, 'The write failed');
    }
    this._paintSettingsRow(ieee, entry);
  }

  async _settingsCommitOption(ieee, entry, value) {
    const store = (this._settingsWrite[ieee] = this._settingsWrite[ieee] || {});
    const token = ((store[entry.key] || {}).token || 0) + 1;
    const w = (store[entry.key] = { phase: 'pending', message: null, token });
    this._paintSettingsRow(ieee, entry);
    try {
      await this._call('z2m/device/options', { device: ieee, options: { [entry.prop]: value } });
      if (store[entry.key] !== w) return;
      w.phase = 'confirmed';
      this._settingsFadeWrite(ieee, entry, token);
      // The written value only shows as Known once option_values catches up.
      setTimeout(() => this._refreshFeed('devices', 'z2m/devices'), 1200);
    } catch (err) {
      if (store[entry.key] !== w) return;
      w.phase = 'failed';
      w.message = this._feedMessage(err, 'The write failed');
    }
    this._paintSettingsRow(ieee, entry);
  }

  _settingsFadeWrite(ieee, entry, token) {
    setTimeout(() => {
      const store = this._settingsWrite[ieee];
      const w = store && store[entry.key];
      if (!w || w.token !== token) return;
      delete store[entry.key];
      this._paintSettingsRow(ieee, entry);
    }, 2000);
  }

  /* -------------------------------------------------------------- actions */

  _settingsActionClick(ieee, prop) {
    const d = this._dev(ieee);
    if (!d) return;
    const entry = this._settingsClassify(d).actions.find((a) => a.prop === prop);
    if (!entry) return;
    const confirmKey = `${ieee}|${prop}`;
    // Restart/reset actions need a second press: the first swaps the label for
    // five seconds rather than opening a dialog over what is already a one-tap page.
    if (/restart|reset/i.test(prop) && !this._settingsConfirming[confirmKey]) {
      this._settingsConfirming[confirmKey] = setTimeout(() => {
        delete this._settingsConfirming[confirmKey];
        this._paintSettingsAction(ieee, entry);
      }, 5000);
      this._paintSettingsAction(ieee, entry);
      return;
    }
    if (this._settingsConfirming[confirmKey]) {
      clearTimeout(this._settingsConfirming[confirmKey]);
      delete this._settingsConfirming[confirmKey];
    }
    this._settingsCommit(ieee, entry, (entry.expose.values || [])[0]);
  }

  _paintSettingsAction(ieee, entry) {
    const r = this.shadowRoot;
    if (!r) return;
    const id = this._settingsDomId(entry);
    const w = (this._settingsWrite[ieee] || {})[entry.key];
    const confirming = !!this._settingsConfirming[`${ieee}|${entry.prop}`];
    const btn = r.getElementById(`setact-${id}`);
    if (btn) {
      btn.disabled = !confirming && !!w && w.phase === 'pending';
      btn.textContent = confirming ? 'Press again to confirm' : w && w.phase === 'pending' ? 'Sending\u2026' : entry.label;
    }
    const err = r.getElementById(`seterr-${id}`);
    if (!err) return;
    if (w && w.phase === 'failed' && w.message) {
      err.hidden = false;
      err.textContent = w.message;
    } else if (w && w.phase === 'unconfirmed') {
      err.hidden = false;
      err.textContent = 'Sent, but the device did not confirm. Check the log if it did not apply.';
    } else {
      err.hidden = true;
      err.textContent = '';
    }
  }

  /* ---------------------------------------------------------------- commits */

  _settingsCommitNumber(ieee, key, el) {
    const d = this._dev(ieee);
    const entry = d && this._settingsFindEntry(d, key);
    if (!entry) return;
    this._settingsClearError(ieee, entry);
    if (el.classList) el.classList.remove('invalid');
    const raw = el.value;
    if (raw === '' || raw === el.dataset.value) return; // cleared, or unchanged: nothing to write
    const n = Number(raw);
    const e = entry.expose;
    const outOfRange =
      !Number.isFinite(n) || (e.value_min !== undefined && n < e.value_min) || (e.value_max !== undefined && n > e.value_max);
    if (outOfRange) {
      if (el.classList) el.classList.add('invalid');
      this._settingsShowError(ieee, entry, `Between ${e.value_min} and ${e.value_max}${e.unit ? ` ${e.unit}` : ''}`);
      return;
    }
    // The baseline moves to what was just sent immediately, not only once a
    // reply arrives: otherwise a blur with no further edit compares against
    // the stale pre-write value forever (nothing else repaints this box while
    // a write for it might still be in flight) and resends the same write.
    el.dataset.value = raw;
    this._settingsCommit(ieee, entry, n);
  }

  _settingsCommitText(ieee, key, el) {
    const d = this._dev(ieee);
    const entry = d && this._settingsFindEntry(d, key);
    if (!entry) return;
    this._settingsClearError(ieee, entry);
    const raw = typedName(el.value);
    if (raw === el.dataset.value) return;
    el.dataset.value = raw;
    this._settingsCommit(ieee, entry, raw);
  }

  /** N's kelvin box: typed kelvin converts to a clamped mired on commit. */
  _settingsCommitNTemp(ieee, key, el) {
    const d = this._dev(ieee);
    const entry = d && this._settingsFindEntry(d, key);
    if (!entry) return;
    this._settingsClearError(ieee, entry);
    if (el.classList) el.classList.remove('invalid');
    const raw = el.value;
    if (raw === '' || raw === el.dataset.value) return;
    const kelvin = Number(raw);
    const e = entry.expose;
    if (!Number.isFinite(kelvin) || kelvin <= 0) {
      if (el.classList) el.classList.add('invalid');
      this._settingsShowError(
        ieee, entry, `Between ${miredToKelvinDisplay(e.value_max)} and ${miredToKelvinDisplay(e.value_min)} K`
      );
      return;
    }
    el.dataset.value = raw;
    this._settingsCommit(ieee, entry, Math.max(e.value_min, Math.min(e.value_max, Math.round(1e6 / kelvin))));
  }

  /** Top-level M's box (§6.3): commits like F, in whatever unit the segment
   * currently shows. */
  _settingsCommitDuration(ieee, key, el) {
    const d = this._dev(ieee);
    const entry = d && this._settingsFindEntry(d, key);
    if (!entry) return;
    const id = this._settingsDomId(entry);
    const seg = this.shadowRoot.getElementById(`setdurseg-${id}`);
    const active = seg && (seg.querySelectorAll('[aria-selected="true"]') || [])[0];
    const unit = active ? active.textContent : 'Seconds';
    this._settingsClearError(ieee, entry);
    const raw = el.value;
    if (raw === '' || raw === el.dataset.value) return;
    const n = Number(raw);
    const bounds = durationBounds(unit);
    if (!Number.isFinite(n) || n < bounds.min || n > bounds.max) {
      this._settingsShowError(ieee, entry, `Between ${bounds.min} and ${bounds.max}`);
      return;
    }
    el.dataset.value = raw;
    this._settingsCommit(ieee, entry, durationEncode(unit, n));
  }

  /** Top-level M's unit segment: commits immediately -- there is no Apply to
   * defer to outside a composite. */
  _settingsDurationSetUnit(ieee, key, unit) {
    const d = this._dev(ieee);
    const entry = d && this._settingsFindEntry(d, key);
    if (!entry) return;
    const id = this._settingsDomId(entry);
    const box = this.shadowRoot.getElementById(`setdurbox-${id}`);
    const bounds = durationBounds(unit);
    const val = box && box.value ? Number(box.value) : bounds.min;
    this._settingsCommit(ieee, entry, durationEncode(unit, unit === 'Forever' ? 0 : val || bounds.min));
  }

  /** M inside a composite: the box writes into the draft using whatever
   * unit its own segment currently shows. */
  _settingsFeatureDurationSetVal(ieee, key, prop, el) {
    const id = `${this._settingsDomId({ key })}-${prop.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    const seg = this.shadowRoot.getElementById(`setdurseg-${id}`);
    const active = seg && (seg.querySelectorAll('[aria-selected="true"]') || [])[0];
    const unit = active ? active.textContent : 'Seconds';
    const n = Number(el.value);
    if (!Number.isFinite(n)) return;
    const store = (this._settingsDraft[ieee] = this._settingsDraft[ieee] || {});
    (store[key] = store[key] || {})[prop] = durationEncode(unit, n);
  }

  /** M inside a composite: the unit segment writes into the draft too, so
   * switching units before Apply is pressed is not lost. */
  _settingsFeatureDurationSetUnit(ieee, key, prop, unit) {
    const store = (this._settingsDraft[ieee] = this._settingsDraft[ieee] || {});
    const draft = (store[key] = store[key] || {});
    const bounds = durationBounds(unit);
    const current = Object.prototype.hasOwnProperty.call(draft, prop) ? durationDecode(draft[prop]).val : bounds.min;
    draft[prop] = durationEncode(unit, unit === 'Forever' ? 0 : current || bounds.min);
    this._settingsRepaintFeature(ieee, key, prop);
  }

  /** Repaints one composite feature's control after a draft-only change
   * (a chip tap, a unit switch) that the generic onchange path never sees. */
  _settingsRepaintFeature(ieee, key, prop) {
    const d = this._dev(ieee);
    const entry = d && this._settingsFindEntry(d, key);
    const f = entry && entry.features && entry.features.find((x) => x.prop === prop);
    if (!entry || !f) return;
    const id = `${this._settingsDomId(entry)}-${prop.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    const box = this.shadowRoot.getElementById(`setfeat-${id}`);
    if (!box) return;
    box.innerHTML = this._settingsFeatureControlHtml(d, entry, f, id);
    this._wire(box);
  }

  /** Local-only UI for a `.gslider`, keyed by `data-gs="role|payload"`: pure
   * presentation (readout, dependent tints), never a write (§3.2). */
  _gsliderInput(el) {
    const [role, ieee, key] = String(el.dataset.gs || '').split('|');
    const box = el.parentElement && el.parentElement.querySelectorAll
      ? el.parentElement.querySelectorAll('[data-setnum],[data-setntemp]')[0]
      : null;
    if (role === 'setk' && box) box.value = el.value;
    if (role === 'setn' && box) {
      const d = this._dev(ieee);
      const entry = d && this._settingsFindEntry(d, key);
      if (entry) {
        const mired = tempPositionToMired(Number(el.value), entry.expose.value_min, entry.expose.value_max);
        box.value = miredToKelvinDisplay(mired);
      }
    }
    if (role === 'setl') {
      // Magnetic detents (§5.2): snap the thumb within \u00b1 4 of a canonical point.
      const v = Number(el.value);
      const near = L_DETENTS.find((d2) => Math.abs(d2 - v) <= 4);
      if (near !== undefined && near !== v) el.value = String(near);
      if (box) box.value = el.value;
    }
  }

  /** The commit for every `.gslider` role (§3.2): one write per release or
   * keyboard-arrow burst. */
  _gsliderCommit(el) {
    const [role, ieee, key] = String(el.dataset.gs || '').split('|');
    const d = this._dev(ieee);
    const entry = d && this._settingsFindEntry(d, key);
    if (!entry) return;
    if (role === 'setk') {
      this._settingsCommit(ieee, entry, Number(el.value));
    } else if (role === 'setl') {
      this._settingsCommit(ieee, entry, Number(el.value));
    } else if (role === 'setn') {
      const mired = tempPositionToMired(Number(el.value), entry.expose.value_min, entry.expose.value_max);
      this._settingsCommit(ieee, entry, mired);
    }
  }

  _settingsApplyComposite(ieee, key) {
    const d = this._dev(ieee);
    const entry = d && this._settingsFindEntry(d, key);
    if (!entry || !entry.features) return;
    const draft = (this._settingsDraft[ieee] || {})[key] || {};
    const payload = {};
    entry.features.forEach((f) => {
      if (Object.prototype.hasOwnProperty.call(draft, f.prop)) {
        payload[f.prop] = draft[f.prop];
        return;
      }
      const known = this._settingsFeatureValue(d, entry, f);
      if (known.known) payload[f.prop] = known.value;
    });
    if (!Object.keys(payload).length) return;
    this._settingsCommit(ieee, entry, payload);
  }

  /* ---------------------------------------------------------------- filter */

  /** §3.6: hides non-matching rows, searches inside groups and composites, and
   * auto-expands whatever the filter itself needed open -- restoring exactly
   * that set (never a group the operator opened by hand) once it clears. */
  _settingsApplyFilter() {
    const r = this.shadowRoot;
    const d = this._dev(this._view.ieee);
    if (!r || !d) return;
    const ieee = d.ieee_address;
    const q = this._setFilter.trim().toLowerCase();
    const filtering = q.length > 0;
    const cls = this._settingsClassify(d);
    const forced = (this._settingsFilterOpen[ieee] = this._settingsFilterOpen[ieee] || new Set());
    let matchCount = 0;

    const rowMatches = (entry) => {
      if (!filtering) return true;
      const hay = `${entry.label} ${entry.prop} ${entry.description || ''}`.toLowerCase();
      if (hay.includes(q)) return true;
      return !!(entry.features && entry.features.some((f) => `${f.label} ${f.prop}`.toLowerCase().includes(q)));
    };
    const setExpanded = (el, key, wantOpen) => {
      if (!el) return;
      if (wantOpen) forced.add(key);
      else if (forced.has(key)) forced.delete(key);
      else return; // the operator opened this one themselves; the filter leaves it alone
      const isOpen = wantOpen || !!(this._settingsOpen[ieee] || {})[key];
      if (this._has('ha-expansion-panel')) el.expanded = isOpen;
      else el.open = isOpen;
    };

    let anyVisible = false;
    cls.main.forEach((entry) => {
      const el = r.getElementById(`setrow-${this._settingsDomId(entry)}`);
      if (!el) return;
      const hit = rowMatches(entry);
      el.hidden = !hit;
      if (hit) {
        anyVisible = true;
        matchCount += 1;
      }
      if (entry.expose.type === 'composite') setExpanded(el, entry.key, filtering && hit);
    });

    const paintGroup = (key, entries) => {
      const groupEl = r.getElementById(`setrow-group-${key}`);
      if (!groupEl) return;
      let groupHit = false;
      entries.forEach((entry) => {
        const rowEl = r.getElementById(`setrow-${this._settingsDomId(entry)}`);
        const hit = rowMatches(entry);
        if (rowEl) rowEl.hidden = !hit;
        if (hit) {
          groupHit = true;
          matchCount += 1;
        }
      });
      groupEl.hidden = filtering && !groupHit;
      if (groupHit) anyVisible = true;
      setExpanded(groupEl, `group:${key}`, filtering && groupHit);
    };
    paintGroup('options', cls.options);
    paintGroup('diagnostic', cls.diagnostic);

    const empty = r.getElementById('setfilterempty');
    if (empty) {
      empty.hidden = !filtering || anyVisible;
      const qEl = r.getElementById('setfilterq');
      if (qEl) qEl.textContent = this._setFilter;
    }
    const count = r.getElementById('setfiltercount');
    if (count) count.textContent = `${matchCount} match${matchCount === 1 ? '' : 'es'}`;
    const clearBtn = r.getElementById('setfilterclear');
    if (clearBtn) clearBtn.hidden = !filtering;
  }

  _clearSettingsFilter() {
    this._setFilter = '';
    this._setFilterCaret = null;
    const r = this.shadowRoot;
    const el = r && r.getElementById('setfilter');
    if (el) {
      el.value = '';
      el.focus();
    }
    this._settingsApplyFilter();
  }

  /* ------------------------------------------------------------- read now */

  /** Shared by the header button and the automatic mains-device read on entry, so
   * both ever say "Reading…" for the same in-flight call rather than racing. */
  _readDeviceValues(ieee) {
    if (this._settingsReading[ieee]) return Promise.resolve();
    this._settingsReading[ieee] = true;
    this._paintSettingsReadButton(ieee);
    return this._call('z2m/device/read_values', { device: ieee })
      .then((res) => {
        this._feedMsg = res && res.sleeping
          ? 'Asked. A battery device answers at its next wake-up.'
          : 'Asked the device to report its current values.';
        this._render();
        setTimeout(() => {
          this._feedMsg = null;
          this._render();
        }, 4000);
      })
      .catch((err) => {
        this._error = (err && (err.message || err.code)) || 'Could not ask the device';
        this._render();
      })
      .finally(() => {
        this._settingsReading[ieee] = false;
        this._paintSettingsReadButton(ieee);
      });
  }

  _paintSettingsReadButton(ieee) {
    const r = this.shadowRoot;
    const btn = r && r.getElementById('setread');
    if (!btn) return;
    const reading = !!this._settingsReading[ieee];
    btn.disabled = reading;
    btn.textContent = reading ? 'Reading\u2026' : 'Read from device';
  }

  /** A `z2m/device/state/subscribe` push: the merged map replaces what we know. */
  _onDeviceState(ieee, ev) {
    if (this._view.name !== 'device' || this._view.ieee !== ieee) return;
    this._settingsState[ieee] = (ev && ev.state) || {};
    this._syncSettings();
    this._syncLight(ieee);
  }

  /** Patches every light block's hero/brightness/temp/color surfaces in
   * place, diffed per block like every other sync helper here. */
  _syncLight(ieee) {
    const r = this.shadowRoot;
    if (!r || this._view.name !== 'device' || this._view.ieee !== ieee) return;
    const d = this._dev(ieee);
    if (!d) return;
    const live = this._liveEntities(ieee);
    const lightExposes = this._lightExposes(d);
    const lightEntities = live.controls.filter((item) => item.domain === 'light');
    const cache = (this._lightCache[ieee] = this._lightCache[ieee] || {});
    lightExposes.forEach((expose, n) => {
      const entity = lightEntities[n] || this._lightFallbackEntity(d);
      const box = r.getElementById(`lt${n}`);
      if (!box || this._settingsRowFocused(r, `lt${n}`) || this._settingsRowHot(box)) return;
      const html = this._lightBlockHtml(d, expose, n, entity);
      if (cache[n] === html) return;
      cache[n] = html;
      box.innerHTML = html;
      this._wire(box);
    });
  }

  /**
   * The light block's write lifecycle (§4.9): the v1.12.0 machine, with a
   * 400ms silent-success window and one chip for the whole block rather
   * than per control. `payload` is the full combined write (already carries
   * `state: "ON"` when the light was off, per the caller).
   */
  async _lightCommit(ieee, n, payload) {
    const store = (this._lightWrite[ieee] = this._lightWrite[ieee] || {});
    const token = ((store[n] || {}).token || 0) + 1;
    const w = (store[n] = { phase: 'pending', token, slow: false, message: null });
    const slowTimer = setTimeout(() => {
      if (store[n] !== w) return;
      w.slow = true;
      this._paintLightChip(ieee, n);
    }, 400);
    try {
      const res = await this._call('z2m/device/set', { device: ieee, payload });
      clearTimeout(slowTimer);
      if (store[n] !== w) return;
      if (res && res.confirmed) {
        const echoed = res.state || {};
        const adjusted = Object.keys(payload).some((k) => !this._lightValueClose(k, payload[k], echoed[k]));
        if (adjusted) {
          w.phase = 'adjusted';
          w.message = this._lightAdjustedText(ieee, n, echoed);
        } else {
          w.phase = 'confirmed';
          this._lightFadeWrite(ieee, n, token);
        }
      } else if (res && Object.prototype.hasOwnProperty.call(res, 'sleeping')) {
        w.phase = res.sleeping ? 'queued' : 'unconfirmed';
      } else {
        w.phase = 'sent';
        this._lightFadeWrite(ieee, n, token);
      }
    } catch (err) {
      clearTimeout(slowTimer);
      if (store[n] !== w) return;
      w.phase = 'failed';
      w.message = this._feedMessage(err, 'The write failed');
    }
    this._paintLightBlock(ieee, n);
  }

  _lightValueClose(prop, written, echoed) {
    if (echoed === undefined) return false;
    if (prop === 'state') return String(written) === String(echoed);
    if (prop === 'brightness' || prop === 'color_temp') return Math.abs(Number(written) - Number(echoed)) <= 2;
    if (prop === 'color') {
      if (written && written.hue !== undefined) {
        return (
          echoed && Math.abs((written.hue || 0) - (echoed.hue || 0)) <= 4 && Math.abs((written.saturation || 0) - (echoed.saturation || 0)) <= 4
        );
      }
      return true; // xy/hex echoes: the bulb's own gamut clamp is authoritative
    }
    return true;
  }

  _lightAdjustedText(ieee, n, echoed) {
    const d = this._dev(ieee);
    const expose = this._lightExposes(d)[n];
    if (!expose) return '';
    if (echoed.brightness !== undefined) {
      return `${brightnessToPct(Number(echoed.brightness), brightnessMax(this._lightFeature(expose, 'brightness') || {}))}%`;
    }
    if (echoed.color_temp !== undefined) return `${miredToKelvinDisplay(Number(echoed.color_temp))} K`;
    if (echoed.color && echoed.color.hue !== undefined) return hueName(echoed.color.hue, echoed.color.saturation);
    if (echoed.state !== undefined) return String(echoed.state);
    return '';
  }

  _lightFadeWrite(ieee, n, token) {
    setTimeout(() => {
      const store = this._lightWrite[ieee];
      const w = store && store[n];
      if (!w || w.token !== token) return;
      delete store[n];
      this._paintLightBlock(ieee, n);
    }, 2000);
  }

  _paintLightChip(ieee, n) {
    const r = this.shadowRoot;
    const chipEl = r && r.getElementById(`lt${n}-chip`);
    if (!chipEl) return;
    const write = (this._lightWrite[ieee] || {})[n];
    const text = this._lightChipHtml(write);
    chipEl.hidden = !text;
    chipEl.textContent = text;
  }

  /** After a commit settles, repaint just this block the same way `_syncLight` does. */
  _paintLightBlock(ieee, n) {
    const r = this.shadowRoot;
    if (!r || this._view.name !== 'device' || this._view.ieee !== ieee) return;
    const d = this._dev(ieee);
    const expose = d && this._lightExposes(d)[n];
    const live = this._liveEntities(ieee);
    const entity = (d && expose && (live.controls.filter((item) => item.domain === 'light')[n] || this._lightFallbackEntity(d))) || null;
    const box = r.getElementById(`lt${n}`);
    if (!d || !expose || !entity || !box) return;
    const html = this._lightBlockHtml(d, expose, n, entity);
    const cache = (this._lightCache[ieee] = this._lightCache[ieee] || {});
    cache[n] = html;
    box.innerHTML = html;
    this._wire(box);
  }

  /* --------------------------------------------------------------- firmware */
  //
  // Firmware state is read from Home Assistant's own `update` entity for the device
  // rather than parsed a second time from MQTT. Z2M already feeds installed_version /
  // latest_version / in_progress / update_percentage into it, so this cannot disagree
  // with what HA's native update UI shows.

  _fw(d) {
    const eid = d && d.update_entity;
    if (!eid || !this._hass || !this._hass.states) return null;
    const s = this._hass.states[eid];
    if (!s) return null;
    const a = s.attributes || {};
    // Z2M publishes -1 for "never assessed" -- it has not asked the OTA index yet.
    const unset = (v) => v === null || v === undefined || String(v) === '-1';
    return {
      entity: eid,
      available: s.state === 'on',
      unavailable: s.state === 'unavailable',
      installed: a.installed_version,
      latest: a.latest_version,
      assessed: !(unset(a.installed_version) || unset(a.latest_version)),
      inProgress: !!a.in_progress,
      pct: a.update_percentage,
    };
  }

  _fwInner(d) {
    const battery = d.power_source && d.power_source !== 'Mains (single phase)';
    const f = this._fw(d);

    if (!f) {
      return `<div class="card-header">Firmware</div>
        <div class="note">This device reports no OTA support, so Zigbee2MQTT exposes no
        update entity for it.</div>`;
    }

    let status = 'Up to date';
    let chip = 'ok';
    if (f.inProgress) {
      status = `Updating${f.pct != null ? ` (${f.pct}%)` : ''}`;
      chip = 'warn';
    } else if (f.unavailable) {
      status = 'Device unreachable';
      chip = 'off';
    } else if (!f.assessed) {
      status = 'Not assessed';
      chip = '';
    } else if (f.available) {
      status = 'Update available';
      chip = 'warn';
    }

    const ver = fwVersion;

    const buttons = f.inProgress
      ? '<ha-button appearance="plain" size="s" data-act="fwabort">Abort</ha-button>'
      : '<ha-button appearance="plain" size="s" data-act="fwcheck">Check</ha-button>' +
        (f.available && !battery
          ? '<ha-button appearance="filled" size="s" data-act="fwinstall">Install</ha-button>'
          : '') +
        (f.available && battery
          ? '<ha-button appearance="plain" size="s" data-act="fwunsched">Cancel schedule</ha-button>' +
            '<ha-button appearance="filled" size="s" data-act="fwsched">Schedule</ha-button>'
          : '');

    return `
      <div class="card-header">Firmware <span class="chip ${chip}">${esc(status)}</span></div>
      ${this._kvs([
        ['Installed', ver(f.installed)],
        ['Latest known', ver(f.latest)],
        f.inProgress && f.pct != null ? ['Progress', `${f.pct}%`] : ['', ''],
      ])}
      <div class="note">${
        !f.assessed
          ? 'Zigbee2MQTT has never asked the OTA index about this device. Check to populate it. '
          : ''
      }${
        battery
          ? 'Battery device: schedule the update and it applies when the device next wakes.'
          : 'Checking only contacts the firmware index; it never installs.'
      }</div>
      <div class="actions">${buttons}</div>`;
  }

  /** Patch only the firmware surface, so a state push cannot clobber typing elsewhere. */
  _syncFw() {
    const r = this.shadowRoot;
    if (!r) return;
    if (this._view.name === 'ota') {
      const box = r.getElementById('otalist');
      if (!box) return;
      const html = this._otaRows();
      if (html === this._lastOta) return;
      this._lastOta = html;
      box.innerHTML = html;
      this._hydrate();
      return;
    }
    if (this._view.name !== 'device') return;
    const box = r.getElementById('fwbox');
    if (!box) return;
    const d = this._dev(this._view.ieee);
    if (!d) return;
    const html = this._fwInner(d);
    if (html === this._lastFw) return;
    this._lastFw = html;
    box.innerHTML = html;
    this._hydrate();
  }

  /** Patch the coordinator card in place, the same bargain _syncFw makes. */
  _syncCoord() {
    if (this._view.name !== 'diagnostics' || !this.shadowRoot) return;
    const box = this.shadowRoot.getElementById('coordbox');
    if (!box) return;
    const html = this._coordInner();
    if (html === this._lastCoord) return;
    this._lastCoord = html;
    box.innerHTML = html;
    this._hydrate();
  }

  /* -------------------------------------------------------------- ota fleet */

  /**
   * What the fleet's firmware state actually is, counted once.
   *
   * Every number here comes from Home Assistant's own `update` entities, which
   * Zigbee2MQTT feeds, so this cannot disagree with HA's native update UI.
   */
  _otaFleet() {
    const capable = this._devices.filter((d) => d.update_entity);
    const fleet = {
      capable,
      // Devices Z2M exposes no update entity for: they told the network they have no
      // OTA cluster, so there is nothing to check and nothing to install.
      noOta: this._devices.filter((d) => !d.update_entity && d.type !== 'Coordinator').length,
      updating: [],
      available: [],
      current: [],
      unassessed: [],
      offline: [],
    };
    capable.forEach((d) => {
      const f = this._fw(d);
      if (!f) return;
      if (f.inProgress) fleet.updating.push({ d, f });
      else if (f.unavailable) fleet.offline.push({ d, f });
      else if (!f.assessed) fleet.unassessed.push({ d, f });
      else if (f.available) fleet.available.push({ d, f });
      else fleet.current.push({ d, f });
    });
    return fleet;
  }

  /**
   * A progress bar, or an indeterminate one when Zigbee2MQTT has not said how far in
   * it is.
   *
   * An OTA transfer reports nothing at all for its first stretch, and drawing 0% for
   * that is a lie the operator will read as "stuck". Indeterminate says the true
   * thing: it is running, and how far is not yet known.
   */
  _otaProgress(f, id) {
    const known = f.pct !== null && f.pct !== undefined;
    return `<div class="ota-bar${known ? '' : ' unknown'}" id="${esc(id)}"
        role="progressbar" aria-valuemin="0" aria-valuemax="100"${
          known ? ` aria-valuenow="${esc(f.pct)}"` : ''
        }>
        <div class="ota-fill" style="${known ? `width:${Number(f.pct)}%` : ''}"></div>
      </div>`;
  }

  _otaRows() {
    const fleet = this._otaFleet();
    if (!fleet.capable.length) return '<div class="empty">No OTA-capable devices.</div>';

    // Mid-update first, then what can be acted on, then the quiet majority: the
    // operator came here for the ones that are doing something.
    const order = [
      ['Updating now', fleet.updating],
      ['Update available', fleet.available],
      ['Never assessed', fleet.unassessed],
      ['Offline', fleet.offline],
      ['Up to date', fleet.current],
    ];

    return order
      .filter(([, group]) => group.length)
      .map(([title, group]) => {
        const rows = group
          .map(({ d, f }) => {
            const battery = d.power_source && d.power_source !== 'Mains (single phase)';
            const id = `otap_${esc(d.ieee_address)}`;
            let end;
            if (f.inProgress) {
              end = `<span slot="end" class="ota-cell">${this._otaProgress(f, id)}<span
                class="chip warn">${f.pct == null ? 'starting' : `${esc(f.pct)}%`}</span></span>`;
            } else if (f.unavailable) {
              end = '<span slot="end" class="chip off">offline</span>';
            } else if (f.available) {
              end = `<span slot="end" class="chip warn">${battery ? 'battery' : 'update'}</span>`;
            } else if (!f.assessed) {
              end = '<span slot="end" class="chip">not assessed</span>';
            } else {
              end = '<span slot="end" class="chip ok">up to date</span>';
            }
            return row({
              icon: f.inProgress ? MDI.updating : MDI.firmware,
              headline: esc(d.friendly_name),
              // Z2M publishes -1 for "never asked the OTA index", which is not a
              // version and must not be rendered as one.
              text: `${fwVersion(f.installed)} \u2192 ${fwVersion(f.latest)}`,
              data: ` data-ieee="${esc(d.ieee_address)}"`,
              tap: true,
              end: `${end}<ha-icon-next slot="end"></ha-icon-next>`,
            });
          })
          .join('');
        return `<div class="ota-group">${esc(title)} \u00b7 ${group.length}</div>${list(rows)}`;
      })
      .join('');
  }

  _otaView() {
    const fleet = this._otaFleet();
    const n = fleet.capable.length;
    const summary = [
      fleet.updating.length ? `${fleet.updating.length} updating` : '',
      fleet.available.length ? `${fleet.available.length} with an update` : '',
      fleet.unassessed.length ? `${fleet.unassessed.length} never assessed` : '',
      `${fleet.current.length} up to date`,
    ]
      .filter(Boolean)
      .join(' \u00b7 ');

    return (
      card(
        `<div class="card-header">Firmware across ${n} device${n === 1 ? '' : 's'}</div>
         <div class="note">${esc(summary)}${
           fleet.noOta
             ? ` \u00b7 ${fleet.noOta} device${
                 fleet.noOta === 1 ? '' : 's'
               } report no OTA support at all`
             : ''
         }</div>` +
          list(
            row({
              icon: MDI.refresh,
              headline: `Check all ${n} devices`,
              text:
                'Staggered a few seconds apart on purpose: a burst of queries is heavy on the coordinator',
              end: rowButton('Check all', 'checkall'),
            })
          )
      ) + `<ha-card class="nav-card"><div id="otalist">${this._otaRows()}</div></ha-card>`
    );
  }

  /* -------------------------------------------------------- network / groups */

  _networkView() {
    const s = this._summary || {};
    const c = s.coordinator || {};
    const n = s.network || {};
    return (
      `<ha-card class="nav-card">${this._kvs([
        ['Zigbee2MQTT version', s.version],
        ['Coordinator type', c.type],
        ['Coordinator IEEE', c.ieee_address],
        ['Coordinator firmware', (c.meta && (c.meta.revision || c.meta.version)) || ''],
        ['Serial / adapter', s.serial],
        ['Channel', n.channel],
        ['PAN ID', n.pan_id],
        [
          'Extended PAN ID',
          Array.isArray(n.extended_pan_id) ? n.extended_pan_id.join(':') : n.extended_pan_id,
        ],
        ['MQTT base topic', s.base_topic],
        ['Log level', s.log_level],
      ])}</ha-card>` + card('<div class="note">The network key is deliberately not shown here.</div>')
    );
  }

  /* ----------------------------------------------------------------- groups */

  /** A group by its id, tolerating the string ids that arrive from the DOM. */
  _group(id) {
    const key = String(id);
    return (this._groups || []).find((g) => String(g.id) === key) || null;
  }

  /** Every device endpoint, as the member picker's candidate list. */
  _memberCandidates(group) {
    const taken = new Set(
      (group.members || []).map((m) => `${m.ieee_address}|${m.endpoint}`)
    );
    const out = [];
    for (const d of this._devices) {
      // A device with no endpoint projection can still be grouped on its first
      // endpoint, which is what Z2M means by "default".
      const endpoints = (d.endpoints || []).length ? d.endpoints : ['default'];
      for (const endpoint of endpoints) {
        if (taken.has(`${d.ieee_address}|${endpoint}`)) continue;
        out.push({ device: d, endpoint });
      }
    }
    return out;
  }

  _groupsView() {
    const rows = (this._groups || [])
      .map((g) => {
        const members = (g.members || []).length;
        return row({
          icon: MDI.groups,
          headline: esc(g.friendly_name || String(g.id)),
          text: `ID ${esc(String(g.id))} \u00b7 ${members} member${
            members === 1 ? '' : 's'
          }`,
          data: ` data-group="${esc(String(g.id))}"`,
          tap: true,
        });
      })
      .join('');

    // Create stays reachable when the list is empty, which is the state a first
    // group is made from.
    return (
      (this._groupError
        ? `<ha-alert alert-type="error">${esc(this._groupError)}</ha-alert>`
        : '') +
      `<ha-card class="nav-card">
        <div class="card-header">Zigbee groups
          <span class="header-actions">
            <ha-button appearance="filled" size="s" data-act="groupadd">${icon(
              MDI.plus
            )}New group</ha-button>
          </span>
        </div>
        <div class="card-content pad">${this._textField('gcreate', {
          label: 'Name',
          helper: 'What the group will be called in Home Assistant',
          value: '',
        })}</div>
        <div class="card-content">${
          rows ? list(rows) : '<div class="empty">No Zigbee groups yet.</div>'
        }</div>
        <div class="note">A Zigbee group switches its members from the radio itself,
        so they respond together instead of one after another.</div>
      </ha-card>`
    );
  }

  _groupView(id) {
    const g = this._group(id);
    if (!g) {
      const text = this._feedPending('groups') ? 'Loading\u2026' : 'This group no longer exists.';
      return `<ha-card class="nav-card"><div class="empty">${text}
          ${this._feedPending('groups') ? '' : `<div class="actions"><ha-button appearance="plain" size="s"
            data-go="groups">Back to groups</ha-button></div>`}</div></ha-card>`;
    }

    const members = g.members || [];
    const memberRows = members
      .map((m) => {
        const dev = this._dev(m.ieee_address);
        return row({
          icon: MDI.devices,
          headline: esc((dev && dev.friendly_name) || m.ieee_address),
          text: `Endpoint ${esc(String(m.endpoint))}${
            dev && dev.model ? ` \u00b7 ${esc(dev.model)}` : ''
          }`,
          end: `<ha-button slot="end" appearance="plain" size="s"
                  data-act="memberremove"
                  data-device="${esc(m.ieee_address)}"
                  data-endpoint="${esc(String(m.endpoint))}">Remove</ha-button>`,
        });
      })
      .join('');

    const candidates = this._memberCandidates(g);
    const memberChoices = candidates.map((c) => ({
      value: `${c.device.ieee_address}|${c.endpoint}`,
      label: `${c.device.friendly_name || c.device.ieee_address}${
        (c.device.endpoints || []).length > 1 ? `, endpoint ${c.endpoint}` : ''
      }`,
    }));
    const options = selectItems(memberChoices);

    return (
      (this._groupError
        ? `<ha-alert alert-type="error">${esc(this._groupError)}</ha-alert>`
        : '') +
      (this._groupNotice
        ? `<ha-alert alert-type="success">${esc(this._groupNotice)}</ha-alert>`
        : '') +
      `<ha-card class="nav-card">
        ${this._kvs([
          ['Group ID', g.id],
          ['Members', members.length],
        ])}
        <div class="card-content pad">${this._textField(`grename:${g.id}`, {
          label: 'Name',
          helper: 'Renames the group and its MQTT topic',
          value: g.friendly_name || '',
        })}</div>
        <div class="actions">
          <ha-button appearance="plain" size="s" data-act="grouprename">Rename</ha-button>
        </div>
      </ha-card>` +
      `<ha-card class="nav-card">
        <div class="card-header">Members</div>
        <div class="card-content">${
          memberRows ? list(memberRows) : '<div class="empty">No members yet.</div>'
        }</div>
        ${
          candidates.length
            ? `<ha-settings-row${this._narrow ? ' narrow' : ''}>
                 <span slot="heading">Add a member</span>
                 <span slot="description">Membership is per endpoint</span>
                 <ha-select id="gmember" naturalMenuWidth fixedMenuPosition
                   data-value="${esc(`${candidates[0].device.ieee_address}|${candidates[0].endpoint}`)}"${selectOptions(memberChoices)}>${options}</ha-select>
               </ha-settings-row>
               <div class="actions">
                 <ha-button appearance="filled" size="s" data-act="memberadd">Add</ha-button>
               </div>`
            : '<div class="note">Every device endpoint is already in this group.</div>'
        }
        <div class="note">Membership is per endpoint, because that is what the radio
        binds. A multi-endpoint device can have one endpoint in the group and not
        another.</div>
      </ha-card>` +
      `<ha-card class="nav-card recovery">
        <div class="card-header">Delete</div>
        <div class="card-content">${list(
          row({
            icon: MDI.groups,
            headline: 'Delete this group',
            text: 'Tells each member to leave the group, then removes it',
            end: rowButton('Delete', 'groupremove'),
          }) +
            row({
              icon: MDI.alert,
              headline: 'Force delete',
              text: 'Recovery only: deletes the group without telling the devices, so they stay programmed with its address',
              end: rowButton('Force', 'groupforce'),
            })
        )}</div>
      </ha-card>`
    );
  }

  /* ---------------------------------------------------------------- pairing */
  //
  // Completion is decided by Zigbee2MQTT's bridge/event stream, never by reading
  // the log. The log is shown because it is the only place a failing join
  // explains itself, but a line of text is not a state machine: `device_joined`
  // then `device_interview successful` is what "paired" means, and the interview
  // carries whether Z2M has a converter for the thing that just joined.

  /** Seconds left in the join window, from Z2M's own end timestamp. */
  _pairingCountdown() {
    const left = this._joinLeft();
    if (!(this._summary || {}).permit_join) return null;
    return left === null ? null : left;
  }

  /**
   * Open the dialog and start WATCHING, without touching the radio.
   *
   * Deliberately two steps. The old flow opened the network the instant the button
   * was pressed, which meant the operator was already on the clock before they had
   * read anything, and there was no way to choose how to join. Subscribing here is
   * still right, though: it is what turns Zigbee2MQTT up to debug and starts the
   * log, so by the time they press Start the diagnostics are already flowing.
   */
  async _openPairing() {
    const p = this._pairing;
    if (p.active) return;
    p.active = true;
    const run = p.run;

    try {
      await Promise.all([
        this._sub('pairing', { type: 'z2m/pairing/subscribe' }, (ev) =>
          this._onPairingEvent(run, ev)
        ),
        this._sub('pairlogs', { type: 'z2m/logs/subscribe' }, (entry) =>
          this._onPairLog(run, entry)
        ),
      ]);
    } catch (err) {
      if (this._pairing.run !== run) return;
      p.error = this._feedMessage(err, 'Could not watch the pairing stream');
      this._render();
      return;
    }
    if (this._pairing.run !== run) return;
    p.subscribed = true;
    p.phase = 'idle';
    // Deliberately NOT opening the radio here. That is the Start button's job.
    this._paintPairDialog();
  }

  /**
   * Open joining, either network-wide or through one router.
   *
   * Joining through a specific router is Zigbee2MQTT's own `device` parameter on
   * permit_join, and it is the thing to reach for when a device will not pair: it
   * is told to join via a router that is physically near it, instead of whichever
   * neighbour answers first from across the house.
   */
  async _startPairing() {
    const p = this._pairing;
    p.target = null;
    p.event = null;
    p.supported = null;
    p.definition = null;
    p.setup = { saving: false, completed: false, device: null };
    await this._openJoinWindow();
  }

  async _openJoinWindow() {
    const p = this._pairing;
    const run = p.run;
    p.opening = true;
    p.error = null;
    p.notice = null;
    this._paintPairDialog();
    const payload = { time: p.duration };
    if (p.via) payload.device = p.via;
    try {
      await this._call('z2m/permit_join', payload);
      if (this._pairing.run !== run) return;
      // Only a window this helper opened is a window this helper may close.
      p.ownsPermit = true;
      p.phase = 'waiting';
      p.startedAt = Date.now();
    } catch (err) {
      if (this._pairing.run !== run) return;
      p.phase = 'idle';
      p.error = this._feedMessage(err, 'Zigbee2MQTT refused to open the network');
    } finally {
      if (this._pairing.run === run) {
        p.opening = false;
        this._paintPairDialog();
        this._startTicker();
      }
    }
  }

  /** Close the window only when we opened it, so another tab is left alone. */
  async _closeJoinWindow() {
    const p = this._pairing;
    if (!p.ownsPermit || p.closing) return;
    p.closing = true;
    p.ownsPermit = false;
    try {
      await this._call('z2m/permit_join', { time: 0 });
    } catch (_) {
      // The window expires by itself after PAIR_OPEN_SECONDS, so a failed close
      // is not worth an error banner over a device that just paired.
    } finally {
      p.closing = false;
    }
  }

  _leavePairing() {
    const p = this._pairing;
    if (!p) return;
    this._unsub('pairing');
    this._unsub('pairlogs');
    if (p.ownsPermit) this._closeJoinWindow();
    // The log level goes back by itself: dropping the pairing subscription is what
    // releases it, and Home Assistant drops it even if this page never gets to.
    this._resetPairing();
  }

  /**
   * Is this log line about pairing, or is it the mesh going about its business?
   *
   * At debug level a 42-device network emits a line per received message and per
   * MQTT publish, so an unfiltered view scrolls the interview off screen faster
   * than it can be read. The rule is about the SUBJECT of the line: the interview
   * conversation with the joining device is kept in full -- that detail is the
   * reason to run at debug at all -- and routine traffic is dropped.
   *
   * State publishes are dropped even for the device being paired. A device starts
   * reporting the moment it is interviewed, and `last_seen` republishes on its own
   * schedule, which is exactly the spam that buried the interview on a phone.
   */
  _pairLogRelevant(message) {
    const text = String(message);
    const p = this._pairing;
    const target = p.target;
    const name = (p.event && p.event.friendly_name) || null;
    const mentionsTarget =
      (target && text.includes(target)) || (name && name !== target && text.includes(name));

    // Publishes are judged by TOPIC first, before the target earns its exemption
    // below: a joining device's own state is still state.
    const publish = text.match(/^z2m:mqtt: MQTT publish: topic '([^']*)'/);
    if (publish) {
      const topic = publish[1];
      // Device topics carry state, never pairing -- the target's included.
      if (!/\/bridge\//.test(topic)) return false;
      // Among bridge topics, only the pairing conversation. The rest is the
      // retained inventory republishing, or this panel's own log-level flip.
      return /\/bridge\/(event|request\/permit_join|response\/(permit_join|device\/))/.test(
        topic
      );
    }
    // A state payload under any other prefix is still state.
    if (/"last_seen"/.test(text)) return false;

    // Anything else naming the device being paired is kept: at debug level this is
    // the interview and configure conversation, read as it happens.
    if (mentionsTarget) return true;

    // Routine traffic from devices already on the network.
    if (/^z2m: Received Zigbee message from '/.test(text)) return false;
    if (/No converter available/.test(text)) return true;

    // The pairing vocabulary, as Zigbee2MQTT and zigbee-herdsman actually write it.
    return /(join|interview|announce|pair|permit|allow(?:ing)? new devices|disabling joining|leave|left the network|removed|configur|bind|reporting|new device|unsupported|not supported|definition|security|transport key|network key|device_(?:joined|announce|interview|leave)|failed)/i.test(
      text
    );
  }

  _onPairLog(run, entry) {
    const p = this._pairing;
    if (p.run !== run || !entry || !entry.message) return;
    if (!this._pairLogRelevant(entry.message)) return;
    p.logs.push(entry);
    const overflow = Math.max(0, p.logs.length - PAIR_LOG_MAX);
    if (overflow) p.logs.splice(0, overflow);
    // Patch the log box in place: a full render would drop the operator's typing
    // in the name field once a device has joined. The row is APPENDED rather than
    // the box re-written, because assigning innerHTML resets scrollTop -- which is
    // what threw a paused reader back to the top on every arriving line.
    //
    // While paused the box is allowed to grow past the buffer cap: trimming from
    // the top would slide the text the operator is reading. Resuming re-renders
    // from the capped buffer, which is the one moment trimming costs nothing.
    const box = this.shadowRoot && this.shadowRoot.getElementById('pairlog');
    if (!box) return;
    box.insertAdjacentHTML('beforeend', this._pairLogRow(entry));
    if (!p.follow) {
      p.unread += 1;
      this._syncPairFollow();
      return;
    }
    if (overflow) box.innerHTML = this._pairLogRows();
    box.scrollTop = box.scrollHeight;
  }

  /** Pin the log to its newest line, discarding what paused reading held on to. */
  _scrollPairLog() {
    const box = this.shadowRoot && this.shadowRoot.getElementById('pairlog');
    if (!box) return;
    box.innerHTML = this._pairLogRows();
    box.scrollTop = box.scrollHeight;
  }

  /**
   * Re-label the follow control on its own.
   *
   * The gesture and the button share one piece of state, and the log lives inside
   * the dialog: repainting the dialog to show a label change would rebuild the
   * very element being scrolled, losing the position the operator scrolled to.
   */
  _syncPairFollow() {
    const btn = this.shadowRoot && this.shadowRoot.getElementById('pairfollow');
    if (!btn) return;
    btn.setAttribute('aria-pressed', String(this._pairing.follow));
    btn.textContent = this._pairFollowLabel();
  }

  _pairLogRows() {
    return this._pairing.logs.map((e) => this._pairLogRow(e)).join('');
  }

  _pairLogRow(e) {
    const level = esc(e.level || 'info');
    return `<div class="log ${level}"><span class="l">${level}</span><span class="m">${esc(
      e.message
    )}</span></div>`;
  }

  /**
   * One pairing envelope. A snapshot replaces what we know; an event is only ours
   * if it concerns the device this session already latched onto, or is the first
   * join of the session. Two people pairing at once must not each see the other's
   * device.
   */
  _onPairingEvent(run, ev) {
    const p = this._pairing;
    if (p.run !== run || !ev) return;

    if (ev.kind === 'snapshot') {
      p.pairing = ev.pairing || null;
      // Adopt an in-flight device after a reload: the events that named it are
      // gone, but the snapshot still carries its phase.
      if (!p.target && p.pairing && Array.isArray(p.pairing.sessions)) {
        const live = p.pairing.sessions.find((s) => s.phase !== 'failed');
        if (live) this._adoptPairSession(live);
      }
      this._paintPairDialog();
      return;
    }
    if (ev.kind !== 'event' || !ev.event) return;
    const event = ev.event;
    if (p.target && event.ieee_address !== p.target) return;
    this._adoptPairSession(event);
  }

  _adoptPairSession(event) {
    const p = this._pairing;
    p.target = event.ieee_address;
    p.event = event;
    p.phase = event.phase;
    if ('supported' in event) p.supported = event.supported;
    if (event.definition) p.definition = event.definition;

    if (event.phase === 'successful') {
      // Paired. Close the radio immediately rather than leaving it open for the
      // rest of the window: an open network is an open network.
      this._closeJoinWindow();
    }
    this._paintPairDialog();
  }

  /** The freshly paired device, once the retained inventory has caught up. */
  _pairDevice() {
    const ieee = this._pairing.target;
    return ieee ? this._dev(ieee) : null;
  }

  _onPairDevices() {
    // A joined device appears in the inventory a moment after the event, which is
    // what fills in its model, endpoints and Home Assistant device id.
    if (this._pairing.open && this._pairing.target) this._paintPairDialog();
  }

  _pairStatusText() {
    const p = this._pairing;
    switch (p.phase) {
      case 'joined':
        return 'Device joined, interviewing';
      case 'interview_started':
        return 'Interviewing the device';
      case 'successful':
        return p.supported === false
          ? 'Paired, but Zigbee2MQTT has no converter for this model'
          : 'Paired';
      case 'failed':
        return 'The interview failed';
      case 'waiting':
        return 'Waiting for a device to join';
      case 'timeout':
        return 'Nothing joined';
      default:
        return 'Ready';
    }
  }

  /* ------------------------------------------------------- the pair dialog */

  /**
   * The dialog element, made once and kept.
   *
   * It is deliberately NOT part of the panel's rendered markup. `_render()` writes
   * the whole shadow root in one go, which would tear the dialog down and take the
   * log scroll, the caret in the name field and HA's own open/close animation with
   * it. So the element is retained, re-hosted after each render, and its contents
   * are painted by `_paintPairDialog()` alone.
   *
   * `ha-dialog` is Home Assistant's own component: it brings the scrim, the focus
   * trap, Escape handling and the phone-width layout for free, which is exactly
   * why this is a dialog and not another full-page view. It is still OPTIONAL, in
   * the same way as every other HA component this panel uses -- on a cold load it
   * may not be defined yet, and then a plain sheet stands in for it.
   */
  _ensurePairDialog() {
    if (this._dialog && this._dialog.native === this._has('ha-dialog')) return this._dialog;

    if (this._dialog && this._dialog.el.parentNode) this._dialog.el.remove();

    const native = this._has('ha-dialog');
    const el = document.createElement(native ? 'ha-dialog' : 'div');
    const d = { el, native, painted: null, opened: false };
    if (native) {
      // NOT `type="standard"`, which is what ha-dialog defaults itself to. On a
      // narrow screen HA styles a standard dialog as a full-screen takeover, and
      // that rule sets `margin-top:0` as a literal -- not through
      // `--dialog-surface-margin-top`. The width and height of the takeover can be
      // overridden with custom properties (see the CSS), but the pin to the top of
      // the viewport cannot, so a standard dialog can never be centred vertically.
      // Any other type keeps HA's own centred window: `margin:auto` on the surface.
      el.setAttribute('type', 'dialog');
      // No `hideActions`: the footer is where Home Assistant puts a dialog's buttons,
      // and using it is most of what makes this look native. The title is ours too --
      // `ha-dialog`'s `heading` attribute renders the close button and leaves the
      // text blank unless something fills the heading slot.
      //
      // `closed` also arrives while the component settles into its initial closed
      // state, before anything has been shown. Acting on that one shut the dialog the
      // instant it was asked for, so only a close that follows a real `opened` counts.
      el.addEventListener('opened', () => {
        d.opened = true;
      });
      // Escape and the scrim both mean "stop", which is what the close button means.
      el.addEventListener('closed', () => {
        if (!d.opened) return;
        d.opened = false;
        this._closePairDialog();
      });
    } else {
      el.className = 'pairdlg';
      el.setAttribute('role', 'dialog');
      el.setAttribute('aria-modal', 'true');
    }
    this._dialog = d;
    return this._dialog;
  }

  /** Put the retained dialog back after a render replaced the shadow root. */
  _hostPairDialog() {
    if (!this._pairing.open) return;
    const d = this._ensurePairDialog();
    if (d.el.parentNode !== this.shadowRoot) this.shadowRoot.appendChild(d.el);
  }

  async _openPairDialog() {
    this._resetPairing();
    const p = this._pairing;
    p.open = true;
    p.duration = PAIR_OPEN_SECONDS;
    const d = this._ensurePairDialog();
    this.shadowRoot.appendChild(d.el);
    this._paintPairDialog();
    if (d.native) d.el.open = true;
    this._startTicker();
    // A Back press while the dialog is open closes the dialog instead of leaving the
    // panel view underneath it (§ routing). The entry is Home Assistant's own kind
    // (`from` and all, pushed through its router) carrying a marker of ours; it is
    // deliberately NOT the `dialog` key HA's dialog manager owns, which would make
    // HA's `navigate()` stall for half a second waiting for a dialog it cannot close.
    // It exists only to be popped, by that press or by the dialog's own close.
    this._haNavigate(this._currentPath(), { data: { [DIALOG_MARK]: 'pair' } });
    p.historyPushed = true;
    // Watching starts immediately; the radio waits for Start.
    await this._openPairing();
  }

  /**
   * Close the dialog, and with it the window and the subscriptions.
   *
   * Closing is the same event however it arrives -- the button, Escape, the
   * scrim, navigating away, or the operator's own Back press -- so all of
   * them land here. Only the first four owe the dialog's history entry a pop:
   * a Back-driven close (`skipHistoryPop`) already consumed it by definition,
   * and popping it here too would walk one entry too far.
   */
  _closePairDialog(skipHistoryPop) {
    const p = this._pairing;
    if (!p.open) return;
    p.open = false;
    const d = this._dialog;
    if (d) {
      if (d.native) d.el.open = false;
      d.el.remove();
      d.painted = null;
    }
    const historyPushed = p.historyPushed;
    this._leavePairing();
    this._startTicker();
    this._render();
    if (!skipHistoryPop && historyPushed && typeof history !== 'undefined' && history.back) {
      history.back();
    }
  }

  /**
   * Paint the dialog's own contents.
   *
   * Memoised on the same principle as `_render()`: a 45-device mesh pushes retained
   * topics constantly, and repainting would fight the operator for the caret in the
   * name field. The log is patched separately by `_onPairLog`, so a new line does
   * not repaint the form.
   */
  _paintPairDialog() {
    if (!this._pairing.open) return;
    const d = this._ensurePairDialog();
    // Painting something that is not on the page is a no-op with extra steps, and a
    // render may have detached it a moment ago.
    this._hostPairDialog();
    const title = this._pairDialogTitle();
    const markup = d.native
      ? // Home Assistant's dialog exposes `headerTitle` and `footer` slots. Naming
        // them is what puts the title and the buttons in HA's own furniture instead
        // of leaving them as loose content in the body.
        `<span slot="headerTitle" class="dlg-title">${esc(title)}</span>
         <div class="dlg">${this._pairDialogBody()}</div>
         <div class="dlg-actions" slot="footer">${this._pairDialogActions()}</div>`
      : `<div class="pairdlg-scrim" data-act="pairclose"></div>
         <div class="pairdlg-sheet">
           <div class="pairdlg-head">
             <h2>${esc(title)}</h2>
             <button class="close" type="button" data-act="pairclose"
               aria-label="Close">&times;</button>
           </div>
           <div class="dlg">${this._pairDialogBody()}</div>
           <div class="dlg-actions">${this._pairDialogActions()}</div>
         </div>`;

    if (markup === d.painted) return;
    d.painted = markup;
    if (d.native) d.el.setAttribute('heading', title);
    d.el.innerHTML = markup;
    this._wire(d.el);
    this._scrollPairLog();
  }

  _pairDialogTitle() {
    const p = this._pairing;
    if (p.phase === 'successful') return 'Device added';
    if (p.phase === 'timeout') return 'Nothing joined';
    return 'Add a Zigbee device';
  }

  /** Routers the network can be joined through, coordinator first. */
  _pairRouters() {
    return this._devices
      .filter((d) => d.type === 'Coordinator' || d.type === 'Router')
      .map((d) => ({
        ieee: d.ieee_address,
        name: d.friendly_name || d.ieee_address,
        coordinator: d.type === 'Coordinator',
      }))
      .sort((a, b) =>
        a.coordinator === b.coordinator
          ? a.name.localeCompare(b.name)
          : a.coordinator
            ? -1
            : 1
      );
  }

  _pairDialogBody() {
    const p = this._pairing;
    return (
      (p.error ? `<ha-alert alert-type="error">${esc(p.error)}</ha-alert>` : '') +
      (p.notice ? `<ha-alert alert-type="success">${esc(p.notice)}</ha-alert>` : '') +
      this._pairStep() +
      this._pairLogBlock()
    );
  }

  /** The part of the dialog that changes with the phase. */
  _pairStep() {
    const p = this._pairing;
    if (p.phase === 'successful' || p.phase === 'failed') return this._pairResultStep();
    if (p.phase === 'joined' || p.phase === 'interview_started') return this._pairJoinedStep();
    if (p.ownsPermit || p.opening) return this._pairSearchingStep();
    if (p.phase === 'timeout') return this._pairTimeoutStep();
    return this._pairSetupStep();
  }

  /** Before the radio is touched: how to join, and for how long. */
  _pairSetupStep() {
    const p = this._pairing;
    const routers = this._pairRouters();
    const spec = this._formSpec('pair', () => ({
      schema: [],
      // 'any' rather than an empty string: an empty value renders as an empty select,
      // and "any router" is a real choice the operator makes, not the absence of one.
      data: { via: 'any', duration: String(PAIR_OPEN_SECONDS) },
      label: (s) => (s.name === 'via' ? 'Join through' : 'Open for'),
      changed: (data) => {
        p.via = data.via && data.via !== 'any' ? data.via : null;
        p.duration = Number(data.duration) || PAIR_OPEN_SECONDS;
      },
    }));
    // The router list is live: a device that joined a moment ago is a valid route now.
    spec.schema = [
      {
        name: 'via',
        selector: {
          select: {
            mode: 'dropdown',
            options: [{ value: 'any', label: 'Any router' }].concat(
              routers.map((r) => ({
                value: r.ieee,
                label: `${r.name}${r.coordinator ? ' (coordinator)' : ''}`,
              }))
            ),
          },
        },
      },
      {
        name: 'duration',
        selector: {
          select: {
            mode: 'dropdown',
            options: [60, 120, PAIR_OPEN_SECONDS].map((t) => ({
              value: String(t),
              label: t === PAIR_OPEN_SECONDS ? `${t} seconds (max)` : `${t} seconds`,
            })),
          },
        },
      },
    ];
    spec.data = { via: p.via || 'any', duration: String(p.duration) };

    return '<ha-form data-form="pair"></ha-form>';
  }

  /** The window is open and nothing has joined yet. */
  _pairSearchingStep() {
    const p = this._pairing;
    const left = this._pairingCountdown();
    const via = p.via ? (this._dev(p.via) || {}).friendly_name || p.via : null;
    return `<div class="pair-hero">
        <div class="pair-spin" aria-hidden="true"></div>
        <div>
          <strong>${p.opening ? 'Opening the network\u2026' : 'Searching for a device'}</strong>
          <div class="supporting">Put the device into pairing mode now.</div>
          ${via ? `<div class="supporting">Joining through ${esc(via)}.</div>` : ''}
        </div>
        <div class="pair-left" id="pairleft">${left === null ? '' : `${left}s`}</div>
      </div>`;
  }

  /** Nothing joined before the window closed. */
  _pairTimeoutStep() {
    const p = this._pairing;
    return `<ha-alert alert-type="warning">The window closed after ${esc(
      p.duration
    )} seconds and no device joined.</ha-alert>
      ${this._pairSetupStep()}`;
  }

  /** A device is on the network and the interview is running. */
  _pairJoinedStep() {
    return `<div class="pair-hero">
        <div class="pair-spin" aria-hidden="true"></div>
        <div>
          <strong>${esc(this._pairStatusText())}</strong>
          <div class="supporting">Keep the device awake until this finishes.</div>
        </div>
      </div>
      ${this._pairIdentity()}`;
  }

  _pairIdentity() {
    const p = this._pairing;
    if (!p.target) return '';
    const dev = this._pairDevice();
    const definition = p.definition || {};
    const bits = [definition.vendor, definition.model].filter(Boolean).join(' ');
    return `<div class="pair-identity">
        <strong>${esc(
          (dev && dev.friendly_name) || (p.event && p.event.friendly_name) || p.target
        )}</strong>
        <code class="supporting">${esc(p.target)}</code>
        ${bits ? `<div class="supporting">${esc(bits)}</div>` : ''}
        ${
          definition.description
            ? `<div class="supporting">${esc(definition.description)}</div>`
            : ''
        }
      </div>`;
  }

  /**
   * Paired, or the interview failed.
   *
   * Naming and area are Home Assistant's own registry fields, applied through HA's
   * own websocket command. The Zigbee friendly name is Zigbee2MQTT's, and both are
   * set from this one form so the operator does not have to know that.
   */
  _pairResultStep() {
    const p = this._pairing;
    const done = p.phase === 'successful';
    const dev = this._pairDevice();

    return (
      `<div class="pair-hero${done ? ' ok' : ''}">
         <ha-svg-icon data-path="${done ? MDI.check : MDI.alert}"></ha-svg-icon>
         <div>
           <strong>${esc(this._pairStatusText())}</strong>
           ${
             done
               ? '<div class="supporting">The network is closed again.</div>'
               : '<div class="supporting">The device is on the network but incompletely known.</div>'
           }
         </div>
       </div>` +
      this._pairIdentity() +
      (p.supported === false && done
        ? `<ha-alert alert-type="warning">Zigbee2MQTT has no converter for this model, so it
           has no entities until one is added.</ha-alert>`
        : '') +
      (p.phase === 'failed'
        ? `<ha-alert alert-type="error">Re-interview it from its device page, or pair it
           closer to a mains-powered device.</ha-alert>`
        : '') +
      (done && p.target ? this._pairSetupForm(dev) : '')
    );
  }

  /**
   * Name and place the device that just joined.
   *
   * The area field is HA's own `area` selector, so it offers the same picker -- and
   * the same create-an-area affordance -- as every other Home Assistant screen,
   * instead of a list of areas this panel assembled itself.
   */
  _pairSetupForm(dev) {
    const p = this._pairing;
    const spec = this._formSpec(`pairsetup:${p.target}`, () => ({
      schema: [
        { name: 'name', selector: { text: {} } },
        { name: 'area', selector: { area: {} } },
      ],
      data: {
        name: (dev && dev.friendly_name) || (p.event && p.event.friendly_name) || '',
        area: (dev && dev.device_id && this._deviceArea(dev.device_id)) || undefined,
      },
      label: (s) => (s.name === 'name' ? 'Name' : 'Area'),
    }));
    return (
      `<ha-form data-form="${esc(`pairsetup:${p.target}`)}"></ha-form>` +
      (p.setup.completed ? '<ha-alert alert-type="success">Saved.</ha-alert>' : '')
    );
  }

  /** The live log, which is the whole reason this is not a spinner in a corner. */
  _pairLogBlock() {
    const p = this._pairing;
    return `<div class="pair-logbox">
        <div class="pair-logtop">
          <span>Zigbee2MQTT log</span>
          <span class="header-actions">
            ${
              (this._summary || {}).log_level === 'debug'
                ? '<span class="chip ok">debug</span>'
                : ''
            }
            <ha-button appearance="plain" size="s" data-act="pairfollow" id="pairfollow"
              aria-pressed="${p.follow}">${esc(this._pairFollowLabel())}</ha-button>
          </span>
        </div>
        <div class="pair-log" id="pairlog" tabindex="0" role="log"
          aria-label="Zigbee2MQTT log">${this._pairLogRows()}</div>
      </div>`;
  }

  /** Shared by the initial paint and the scroll-driven patch, so they never disagree. */
  _pairFollowLabel() {
    const p = this._pairing;
    if (p.follow) return 'Following';
    return p.unread > 0 ? `Jump to latest \u00b7 ${p.unread > 99 ? '99+' : p.unread}` : 'Jump to latest';
  }

  _pairDialogActions() {
    const p = this._pairing;
    const done = p.phase === 'successful';
    const searching = p.ownsPermit || p.opening;
    const btn = (act, label, kind, extra = '') =>
      `<ha-button appearance="${kind}" data-act="${act}"${extra}>${label}</ha-button>`;

    if (done) {
      return (
        btn('pairagain', 'Add another', 'plain') +
        (p.target
          ? btn(
              'pairsave',
              p.setup.saving ? 'Saving\u2026' : 'Save and close',
              'filled',
              p.setup.saving ? ' disabled' : ''
            )
          : btn('pairclose', 'Close', 'filled'))
      );
    }
    if (p.phase === 'failed') {
      return btn('pairagain', 'Add another', 'plain') + btn('pairclose', 'Close', 'filled');
    }
    // Interviewing: the device is already in, so there is nothing to stop but the
    // watching. Close is the only honest action.
    if (p.phase === 'joined' || p.phase === 'interview_started') {
      return btn('pairclose', 'Close', 'plain');
    }
    if (searching) {
      // Stop leaves the dialog up so the log is still readable; Close ends the whole
      // thing. Both shut the window, so neither can leave the network open behind a
      // screen that has gone away.
      return btn('pairclose', 'Close', 'plain') + btn('pairstop', 'Stop', 'filled');
    }
    return (
      btn('pairclose', 'Close', 'plain') +
      btn('pairstart', 'Start', 'filled', p.opening ? ' disabled' : '')
    );
  }

  /**
   * A registry device's effective area: its own, else its parent's. 2026.11 integrations
   * create child devices that carry no area_id and sit wherever the parent sits. Zigbee
   * devices are ordinary top-level devices, so the parent hop is normally never taken.
   */
  _areaOf(dev) {
    if (!dev) return '';
    if (dev.area_id) return dev.area_id;
    const devices = (this._hass && this._hass.devices) || {};
    const parent = dev.parent_device_id && devices[dev.parent_device_id];
    return (parent && parent.area_id) || '';
  }

  /** The area a registry device currently sits in, directly or via its parent. */
  _deviceArea(deviceId) {
    const devices = (this._hass && this._hass.devices) || {};
    return this._areaOf(devices[deviceId]);
  }

  /**
   * Apply the operator's chosen name and area. The Zigbee friendly name goes to
   * Zigbee2MQTT, addressed by ieee so a rename cannot miss; the display name and
   * area are Home Assistant registry fields and go through HA's own command. Entity
   * ids are deliberately left alone -- they belong to MQTT discovery.
   */
  async _savePairSetup() {
    const p = this._pairing;
    const spec = (this._forms || {})[`pairsetup:${p.target}`] || { data: {} };
    const name = typedName(spec.data.name);
    const areaId = spec.data.area || null;
    if (!p.target) return;

    p.setup.saving = true;
    p.error = null;
    this._paintPairDialog();
    try {
      const current = this._pairDevice() || {};
      if (name && name !== current.friendly_name) {
        await this._call('z2m/device/rename', { from: p.target, to: name });
      }
      let device = this._pairDevice();
      // The HA device appears via MQTT discovery, which is asynchronous. Wait for
      // it briefly rather than failing a rename the operator just asked for.
      for (let i = 0; i < 10 && !(device && device.device_id); i += 1) {
        await new Promise((done) => setTimeout(done, 600));
        await this._refreshFeed('devices', 'z2m/devices');
        device = this._pairDevice();
      }
      if (device && device.device_id) {
        await this._call('config/device_registry/update', {
          device_id: device.device_id,
          name_by_user: name || null,
          area_id: areaId,
        });
        p.setup.completed = true;
      } else {
        p.error =
          'Renamed in Zigbee2MQTT. Home Assistant has not registered the device yet, so its area was not set.';
      }
    } catch (err) {
      p.error = this._feedMessage(err, 'Could not save the device');
    } finally {
      p.setup.saving = false;
      this._paintPairDialog();
      // Saving is the last step of adding a device, so a clean save is also the end
      // of the dialog. A partial save keeps it open, because there is something to
      // read: the name went to Zigbee2MQTT but Home Assistant has not caught up.
      if (p.setup.completed && !p.error) this._closePairDialog();
    }
  }

  /* ---------------------------------------------------------------- options */

  _optionsView() {
    const s = this._summary || {};
    const levelChoices = LOG_LEVELS.map((l) => ({ value: l, label: l }));
    const levels = selectItems(levelChoices);
    return (
      card(
        // A label with a control beside it is what `ha-settings-row` is for: it puts
        // the control under the label on a narrow screen instead of squeezing both
        // onto one line, which is what went wrong when this was a bare <select> in a
        // list row's trailing slot.
        `<ha-settings-row${this._narrow ? ' narrow' : ''}>
           <span slot="heading">Log level</span>
           <span slot="description">Applied to Zigbee2MQTT immediately; debug is very
             chatty</span>
           <ha-select id="loglevel" naturalMenuWidth fixedMenuPosition
            data-selected="loglevel" data-value="${esc(s.log_level || 'info')}"${selectOptions(levelChoices)}>
             ${levels}
           </ha-select>
         </ha-settings-row>` +
        list(
            row({
              icon: MDI.plus,
              headline: 'Permit joining',
              text: s.permit_join
                ? 'Open. Any Zigbee device may join right now'
                : 'Closed. Devices cannot join',
              end: rowButton(s.permit_join ? 'Close' : 'Open for 254s', 'permit'),
            }) +
            row({
              icon: MDI.restart,
              headline: 'Restart Zigbee2MQTT',
              text: 'Brief loss of all Zigbee devices',
              end: rowButton('Restart', 'restart'),
            })
        )
      ) +
      card(
        list(
          row({
            icon: MDI.options,
            headline: 'Integration settings',
            text: 'MQTT base topic and entry options',
            href: '/config/integrations/integration/z2m',
          })
        )
      )
    );
  }

  /* ------------------------------------------------------------ diagnostics */

  /**
   * The Diagnostics screen: one headline, three stops (Devices, Relays, Coordinator to
   * Home Assistant) and the view of the stop being looked at. Every part that changes by
   * itself lives in a box patched in place (see _syncMesh), so a statistics push never
   * closes the pane, drops the search or moves the scroll.
   */
  _diagView() {
    const d = this._diag;
    const boxes = this._diagBoxes();
    Object.keys(boxes).forEach((id) => {
      this[`_dg_${id}`] = boxes[id];
    });
    return `<div class="dg" id="dgroot">
      ${d.error ? `<ha-alert alert-type="error">${esc(d.error)}</ha-alert>` : ''}
      <div class="dg-top">
        <div id="dghead" class="dg-headbox" aria-live="polite">${boxes.dghead}</div>
        <div class="dg-ctl"><div id="dgwin">${boxes.dgwin}</div><div id="latbtn" class="dg-btns">${boxes.latbtn}</div></div>
      </div>
      <div id="latprog">${boxes.latprog}</div>
      <div id="dgstops">${boxes.dgstops}</div>
      <div class="dg-stage" id="dgstage"><div id="meshbox" class="dg-body">${boxes.meshbox}</div></div>
    </div>`;
  }

  /** Markup of every patched box, keyed by element id. */
  _diagBoxes() {
    const model = this._latModel();
    const stop = this._view.stop || 'devices';
    return {
      dghead: this._diagHead(model),
      dgwin: this._dgWin(model.sup.ok && !(this._lat.error && !this._lat.data)),
      latbtn: this._latBtn(),
      latprog: this._latProgInner(),
      dgstops: this._diagStops(model),
      meshbox: this._diagStage(model, stop),
    };
  }

  _syncMesh() {
    if (this._view.name !== 'diagnostics') return;
    const boxes = this._diagBoxes();
    Object.keys(boxes).forEach((id) => this._latPatch(id, boxes[id], `_dg_${id}`));
    this._diagLayerPaint();
  }

  /** The test button and progress only; the rest of the head is patched by _syncMesh. */
  _syncLatProg() {
    if (this._view.name !== 'diagnostics') return;
    this._latPatch('latbtn', this._latBtn(), '_dg_latbtn');
    this._latPatch('latprog', this._latProgInner(), '_dg_latprog');
  }

  /** The window control: a segmented group, also used by the device page. */
  _dgWin(show = true) {
    if (!show) return '';
    const cur = this._lat.window;
    return `<div class="dg-seg" role="group" aria-label="Time window">${LAT_WINDOWS.map(
      (w) => `<button type="button" data-act="latwin" data-v="${w.key}" data-fk="win-${w.key}"
        aria-pressed="${w.key === cur}" aria-label="${esc(w.label)}">${esc(w.key.replace(/^(\d+)([hd])$/, '$1 $2'))}</button>`
    ).join('')}</div>`;
  }

  _latBtn() {
    const L = this._lat;
    const T = L.test;
    if (!this._latSupported().ok || (L.error && !L.data)) return '';
    let btn = '';
    if (this._latCap('probe')) {
      btn = T.running
        ? `<ha-button appearance="plain" size="m" class="dg-test" data-act="latcancel" data-fk="test"${
          T.cancel ? ' disabled' : ''}>${T.cancel ? 'Stopping\u2026' : 'Cancel test'}</ha-button>`
        : `<ha-button appearance="filled" size="m" class="dg-test" data-act="lattest" data-fk="test">${
          icon(MDI.play)}Test now</ha-button>`;
    }
    return `${btn}<button type="button" class="dg-cog" data-act="dgsettings" data-fk="cog"
      aria-label="Diagnostics settings"><ha-svg-icon data-path="${MDI.cog}"></ha-svg-icon></button>`;
  }

  /* ---- head and stops */

  _diagHead(model) {
    const L = this._lat;
    if (!model.sup.ok || (L.error && !L.data)) return '';
    if (!model.data) {
      return `<div class="dg-hl"><span class="dg-sk dot"></span><div><span class="dg-sk line"></span><span
        class="dg-sk line s"></span></div></div>`;
    }
    const n = model.attn.length;
    const lk = model.look.length;
    const fine = model.fine.length;
    if (!model.rows.length) {
      return `<div class="dg-hl"><div><h2>No numbers yet</h2><p>Numbers appear within a minute or two.</p></div></div>`;
    }
    // The verdict covers all three stops: devices, relays and the link to Home Assistant.
    const sys = this._diagSysState(model);
    const rel = this._diagRelayState(model);
    const sysSays = sys.st === 'attn' ? sys.line : '';
    let kind;
    let title;
    if (n) {
      kind = 'attn';
      title = `${plural(n, 'device')} ${n === 1 ? 'needs' : 'need'} attention`;
    } else if (sysSays) {
      kind = 'attn';
      title = sysSays;
    } else if (lk || sys.st === 'look' || rel.st === 'look') {
      kind = 'look';
      title = 'Nothing needs attention';
    } else {
      kind = 'ok';
      title = 'Everything is fine';
    }
    const sub = [n && sysSays && sysSays, lk && `${lk} worth a look`, fine && `${fine} fine`].filter(Boolean).join(', ');
    return `<div class="dg-hl">${dgGlyph(kind, 'big', DG_LABEL[kind])}<div><h2>${esc(title)}</h2>${
      sub ? `<p>${esc(sub)}</p>` : ''}</div></div>`;
  }

  /** What the coordinator-to-Home-Assistant stop shows: the worst state of its three nodes. */
  _diagSysState(model) {
    const d = this._diag;
    const h = model.h;
    const b = model.data && model.data.bridge;
    const flags = new Set((b && b.flags) || []);
    const states = (this._hass && this._hass.states) || {};
    const fw = COORD_FIRMWARE.some((e) => states[e[0]] && states[e[0]].state === 'on');
    const missing = Array.isArray(d.routers) ? d.routers.length : 0;
    const unhealthy = !!d.verify && d.verify.healthy === false;
    const coord = missing || unhealthy ? 'attn' : fw ? 'look' : 'ok';
    const z2m = flags.has('bridge_late') || flags.has('bridge_busy') ? 'attn' : 'ok';
    const mqtt = (h && h.mqtt) || {};
    const ha = (h && mqtt.connected === false) || flags.has('mqtt_slow') ? 'attn' : 'ok';
    const rank = { attn: 2, look: 1, ok: 0 };
    const st = [coord, z2m, ha].sort((a, c) => rank[c] - rank[a])[0];
    const radio = b && this._latCap('radio_clock') ? this._latStat(b.radio_to_z2m_ms, 'p50') : null;
    const soft = b ? this._latStat(b.z2m_to_ha_ms, 'p50') : null;
    let line;
    if (st === 'attn') {
      if (missing) line = `${plural(missing, 'router')} missing from the coordinator`;
      else if (unhealthy) line = 'The coordinator health check failed';
      else if (z2m === 'attn') line = 'Zigbee2MQTT is falling behind';
      else if (h && mqtt.connected === false) line = 'MQTT is disconnected';
      else line = 'Messages to Home Assistant are slow';
    } else if (st === 'look') {
      line = 'A coordinator firmware update is available';
    } else if (radio !== null && soft !== null) {
      line = `All fine, ${fmtMs(radio + soft)} from end to end`;
    } else {
      line = 'All fine';
    }
    const known = !!(h || b || d.verify);
    return { st: known ? st : 'none', line: known ? line : 'Not measured yet', coord, z2m, ha, radio, soft, flags, known };
  }

  /** Observed last relays, independent of the >= 50 % dependency count in `uses`. */
  _diagRelayState(model) {
    if (model.relayState) return model.relayState;
    const byRelay = new Map();
    let known = false;
    let unknown = false;
    if (this._latCap('hops')) {
      for (const [ieee, lat] of Object.entries(model.all || {})) {
        const dev = this._dev(ieee);
        if (dev && dev.type === 'Coordinator') continue;
        const raw = lat && lat.rx && lat.rx.last_hop;
        const hops = (Array.isArray(raw) ? raw : []).filter((e) => e && Number.isSafeInteger(e.n) && e.n > 0);
        // `rx.n` also includes frames without path data; shares use only this population.
        const total = hops.reduce((n, e) => n + e.n, 0);
        if (!total) continue;
        known = true;
        for (const e of hops) {
          if (e.ieee === 'unknown') unknown = true;
          if (!e.ieee || e.ieee === 'unknown' || e.ieee === ieee) continue;
          if (!byRelay.has(e.ieee)) byRelay.set(e.ieee, []);
          byRelay.get(e.ieee).push({ ieee, name: (dev && dev.friendly_name) || ieee, n: e.n, total, share: e.n / total });
        }
      }
    }
    const relays = model.rows.filter((m) => m.mains && byRelay.has(m.ieee)).map((m) => {
      const devices = byRelay.get(m.ieee).sort((a, b) => b.share - a.share || b.n - a.n
        || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.ieee.localeCompare(b.ieee));
      return { ...m, devices, observed: devices.length };
    }).sort((a, b) => !!(b.link && b.link.weak) - !!(a.link && a.link.weak)
      || b.observed - a.observed || a.name.localeCompare(b.name));
    if (byRelay.size > relays.length) unknown = true;
    const total = model.rows.length;
    const top = relays.reduce((a, m) => (!a || m.observed > a.observed ? m : a), null);
    const dependent = relays.reduce((a, m) => (!a || m.uses > a.uses ? m : a), null);
    const over = dependent && total && dependent.uses / total > 0.6 ? dependent : null;
    const weak = relays.some((m) => m.link && m.link.weak);
    let line;
    const weakRelay = relays.find((m) => m.link && m.link.weak) || null;
    if (!known) line = 'Not measured yet';
    else if (over) line = `${over.name} carries ${over.uses} of ${total} devices`;
    else if (weakRelay) line = `${weakRelay.name} has a weak link`;
    else if (relays.length) line = `Messages arrived through ${plural(relays.length, 'relay')}`;
    else line = unknown ? 'No identified relays in this period' : 'No relayed messages observed';
    return (model.relayState = { known, unknown, relays, total, top, over, weak, weakRelay,
      st: !known || (!relays.length && unknown) ? 'none' : over || weak ? 'look' : 'ok', line });
  }

  _diagStops(model) {
    const L = this._lat;
    if (!model.sup.ok || (L.error && !L.data)) return '';
    const cur = this._view.stop || 'devices';
    if (!model.data) {
      return `<div class="dg-stops">${['Devices', 'Relays', 'Coordinator to Home Assistant'].map(
        (t) => `<div class="dg-stop"><span class="dg-sk dot"></span><span class="st"><b>${t}</b><span
          class="dg-sk line s"></span></span></div>`).join('')}</div>`;
    }
    const n = model.attn.length;
    const lk = model.look.length;
    const sys = this._diagSysState(model);
    const rel = this._diagRelayState(model);
    const dev = n
      ? { st: 'attn', line: `${n} ${n === 1 ? 'needs' : 'need'} attention` }
      : lk ? { st: 'look', line: `${lk} worth a look` } : { st: 'ok', line: 'All fine' };
    const stops = [
      { key: 'devices', title: 'Devices', ...dev },
      { key: 'relays', title: 'Relays', st: rel.st, line: rel.line },
      { key: 'system', title: 'Coordinator to Home Assistant', st: sys.st, line: sys.line },
    ];
    const mark = (s) => (s.st === 'ok' && s.key === 'system'
      ? `<span class="dg-ticks" role="img" aria-label="${DG_LABEL.ok}">${dgGlyph('ok', '', '').repeat(3)}</span>`
      : dgGlyph(s.st, '', DG_LABEL[s.st]));
    return `<div class="dg-stops" role="group" aria-label="Where to look">${stops.map((s, i) =>
      `${i ? '<i class="dg-conn" aria-hidden="true"></i>' : ''}<button type="button" class="dg-stop"
        data-act="dgstop" data-v="${s.key}" data-fk="stop-${s.key}"${s.key === cur ? ' aria-current="page"' : ''}>${mark(s)}<span
        class="st"><b>${esc(s.title)}</b><small>${esc(s.line)}</small></span></button>`).join('')}</div>`;
  }

  /* ---- the stage */

  _diagStage(model, stop) {
    const L = this._lat;
    const sup = model.sup;
    let alerts = '';
    if (!sup.ok) {
      alerts = `<ha-alert alert-type="info" title="Response times are not available">${esc(sup.reason)}</ha-alert>`;
    } else if (L.error) {
      alerts = `<ha-alert alert-type="error">${esc(L.error)}<ha-button slot="action" appearance="plain"
        size="s" data-act="latretry" data-fk="retry">Try again</ha-button></ha-alert>`;
    }
    if (!sup.ok || (L.error && !L.data)) {
      return `<div class="dg-in">${alerts}${this._diagSystem(model)}</div>`;
    }
    const stale = !!L.data && !!L.data.window && L.data.window !== L.window;
    const body = stop === 'relays'
      ? this._diagRelays(model)
      : stop === 'system' ? this._diagSystem(model) : this._diagDevices(model);
    const fade = L.ui.fade ? ' fade' : '';
    return `<div class="dg-in${stale ? ' stale' : ''}${fade}">${alerts}${body}</div>`;
  }

  _diagCols(model) {
    const rows = model.rows;
    return {
      tl: !!model.tl && rows.some((m) => m.cells),
      ans: rows.some((m) => m.answers),
      sig: rows.some((m) => m.link && m.link.bars !== null && m.link.bars !== undefined),
      lost: rows.some((m) => m.lost !== null || m.uncounted),
    };
  }

  _diagDevices(model) {
    const L = this._lat;
    const ui = L.ui;
    if (!model.data) {
      return `<div class="dg-card"><div class="dg-sks">${[0, 1, 2, 3, 4].map(
        () => '<div class="dg-r"><span class="dg-sk dot"></span><span class="dg-sk line"></span></div>').join('')}</div></div>`;
    }
    if (!model.rows.length) {
      return '<div class="dg-card"><div class="dg-note">No response times yet. Numbers appear within a minute or two.</div></div>';
    }
    const cols = this._diagCols(model);
    const tl = model.tl;
    const head = `<div class="dg-r dg-th" aria-hidden="true"><span class="c-g"></span><span class="c-n">Device</span><span
      class="c-w">${cols.tl ? 'Devices in trouble, hour by hour' : ''}</span>${cols.tl
      ? `<span class="c-c">${dgFleet(tl.trouble)}<span class="axis"><span>${esc(latWindow(L.window).ago || '24 h ago')}</span><span>now</span></span></span>`
      : ''}${cols.ans ? '<span class="c-a">Answers in</span>' : ''}${cols.sig ? '<span class="c-s">Signal</span>' : ''}${
      cols.lost ? '<span class="c-l">Lost reports</span><span class="c-r">Lost reports</span>' : '<span class="c-r"></span>'}<span
      class="c-x"></span></div>${cols.tl ? `<div class="dg-key" aria-hidden="true"><i class="o"></i>ordinary hour<i class="t"></i>trouble<i
      class="n"></i>nothing heard</div>` : ''}`;
    const fine = model.fine.length;
    const open = ui.fine && !ui.q;
    const fold = `<div class="dg-fold"><button type="button" class="dg-fb" data-act="dgfine" data-fk="fine"
        aria-expanded="${open}"${fine ? '' : ' disabled'}><b>Fine</b><span>${plural(fine, 'device')}</span></button><label class="dg-q">${icon(MDI.search, '')}<input type="search"
        data-dgq data-fk="dgq" placeholder="Find a device" aria-label="Find a device" autocomplete="off"
        value="${esc(ui.q)}"></label><button type="button" class="dg-fx" data-act="dgfine" data-fk="finex"
        aria-expanded="${open}" aria-label="${open ? 'Hide' : 'Show'} the fine devices"${fine ? '' : ' disabled'}><ha-svg-icon
        data-path="${MDI.chevron}"></ha-svg-icon></button></div>`;
    this._dgCols = cols;
    const waiting = model.data.received_at ? ''
      : '<div class="dg-note">No response times yet. Numbers appear within a minute or two.</div>';
    return `${waiting}<div class="dg-card${cols.tl ? '' : ' no-tl'}${L.ui.animUntil > Date.now() ? ' grow' : ''}"
      >${head}<div id="dglist">${this._diagList(model, cols)}</div>${fold}<div id="dgfine">${this._diagFine(model, cols)}</div></div>`;
  }

  _diagList(model, cols) {
    const ui = this._lat.ui;
    const q = ui.q.trim().toLowerCase();
    let i = 0;
    const rowsOf = (list) => list.map((m) => this._diagRow(m, cols, i++)).join('');
    if (q) {
      const rank = { attn: 0, look: 1, ok: 2 };
      const hit = model.rows.filter((m) => m.name.toLowerCase().includes(q))
        .sort((a, c) => rank[a.st] - rank[c.st] || a.name.localeCompare(c.name));
      if (!hit.length) {
        return `<div class="dg-note">No device matches \u201c${esc(ui.q.trim())}\u201d.
          <ha-button appearance="plain" size="s" data-act="dgqclear" data-fk="qclear">Clear</ha-button></div>`;
      }
      return `<div class="dg-gh">Matches <span>${hit.length}</span></div>${rowsOf(hit)}`;
    }
    const g = (title, list) => (list.length
      ? `<div class="dg-gh">${title} <span>${list.length}</span></div>${rowsOf(list)}` : '');
    const cap = 4;
    const more = !ui.lookAll && model.look.length > cap + 1 ? model.look.length - cap : 0;
    const looks = more ? model.look.slice(0, cap) : model.look;
    const moreRow = more
      ? `<div class="dg-r dg-more" role="button" tabindex="0" data-act="dglook" data-fk="lookmore"><span class="c-g"></span><span
        class="c-n">Show ${more} more</span><span class="c-x"><ha-svg-icon data-path="${MDI.chevron}"></ha-svg-icon></span></div>` : '';
    return g('Needs attention', model.attn) + (looks.length
      ? `<div class="dg-gh">Worth a look <span>${model.look.length}</span></div>${rowsOf(looks)}${moreRow}` : '');
  }

  _diagFine(model, cols) {
    const ui = this._lat.ui;
    if (ui.q.trim() || !ui.fine) return '';
    return model.fine.map((m, i) => this._diagRow(m, cols, i)).join('');
  }

  _dgLostCell(m) {
    if (m.lost !== null) {
      if (m.lost < 0.05) return '<span class="q">0</span>';
      const hot = m.lostFlag;
      return `${dgLostBar(m.lost, hot)}<span class="num${hot ? ' hot' : ''}">${dgPct(m.lost)}</span>${
        m.up ? `<span class="dg-up${hot ? ' hot' : ''}" role="img" aria-label="more than usual">\u25b2</span>` : ''}`;
    }
    return m.uncounted ? '<span class="q">not counted</span>' : '';
  }

  _diagRow(m, cols, i) {
    const readings = [
      m.lost !== null && m.lost >= 0.05 ? `lost ${dgPct(m.lost)}` : '',
      m.answers ? `answers in ${m.answers}` : '',
      m.link && m.link.bars ? `signal ${DG_SIGNAL[m.link.bars]}` : '',
    ].filter(Boolean);
    const label = `${m.name}${m.st === 'attn' ? ', needs attention' : m.st === 'look' ? ', worth a look' : ''}${
      m.why.length ? `, ${m.why.join(', ').toLowerCase()}` : ''}${readings.length ? `, ${readings.join(', ')}` : ''}`;
    const why = m.why.length ? esc(m.why.slice(0, 2).join(', ') + (m.why.length > 2 ? `, +${m.why.length - 2}` : '')) : '';
    const chip = m.uses > 0 && m.st !== 'ok' && m.mains
      ? `<span class="dg-chip">${esc(String(m.uses))} use it</span>` : '';
    const sig = m.link && m.link.bars !== null && m.link.bars !== undefined
      ? dgBars(m.link.bars, m.link.weak) : '';
    const right = m.lost !== null || m.uncounted ? this._dgLostCell(m) : sig;
    return `<div class="dg-r${m.st === 'ok' ? ' fine' : ''}" role="button" tabindex="0" data-dg="${esc(m.ieee)}"
      data-fk="dg-${esc(m.ieee)}" aria-label="${esc(label)}"${this._diagIsOpen(m.ieee) ? ' aria-current="true"' : ''} style="--i:${Math.min(i, 5)}"><span class="c-g">${
      m.st === 'ok' ? '' : dgGlyph(m.st, '', '')}</span><span class="c-n">${esc(m.name)}</span><span class="c-w">${why}${
      chip}</span>${cols.tl ? `<span class="c-c">${m.cells ? dgCells(m.cells, 18) : ''}</span>` : ''}${
      cols.ans ? `<span class="c-a">${m.answers ? `<span class="num${m.slow ? ' hot' : ''}">${esc(m.answers)}</span>` : ''}</span>` : ''}${
      cols.sig ? `<span class="c-s">${sig}</span>` : ''}${cols.lost ? `<span class="c-l">${this._dgLostCell(m)}</span>` : ''}<span
      class="c-r">${right}</span><span class="c-x"><ha-svg-icon data-path="${MDI.chevron}"></ha-svg-icon></span></div>`;
  }

  /** Whether the pane of this device is open: its row is painted with `aria-current` and patched on open and close. */
  _diagIsOpen(ieee) {
    const lay = this._lat.ui.layer;
    return !!lay && lay.kind === 'device' && lay.ieee === ieee;
  }

  _diagMarkRows() {
    Array.from(this.shadowRoot.querySelectorAll('[data-dg]')).forEach((el) => {
      if (this._diagIsOpen(el.dataset.dg)) el.setAttribute('aria-current', 'true');
      else el.removeAttribute('aria-current');
    });
  }

  /** Typing in the search patches only the two list boxes, never the input itself. */
  _diagSetQuery(value, input) {
    const ui = this._lat.ui;
    ui.q = String(value || '');
    if (input) input.value = ui.q;
    const r = this.shadowRoot;
    const model = this._latModel();
    const cols = this._dgCols || this._diagCols(model);
    const list = r.getElementById('dglist');
    const fine = r.getElementById('dgfine');
    if (list) list.innerHTML = this._diagList(model, cols);
    if (fine) fine.innerHTML = this._diagFine(model, cols);
    this._hydrate();
  }

  /* ---- relays */

  _diagRelays(model) {
    const rs = this._diagRelayState(model);
    if (!model.data) return this._diagDevices(model);
    if (!rs.known) {
      return `<div class="dg-card"><div class="dg-note">${this._latCap('hops')
        ? 'No message paths observed in this period.'
        : 'This coordinator does not report observed message paths.'}</div></div>`;
    }
    const L = this._lat;
    let fact;
    if (rs.over) {
      fact = `<div class="dg-fact">${dgGlyph('look', 'big', DG_LABEL.look)}<div><h3>${esc(rs.over.name)} carries ${
        rs.over.uses} of your ${rs.total} devices</h3><p>If it loses power, most of the house has to find another way.
        A second relay near it would share the load.</p></div><ha-button appearance="outlined" size="m" data-act="dgmap"
        data-dgd="${esc(rs.over.ieee)}" data-fk="relmap">${icon(MDI.map)}Show on map</ha-button></div>`;
    } else if (rs.weakRelay) {
      const w = rs.weakRelay;
      fact = `<div class="dg-fact">${dgGlyph('look', 'big', DG_LABEL.look)}<div><h3>${esc(w.name)} has a weak link</h3><p>${
        esc(plural(w.observed, 'device'))} arrive${w.observed === 1 ? 's' : ''} through it. Moving it closer to the coordinator, or adding a
        relay between them, would make those devices more reliable.</p></div></div>`;
    } else if (rs.relays.length) {
      fact = `<div class="dg-fact">${dgGlyph('ok', 'big', DG_LABEL.ok)}<div><h3>Messages arrived through ${
        plural(rs.relays.length, 'relay')}</h3><p>No single relay carries most of your devices.</p></div></div>`;
    } else {
      fact = `<div class="dg-fact">${dgGlyph(rs.st, 'big', DG_LABEL[rs.st])}<div><h3>${esc(rs.line)}</h3><p>${rs.unknown
        ? 'Some message paths could not be assigned to a relay.'
        : 'The messages with path data arrived directly at the coordinator.'}</p></div></div>`;
    }
    const max = rs.top ? rs.top.observed : 1;
    const rows = rs.relays.map((m, i) => {
      const weak = !!(m.link && m.link.weak);
      const over = rs.over === m;
      const glyph = weak || over ? dgGlyph('look', '', '') : '';
      const open = L.ui.relays.has(m.ieee);
      const id = `rel-devices-${m.ieee}`;
      const label = `${m.name}${weak ? ', weak link' : ''}${over ? ', carries most devices' : ''}, ${plural(m.observed, 'device')} arrive${m.observed === 1 ? 's' : ''} through it`;
      return `<div class="dg-relay-group"><div class="dg-relay"><button type="button" class="dg-r rel dg-rel-toggle"
        data-act="dgrelay" data-v="${esc(m.ieee)}" data-fk="rel-${esc(m.ieee)}" aria-expanded="${open}" aria-controls="${esc(id)}"
        aria-label="${esc(label)}" style="--i:${Math.min(i, 5)}"><span class="c-g">${glyph}</span><span class="c-n">${esc(m.name)}</span><span
        class="c-s">${m.link && m.link.bars !== null && m.link.bars !== undefined ? dgBars(m.link.bars, weak) : ''}</span><span
        class="c-u"><span class="dg-ub${over ? ' hot' : ''}"><i style="width:${Math.max(4, Math.round((m.observed / max) * 100))}%"></i></span><span
        class="num">${plural(m.observed, 'device')}</span></span><span class="c-a">${m.answers ? `<span class="num${m.slow ? ' hot' : ''}">${esc(m.answers)}</span>` : ''}</span><span
        class="c-x"><ha-svg-icon data-path="${MDI.chevron}"></ha-svg-icon></span></button><button type="button" class="dg-fx"
        data-dg="${esc(m.ieee)}" data-fk="dg-${esc(m.ieee)}" aria-label="${esc(`Open diagnostics for ${m.name}`)}"${
          this._diagIsOpen(m.ieee) ? ' aria-current="true"' : ''}>${icon(MDI.diagnostics)}</button></div><div
        class="dg-rel-devices" id="${esc(id)}" role="region" aria-label="${esc(`Devices observed through ${m.name}`)}"${open ? '' : ' hidden'}>${
          open ? this._diagRelayList(m) : ''}</div></div>`;
    }).join('');
    const idle = model.rows.filter((m) => m.mains).length - rs.relays.length;
    return `${fact}<div class="dg-card rels${L.ui.animUntil > Date.now() ? ' grow' : ''}"><div class="dg-r dg-th rel" aria-hidden="true"><span
      class="c-g"></span><span class="c-n">Relay</span><span class="c-s">Link</span><span class="c-u">Devices that arrive through it</span><span
      class="c-a">Answers in</span><span class="c-x"></span></div>${rows}${idle
      ? `<div class="dg-foot">No relayed messages observed for ${plural(idle, 'other mains-powered device')}.</div>` : ''}<div class="dg-foot">
      Observed last router before the coordinator; no fixed parent assignment. Devices can appear under several relays.
      Messages: through this relay / all received with path data, including direct and unknown.${rs.unknown
        ? ' Some paths are unknown or grouped together and cannot be assigned to a relay.' : ''}</div></div>`;
  }

  _diagRelayList(relay) {
    return `<table class="dg-rel-table"><thead><tr><th scope="col">Device</th><th scope="col" aria-sort="descending">Share &#8595;</th><th
      scope="col">Messages</th></tr></thead><tbody>${relay.devices.map((d) => {
      const pct = d.share * 100;
      const share = pct < 0.1 ? '&lt; 0.1' : String(Math.round(pct * 10) / 10);
      return `<tr><th scope="row"><button type="button" class="dg-rel-name" data-act="dgdevice" data-dgd="${esc(d.ieee)}"
        data-fk="rel-${esc(relay.ieee)}-${esc(d.ieee)}">${esc(d.name)}</button></th><td class="num">${share} %</td><td
        class="num">${d.n} of ${d.total}</td></tr>`;
    }).join('')}</tbody></table>`;
  }

  /* ---- coordinator to Home Assistant */

  _diagSystem(model) {
    const d = this._diag;
    const routers = d.routers;
    let routerBody;
    if (!d.checked || d.checking) {
      routerBody = '<div class="note">Asking the coordinator for its routing table\u2026</div>';
    } else if (routers === null) {
      routerBody = '<div class="note">The coordinator table could not be read.</div>';
    } else if (!routers.length) {
      routerBody = '<ha-alert alert-type="success">Every router is present in the coordinator\u2019s table.</ha-alert>';
    } else {
      routerBody = list(routers.map((r) => row({
        icon: MDI.unlinked, headline: esc(r.name || r.ieee), text: esc(r.ieee),
        data: ` data-ieee="${esc(r.ieee)}"`, tap: true,
      })).join(''));
    }
    const routersCard = `<ha-card class="nav-card">
         <div class="card-header">Routers missing from the coordinator
           <ha-button appearance="plain" size="s" data-act="coordcheck">Re-check</ha-button>
         </div>
         <div class="card-content">${routerBody}</div>
         <div class="note">A router the coordinator cannot see is still reachable through its
         neighbours, but it will not be offered as a parent for devices that join next.</div>
       </ha-card>`;
    return `<div class="cardgrid">${this._diagDelays(model)}${this._coordCard()}${this._energyCard()}${routersCard}</div>`;
  }

  /** Where a message spends its time between the radio and Home Assistant. */
  _diagDelays(model) {
    const d = this._diag;
    const h = model.h;
    const sys = this._diagSysState(model);
    const b = model.data && model.data.bridge;
    let chips = '';
    let alert = '';
    if (h) {
      const os = h.os || {};
      const proc = h.process || {};
      const mqtt = h.mqtt || {};
      const c = [];
      if (proc.uptime_sec != null) c.push(`<span class="chip2">Up ${esc(this._dur(proc.uptime_sec))}</span>`);
      c.push(`<span class="chip2 ${mqtt.connected ? 'ok' : 'bad'}">MQTT ${mqtt.connected ? 'connected' : 'disconnected'}</span>`);
      if (Number(mqtt.queued) > 0) c.push(`<span class="chip2 warn">${esc(String(mqtt.queued))} queued</span>`);
      const load = Array.isArray(os.load_average) ? Number(os.load_average[0]) : NaN;
      if (Number.isFinite(load)) c.push(`<span class="chip2">Load ${esc(load.toFixed(2))}</span>`);
      chips = `<div class="devchips">${c.join('')}</div>`;
    } else if (!d.meshError) {
      chips = `<div class="note">${d.meshLoaded
        ? 'Zigbee2MQTT has not published a health report yet. One arrives every ten minutes.'
        : 'Reading the last health report\u2026'}</div>`;
    }
    const lines = [];
    if (sys.flags.has('bridge_late')) lines.push('Messages from the coordinator reach Zigbee2MQTT late at times. This affects every device, not just one.');
    if (sys.flags.has('bridge_busy')) lines.push('Zigbee2MQTT was too busy to keep up at times. This delays every device, not just one.');
    if (sys.flags.has('mqtt_slow')) lines.push('Messages between Zigbee2MQTT and Home Assistant are slow. This affects every device, not just one.');
    if (lines.length) {
      alert = `<ha-alert alert-type="warning" title="Something is slowing every device">${lines.map((t) => `<div>${esc(t)}</div>`).join('')}</ha-alert>`;
    }
    const worst = (o) => (b ? this._latStat(o, 'max') : null);
    const node = (name, st, sub) => `<div class="dg-node">${dgGlyph(st, '', DG_LABEL[st])}<b>${esc(name)}</b>${
      sub ? `<small>${esc(sub)}</small>` : ''}</div>`;
    const hop = (ms, max) => `<div class="dg-hop"><i aria-hidden="true"></i><span>${
      ms !== null ? `${esc(fmtMs(ms))} typical` : 'not measured'}${max !== null && max !== undefined ? `<small>${esc(fmtMs(max))} worst</small>` : ''}</span></div>`;
    const radioOn = this._latCap('radio_clock');
    const flow = `<div class="dg-flow">${node('Coordinator', sys.coord, '')}${hop(sys.radio, radioOn && b ? worst(b.radio_to_z2m_ms) : null)}${
      node('Zigbee2MQTT', sys.z2m, '')}${hop(sys.soft, b ? worst(b.z2m_to_ha_ms) : null)}${node('Home Assistant', sys.ha, '')}</div>`;
    const learning = b && b.clock === 'learning' && radioOn && sys.radio === null
      ? '<div class="note">The radio clock is still calibrating, so the first part of the path is not measured yet.</div>' : '';
    return `<ha-card class="nav-card dg-delays"><div class="card-header">Delays from end to end</div><div class="card-content">${
      flow}${learning}${alert}${chips}</div></ha-card>`;
  }

  /* ---- settings (the cog) */

  _diagSettingsBody(model) {
    const d = this._diag;
    const L = this._lat;
    const verifyChip = d.verifying
      ? '<span class="chip">checking\u2026</span>'
      : d.verify ? `<span class="chip ${d.verify.healthy ? 'ok' : 'off'}">${d.verify.healthy ? 'healthy' : 'unhealthy'}</span>` : '';
    const env = model.env;
    const age = env && env.received_at ? this._age(new Date(env.received_at * 1000).toISOString()) : null;
    return `${model.sup.ok ? `${this._latBackground(model)}${this._latTelemetry(model)}` : ''}
      <div class="lat-bg"><div class="ctl"><div class="ctl-info"><div class="ctl-name">Check the coordinator</div>
        <div class="ctl-state">${d.meshError ? esc(d.meshError) : 'Asks Zigbee2MQTT whether the coordinator is healthy.'}</div></div>
        <span class="header-actions">${verifyChip}<ha-button appearance="plain" size="s" data-act="health"
        data-fk="verify"${d.verifying ? ' disabled' : ''}>Verify now</ha-button></span></div></div>
      ${model.sup.ok && this._latCap('probe') ? '<div class="note">Test now sends a few small test messages to each mains-powered device, one after another.</div>' : ''}
      ${model.sup.ok ? this._latHonesty() : ''}
      ${model.h ? `<div class="note">Counters cover roughly the last 10 minutes: Zigbee2MQTT resets them after each report${
        age ? `, and this one arrived ${esc(age)}` : ''}.</div>` : ''}`;
  }

  _latHonesty() {
    const open = this._lat.open.honest ? ' open' : '';
    return `<details class="dg-how" data-latfold="honest"${open}><summary>How these numbers are measured</summary><div class="note">
        For mains-powered devices the card measures the real there-and-back time: from
        the moment a command leaves until the device's answer is back. For everything
        that reports by itself, it measures from the moment the coordinator's radio heard
        the message until Home Assistant received it.</div>
      <div class="note">It cannot measure the moment a battery sensor noticed something,
        because Zigbee messages carry no time from the device. For battery devices the
        card shows the route instead, and how quickly the routers on it respond.</div>
      <div class="note">How many hops a message took, and which device handed it to the
        coordinator, is read from every message. The count says "about" until the device's
        own route reports have confirmed it, or one of its messages has arrived directly.</div>
      <div class="note">Missed reports are counted from the running number most devices put on
        their own messages. Devices that do not number them steadily are left out, because
        a gap in their numbers would prove nothing.</div>
      <div class="note">Typical is the middle value. Worst is the slowest one seen in the period.</div></details>`;
  }

  /* ---- the cause, the path and the pane body */

  _diagCause(m) {
    if (m.st === 'ok') {
      const bits = [];
      if (m.answers) bits.push(`answers in ${m.answers}`);
      if (m.rep && m.rep.missed === 0) bits.push('no reports lost');
      return bits.length ? `Nothing wrong: ${bits.join(', ')}.` : 'Nothing wrong.';
    }
    const pieces = [];
    const losing = m.reasons.some((r) => r.kind === 'losing_reports') && m.rep && m.rep.missed > 0;
    if (losing) pieces.push(`${m.rep.missed} of its last ${m.rep.total} reports never arrived.`);
    const rid = m.behind;
    const relay = rid ? (this._dev(rid) || {}).friendly_name || rid : null;
    if (m.notes.some((n) => n.kind === 'behind_weak_relay')) {
      pieces.push(relay
        ? `${pieces.length ? 'They travel' : 'Its messages travel'} through ${relay}, whose link to the coordinator is weak.`
        : 'Its messages travel through a relay whose link to the coordinator is weak.');
    }
    m.reasons.concat(m.notes)
      .filter((r) => r.kind !== 'behind_weak_relay' && r.kind !== 'path_varies' && !(losing && r.kind === 'losing_reports'))
      .sort((a, c) => (c.w || 0) - (a.w || 0))
      .forEach((r) => {
        if (r.text) pieces.push(r.text);
      });
    return pieces.slice(0, 3).join(' ');
  }

  _diagLinkLine(link) {
    if (!link || link.bars === null || link.bars === undefined) {
      const scanned = !!(this._map && this._map.topology) || !!(this._summary || {}).map_generated;
      return scanned
        ? '<span class="q">not measured: the last map scan did not report this link</span>'
        : '<span class="q">not measured yet, a map scan fills it in</span>';
    }
    const word = link.weak || link.bars <= 1 ? 'weak' : { 4: 'strong', 3: 'good', 2: 'fair' }[link.bars] || 'strong';
    const rssi = num(link.rssi);
    const rp = num(link.retried_pct);
    const text = `${word}${rssi !== null ? ` (${Math.round(rssi)} dBm)` : ''}${
      rp !== null && rp >= 10 ? `, ${Math.round(rp)} of 100 messages sent twice` : ''}`;
    return `${dgBars(link.bars, link.weak)}<span class="${link.weak ? 'hot' : ''}">${esc(text)}</span>`;
  }

  /** The vertical "path its messages take". Empty when neither hops nor a link are known. */
  _diagPath(m, all, coordName) {
    const path = this._latPath(m);
    const hops = path ? path.hops : null;
    // The relay that hands over MOST of its messages; a device mostly heard directly has
    // none, however many stray frames came through someone else.
    const lead = path && path.by.length ? path.by[0] : null;
    const main = lead
      ? (lead.ieee && all[lead.ieee] && hops >= 2 ? lead : null)
      : (m.link && all[m.link.to] ? { ieee: m.link.to } : null);
    if (!hops && !m.link && !main) return '';
    const kind = m.dev && /battery/i.test(String(m.dev.power_source || '')) ? 'battery device'
      : m.dev && m.dev.type === 'Router' ? 'plug-in router' : '';
    const node = (name, sub, cls) => `<div class="dg-st ${cls}"><i class="dot"></i><div><b>${esc(name)}</b>${
      sub ? `<small>${esc(sub)}</small>` : ''}</div></div>`;
    const ln = (inner, weak) => `<div class="dg-ln${weak ? ' weak' : ''}"><i class="sg"></i><span>${inner}</span></div>`;
    const parts = [node(m.name, kind, 'dev')];
    if (main) {
      const relay = all[main.ieee];
      const rid = main.ieee;
      const own = m.link && m.link.to === rid ? m.link : null;
      const gap = hops > 2 ? hops - 2 : 0;
      parts.push(gap
        ? ln(`<span class="q">${plural(gap, 'more hop')} in between, not identified</span>`, false)
        : ln(this._diagLinkLine(own), !!(own && own.weak)));
      const uses = relay.uses > 0 ? `${plural(relay.uses, 'device')} use${relay.uses === 1 ? 's' : ''} this relay` : '';
      const relayDev = this._dev(rid);
      parts.push(node((relayDev && relayDev.friendly_name) || rid, uses, 'relay'));
      parts.push(ln(this._diagLinkLine(relay.link), !!(relay.link && relay.link.weak)));
    } else {
      parts.push(ln(this._diagLinkLine(m.link), !!(m.link && m.link.weak)));
    }
    parts.push(node(coordName, '', 'coord'));
    const also = path ? path.by.filter((e) => e !== main && e !== lead && e.ieee && num(e.share) >= 0.05).slice(0, 3) : [];
    const alsoHtml = also.length
      ? `<div class="dg-also">Also through ${also.map((e) => `${esc((all[e.ieee] && all[e.ieee].name) || e.name || e.ieee)} ${Math.round(e.share * 100)} %`).join(', ')}</div>`
      : '';
    return `<div class="dg-sec"><h3>The path its messages take</h3><div class="dg-path">${parts.join('')}</div>${alsoHtml}</div>`;
  }

  _diagPaneBody(m, model, onPage) {
    const L = this._lat;
    const all = model.all;
    const coord = this._devices.find((x) => x.type === 'Coordinator');
    const coordName = (coord && coord.friendly_name) || 'Coordinator';
    const lat = m.lat || {};
    const rt = lat.rt || {};
    const win = latWindow(L.window).phrase.replace(/^the /, '');
    const kv = (k, v, hot) => `<div class="dg-kv"><span>${esc(k)}</span><b class="${hot ? 'hot' : ''}">${v}</b></div>`;
    const rows = [];
    if (m.lost !== null) rows.push(kv(`Lost reports, ${win}`, esc(dgPct(m.lost)), m.lostFlag));
    else if (m.uncounted) rows.push(kv(`Lost reports, ${win}`, '<span class="q">not counted</span>'));
    const base = m.base;
    if (base && num(base.lost_pct) !== null && base.window !== L.window && m.lost !== null) {
      rows.push(kv(`Lost reports, ${latWindow(base.window).phrase.replace(/^the /, '')}`, esc(dgPct(base.lost_pct))));
    }
    if (m.answers) {
      const worst = num(rt.max);
      rows.push(kv('Answers in', `${esc(fmtMs(num(rt.p50)))} typical${worst !== null ? `, ${esc(fmtMs(worst))} slowest` : ''}`, m.slow));
    }
    const rx = lat.rx || {};
    const radio = num(rx.radio_ms && rx.radio_ms.p50);
    const soft = num(rx.soft_ms && rx.soft_ms.p50);
    if (radio !== null || soft !== null) {
      rows.push(kv('Reports reach Home Assistant in', esc(fmtMs((radio || 0) + (soft || 0)))));
    }
    const seen = Math.max(num(rt.last_at) || 0, num(lat.wake && lat.wake.last_at) || 0);
    if (seen) rows.push(kv('Last heard', esc(this._age(new Date(seen * 1000).toISOString()))));
    const heard = num(rx.n);
    const cells = m.cells
      ? `<div class="dg-sec"><div class="dg-sech"><h3>${esc(win.charAt(0).toUpperCase() + win.slice(1))}</h3>${heard !== null ? `<span>heard ${esc(plural(heard, 'time'))}</span>` : ''}</div>${
        dgCells(m.cells, 26)}<div class="dg-axis" aria-hidden="true"><span>${esc(latWindow(L.window).ago || '24 h ago')}</span><span>now</span></div></div>`
      : '';
    const help = this._latHelpHtml(this._latFailHelp(m, !!onPage), 'lat-line lhelp');
    const T = L.dev;
    let acts = '';
    if (m.mains && this._latCap('probe') && !L.test.running) {
      const t = T.test || {};
      const done = Array.isArray(t.results) && t.results.length > 0;
      // A map scan keeps the radio busy for a couple of minutes; a test then measures
      // the scan, not the device, so the button waits for it and says so.
      const scanning = !t.running && this._diagScanning();
      const label = t.running ? `Testing\u2026 ${Math.min((t.results || []).length + 1, t.total || 3)} of ${t.total || 3}`
        : scanning ? 'Map scan running' : done || t.error ? 'Test again' : 'Test this device';
      const wait = scanning
        ? '<div class="dg-test"><div class="dg-tl">A network map scan is running. Tests wait until it finishes (about 2 minutes), so the button comes back then.</div></div>'
        : this._diagTestHtml(t, m, all);
      acts += `${wait}<ha-button appearance="filled" size="m" data-act="latdevtest" data-fk="devtest"${
        t.running || scanning ? ' disabled' : ''}>${label}</ha-button>`;
    }
    const wake = m.dev && m.dev.type === 'EndDevice' && L.data && L.data.caps && L.data.caps.wake === true
      ? this._latWakeInner(lat) : '';
    return `<p class="dg-cause">${esc(m.sentence)}</p>${this._diagPath(m, all, coordName)}${cells}${
      rows.length ? `<div class="dg-sec dg-kvs">${rows.join('')}</div>` : ''}${help}${wake}<div class="dg-acts">${acts}<ha-button
      appearance="outlined" size="m" data-act="dgmap" data-dgd="${esc(m.ieee)}" data-fk="pmap">${icon(MDI.map)}Show on map</ha-button>${onPage ? '' : `<ha-button
      appearance="outlined" size="m" data-act="dgdevice" data-dgd="${esc(m.ieee)}" data-fk="pdev">Open device</ha-button>`}</div>`;
  }

  /**
   * The one-device test while it runs and after: one slot per test message, filled with
   * its time as each answer arrives, and one line that says what is happening now or
   * what the result means. Empty before the first test.
   */
  _diagScanning() {
    return !!(this._summary && this._summary.map_scanning);
  }

  _diagTestHtml(t, m, all) {
    if (!t || (!t.running && !t.error && !(t.results && t.results.length))) return '';
    const total = t.total || 3;
    const res = t.results || [];
    const slots = Array.from({ length: total }, (_, i) => {
      if (i < res.length) {
        const p = this._latPingText(res[i]);
        return `<span class="dg-slot${p.bad ? ' bad' : ''}">${esc(p.text)}</span>`;
      }
      return t.running && i === res.length
        ? '<span class="dg-slot now">\u2026</span>' : '<span class="dg-slot wait">\u00a0</span>';
    }).join('');
    let line;
    let hot = false;
    let advice = '';
    if (t.running) {
      const waited = t.sentAt ? Math.floor((Date.now() - t.sentAt) / 1000) : 0;
      const why = this._diagScanning()
        ? 'A network map scan is running, and this message waits for it.'
        : 'It is waiting for the radio to be free (an earlier message or check), or for the device to answer.';
      line = `Sending test message ${res.length + 1} of ${total}\u2026${waited >= 2 ? `<small>Waiting ${waited} s. ${why}</small>` : ''}`;
    } else if (t.error) {
      line = esc(t.error);
      hot = true;
    } else {
      const v = this._diagTestVerdict(res, m || {}, all || {});
      line = esc(v.line);
      hot = v.hot;
      advice = v.advice ? `<p class="dg-adv">${esc(v.advice)}</p>` : '';
    }
    return `<div class="dg-test" role="status" aria-live="polite"><div class="dg-slots">${slots}</div><div class="dg-tl${
      hot ? ' hot' : ''}">${line}</div>${advice}</div>`;
  }

  /**
   * What the test found and what to do about it, from the answers plus what the
   * statistics already know about the device: its own link, the relay it goes through,
   * its lost reports. Time spent waiting for the radio is never blamed on the device.
   */
  _diagTestVerdict(res, m, all) {
    const ok = res.filter((x) => x && x.ok && num(x.ms) !== null);
    const ms = ok.map((x) => x.ms).sort((a, b) => a - b);
    const typical = ms.length ? ms[Math.floor((ms.length - 1) / 2)] : null;
    const missed = res.length - ok.length;
    const retried = ok.filter((x) => x.retried).length;
    const waited = res.map((x) => num(x && x.waited_ms) || 0).filter((w) => w >= 1000);
    const scanned = res.some((x) => x && x.scan);
    let line;
    if (!ok.length) line = `No answer to any of the ${res.length} messages.`;
    else if (missed) line = `Answered ${ok.length} of ${res.length}; ${plural(missed, 'message')} got no answer.`;
    else if (typical <= 150) line = `Answers quickly: typically ${fmtMs(typical)}.`;
    else if (typical <= 1000) line = `Answers, a little slowly: typically ${fmtMs(typical)}.`;
    else line = `Answers slowly: typically ${fmtMs(typical)}.`;
    if (retried) line += ` ${retried} of ${ok.length} needed a radio retry.`;
    if (waited.length) {
      line += ` ${waited.length === 1 ? 'One message' : `${waited.length} messages`} first waited ${
        fmtMs(Math.max(...waited))} for the radio; that is not counted as the device's time.`;
    }
    // Whatever the round trip took beyond the radio wait and the answer was spent getting
    // the request to Zigbee2MQTT and back (MQTT, a busy Zigbee2MQTT): not the device either.
    const pickup = res.map((x) => (x && num(x.total_ms) !== null
      ? x.total_ms - (num(x.waited_ms) || 0) - (num(x.ms) || 0) : 0)).filter((v) => v >= 1000);
    if (pickup.length) {
      line += ` Zigbee2MQTT took up to ${fmtMs(Math.max(...pickup))} to pick up the requests (it was busy, for example just after a restart); that is not the device's time either.`;
    }
    const hot = missed > 0 || (typical !== null && typical > 1000);

    // The link the device's own messages use: straight to the coordinator, or a relay.
    const p = this._latPath(m.lat ? m : { lat: null });
    const lead = p && p.by.length ? p.by[0] : null;
    const relayId = m.behind || (lead && lead.ieee && p.hops >= 2 ? lead.ieee : null);
    const relayName = relayId ? (this._dev(relayId) || {}).friendly_name || relayId : null;
    const relayLink = relayId && all[relayId] ? all[relayId].link : null;
    const link = m.link;
    const rp = link ? num(link.retried_pct) : null;
    let linkTip = '';
    if (relayName && relayLink && relayLink.weak) {
      linkTip = `Its messages go through ${relayName}, whose link to the coordinator is weak. Moving ${relayName} closer to the coordinator, or adding a plug-in relay between them, should help.`;
    } else if (link && link.to === 'coordinator' && (link.weak || (rp !== null && rp >= 20))) {
      const weak = link.weak || link.bars <= 1;
      const rssi = num(link.rssi);
      const sig = rssi !== null ? ` (${Math.round(rssi)} dBm)` : '';
      const resent = rp !== null && rp >= 10 ? `${Math.round(rp)} of 100 messages have to be sent twice` : '';
      linkTip = weak
        ? `Its signal to the coordinator is weak${sig}${resent ? ` and ${resent}` : ''}. Moving it closer to the coordinator, or adding a plug-in relay between them, should fix that.`
        : `Its signal to the coordinator is decent${sig}, but ${resent}, which points to interference or distance. Moving it closer to the coordinator or away from Wi-Fi routers and metal, or adding a plug-in relay between them, should help.`;
    } else if (relayName) {
      linkTip = `Its messages go through ${relayName}; if that relay is often slow or loses messages, look at it first.`;
    }

    let advice;
    if (missed) {
      const kind = (res.find((x) => x && !x.ok) || {}).error;
      const help = LAT_FAIL_HELP[kind] || LAT_FAIL_HELP.other;
      advice = help ? `${help.meaning} ${help.mains}` : linkTip;
    } else if (typical > 1000) {
      advice = scanned
        ? 'A network map scan was running, which slows every test. Test again when it has finished.'
        : `Test again in a minute; a busy moment on the radio can slow one test. If it stays slow, the path is the likely cause. ${linkTip}`.trim();
    } else if (m.lostFlag) {
      advice = `It answers fine when asked, so the device itself works: the lost reports are messages it sends on its own that never arrive. ${
        linkTip || 'Its link looks fine, so the losses are more likely interference near it, or a busy relay.'}`;
    } else if (linkTip) {
      advice = `It answers, but ${linkTip.charAt(0).toLowerCase()}${linkTip.slice(1)}`;
    } else {
      advice = 'Nothing to fix: it answers quickly and reliably.';
    }
    return { line, hot, advice };
  }

  /* ---- the pane (wide) and the sheet (narrow) */

  _diagIsSheet() {
    const w = this._app && this._app.clientWidth;
    return typeof w === 'number' && w > 0 && w < 680;
  }

  _diagLayerInner(model) {
    const ui = this._lat.ui;
    const lay = ui.layer;
    let title;
    let glyph = '';
    let body;
    if (lay.kind === 'settings') {
      title = 'Diagnostics settings';
      body = this._diagSettingsBody(model);
    } else {
      const m = model.rows.find((x) => x.ieee === lay.ieee);
      const dev = this._dev(lay.ieee);
      title = (m && m.name) || (dev && dev.friendly_name) || 'Device';
      glyph = m ? dgGlyph(m.st, '', DG_LABEL[m.st]) : '';
      body = m ? this._diagPaneBody(m, model)
        : '<div class="dg-note">No numbers for this device yet.</div>';
    }
    return `<div class="dg-scrim" data-dgscrim></div><div class="dg-panel" tabindex="-1" role="document"><div class="dg-ph">${glyph}<h2 id="dgtitle">${esc(title)}</h2><button
      type="button" class="dg-close" data-act="dgclose" data-fk="pclose" aria-label="Close"><ha-svg-icon
      data-path="${MDI.close}"></ha-svg-icon></button></div><div class="dg-pbody" id="dgpbody" data-pbody>${body}</div></div>`;
  }

  _diagLayerPaint(model) {
    const ui = this._lat.ui;
    const el = this._dgEl;
    if (!ui.layer || !el) return;
    const html = this._diagLayerInner(model || this._latModel());
    if (html === this._dgPainted) return;
    this._dgPainted = html;
    const body = el.querySelector('[data-pbody]');
    const keep = body ? body.scrollTop : 0;
    const ae = this.shadowRoot.activeElement;
    const key = ae && ae.dataset ? ae.dataset.fk : null;
    el.innerHTML = html;
    el.setAttribute('aria-labelledby', 'dgtitle');
    this._wire(el);
    this._wireLatency(el);
    const nb = el.querySelector('[data-pbody]');
    if (nb) nb.scrollTop = keep;
    if (key) {
      const again = Array.from(el.querySelectorAll('[data-fk]')).find((e) => e.dataset.fk === key);
      if (again && again.focus) again.focus();
    }
  }

  /** Put the layer where the current width wants it. Safe to call after every render. */
  _diagLayerHost() {
    const ui = this._lat.ui;
    const el = this._dgEl;
    if (!ui.layer || !el) return;
    const r = this.shadowRoot;
    const sheet = this._diagIsSheet();
    const parent = sheet ? r : r.getElementById('dgstage');
    el.className = `dg-layer ${sheet ? 'sheet' : 'pane'}${ui.entering ? ' enter' : ''}`;
    el.setAttribute('aria-modal', sheet ? 'true' : 'false');
    if (parent && el.parentNode !== parent) parent.appendChild(el);
    if (this._app && this._app.toggleAttribute) this._app.toggleAttribute('inert', sheet);
    if (typeof ResizeObserver !== 'undefined' && this._app && !this._dgRO) {
      this._dgRO = new ResizeObserver(() => {
        if (this._lat.ui.layer && this._dgSheet !== this._diagIsSheet()) this._diagLayerHost();
      });
      this._dgRO.observe(this._app);
    }
    this._dgSheet = sheet;
  }

  _diagLayerOpen(layer) {
    const L = this._lat;
    const ui = L.ui;
    clearTimeout(this._dgLeaveT);
    const had = !!ui.layer;
    if (layer.kind === 'device' && L.dev.ieee !== layer.ieee) {
      this._latWakeStop();
      L.dev = this._newLatDev(layer.ieee);
    }
    ui.layer = layer;
    ui.back = layer.kind === 'device' ? layer.ieee : null;
    if (!had) {
      this._haNavigate(this._currentPath(), { data: { [DIALOG_MARK]: 'diag' } });
      ui.pushed = true;
      ui.entering = typeof window !== 'undefined' && typeof window.matchMedia === 'function';
    }
    if (!this._dgEl) {
      const el = document.createElement('div');
      el.setAttribute('role', 'dialog');
      el.addEventListener('keydown', (ev) => {
        if (ev.key !== 'Escape') return;
        ev.stopPropagation();
        this._diagLayerClose();
      });
      el.addEventListener('click', (ev) => {
        if (ev.target && ev.target.dataset && ev.target.dataset.dgscrim !== undefined) this._diagLayerClose();
      });
      el.addEventListener('animationend', () => {
        ui.entering = false;
        if (el.className.includes(' enter')) el.className = el.className.replace(' enter', '');
      });
      this._dgEl = el;
    }
    this._dgPainted = null;
    this._diagLayerHost();
    this._diagLayerPaint();
    this._diagMarkRows();
    if (!had && typeof document !== 'undefined' && document.addEventListener) {
      // The pane does not trap focus, so Escape has to work from wherever focus is.
      this._dgEsc = (ev) => {
        if (ev.key === 'Escape' && this._lat.ui.layer) this._diagLayerClose();
      };
      document.addEventListener('keydown', this._dgEsc);
    }
    if (!had) {
      const first = this._dgEl.querySelector('[data-fk]');
      const close = Array.from(this._dgEl.querySelectorAll('[data-fk]')).find((e) => e.dataset.fk === 'pclose') || first;
      if (close && close.focus) close.focus();
      // A pane lower on the page than the screen is tall must be fully visible.
      const panel = this._dgEl.querySelector('.dg-panel');
      if (!this._diagIsSheet() && panel && panel.scrollIntoView) panel.scrollIntoView({ block: 'nearest' });
    }
  }

  /** `fromPop`: the history entry is already gone. `quiet`: leaving, so no focus or animation. */
  _diagLayerClose({ fromPop = false, quiet = false } = {}) {
    const ui = this._lat.ui;
    const lay = ui.layer;
    if (!lay) return;
    const pushed = ui.pushed;
    const back = ui.back;
    if (this._dgEsc && typeof document !== 'undefined' && document.removeEventListener) {
      document.removeEventListener('keydown', this._dgEsc);
      this._dgEsc = null;
    }
    ui.layer = null;
    ui.pushed = false;
    ui.entering = false;
    if (lay.kind === 'device') this._latWakeStop();
    const el = this._dgEl;
    const done = () => {
      if (ui.layer) return;
      if (el && el.parentNode) el.parentNode.removeChild(el);
      this._dgPainted = null;
      if (this._app && this._app.toggleAttribute) this._app.toggleAttribute('inert', false);
      this._diagMarkRows();
      if (quiet) return;
      const r = this.shadowRoot;
      const target = lay.kind === 'settings'
        ? 'cog'
        : back ? `dg-${back}` : null;
      const again = target && Array.from(r.querySelectorAll('[data-fk]')).find((e) => e.dataset.fk === target);
      if (again && again.focus) again.focus();
    };
    const animated = !quiet && el && el.parentNode && typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (animated) {
      el.className = `${el.className.replace(' enter', '')} leave`;
      this._dgLeaveT = setTimeout(done, 190);
    } else {
      done();
    }
    if (!fromPop && pushed && typeof history !== 'undefined' && history.back) history.back();
  }

  /**
   * Switch stops. Devices is the default stop: leaving it for Relays or the system view
   * adds exactly one history entry, so the browser's Back returns to Devices before it
   * leaves Diagnostics; moving between the other two replaces that entry, and returning
   * to Devices takes the entry back off (a deep link into a sub-stop has none to take).
   */
  _diagStop(stop) {
    const from = this._view.stop || 'devices';
    if (!DG_STOPS.includes(stop) || stop === from) return;
    const ui = this._lat.ui;
    const layerEntry = !!(ui.layer && ui.pushed);
    this._diagLayerClose({ fromPop: true, quiet: true });
    if (stop === 'devices' && ui.stopPushed) {
      this._diagShowStop(stop);
      if (typeof history !== 'undefined' && history.go) history.go(layerEntry ? -2 : -1);
      return;
    }
    const push = from === 'devices' && !layerEntry;
    this._diagShowStop(stop);
    ui.stopPushed = stop !== 'devices' && (ui.stopPushed || from === 'devices');
    this._haNavigate(this._viewPath(this._view), { replace: !push });
  }

  /** The screen half of a stop change: same page, new view, a short crossfade. */
  _diagShowStop(stop) {
    const ui = this._lat.ui;
    if (stop === 'devices') ui.stopPushed = false;
    this._view = { name: 'diagnostics', stop };
    const r = this.shadowRoot;
    const page = r.getElementById('page');
    if (page) page.setAttribute('header', this._title());
    const mt = r.getElementById('maintitle');
    if (mt) mt.textContent = this._title();
    ui.fade = true;
    this._syncMesh();
    ui.fade = false;
  }

  /* ---- the map's view of the same numbers */

  _meshForMap() {
    const model = this._latModel();
    if (!model.sup.ok || !model.data) return null;
    const coord = this._devices.find((x) => x.type === 'Coordinator');
    const devices = {};
    model.rows.forEach((m) => {
      const path = this._latPath(m);
      devices[m.ieee] = {
        name: m.name,
        type: m.dev && m.dev.type === 'Router' ? 'Router' : 'EndDevice',
        status: m.st,
        why: m.why.slice(),
        bars: m.link ? m.link.bars : null,
        weak: !!(m.link && m.link.weak),
        linkTo: m.link ? m.link.to : null,
        uses: m.uses || 0,
        hops: path ? path.hops : null,
        path: path ? path.by.filter((e) => e.ieee).map((e) => ({ ieee: e.ieee, share: e.share })) : [],
        answers: m.answers || null,
        lost: m.lost,
        lostFlag: !!m.lostFlag,
      };
    });
    return { window: this._lat.window, coordinator: coord ? coord.ieee_address : ((this._summary && this._summary.coordinator) || {}).ieee_address || null, devices };
  }

  _syncMapMesh() {
    if (this._view.name !== 'map') return;
    const el = this._map.el;
    if (el) el.mesh = this._meshForMap();
  }

  /* ------------------------------------------------------------- coordinator */

  /**
   * The coordinator board itself, read entirely from Home Assistant's own states:
   * the smlight integration owns these entities and pushes their changes, so this
   * card costs no websocket command and no polling. Missing or unavailable
   * entities are skipped rather than rendered as noise.
   */
  _coordCard() {
    return `<ha-card class="nav-card"><div id="coordbox">${this._coordInner()}</div></ha-card>`;
  }

  _coordInner() {
    const states = (this._hass && this._hass.states) || {};
    const usable = (eid) => {
      const st = states[eid];
      return st && st.state !== 'unavailable' && st.state !== 'unknown' ? st : null;
    };

    const chips = [];
    COORD_BINARY.forEach(([eid, label]) => {
      const st = usable(eid);
      if (!st) return;
      const on = st.state === 'on';
      chips.push(
        `<span class="chip2 ${on ? 'ok' : 'bad'}">${esc(label)}${on ? '' : ' down'}</span>`
      );
    });
    const mode = usable(COORD_MODE);
    if (mode) chips.push(`<span class="chip2">${esc(mode.state)}</span>`);

    const tiles = COORD_SENSORS.map(([eid, label]) => {
      const st = usable(eid);
      if (!st) return '';
      const item = { eid, domain: 'sensor', st };
      return `<div class="sens" data-sens="${esc(eid)}">
          <div class="sens-v">${this._sensReading(item)}</div>
          <div class="sens-l" title="${esc(label)}">${esc(label)}</div>
        </div>`;
    }).join('');

    const fwRows = COORD_FIRMWARE.map(([eid, label]) => {
      const st = states[eid];
      if (!st) return '';
      const a = st.attributes || {};
      const unavailable = st.state === 'unavailable' || st.state === 'unknown';
      const avail = st.state === 'on';
      return row({
        icon: MDI.firmware,
        headline: esc(label),
        text: `${fwVersion(a.installed_version)}${
          avail ? ` \u2192 ${fwVersion(a.latest_version)}` : ''
        }`,
        end: `<span slot="end" class="chip ${unavailable ? 'off' : avail ? 'warn' : 'ok'}">${
          unavailable ? 'unreachable' : avail ? 'Update available' : 'Up to date'
        }</span>`,
      });
    }).join('');

    const swRows = COORD_SWITCHES.map(([eid, label]) => {
      const st = states[eid];
      if (!st) return '';
      const unavailable = st.state === 'unavailable' || st.state === 'unknown';
      return `<div class="ctl">
          <div class="ctl-info"><div class="ctl-name">${esc(label)}</div></div>
          <ha-control-switch data-ctltoggle="${esc(eid)}"${
            unavailable ? ' disabled' : ''
          }></ha-control-switch>
        </div>`;
    }).join('');

    if (!chips.length && !tiles && !fwRows && !swRows) {
      return `<div class="card-header">Coordinator</div>
        <div class="note">Home Assistant has no entities for the coordinator board right
        now, so there is nothing to show.</div>`;
    }
    return `<div class="card-header">Coordinator</div>
      <div class="note">${COORD_HOST}, read from its own integration.</div>
      ${chips.length ? `<div class="devchips">${chips.join('')}</div>` : ''}
      ${tiles ? `<div class="sens-grid">${tiles}</div>` : ''}
      ${fwRows ? list(fwRows) : ''}
      ${swRows}`;
  }

  /* ------------------------------------------------------------- mesh health */
  //
  // One card, three sources: Zigbee2MQTT's own health report (z2m/health, re-published
  // every ten minutes), the response-time statistics (z2m/latency, re-read whenever
  // the integration merges a new minute) and the operator's own tests
  // (z2m/latency/probe). The whole card lives in #meshbox and is patched there by
  // _syncMesh, never by a full render: a statistics push must not collapse a fold,
  // reset a filter or move the scroll position. The test button and its progress
  // have their own box (#latprog), so a finishing probe never rebuilds the controls
  // under a finger.

  _newLat() {
    return {
      window: '24h',
      data: null, loaded: false, loading: false, again: false, error: null, missing: false,
      open: { honest: false },
      // The Diagnostics screen's own state: search text, whether the fine group is
      // open, the one pane/sheet (`layer`) and when the first-paint growth ends.
      ui: {
        relays: new Set(),
        q: '', fine: false, lookAll: false, layer: null, pushed: false, stopPushed: false, entering: false, fade: false, animUntil: 0, back: null,
      },
      bgBusy: false, bgError: null, zsBusy: false, zsError: null,
      test: this._newLatTest(),
      dev: this._newLatDev(null),
    };
  }

  _newLatTest() {
    return {
      running: false, cancel: false, finished: false, stopped: false,
      total: 0, done: 0, current: null, results: [], skipped: 0, error: null,
    };
  }

  _newLatDev(ieee) {
    return {
      ieee, window: null, data: null, loaded: false, loading: false, again: false,
      error: null, missing: false,
      test: { running: false, results: null, error: null },
      wake: null,
    };
  }

  /** An older backend answers a command it does not know with unknown_command. */
  _latMissing(err) {
    return !!err && (err.code === 'unknown_command' || /unknown command/i.test(err.message || ''));
  }

  async _loadMeshHealth() {
    const d = this._diag;
    try {
      d.mesh = await this._call('z2m/health');
      d.meshError = null;
    } catch (err) {
      d.meshError = this._feedMessage(err, 'Could not read the health report');
    }
    d.meshLoaded = true;
    this._syncMesh();
  }

  async _loadLatency() {
    const L = this._lat;
    if (L.loading) {
      L.again = true;
      return;
    }
    L.loading = true;
    L.error = null;
    const win = L.window;
    if (!L.data || L.data.window !== win) this._syncMesh();
    try {
      L.data = (await this._call('z2m/latency', { window: win })) || null;
      L.missing = false;
    } catch (err) {
      if (this._latMissing(err)) {
        L.missing = true;
        L.data = null;
      } else {
        L.error = this._feedMessage(err, 'Could not read the response times.');
      }
    }
    L.loading = false;
    L.loaded = true;
    L.at = Date.now();
    if (L.again || L.window !== win) {
      L.again = false;
      return this._loadLatency();
    }
    // The bars and cells grow once, the first time numbers are painted.
    if (L.data && !L.ui.animUntil) L.ui.animUntil = Date.now() + 700;
    this._syncMesh();
    this._syncMapMesh();
    return this._syncLatDevice();
  }

  /** Diagnostics opened: read the numbers once, then follow the live minute feed. */
  _latEnter() {
    const L = this._lat;
    if (!L.loading) this._loadLatency();
    if (!this._subs.latency && !L.missing) {
      this._sub('latency', { type: 'z2m/latency/subscribe' }, () => this._loadLatency())
        .catch(() => {});
    }
  }

  _leaveLatency() {
    const L = this._lat;
    this._unsub('latency');
    if (L.test.running) L.test.cancel = true;
    L.loaded = false;
  }

  /** Can this setup measure response times at all? */
  _latSupported() {
    const L = this._lat;
    if (L.missing) return { ok: false, reason: LAT_MISSING };
    if (L.data && L.data.supported === false) {
      return { ok: false, reason: L.data.reason || 'Response times are not available on this setup.' };
    }
    return { ok: true };
  }

  /** Absent caps mean "unknown, assume yes"; only an explicit false hides a figure. */
  _latCap(name) {
    const caps = this._lat.data && this._lat.data.caps;
    return !caps || caps[name] !== false;
  }

  /** Everything the Diagnostics screen needs about each device, computed once per render. */
  _latModel() {
    const L = this._lat;
    const sup = this._latSupported();
    const data = sup.ok && L.data ? L.data : null;
    const all = (data && data.devices) || {};
    const env = this._diag.mesh;
    const h = (env && env.health) || null;
    const perDev = (h && h.devices) || {};
    const isCoord = (ieee) => { const d = this._dev(ieee); return !!d && d.type === 'Coordinator'; };
    const ids = new Set(this._devices.filter((x) => x.type !== 'Coordinator').map((x) => x.ieee_address));
    Object.keys(perDev).forEach((k) => { if (!isCoord(k)) ids.add(k); });
    const tlDev = data && data.timeline && data.timeline.dev ? data.timeline.dev : null;
    const tl = tlDev && Array.isArray(data.timeline.trouble) ? data.timeline : null;
    const rows = [];
    ids.forEach((ieee) => {
      rows.push(this._latItem(ieee, all[ieee] || null, all, perDev[ieee] || null, h, tlDev ? tlDev[ieee] || '' : null));
    });
    const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    const lostOf = (m) => (m.lost === null ? -1 : m.lost);
    const attn = rows.filter((m) => m.st === 'attn')
      .sort((a, b) => (b.weight - a.weight) || (lostOf(b) - lostOf(a))
        || (b.reasons.length - a.reasons.length) || byName(a, b));
    const look = rows.filter((m) => m.st === 'look')
      .sort((a, b) => (b.uses - a.uses) || (b.weight - a.weight) || byName(a, b));
    const fine = rows.filter((m) => m.st === 'ok').sort(byName);
    return { sup, data, all, h, env, rows, attn, look, fine, tl };
  }

  /**
   * One device as the Diagnostics screen sees it: the plain-word reasons, its status
   * (attn: a person should act, look: worth a glance, ok), and the figures of each cell.
   * `cells` is the device's slice of the timeline string, or null when the backend
   * sends none (an older one), so nothing is drawn rather than an empty strip.
   */
  _latItem(ieee, lat, all, hc, h, cells) {
    const dev = this._dev(ieee) || null;
    const m = {
      ieee, dev, hc, lat,
      name: (dev && dev.friendly_name) || ieee,
      mains: !!dev && dev.type === 'Router',
    };
    // Silence is only evidence for a ROUTER: mains powered, always listening and
    // relaying for others. Battery devices sleep through whole health windows.
    const silent = !!h && m.mains && !(hc && (hc.messages || 0) > 0);
    const found = this._latReasons(m, all, silent, this._lat.window);
    // Problems need a person; notes are normal on their own.
    m.reasons = found.filter((r) => !r.note);
    m.notes = found.filter((r) => r.note);
    m.weight = m.reasons.reduce((a, r) => Math.max(a, r.w), 0);
    m.help = this._latFailHelp(m, false);
    m.cells = cells;
    m.uses = num(lat && lat.uses) || 0;
    m.link = (lat && lat.link) || null;
    m.base = (lat && lat.base) || null;
    m.behind = (lat && lat.behind) || null;
    const calm = m.notes.filter((n) => n.kind !== 'path_varies' && n.kind !== 'behind_weak_relay');
    m.st = m.reasons.length ? 'attn' : calm.length ? 'look' : 'ok';
    // The words in the list: the device's own reasons, worst first, one of each. Being
    // behind a weak relay is only added to a device that has a problem of its own.
    const shorts = (list) => {
      const seen = new Set();
      return list.filter((r) => r.short && !seen.has(r.short) && seen.add(r.short)).map((r) => r.short);
    };
    m.why = m.st === 'attn'
      ? shorts(m.reasons.concat(m.notes.filter((n) => n.kind !== 'path_varies')).sort((a, b) => b.w - a.w))
      : m.st === 'look' ? shorts(calm) : [];
    m.rep = this._latReports(m);
    const rp = lat && lat.rx && lat.rx.reports;
    m.lost = m.rep ? (num(rp.missed_pct) ?? (m.rep.total ? (m.rep.missed / m.rep.total) * 100 : 0)) : null;
    m.uncounted = !!rp && !m.rep && this._latCap('seq');
    const bl = m.base ? num(m.base.lost_pct) : null;
    m.up = m.lost !== null && bl !== null && m.lost >= bl * 1.25 && m.lost - bl >= 1;
    m.lostFlag = m.reasons.some((r) => r.kind === 'losing_reports');
    const rt = lat && lat.rt;
    m.answers = m.mains && rt && rt.n > 0 ? fmtMs(rt.p50) : null;
    m.slow = !!lat && (lat.flags || []).includes('slow');
    m.sentence = this._diagCause(m);
    return m;
  }

  /**
   * Why a device needs attention, in plain words and worst first. The weights only
   * order the list: a failing device outranks a slow one, which outranks a flaky
   * route, and the old health-report reasons (left the network, new address,
   * silent router) sit at the bottom.
   */
  _latReasons(m, all, silent, winKey) {
    const win = latWindow(winKey).phrase;
    const out = [];
    const add = (w, text, extra) => out.push({ w, text, ...extra });
    const lat = m.lat || {};
    const flags = new Set(lat.flags || []);
    const rt = lat.rt || null;
    const rx = lat.rx || null;
    const route = lat.route || null;
    const typical = rt && rt.n > 0 ? fmtMs(rt.p50) : null;
    const worst = rt && rt.n > 0 ? fmtMs(rt.max) : null;
    const speed = [typical && `Typically answers in ${typical}`, worst && `worst ${worst}`]
      .filter(Boolean).join(', ');
    const sent = rt ? num(rt.attempts) : null;
    const fail = rt ? num(rt.fail) : null;
    const counts = sent !== null && fail !== null ? `${fail} of ${sent} commands got no answer` : null;
    const path = this._latPath(m);

    if (flags.has('failing')) {
      add(90, counts ? `Commands are failing: ${counts}.` : 'Commands are failing.', { short: 'Not answering' });
    } else if (flags.has('unreliable')) {
      add(60, counts ? `Some commands fail: ${counts}.` : 'Some commands fail.', { short: 'Sometimes no answer' });
    }
    if (flags.has('slow')) add(80, `Slow to respond${speed ? `. ${speed}.` : '.'}`, { short: 'Slow to answer' });
    else if (flags.has('watch')) add(40, `Slow at times${speed ? `. ${speed}.` : '.'}`, { short: 'Slow at times' });
    const retried = rt ? num(rt.retried) : null;
    if (retried !== null && retried > 0 && sent !== null && (flags.has('failing') || flags.has('unreliable'))) {
      add(55, `Needed retries: ${retried} of ${sent} commands had to be sent again.`);
    }
    if (flags.has('slow_route')) {
      const via = lat.via ? all[lat.via] : null;
      const viaDev = lat.via ? this._dev(lat.via) : null;
      const viaName = (viaDev && viaDev.friendly_name) || lat.via;
      const vf = new Set((via && via.flags) || []);
      const vt = via && via.rt && via.rt.n > 0 ? fmtMs(via.rt.p50) : null;
      const what = m.mains ? 'Its messages' : 'Its reports';
      // The route record is the first source; when the slow relay is not on it, the
      // device that hands most of its messages to the coordinator is the cause.
      const onRoute = route && Array.isArray(route.relays) && route.relays.includes(lat.via);
      const hit = path && lat.via ? path.by.find((e) => e.ieee === lat.via) : null;
      const byLast = !!lat.via && !onRoute && !!hit && hit.share >= 0.5;
      if (!viaName) {
        add(50, `${what} travel through a slow relay.`, { short: 'Behind a slow relay' });
      } else {
        const tail = vf.has('failing') || vf.has('unreliable')
          ? 'which often fails to answer'
          : `which is slow${vt ? ` (typically ${vt})` : ''}`;
        add(50, byLast
          ? `${what} mostly reach the coordinator through ${viaName}, ${tail}.`
          : `${what} travel through ${viaName}, ${tail}.`, { short: 'Behind a slow relay' });
      }
    }
    if (flags.has('losing_reports')) {
      const rp = this._latReports(m);
      add(65, rp && rp.missed > 0
        ? `It is losing reports: ${rp.text}.` : 'It is losing some of its reports.',
      { kind: 'losing_reports', short: 'Loses reports' });
    }
    // Since the backend splits flags from notes, these three are only observations; an
    // older backend still sends them as flags, which keeps the earlier wording and tier.
    const notes = new Set(lat.notes || []);
    const seen = (k) => flags.has(k) || notes.has(k);
    const soft = (k) => notes.has(k) && !flags.has(k);
    if (seen('route_unstable')) {
      const ch = route ? num(route.changes) : null;
      const di = route ? num(route.discoveries) : null;
      const text = ch ? `Its route keeps changing: ${timesText(ch)} in ${win}.`
        : di ? `The coordinator keeps searching for a route to it: ${timesText(di)} in ${win}.`
          : 'Its route keeps changing.';
      add(35, text, { kind: 'route_unstable', note: soft('route_unstable'), short: 'Route keeps changing' });
    }
    if (seen('far')) {
      const n = path ? path.hops : null;
      add(45, `Its messages take ${n ? `${path.assumed ? 'about ' : ''}${n} hops` : 'many hops'} to arrive; `
        + 'each hop adds delay and a chance of loss.',
      { kind: 'far', note: soft('far'), short: path && path.hops ? `Far away, ${path.hops} hops` : 'Far away' });
    }
    // Coordinator telemetry (SMLIGHT ZeroStack): always observations, never faults.
    if (notes.has('link_retries')) {
      const z = lat.zs;
      add(34, z && num(z.sent) ? `${z.retried} of ${z.sent} messages to it had to be sent twice in ${win}.`
        : 'Messages to it often have to be sent twice.', { kind: 'link_retries', note: true, short: 'Weak link' });
    }
    if (notes.has('weak_signal')) {
      const mean = lat.zs && lat.zs.rssi ? num(lat.zs.rssi.mean) : null;
      add(33, mean !== null ? `Its link is weak: the coordinator hears its replies at ${Math.round(mean)} dBm on average.`
        : 'Its link is weak.', { kind: 'weak_signal', note: true, short: 'Weak link' });
    }
    if (notes.has('dup_repeats')) {
      const dup = lat.dup;
      const n = dup ? (num(dup.aps) || 0) + (num(dup.nwk) || 0) : 0;
      add(32, n ? `The coordinator turned away ${n} repeated copies of its messages in ${win}.`
        : 'The coordinator keeps turning away repeated copies of its messages.',
      { kind: 'dup_repeats', note: true, short: 'Repeats itself' });
    }
    if (notes.has('behind_weak_relay')) {
      const rel = lat.behind ? this._dev(lat.behind) : null;
      const rn = (rel && rel.friendly_name) || lat.behind;
      add(36, rn ? `Its messages travel through ${rn}, whose link to the coordinator is weak.`
        : 'Its messages travel through a relay whose link to the coordinator is weak.',
      { kind: 'behind_weak_relay', note: true, short: 'Behind a weak relay' });
    }
    if (seen('path_varies')) {
      if (soft('path_varies')) {
        const by = this._latArrivesBy(path);
        add(38, by ? `${by}.` : 'Its messages arrive by more than one relay.', { kind: 'path_varies', note: true });
      } else {
        const mix = path && path.by.length > 1 ? this._latBreakdown(path, 3) : null;
        add(38, `Its messages keep arriving by different relays${mix ? `: ${mix}` : ''}.`, { kind: 'path_varies' });
      }
    }
    if (flags.has('held_back')) {
      const debounce = m.dev && m.dev.option_values ? num(m.dev.option_values.debounce) : null;
      const hasOpt = !!m.dev && Array.isArray(m.dev.options)
        && m.dev.options.some((o) => o && o.property === 'debounce');
      const proc = rx && rx.z2m_proc_ms ? fmtMs(rx.z2m_proc_ms.p50) : null;
      if (debounce !== null && debounce > 0) {
        add(30, `Its reports are held back by its debounce setting (${debounce} s)`
          + `${proc ? `, so Zigbee2MQTT typically takes ${proc} to pass them on` : ''}.`, { short: 'Held back by a setting' });
      } else if (hasOpt) {
        add(30, `Zigbee2MQTT holds its reports back${proc ? ` (typically ${proc})` : ''}. Check its debounce setting.`,
          { short: 'Held back by a setting' });
      } else {
        add(30, `Zigbee2MQTT holds its reports back${proc ? ` (typically ${proc})` : ''}. Check this device's settings.`,
          { short: 'Held back by a setting' });
      }
    }
    const hc = m.hc;
    if (hc && (hc.leave_count || 0) > 0) {
      add(25, `Left and rejoined the network ${timesText(hc.leave_count)}.`, { short: 'Left and rejoined' });
    }
    if (hc && (hc.network_address_changes || 0) > 0) {
      add(20, `Changed network address ${timesText(hc.network_address_changes)}.`, { short: 'Changed address' });
    }
    if (silent) add(70, 'Router silent since the last health reset.', { short: 'Silent' });
    return out.sort((a, b) => b.w - a.w);
  }

  /**
   * Reports a device sent that never arrived, from the numbering on its own messages.
   * Null unless the backend says the count can be trusted (`reliable`), so a number is
   * only ever shown as a fact. Total = those that arrived plus those that did not.
   */
  _latReports(m) {
    const r = m.lat && m.lat.rx && m.lat.rx.reports;
    if (!r || r.reliable !== true || !this._latCap('seq')) return null;
    const counted = num(r.counted);
    const missed = num(r.missed);
    if (counted === null || missed === null) return null;
    const total = counted + missed;
    const raw = num(r.missed_pct) ?? (total ? (missed / total) * 100 : 0);
    const pct = String(Math.round(raw * 10) / 10);
    return {
      counted, missed, total,
      text: `${missed} of ${total} ${total === 1 ? 'report' : 'reports'} never arrived (${pct} %)`,
    };
  }

  /** "Arrives by two relays: A 52 %, B 48 %", or null when only one device delivers. */
  _latArrivesBy(p) {
    if (!p || p.by.length < 2) return null;
    const words = { 2: 'two', 3: 'three', 4: 'four' };
    const noun = p.by.some((e) => !e.ieee) ? 'paths' : 'relays';
    return `Arrives by ${words[p.by.length] || p.by.length} ${noun}: ${this._latBreakdown(p, 3)}`;
  }

  /**
   * Why a device's commands failed and what to try first: the most common failure kind,
   * plus a second one only when it makes up at least a third of the failures. Empty when
   * the device has no counted failures, or (unless `always`) is not flagged failing or
   * unreliable.
   */
  _latFailHelp(m, always) {
    const lat = m.lat || {};
    const errs = lat.rt && lat.rt.errors;
    if (!errs || typeof errs !== 'object') return [];
    const flags = new Set(lat.flags || []);
    if (!always && !flags.has('failing') && !flags.has('unreliable')) return [];
    const order = Object.keys(LAT_FAIL_HELP);
    const counts = {};
    let total = 0;
    Object.keys(errs).forEach((k) => {
      const n = num(errs[k]);
      if (!n || n <= 0) return;
      const key = LAT_FAIL_HELP[k] ? k : 'other';
      counts[key] = (counts[key] || 0) + n;
      total += n;
    });
    const kinds = Object.keys(counts)
      .sort((a, b) => (counts[b] - counts[a]) || (order.indexOf(a) - order.indexOf(b)));
    return kinds
      .filter((k, i) => i === 0 || (i === 1 && counts[k] * 3 >= total))
      .map((k) => ({
        kind: k,
        meaning: LAT_FAIL_HELP[k].meaning,
        advice: LAT_FAIL_HELP[k][m.mains ? 'mains' : 'battery'],
      }));
  }

  _latHelpHtml(help, cls) {
    return help.map((x) => `<div class="${cls}">${esc(`${x.meaning} ${x.advice}`)}</div>`).join('');
  }

  /** Typical or worst for one stat block, or null when it has no samples. */
  _latStat(o, k) {
    return o && (o.n === undefined || o.n > 0) ? num(o[k]) : null;
  }

  /** The Test now button, its progress and its results: its own patched box. */
  _latProgInner() {
    const L = this._lat;
    const T = L.test;
    if (!this._latSupported().ok || !this._latCap('probe')) return '';
    if (L.error && !L.data) return '';
    let prog = '';
    if (T.running || T.finished) {
      const good = T.results.filter((x) => !x.bad).length;
      const bad = T.results.length - good;
      let head;
      if (T.running) {
        head = T.cancel
          ? 'Stopping after the current device\u2026'
          : `Testing ${esc(T.current || '')}, ${Math.min(T.done + 1, T.total)} of ${T.total}`;
      } else if (T.error) {
        head = esc(T.error) + (T.done ? ` Tested ${T.done} of ${T.total} before that.` : '');
      } else if (T.stopped) {
        head = `Stopped after ${T.done} of ${T.total} devices.`;
      } else {
        head = `Tested ${T.done} ${T.done === 1 ? 'device' : 'devices'}: ${good} answered every time`
          + `${bad ? `, ${bad} had missing answers` : ''}.`;
      }
      if (!T.running && T.skipped) {
        head += ` ${T.skipped} offline ${T.skipped === 1 ? 'device was' : 'devices were'} skipped.`;
      }
      const bar = T.running
        ? `<div class="lat-prog-bar" role="progressbar" aria-label="Test progress" aria-valuemin="0"
            aria-valuemax="${T.total}" aria-valuenow="${T.done}"><div class="lat-prog-fill"
            style="width:${T.total ? Math.round((T.done / T.total) * 100) : 0}%"></div></div>`
        : '';
      const clear = T.running
        ? ''
        : '<ha-button appearance="plain" size="s" data-act="latclear" data-fk="clear">Clear</ha-button>';
      prog = `<div class="lat-prog" role="status" aria-live="polite">
          <div class="lat-prog-head"><span>${head}</span>${clear}</div>${bar}
          ${T.results.map((x) => `<div class="lres"><span class="lres-name">${esc(x.name)}</span><span
            class="lres-val${x.bad ? ' warn' : ''}">${esc(x.text)}</span></div>`).join('')}
        </div>`;
    }
    return prog;
  }

  /**
   * What the messages themselves did: how many hops they usually took and which device
   * handed them to the coordinator. It is read from every message, so it is preferred
   * over the route record. Null when the backend does not report it, so nothing is
   * ever shown as "0 hops" or as an empty relay.
   */
  _latPath(m) {
    const rx = m.lat && m.lat.rx;
    const hp = rx && rx.hops;
    if (!hp || !this._latCap('hops')) return null;
    const t = num(hp.typical);
    if (t === null || t < 1) return null;
    const by = (Array.isArray(rx.last_hop) ? rx.last_hop : [])
      .map((e) => ({ ieee: (e && e.ieee) || null, share: num(e && e.share) }))
      .filter((e) => e.share !== null && e.share > 0)
      .sort((a, b) => b.share - a.share)
      .map((e) => {
        const dev = e.ieee ? this._dev(e.ieee) : null;
        const known = dev ? dev.friendly_name : (/^0x[0-9a-f]+$/i.test(e.ieee || '') ? e.ieee : 'an unknown device');
        return { ...e, name: e.ieee ? known : null };
      });
    return { hops: Math.round(t), min: num(hp.min), max: num(hp.max), assumed: !!hp.assumed, by };
  }

  /** "Direct to the coordinator", or "Usually 3 hops, delivered by Hall plug and 2 others". */
  _latPathText(p, all, withTimes, leadOnly) {
    if (!p) return null;
    if (p.hops <= 1) return 'Direct to the coordinator';
    const lead = `${p.assumed ? 'About' : 'Usually'} ${p.hops} hops`;
    if (leadOnly) return lead;
    const main = p.by.find((e) => e.ieee);
    if (!main) return lead;
    const r = withTimes && all[main.ieee] && all[main.ieee].rt;
    const t = r && r.n > 0 ? fmtMs(r.p50) : null;
    const others = p.by.length - 1;
    return `${lead}, delivered by ${main.name}${t ? ` (${t})` : ''}${
      others > 0 ? ` and ${others} other${others === 1 ? '' : 's'}` : ''}`;
  }

  /** "Hall plug 80 %, Kitchen plug 20 %": who delivers the messages, largest share first. */
  _latBreakdown(p, limit) {
    const items = p.by.map((e) => `${e.ieee ? e.name : 'Direct'} ${Math.round(e.share * 100)} %`);
    const shown = limit ? items.slice(0, limit) : items;
    const rest = items.length - shown.length;
    return `${shown.join(', ')}${rest > 0 ? ` and ${rest} more` : ''}`;
  }

  /** Typical hops: measured from the messages, else the route record, else unknown. */
  _latHops(m) {
    const p = this._latPath(m);
    if (p) return p.hops;
    return num(m.lat && m.lat.route && m.lat.route.hops);
  }

  _latBackground(model) {
    const L = this._lat;
    const cfg = model.data && model.data.config;
    if (!model.sup.ok || !cfg || !this._latCap('probe')) return '';
    return `<div class="lat-bg"><div class="ctl">
        <div class="ctl-info"><div class="ctl-name">Background checks</div>
        <div class="ctl-state">Sends a tiny check to each mains-powered device ${esc(
          latEvery(cfg.interval))}, so slow or failing devices show up without you testing.</div></div>
        <ha-control-switch data-latbg aria-label="Background checks"${L.bgBusy ? ' disabled' : ''}></ha-control-switch>
      </div>${L.bgError
        ? `<div class="lat-alerts"><ha-alert alert-type="error">${esc(L.bgError)}</ha-alert></div>`
        : ''}</div>`;
  }

  /** Switch for the SMLIGHT ZeroStack readings; offered only when the extension knows the feature. */
  _latTelemetry(model) {
    const L = this._lat;
    const cfg = model.data && model.data.config;
    const caps = model.data && model.data.caps;
    if (!model.sup.ok || !cfg || !caps || caps.zs === undefined) return '';
    const on = !!cfg.zs_telemetry;
    const states = {
      on: 'On. Each device shows its signal at the coordinator, its retries and its route.',
      starting: 'Starting\u2026',
      unsupported: 'Not available: this coordinator is not running SMLIGHT ZeroStack.',
      refused: 'Stopped: the coordinator answered in an unexpected way and was put back to normal. Restart Zigbee2MQTT to try again.',
      error: 'Not working: the coordinator did not answer as expected. Nothing was left changed on it.',
    };
    const text = !on
      ? 'Reads signal strength, retries and the route from an SMLIGHT coordinator running ZeroStack. Off until you switch it on.'
      : caps.zs === 'off' ? states.starting : (states[caps.zs] || states.on);
    return `<div class="lat-bg"><div class="ctl">
        <div class="ctl-info"><div class="ctl-name">Coordinator telemetry (ZeroStack)</div>
        <div class="ctl-state">${esc(text)}</div></div>
        <ha-control-switch data-latzs aria-label="Coordinator telemetry (ZeroStack)"${L.zsBusy ? ' disabled' : ''}></ha-control-switch>
      </div>${L.zsError
        ? `<div class="lat-alerts"><ha-alert alert-type="error">${esc(L.zsError)}</ha-alert></div>`
        : ''}</div>`;
  }

  /** What the coordinator itself knows about a device, one plain line each; nothing when it knows nothing. */
  /** Replace one box's markup, keeping keyboard focus on the same control. */
  _latPatch(id, html, memo) {
    const r = this.shadowRoot;
    if (!r || html === this[memo]) return;
    const box = r.getElementById(id);
    if (!box) return;
    this[memo] = html;
    const ae = r.activeElement;
    const key = ae && ae.dataset ? ae.dataset.fk : null;
    let sel = null;
    try {
      if (key && ae.selectionStart !== undefined && ae.selectionStart !== null) {
        sel = [ae.selectionStart, ae.selectionEnd];
      }
    } catch (_) {
      sel = null; // inputs without a selection range throw on read
    }
    box.innerHTML = html;
    this._hydrate();
    if (key) {
      const again = Array.from(r.querySelectorAll('[data-fk]')).find((e) => e.dataset.fk === key);
      if (again && again.focus) {
        again.focus();
        if (sel && again.setSelectionRange) again.setSelectionRange(sel[0], sel[1]);
      }
    }
  }

  /** Fold state and the background switch; once per element, so a patch is cheap. */
  _wireLatency(root) {
    const r = root || this.shadowRoot;
    if (!r) return;
    Array.from(r.querySelectorAll('[data-dg]')).forEach((el) => {
      if (el._z2mLat) return;
      el._z2mLat = true;
      const open = () => this._diagLayerOpen({ kind: 'device', ieee: el.dataset.dg });
      el.addEventListener('click', open);
      if (el.tagName === 'BUTTON') return; // native buttons already activate on Enter and Space
      el.addEventListener('keydown', (ev) => {
        if (ev.key !== 'Enter' && ev.key !== ' ') return;
        ev.preventDefault();
        open();
      });
    });
    Array.from(r.querySelectorAll('[data-dgq]')).forEach((el) => {
      if (el._z2mLat) return;
      el._z2mLat = true;
      el.addEventListener('input', () => this._diagSetQuery(el.value));
      el.addEventListener('keydown', (ev) => {
        if (ev.key === 'Escape' && el.value) {
          ev.stopPropagation();
          this._diagSetQuery('', el);
        }
      });
    });
    Array.from(r.querySelectorAll('[data-latbg]')).forEach((el) => {
      const cfg = this._lat.data && this._lat.data.config;
      if (cfg) el.checked = !!cfg.background;
      if (el._z2mLat) return;
      el._z2mLat = true;
      el.addEventListener('change', () => this._latSetBackground(!!el.checked));
    });
    Array.from(r.querySelectorAll('[data-latzs]')).forEach((el) => {
      const cfg = this._lat.data && this._lat.data.config;
      if (cfg) el.checked = !!cfg.zs_telemetry;
      if (el._z2mLat) return;
      el._z2mLat = true;
      el.addEventListener('change', () => this._latSetTelemetry(!!el.checked));
    });
    Array.from(r.querySelectorAll('[data-latfold]')).forEach((el) => {
      if (el._z2mLat) return;
      el._z2mLat = true;
      const key = el.dataset.latfold;
      el.addEventListener('toggle', () => {
        this._lat.open[key] = !!el.open;
      });
    });
  }

  _latSetWindow(key) {
    const L = this._lat;
    if (!LAT_WINDOWS.some((w) => w.key === key) || key === L.window) return;
    L.window = key;
    L.error = null;
    this._loadLatency();
    if (this._view.name === 'device') this._loadLatencyDevice();
    this._syncMesh();
    this._syncLatDevice();
  }

  async _latSetBackground(on) {
    const L = this._lat;
    if (L.bgBusy || !L.data || !L.data.config) return;
    const prev = !!L.data.config.background;
    L.bgBusy = true;
    L.bgError = null;
    L.data.config = { ...L.data.config, background: on };
    this._syncMesh();
    try {
      const res = await this._call('z2m/latency/config', { background: on });
      if (res && res.config && L.data) L.data.config = res.config;
    } catch (err) {
      if (L.data) L.data.config = { ...L.data.config, background: prev };
      L.bgError = this._feedMessage(err, 'Could not change background checks.');
    }
    L.bgBusy = false;
    this._syncMesh();
  }

  async _latSetTelemetry(on) {
    const L = this._lat;
    if (L.zsBusy || !L.data || !L.data.config) return;
    const prev = !!L.data.config.zs_telemetry;
    L.zsBusy = true;
    L.zsError = null;
    L.data.config = { ...L.data.config, zs_telemetry: on };
    this._syncMesh();
    try {
      const res = await this._call('z2m/latency/config', { zs_telemetry: on });
      if (res && res.config && L.data) L.data.config = res.config;
    } catch (err) {
      if (L.data) L.data.config = { ...L.data.config, zs_telemetry: prev };
      L.zsError = this._feedMessage(err, 'Could not change coordinator telemetry.');
    }
    L.zsBusy = false;
    this._syncMesh();
  }

  /** Answered n of m, median of the answers: one line per tested device. */
  _latPingSummary(results) {
    const list = Array.isArray(results) ? results : [];
    const ok = list.filter((x) => x && x.ok && num(x.ms) !== null)
      .map((x) => Number(x.ms)).sort((a, b) => a - b);
    const n = list.length;
    const mid = ok.length
      ? (ok.length % 2 ? ok[(ok.length - 1) / 2] : (ok[ok.length / 2 - 1] + ok[ok.length / 2]) / 2)
      : null;
    if (!n) return { text: 'No result', bad: true };
    if (!ok.length) return { text: 'No answer', bad: true };
    if (ok.length < n) {
      return { text: `${ok.length} of ${n} answered, typically ${fmtMs(mid)}`, bad: true };
    }
    return { text: `${fmtMs(mid)} typical`, bad: false };
  }

  /** Test now: every online mains-powered device, strictly one after another. */
  async _latRunTest() {
    const L = this._lat;
    if (L.test.running) return;
    const eligible = this._devices.filter(
      (x) => x.type === 'Router' && !x.disabled && x.interview_completed !== false
    );
    const targets = eligible.filter((x) => x.availability !== 'offline');
    const T = this._newLatTest();
    L.test = T;
    T.running = true;
    T.total = targets.length;
    T.skipped = eligible.length - targets.length;
    if (!targets.length) {
      T.running = false;
      T.finished = true;
      T.error = 'No mains-powered device is online to test.';
      this._syncLatProg();
      return;
    }
    for (const dev of targets) {
      if (T.cancel || L.test !== T || this._view.name !== 'diagnostics') break;
      T.current = dev.friendly_name || dev.ieee_address;
      this._syncLatProg();
      try {
        const res = await this._call('z2m/latency/probe', { device: dev.ieee_address, count: 3 });
        const s = this._latPingSummary(Array.isArray(res) ? res : res && res.results);
        T.results.push({ name: T.current, text: s.text, bad: s.bad });
      } catch (err) {
        if (this._latMissing(err) || (err && err.code === 'unauthorized')) {
          T.error = this._latMissing(err)
            ? 'This version of the integration cannot run tests yet.'
            : this._feedMessage(err, 'Testing needs an administrator account.');
          break;
        }
        T.results.push({ name: T.current, text: 'Could not be tested', bad: true });
      }
      T.done += 1;
      this._syncLatProg();
    }
    T.running = false;
    T.finished = true;
    T.stopped = T.cancel || (!T.error && T.done < T.total);
    this._syncLatProg();
    if (L.test === T) this._loadLatency();
  }

  /* ------------------------------------------------- device page: responsiveness */

  _latDevEnter() {
    const L = this._lat;
    const ieee = this._view.ieee;
    if (L.dev.ieee !== ieee) {
      this._latWakeStop();
      L.dev = this._newLatDev(ieee);
    }
    if (!L.loading && (!L.loaded || Date.now() - (L.at || 0) > 30000)) this._loadLatency();
    const V = L.dev;
    if (!V.loading && !V.loaded) this._loadLatencyDevice();
  }

  async _loadLatencyDevice() {
    const L = this._lat;
    const V = L.dev;
    const ieee = V.ieee;
    if (!ieee) return;
    if (V.loading) {
      V.again = true;
      return;
    }
    V.loading = true;
    V.error = null;
    const win = L.window;
    if (!V.data || V.window !== win) this._syncLatDevice();
    try {
      V.data = (await this._call('z2m/latency/device', { device: ieee, window: win })) || null;
      V.window = win;
      V.missing = false;
    } catch (err) {
      if (this._latMissing(err)) {
        V.missing = true;
        V.data = null;
      } else {
        V.error = this._feedMessage(err, 'Could not read the response times.');
      }
    }
    V.loading = false;
    V.loaded = true;
    if (L.dev !== V) return undefined;
    if (V.again || win !== L.window) {
      V.again = false;
      return this._loadLatencyDevice();
    }
    return this._syncLatDevice();
  }

  async _latRunDevTest(ieee) {
    const L = this._lat;
    const V = L.dev;
    if (!ieee || V.ieee !== ieee || V.test.running) return;
    // One message per request, so each answer shows the moment it arrives; a ticker keeps
    // the "waiting N s" line honest while an answer is slow.
    const T = { running: true, total: 3, results: [], error: null, sentAt: Date.now() };
    V.test = T;
    this._syncLatDevice();
    clearInterval(this._devTestTick);
    this._devTestTick = setInterval(() => {
      if (V.test === T && T.running && L.dev === V) this._syncLatDevice();
      else clearInterval(this._devTestTick);
    }, 1000);
    try {
      for (let i = 0; i < T.total; i += 1) {
        T.sentAt = Date.now();
        const scan = this._diagScanning();
        const res = await this._call('z2m/latency/probe', { device: ieee, count: 1 });
        const got = Array.isArray(res) ? res : (res && res.results) || [];
        T.results.push({
          ...(got[0] || { ok: false, error: 'other' }),
          waited_ms: res && !Array.isArray(res) ? num(res.waited_ms) : null,
          total_ms: Date.now() - T.sentAt,
          scan: scan || this._diagScanning(),
        });
        if (L.dev !== V || V.test !== T) return;
        this._syncLatDevice();
      }
    } catch (err) {
      T.error = this._latMissing(err)
        ? 'This version of the integration cannot run tests yet.'
        : this._feedMessage(err, 'The test could not run.');
    } finally {
      clearInterval(this._devTestTick);
      T.running = false;
    }
    if (L.dev !== V || V.test !== T) return;
    this._syncLatDevice();
    this._loadLatencyDevice();
    this._loadLatency();
  }

  /** "42 s" or "1 min 12 s". */
  _latElapsed(sec) {
    const s = Math.max(0, Math.floor(sec));
    return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
  }

  /** "10 minutes" for a whole number of minutes, else seconds. */
  _latSpan(sec) {
    const m = sec / 60;
    return Number.isInteger(m) ? `${m} ${m === 1 ? 'minute' : 'minutes'}` : `${sec} seconds`;
  }

  /**
   * The wake-up test, for a sleeping device. Nothing is sent when it is started: the
   * backend waits for the device to report on its own, asks it a tiny question each time
   * (at most three), and stops by itself. Leaving the page or pressing Cancel drops the
   * subscription, which cancels it. Only one test can run on the whole network; the
   * backend's refusal is shown as it is worded.
   */
  _latWakeInner(data) {
    const W = this._lat.dev.wake;
    const busy = !!W && (W.state === 'arming' || W.state === 'waiting');
    const out = ['<div class="lsub">Wake-up test</div>'];
    const stored = data && data.wake;
    if (stored && num(stored.n) > 0) {
      const tile = (v, label, extra) => (fmtMs(v)
        ? `<div class="sens"><div class="sens-v">${esc(fmtMs(v))}</div><div class="sens-l">${label}</div>${
          extra ? `<div class="sens-t">${esc(extra)}</div>` : ''}</div>` : '');
      const at = num(stored.last_at);
      const when = at ? this._age(new Date(at * 1000).toISOString()) : '';
      out.push(`<div class="sens-grid">${tile(stored.p50, 'Typical answer')}${tile(stored.max, 'Worst answer')}${
        tile(stored.last, 'Latest answer', when)}</div>`);
      if (num(stored.fail) > 0) {
        out.push(`<div class="lat-line quiet">It gave no answer ${timesText(num(stored.fail))} when asked.</div>`);
      }
      out.push(`<div class="note">These times include the short wait until a sleeping device collects the
        question, so they are not comparable with mains devices.</div>`);
    }
    out.push(`<div class="lat-act"><ha-button appearance="filled" size="m" class="lat-primary" data-act="latwake"
      data-fk="wake"${busy ? ' disabled' : ''}>Test when it next reports</ha-button>${
      busy ? `<ha-button appearance="plain" size="m" data-act="latwakecancel" data-fk="wakecancel">Cancel</ha-button>` : ''}</div>`);
    out.push(`<div class="note">Nothing is sent now. The next time this device reports on its own it is asked one
      tiny question and the answer is timed, up to three times, then the test stops by itself.</div>`);
    if (W && W.error && W.state !== 'done') {
      out.push(`<div class="lat-alerts"><ha-alert alert-type="error">${esc(W.error)}</ha-alert></div>`);
    }
    if (W && W.state === 'arming') out.push('<div class="lat-line">Starting\u2026</div>');
    if (W && W.state === 'waiting') {
      const secs = (Date.now() - W.armedAt) / 1000;
      out.push(`<div class="lat-line">Waiting for the device to report on its own, for up to ${esc(this._latSpan(W.waitS))}:
        <span data-wake-elapsed>${esc(this._latElapsed(secs))}</span> so far.</div>`);
    }
    if (W && W.samples.length) {
      out.push(`<ol class="lpings" aria-live="polite">${W.samples.map((x) => {
        const ok = x.ok && fmtMs(x.ms);
        const text = ok ? `Answered in ${fmtMs(x.ms)}` : x.error === 'other' ? 'Did not get through' : 'No answer';
        return `<li${ok ? '' : ' class="warn"'}>${esc(text)}</li>`;
      }).join('')}</ol>`);
    }
    if (W && W.state === 'done') out.push(`<div class="lat-line">${esc(this._latWakeEndText(W))}</div>`);
    return out.join('');
  }

  _latWakeEndText(W) {
    const n = W.samples.length;
    const ok = W.samples.filter((x) => x.ok && fmtMs(x.ms));
    switch (W.reason) {
      case 'complete': {
        if (!n) return 'Finished.';
        const ms = ok.map((x) => x.ms).sort((a, b) => a - b);
        const half = ms.length / 2;
        const med = ms.length % 2 ? ms[(ms.length - 1) / 2] : (ms[half - 1] + ms[half]) / 2;
        const mid = ms.length ? fmtMs(med) : null;
        if (ok.length === n) {
          return n === 1 ? `Finished. It answered in ${mid}.` : `Finished. It answered all ${n} questions, typically ${mid}.`;
        }
        return ok.length
          ? `Finished. It answered ${ok.length} of ${n} questions, typically ${mid}.`
          : `Finished. It did not answer ${n === 1 ? 'the question' : `any of the ${n} questions`}.`;
      }
      case 'deadline': {
        const span = this._latSpan(W.waitS || 600);
        return n
          ? `It did not report often enough in ${span}; here is what was measured.`
          : `It did not report in ${span}, so nothing could be measured.`;
      }
      case 'cancelled':
        return n ? 'The test was cancelled; here is what was measured.' : 'The test was cancelled.';
      case 'no_answer':
        return 'It does not listen after reporting, so it cannot be timed this way.';
      case 'left':
        return 'The device left the network, so the test stopped.';
      case 'error':
        return W.error || 'The test stopped because Zigbee2MQTT stopped reporting on it.';
      default:
        return 'The test ended.';
    }
  }

  _latWakeStart(ieee) {
    const V = this._lat.dev;
    if (!ieee || V.ieee !== ieee) return;
    if (V.wake && (V.wake.state === 'arming' || V.wake.state === 'waiting')) return;
    const W = { state: 'arming', samples: [], reason: null, error: null, armedAt: null, waitS: null };
    V.wake = W;
    this._syncLatDevice();
    const pending = this._sub('wake', { type: 'z2m/latency/wake_test', device: ieee },
      (ev) => this._latWakeEvent(V, W, ev));
    pending.catch((err) => {
      if (this._subs.wake === pending) delete this._subs.wake;
      if (V.wake !== W) return;
      V.wake = {
        state: 'idle', samples: [], reason: null, waitS: null, armedAt: null,
        error: this._latMissing(err)
          ? 'This version of the integration cannot run this test yet.'
          : this._feedMessage(err, 'The test could not start.'),
      };
      this._syncLatDevice();
    });
  }

  _latWakeEvent(V, W, ev) {
    if (!ev || V.wake !== W || this._lat.dev !== V) return;
    if (ev.type === 'armed') {
      W.state = 'waiting';
      W.armedAt = Date.now();
      W.waitS = num(ev.wait_s) || 600;
      this._latWakeTimer();
    } else if (ev.type === 'sample') {
      if (W.state === 'arming') {
        W.state = 'waiting';
        W.armedAt = Date.now();
        this._latWakeTimer();
      }
      W.samples.push({ ok: ev.ok === true, ms: num(ev.ms), error: ev.error || null });
    } else if (ev.type === 'done') {
      if (Array.isArray(ev.results) && ev.results.length >= W.samples.length) {
        W.samples = ev.results.map((x) => ({ ok: !!(x && x.ok), ms: num(x && x.ms), error: (x && x.error) || null }));
      }
      this._latWakeEnd(V, W, ev.reason || 'complete');
      return;
    } else if (ev.type === 'error') {
      W.error = ev.message || null;
      this._latWakeEnd(V, W, 'error');
      return;
    }
    this._syncLatDevice();
  }

  /** The test is over (finished, cancelled or failed): free the slot and re-read the numbers. */
  _latWakeEnd(V, W, reason) {
    W.state = 'done';
    W.reason = reason;
    this._latWakeStop();
    this._syncLatDevice();
    this._loadLatencyDevice();
    this._loadLatency();
  }

  _latWakeCancel() {
    const V = this._lat.dev;
    const W = V.wake;
    if (!W || (W.state !== 'arming' && W.state !== 'waiting')) return;
    this._latWakeEnd(V, W, 'cancelled');
  }

  /** Stop the clock and drop the subscription (which cancels a test that is still armed). */
  _latWakeStop() {
    clearInterval(this._wakeTimer);
    this._wakeTimer = null;
    this._unsub('wake');
  }

  /** Once a second, only the elapsed time changes, so a click on Cancel is never swallowed by a redraw. */
  _latWakeTimer() {
    clearInterval(this._wakeTimer);
    this._wakeTimer = setInterval(() => {
      const W = this._lat.dev.wake;
      const el = this.shadowRoot && this.shadowRoot.querySelector('[data-wake-elapsed]');
      if (el && W && W.armedAt) el.textContent = this._latElapsed((Date.now() - W.armedAt) / 1000);
    }, 1000);
  }

  _latDeviceCard(d) {
    const inner = this._latDevInner(d);
    this._lastLatDev = inner;
    return `<ha-card class="nav-card"><div id="latbox">${inner}</div></ha-card>`;
  }

  _syncLatDevice() {
    if (this._view.name === 'diagnostics') {
      this._diagLayerPaint();
      return;
    }
    if (this._view.name !== 'device') return;
    const d = this._dev(this._view.ieee);
    if (!d) return;
    this._latPatch('latbox', this._latDevInner(d), '_lastLatDev');
  }

  /** One test message, as the person sees it. */
  _latPingText(x) {
    if (x && x.ok && fmtMs(x.ms)) return { text: fmtMs(x.ms), bad: false };
    if (!x || x.error === 'timeout' || !x.error) return { text: 'No answer', bad: true };
    return { text: `Failed: ${LAT_ERRORS[x.error] || 'something went wrong'}`, bad: true };
  }

  _latDevInner(d) {
    const L = this._lat;
    const V = L.dev;
    const sup = this._latSupported();
    const header = '<div class="card-header">Responsiveness</div>';
    if (!sup.ok || V.missing) {
      return `${header}<div class="lat-alerts"><ha-alert alert-type="info" title="Response times are not available">${
        esc(sup.ok ? LAT_MISSING : sup.reason)}</ha-alert></div>`;
    }
    const mains = d.type === 'Router';
    const win = latWindow(L.window);
    const data = V.data;
    const parts = [header, this._dgWin(true)];
    parts.push(`<div class="lat-when">${esc(
      V.loading && (!data || V.window !== L.window)
        ? `Updating the numbers for ${win.phrase}\u2026`
        : `Numbers cover ${win.phrase}.`)}</div>`);
    if (V.error) {
      parts.push(`<div class="lat-alerts"><ha-alert alert-type="error">${esc(V.error)}<ha-button
        slot="action" appearance="plain" size="s" data-act="latretry" data-fk="retry">Try again</ha-button></ha-alert></div>`);
    }
    if (data) {
      const model = this._latModel();
      const env = this._diag.mesh;
      const hc = env && env.health && env.health.devices ? env.health.devices[d.ieee_address] : null;
      const cells = data.timeline && data.timeline.cells ? data.timeline.cells : null;
      const m = this._latItem(d.ieee_address, data, model.all, hc || null, model.h, cells);
      parts.push(this._diagPaneBody(m, model, true));
      if (this._latCap('round_trips')) parts.push(this._latChart(data.series, L.window));
      if (!mains && !(d.type === 'EndDevice' && L.data && L.data.caps && L.data.caps.wake === true)) {
        parts.push(`<div class="note">This device runs on a battery and sleeps most of the time, so it cannot
          answer a test on demand: a test would only measure when it next wakes up. The numbers above come from
          what it sends by itself and from the routers it talks through.</div>`);
      }
    } else if (!V.error) {
      parts.push(`<div class="note">${V.loading ? 'Reading response times\u2026' : 'No response times yet.'}</div>`);
    }
    return parts.join('');
  }

  /** Typical (solid) and worst (dashed) over time, failures as red dots; log scale. */
  _latChart(series, winKey) {
    const pts = (Array.isArray(series) ? series : [])
      .map((p) => ({
        t: num(p && p.t), n: num(p && p.n) || 0, fail: num(p && p.fail) || 0,
        p50: num(p && p.p50), max: num(p && p.max),
      }))
      .filter((p) => p.t !== null && (p.n > 0 || p.fail > 0));
    if (!pts.length) return '';
    const win = latWindow(winKey);
    const W = 300;
    const H = 104;
    const left = 40;
    const right = 8;
    const topPad = 8;
    const bottom = 20;
    const t1 = Date.now() / 1000;
    const t0 = t1 - win.sec;
    const x = (t) => left + Math.min(1, Math.max(0, (t - t0) / win.sec)) * (W - left - right);
    const vals = pts.flatMap((p) => [p.p50, p.max]).filter((v) => v !== null);
    const lo = 10;
    const peak = Math.max(0, ...vals);
    const top = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000]
      .find((v) => v >= peak) || 100000;
    const span = Math.log10(top) - Math.log10(lo);
    const y = (v) => topPad + (1 - (Math.log10(Math.max(v, lo)) - Math.log10(lo)) / span)
      * (H - topPad - bottom);
    const ticks = [lo, 100, 1000, 10000, 100000].filter((v) => v <= top);
    if (!ticks.includes(top)) ticks.push(top);
    const f1 = (n) => n.toFixed(1);
    const line = (key) => pts.filter((p) => p[key] !== null)
      .map((p) => `${f1(x(p.t))},${f1(y(p[key]))}`).join(' ');
    const p50s = pts.map((p) => p.p50).filter((v) => v !== null);
    const fails = pts.reduce((a, p) => a + p.fail, 0);
    const worst = Math.max(0, ...pts.map((p) => p.max).filter((v) => v !== null));
    const alt = p50s.length
      ? `Response time over ${win.phrase}: typically ${fmtMs(Math.min(...p50s))}${
        Math.min(...p50s) !== Math.max(...p50s) ? ` to ${fmtMs(Math.max(...p50s))}` : ''}, worst ${fmtMs(worst)}${
        fails ? `, ${fails} ${fails === 1 ? 'command' : 'commands'} got no answer` : ''}.`
      : `No command was answered over ${win.phrase}: ${fails} got no answer.`;
    return `<div class="lchart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(alt)}">
        ${ticks.map((v) => `<line class="lc-grid" x1="${left}" x2="${W - right}" y1="${f1(y(v))}" y2="${f1(y(v))}"/>
          <text class="lc-txt" x="${left - 4}" y="${f1(y(v) + 3)}" text-anchor="end">${esc(fmtMs(v))}</text>`).join('')}
        <polyline class="lc-max" points="${line('max')}"/>
        <polyline class="lc-p50" points="${line('p50')}"/>
        ${pts.filter((p) => p.p50 !== null).map((p) => `<circle class="lc-dot" cx="${f1(x(p.t))}" cy="${f1(y(p.p50))}" r="2"/>`).join('')}
        ${pts.filter((p) => p.fail > 0).map((p) => `<circle class="lc-fail" cx="${f1(x(p.t))}" cy="${H - bottom}" r="3"/>`).join('')}
        <text class="lc-txt" x="${left}" y="${H - 4}">${esc(win.ago)}</text>
        <text class="lc-txt" x="${W - right}" y="${H - 4}" text-anchor="end">now</text>
      </svg><div class="lchart-key">Solid line: typical. Dashed line: worst. Red dots: commands that got no answer.</div></div>`;
  }

  /* ------------------------------------------------------ channel energy scan */

  async _loadScans() {
    const d = this._diag;
    try {
      const res = await this._call('z2m/energy_scan/list');
      const at = (x) => Date.parse(x.started_at) || 0;
      d.scans = ((res && res.scans) || []).slice().sort((a, b) => at(b) - at(a));
      d.scansError = null;
    } catch (err) {
      d.scansError = this._feedMessage(err, 'Could not read the saved scans');
    }
    d.scansLoaded = true;
    if (this._view.name === 'diagnostics') this._render();
  }

  _energySelected() {
    const scans = this._diag.scans || [];
    if (!scans.length) return null;
    return scans.find((x) => x.id === this._diag.scanSel) || scans[0];
  }

  _scanDate(scan) {
    const t = Date.parse(scan.started_at);
    if (!Number.isFinite(t)) return String(scan.started_at || '');
    return new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }

  _energyCard() {
    const d = this._diag;
    const s = d.scan;
    const scans = d.scans || [];
    const sel = this._energySelected();

    const header = `<div class="card-header">Channel energy scan${
      s.running
        ? ''
        : `<span class="header-actions"><ha-button appearance="filled" size="s"
             data-act="escan">Scan now</ha-button></span>`
    }</div>`;

    // The two-step confirm lives in the card itself: pressing Scan now only turns
    // this warning on, and nothing touches Zigbee2MQTT until it is accepted.
    const confirmBlock =
      s.confirm && !s.running
        ? `<div class="card-content"><ha-alert alert-type="warning" title="Zigbee2MQTT will be stopped">
             Devices stay paired but will not respond while the radio listens, about two
             minutes in total. Zigbee2MQTT restarts by itself afterwards.
           </ha-alert></div>
           <div class="actions">
             <ha-button appearance="plain" size="s" data-act="escancancel">Cancel</ha-button>
             <ha-button appearance="filled" size="s" data-act="escango">Stop and scan</ha-button>
           </div>`
        : '';

    let progress = '';
    if (s.running) {
      const order = { idle: 0, stopping: 0, scanning: 1, restarting: 2, done: 3, error: 3 };
      const at = order[s.stage] === undefined ? 0 : order[s.stage];
      const steps = ['Stopping Zigbee2MQTT', 'Scanning 16 channels', 'Restarting Zigbee2MQTT']
        .map((label, i) => {
          const state = i < at ? 'done' : i === at ? 'active' : 'todo';
          const mark =
            state === 'active'
              ? '<ha-spinner size="small"></ha-spinner>'
              : state === 'done'
                ? icon(MDI.check, '')
                : '<span class="scan-dot"></span>';
          return `<div class="scan-step ${state}">${mark}<span>${label}</span></div>`;
        })
        .join('');
      progress = `<div class="scan-steps">${steps}</div>${
        s.detail ? `<div class="note">${esc(s.detail)}</div>` : ''
      }`;
    }

    const errorBlock = s.error
      ? `<div class="card-content"><ha-alert alert-type="error">${esc(s.error)}</ha-alert></div>`
      : '';

    const newest = scans[0];
    const viewingOld = !!(sel && newest && sel.id !== newest.id);
    const chartBlock = sel
      ? `${
          viewingOld
            ? `<div class="devchips"><span class="chip2">Viewing scan from ${esc(
                this._scanDate(sel)
              )}</span></div>`
            : ''
        }${this._energyChart(sel)}<div class="note">${esc(this._energySummary(sel))}</div>`
      : '';

    const historyRows = scans
      .map((x) =>
        row({
          icon: MDI.radar,
          headline: esc(this._scanDate(x)),
          text: esc(this._age(x.started_at)),
          data: ` data-scan="${esc(x.id)}"`,
          tap: true,
          end: `${
            sel && sel.id === x.id ? '<span slot="end" class="chip">shown</span>' : ''
          }<ha-icon-button slot="end" data-act="scandel" data-scanid="${esc(x.id)}"
              data-path="${MDI.remove}" data-label="Delete scan"></ha-icon-button>`,
        })
      )
      .join('');
    const history = d.scansError
      ? `<div class="card-content"><ha-alert alert-type="error">${esc(d.scansError)}</ha-alert></div>`
      : !d.scansLoaded
        ? '<div class="note">Reading saved scans\u2026</div>'
        : scans.length
          ? `<div class="ota-group">Saved scans</div>${list(historyRows)}`
          : '<div class="note">No scans yet.</div>';

    return `<ha-card class="nav-card">${header}
        <div class="note">Measures RF noise on all 16 Zigbee channels; Zigbee2MQTT is
        stopped for about two minutes while the radio listens.</div>
        ${errorBlock}${confirmBlock}${progress}${chartBlock}${history}
      </ha-card>`;
  }

  /**
   * The scan as an inline SVG bar chart: channels 11-26 across, energy 0-100 up.
   * Colours and text ride the theme's own variables, so dark mode needs nothing.
   */
  _energyChart(scan) {
    const W = 660;
    const H = 250;
    const padL = 12;
    const padR = 12;
    const padT = 34;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const slot = plotW / 16;
    const barW = Math.min(30, slot - 8);
    const parts = [];
    for (let i = 0; i < 16; i += 1) {
      const ch = 11 + i;
      const raw = Number((scan.energy || {})[String(ch)]);
      const v = Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : 0;
      const barH = (v / 100) * plotH;
      const x = padL + i * slot + (slot - barW) / 2;
      const y = padT + plotH - barH;
      const mid = (x + barW / 2).toFixed(1);
      const fill =
        v <= 25
          ? 'var(--success-color, #4caf50)'
          : v <= 50
            ? 'var(--warning-color, #ff9800)'
            : 'var(--error-color, #f44336)';
      const inUse = Number(scan.channel) === ch;
      parts.push(
        `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(
          barH,
          1
        ).toFixed(1)}" rx="3" fill="${fill}"${
          inUse ? ' stroke="var(--primary-color)" stroke-width="2"' : ''
        }></rect>`,
        `<text class="ec-val" x="${mid}" y="${(y - 5).toFixed(1)}" text-anchor="middle">${Math.round(
          v
        )}</text>`,
        `<text class="ec-ch" x="${mid}" y="${H - 8}" text-anchor="middle">${ch}</text>`
      );
      if (inUse) {
        parts.push(
          `<text class="ec-use" x="${mid}" y="${(y - 18).toFixed(1)}" text-anchor="middle">in use</text>`
        );
      }
    }
    const base = (padT + plotH).toFixed(1);
    return `<div class="echart"><svg viewBox="0 0 ${W} ${H}" role="img"
        aria-label="Energy per Zigbee channel, 0 to 100">
        <line x1="${padL}" y1="${base}" x2="${W - padR}" y2="${base}"
          stroke="var(--secondary-text-color)" stroke-width="1"></line>
        ${parts.join('')}
      </svg></div>`;
  }

  _energySummary(scan) {
    let min = null;
    let max = null;
    for (let ch = 11; ch <= 26; ch += 1) {
      const v = Number((scan.energy || {})[String(ch)]);
      if (!Number.isFinite(v)) continue;
      if (min === null || v < min.v) min = { ch, v };
      if (max === null || v > max.v) max = { ch, v };
    }
    if (min === null) return 'The scan reported no energy readings.';
    return `Quietest channel ${min.ch} at ${Math.round(min.v)}%, busiest ${max.ch} at ${Math.round(
      max.v
    )}%.`;
  }

  /**
   * Run one scan end to end. The backend stops Zigbee2MQTT, listens, and restarts
   * it whatever happens; the run promise is the outcome, and the 2-second status
   * poll is only the narration between the two.
   */
  async _runEnergyScan() {
    const s = this._diag.scan;
    if (s.running) return;
    s.running = true;
    s.confirm = false;
    s.stage = 'stopping';
    s.detail = null;
    s.error = null;
    this._render();
    this._startEnergyPoll();
    try {
      const rec = await this._call('z2m/energy_scan/run');
      s.stage = 'done';
      if (rec && rec.id) {
        this._diag.scans = [rec, ...(this._diag.scans || []).filter((x) => x.id !== rec.id)];
        this._diag.scanSel = rec.id;
        this._diag.scansLoaded = true;
      }
    } catch (err) {
      s.stage = 'error';
      s.error = this._feedMessage(err, 'The energy scan failed');
    } finally {
      s.running = false;
      this._stopEnergyPoll();
      this._render();
    }
  }

  _startEnergyPoll() {
    this._stopEnergyPoll();
    this._energyTimer = setInterval(async () => {
      let st;
      try {
        st = await this._call('z2m/energy_scan/status');
      } catch (_) {
        return; // the run itself reports the outcome
      }
      const s = this._diag.scan;
      if (!s.running || !st) return;
      const stage = st.stage || s.stage;
      const detail = st.detail || null;
      if (stage === s.stage && detail === s.detail) return;
      s.stage = stage;
      s.detail = detail;
      if (this._view.name === 'diagnostics') this._render();
    }, 2000);
  }

  _stopEnergyPoll() {
    if (this._energyTimer) {
      clearInterval(this._energyTimer);
      this._energyTimer = null;
    }
  }

  /**
   * `checking` is what the renderer trusts while the request runs: the zdo
   * routing-table walk takes seconds, and an earlier build marked `checked`
   * up front with `routers` still null, so every fresh visit spent those
   * seconds showing "could not be read" for a request that had not failed.
   */
  async _runCoordinatorCheck() {
    if (this._diag.checking) return;
    this._diag.checking = true;
    try {
      const res = await this._call('z2m/coordinator_check');
      this._diag.routers = (res && res.missing_routers) || [];
      this._diag.error = null;
    } catch (err) {
      this._diag.routers = null;
      this._diag.error = (err && (err.message || err.code)) || 'Coordinator check failed';
    }
    this._diag.checking = false;
    this._diag.checked = true;
    if (this._view.name === 'diagnostics') this._render();
  }

  /* ------------------------------------------------------------------- logs */

  _logsView() {
    const levelChoices = ['all'].concat(LOG_LEVELS).map((l) => ({ value: l, label: l }));
    const levels = selectItems(levelChoices);
    return (
      `<ha-card class="nav-card logcard">
        <div class="search">
          ${icon(MDI.logs, '')}
          <div class="grow">Minimum level</div>
          <ha-select id="logmin" naturalMenuWidth fixedMenuPosition
            data-selected="logmin" data-value="${esc(this._logMin || 'all')}"${selectOptions(levelChoices)}>${levels}</ha-select>
          <span class="chip warn" id="logpaused"${this._logPinned ? ' hidden' : ''}>paused</span>
          <ha-button appearance="plain" size="s" data-act="logbottom">Latest</ha-button>
        </div>
        <div class="logwrap" id="logscroll"><div id="loglist">${this._logHtml()}</div></div>
      </ha-card>` +
      // The scroll behaviour is visible on screen; what is NOT visible is that this
      // filter is local to the view, so that is the only part worth saying.
      card(
        '<div class="note">This filter only changes what is shown here -- Options sets what ' +
          'Zigbee2MQTT actually emits.</div>'
      )
    );
  }

  _visibleLogs() {
    if (this._logMin === 'all') return this._logs;
    const max = LOG_LEVELS.indexOf(this._logMin);
    return this._logs.filter((e) => {
      const i = LOG_LEVELS.indexOf(String(e.level || '').toLowerCase());
      return i === -1 || i <= max;
    });
  }

  _logHtml() {
    const entries = this._visibleLogs();
    if (!entries.length) return '<div class="empty">No log entries yet.</div>';
    return entries.map((e) => this._logLine(e)).join('');
  }

  _logLine(e) {
    const t = e.time ? new Date(e.time * 1000).toLocaleTimeString() : '';
    const level = String(e.level || '').toLowerCase();
    return `<div class="log ${esc(level)}"><span class="t">${esc(t)}</span><span class="l">${esc(
      level
    )}</span><span class="m">${esc(e.message)}</span></div>`;
  }

  async _openLogs() {
    // Replay the backend's ring buffer first, then follow it. Subscribing before the
    // replay lands would interleave the two, so the order matters.
    try {
      const res = await this._call('z2m/logs');
      this._logs = ((res && res.entries) || []).slice(-LOG_MAX);
      this._paintLogs();
    } catch (err) {
      this._error = (err && (err.message || err.code)) || 'Could not read the log';
      this._render();
      return;
    }
    if (this._view.name !== 'logs') return;
    this._sub('logs', { type: 'z2m/logs/subscribe' }, (entry) => {
      if (!entry || !entry.message) return;
      this._logs.push(entry);
      if (this._logs.length > LOG_MAX) this._logs.splice(0, this._logs.length - LOG_MAX);
      this._scheduleLogPaint();
    });
  }

  /**
   * Debug logging arrives in bursts, so coalesce paints instead of rewriting the list
   * once per line.
   */
  _scheduleLogPaint() {
    if (this._logTimer) return;
    this._logTimer = setTimeout(() => {
      this._logTimer = null;
      this._paintLogs();
    }, 100);
  }

  _paintLogs() {
    const r = this.shadowRoot;
    if (!r || this._view.name !== 'logs') return;
    const box = r.getElementById('loglist');
    if (!box) return;
    box.innerHTML = this._logHtml();
    if (!this._logPinned) return;
    const scroll = r.getElementById('logscroll');
    if (scroll) scroll.scrollTop = scroll.scrollHeight;
  }

  /* -------------------------------------------------------------------- map */

  _mapView() {
    // Nothing but the map and, when there is one, a real error. Age, progress,
    // Re-scan and node detail are drawn by the element inside its own canvas, which
    // is why it gets the entire area.
    return `${
      this._map.error ? `<ha-alert alert-type="error">${esc(this._map.error)}</ha-alert>` : ''
    }
      <div class="stage" id="mapstage"></div>`;
  }

  /** Overridable seam so the shell can be exercised without the map module present. */
  _loadMapModule() {
    return import('./z2m-map.js');
  }

  /**
   * Opening the map never blocks on the radio, and never blocks on the backend
   * either. The element mounts immediately; a cached topology is then read with
   * `cached_only`, which hands back whatever cache exists even when it is stale
   * (the map shows its age, and Re-scan is one tap away). An earlier build asked
   * for the cache without that flag, and a STALE cache made the backend run a
   * blocking fleet walk before this view had mounted anything: the operator saw
   * a frozen page for ten seconds, then the whole map at once.
   *
   * Nothing cached at all -> a STREAMING scan starts: the retained device list
   * lands first so every device is on screen immediately, then each neighbour
   * table attaches as its reply arrives.
   */
  async _openMap() {
    // Follow the scan lifecycle first, so a scan already running elsewhere shows up.
    this._sub('map', { type: 'z2m/networkmap/subscribe' }, (ev) => this._onMapPhase(ev));

    try {
      await this._loadMapModule();
    } catch (err) {
      this._map.error =
        'The network map module could not be loaded: ' + ((err && err.message) || 'unknown error');
      this._render();
      return;
    }
    if (this._view.name !== 'map') return;

    // Mount first either way: the cached read below and the scan's very first
    // event both need somewhere to land.
    this._mountMap();

    const cached = !!this._map.topology || !!(this._summary || {}).map_generated;
    if (cached && !this._map.topology) {
      try {
        this._map.topology = await this._call('z2m/networkmap', { cached_only: true });
        this._map.error = null;
      } catch (err) {
        this._map.error = (err && (err.message || err.code)) || 'Could not read the cached map';
      }
      if (this._view.name !== 'map') return;
      if (this._map.el && this._map.topology) this._map.el.topology = this._map.topology;
      this._syncScan();
    }

    // Deliberately unconditional when nothing is cached, including while another
    // session's scan is already running: z2m/networkmap/scan is single-flight and a
    // second caller attaches to the walk in progress, which is how this view gets
    // the fleet drawn instead of an empty canvas until that scan finishes.
    if (!cached) this._startScan();
  }

  /**
   * The element instance outlives re-renders: it owns the physics, the operator's
   * pinned layout and the current selection, and rebuilding it would throw all three
   * away. `.topology` is therefore assigned only on first mount and after a scan
   * completes, never on a summary push.
   */
  _mountMap() {
    const stage = this.shadowRoot && this.shadowRoot.getElementById('mapstage');
    if (!stage) return;
    let el = this._map.el;
    if (!el) {
      // Never create it before its module has defined it: properties assigned to a
      // not-yet-upgraded element become own properties that shadow the class's own
      // setters, and the map would then silently ignore hass, topology and scan.
      if (!this._has('z2m-network-map')) return;
      el = document.createElement('z2m-network-map');
      this._map.el = el;
      el.hass = this._hass;
      el.diagnostics = true;
      el.reveal = this._map.first;
      this._map.first = false;
      if (this._map.topology) el.topology = this._map.topology;
      // A tap on "Open in diagnostics" in the map's own panel: same page the list opens.
      el.addEventListener('z2m-open-diagnostics', (ev) => {
        const ieee = ev && ev.detail && ev.detail.ieee;
        if (!ieee) return;
        this._pendingPane = ieee;
        this._go({ name: 'diagnostics' });
      });
    }
    stage.appendChild(el);
    el.mesh = this._meshForMap();
    if (this._map.focusIeee) {
      el.selected = this._map.focusIeee;
      this._map.focusIeee = null;
    }
    this._syncScan();
  }

  /**
   * One property carries the whole status line the map draws for itself. `generated`
   * is handed over as an epoch rather than as text so the element can age it without
   * being told, and the ticker re-pushes it while this view is open so the age stays
   * honest even if the element keeps no clock of its own.
   */
  _syncScan() {
    const el = this._map.el;
    if (!el) return;
    const s = this._map.scan;
    el.scan = {
      generated:
        s.generated ||
        (this._map.topology && this._map.topology.generated) ||
        (this._summary || {}).map_generated ||
        null,
      scanning: !!s.scanning,
      phase: s.phase,
      done: s.done,
      total: s.total,
    };
  }

  /**
   * A subscription, not a request: the events arrive on this connection while the
   * walk runs. `_sub` replaces whatever was streaming, so Re-scan supersedes a scan
   * in flight rather than queuing behind it.
   */
  _startScan() {
    const hadError = !!this._map.error;
    this._map.error = null;
    this._map.scan = {
      generated: this._map.scan.generated,
      scanning: true,
      phase: null,
      done: 0,
      total: 0,
    };
    this._syncScan();
    this._sub('scan', { type: 'z2m/networkmap/scan' }, (ev) => this._onScanEvent(ev));
    const pending = this._subs.scan;
    Promise.resolve(pending).catch((err) => {
      // A scan that cannot even be started is reported in the same shape as one that
      // fails mid-walk, so there is a single path for it.
      if (this._subs.scan !== pending) return;
      this._onScanEvent({
        phase: 'error',
        error: (err && (err.message || err.code)) || 'The scan could not be started',
      });
    });
    if (hadError) this._render();
  }

  /**
   * One event per device, in the order the replies land. The element owns the
   * animation; this owns the bookkeeping, the final cache, and the one thing that
   * belongs outside the canvas -- a scan that failed outright.
   */
  _onScanEvent(ev) {
    if (!ev) return;
    const s = this._map.scan;
    s.phase = ev.phase || null;
    if (ev.phase === 'start') {
      s.scanning = true;
      s.done = 0;
      s.total = Number(ev.total) || 0;
    } else if (ev.phase === 'device') {
      s.done += 1;
      // A device the start event did not announce still counts: the denominator must
      // never end up smaller than the numerator on screen.
      if (s.total < s.done) s.total = s.done;
    } else if (ev.phase === 'done') {
      s.scanning = false;
      s.generated = ev.generated || null;
      s.total = s.total || s.done;
      s.done = s.total;
      this._map.topology = {
        generated: ev.generated,
        coordinator: ev.coordinator,
        nodes: ev.nodes || [],
        links: ev.links || [],
      };
      this._unsub('scan');
    } else if (ev.phase === 'error') {
      s.scanning = false;
      this._map.error = ev.error || 'The scan failed';
      this._unsub('scan');
    }

    this._syncScan();
    const el = this._map.el;
    if (el && typeof el.applyScanEvent === 'function') el.applyScanEvent(ev);
    // A map that cannot take the stream still gets the finished graph. Assigning
    // `.topology` on top of a streamed build would discard the graph it just built.
    else if (el && ev.phase === 'done') el.topology = this._map.topology;

    // The alert renders above the map without replacing it: _enter re-hosts the very
    // same element after the render.
    if (ev.phase === 'error') this._render();
  }

  /**
   * The lifecycle channel, which reports scans started anywhere -- another browser
   * tab, an automation. Our own stream reports the same lifecycle in far more
   * detail, so while it is running this channel is ignored: re-reading the cache
   * underneath a live stream would throw away the graph it is building.
   */
  _onMapPhase(ev) {
    if (!ev || this._subs.scan) return;
    const s = this._map.scan;
    s.scanning = ev.phase === 'scanning';
    s.phase = ev.phase || null;
    if (ev.error) this._map.error = ev.error;
    if (ev.phase === 'done') {
      // Somebody else's scan finished: pick up the cache it just wrote.
      this._call('z2m/networkmap')
        .then((t) => {
          this._map.topology = t;
          s.generated = (t && t.generated) || null;
          if (this._map.el) this._map.el.topology = t;
          this._syncScan();
        })
        .catch(() => {});
    }
    this._syncScan();
  }

  /* ----------------------------------------------------------------- backup */

  /**
   * Z2M answers bridge/request/backup with a base64 ZIP in `zip`, and the backend
   * hands that response straight through. No archive means the request failed, and
   * the operator needs to be told rather than reassured.
   *
   * The hand-off to the browser follows Home Assistant's own `fileDownload` helper,
   * including its Safari carve-out: Safari aborts a download whose blob URL is
   * revoked in the same turn, and this household drives the panel from iPads.
   */
  async _downloadBackup() {
    const res = await this._call('z2m/backup');
    const b64 = res && res.zip;
    if (!b64) throw new Error('Zigbee2MQTT returned no backup archive');
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
    const a = document.createElement('a');
    a.target = '_blank';
    a.href = url;
    a.download = `zigbee2mqtt-backup-${new Date().toISOString().slice(0, 10)}.zip`;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.dispatchEvent(new MouseEvent('click'));
    document.body.removeChild(a);
    const ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
    if (/^((?!chrome|android).)*safari/i.test(ua)) setTimeout(() => URL.revokeObjectURL(url), 10000);
    else URL.revokeObjectURL(url);
  }

  /* ----------------------------------------------------------------- events */

  _change(name, el) {
    if (name === 'logmin') {
      this._logMin = el.value;
      this._paintLogs();
      return;
    }
    // Pairing's two choices are `ha-form` fields now, so they arrive through the
    // form's own value-changed rather than as a control-by-control change.
    if (name === 'loglevel') this._act('z2m/log_level', { value: el.value });
  }

  /**
   * One group write. The command is awaited because Zigbee2MQTT can refuse it --
   * duplicate name, unknown endpoint, a member that did not answer -- and the
   * operator needs to see that. The resulting membership is NOT taken from the
   * response: Z2M republishes bridge/groups after the radio work, and
   * z2m/groups/subscribe delivers that, which is the authoritative version.
   */
  async _groupWrite(type, payload, after) {
    if (this._busy) return;
    this._busy = true;
    this._groupError = null;
    this._groupNotice = null;
    this._render();
    try {
      const res = await this._call(type, payload);
      if (after) after(res);
      else this._render();
    } catch (err) {
      this._groupError = this._feedMessage(err, 'Zigbee2MQTT refused the change');
      this._render();
    } finally {
      this._busy = false;
    }
  }

  /**
   * Open one of Home Assistant's own pages (the device page, here) through its router.
   *
   * When the pairing dialog's history entry is on top, the page takes that entry's
   * place: Back from it then lands on the view the dialog was opened over, not on a
   * dead dialog entry that would close nothing.
   */
  _openHaDevice(deviceId) {
    const replace = this._ownsDialogEntry();
    if (replace) this._pairing.historyPushed = false;
    this._haNavigate(`/config/devices/device/${deviceId}`, { replace });
  }

  async _dispatch(act, el) {
    const r = this.shadowRoot;
    const d = this._view.name === 'device' ? this._dev(this._view.ieee) : null;
    // `id` is reserved by Home Assistant's websocket envelope, so every
    // device-targeted command carries `device` and the backend maps it onto Z2M's own
    // `id` field. Putting it in `id` here silently loses the device.
    const device = d && d.ieee_address;

    switch (act) {
      case 'refresh':
        return this._refresh();

      case 'devsearchclear':
        return this._clearDeviceSearch();

      // The header arrow of the fallback chrome. hass-subpage's own arrow reaches the
      // same `_back()` through backCallback, so both behave identically.
      case 'back':
        return this._back();

      case 'map':
        return this._go({ name: 'map' });

      // Opens the dialog only. The radio stays shut until Start.
      case 'pair':
        return this._openPairDialog();

      case 'pairstart':
        return this._startPairing();

      // Stop closes the window this helper opened, and leaves the dialog up so the
      // log is still readable: stopping the radio is not the same as walking away.
      case 'pairstop': {
        const p = this._pairing;
        this._closeJoinWindow();
        p.phase = p.target ? p.phase : 'idle';
        this._paintPairDialog();
        return undefined;
      }

      case 'pairclose':
        return this._closePairDialog();

      case 'pairagain': {
        // A second device in the same visit: new session, same open dialog, and the
        // same choices -- someone adding four sensors to one room should not have to
        // pick the same router four times.
        const { via, duration } = this._pairing;
        this._leavePairing();
        Object.assign(this._pairing, { open: true, via, duration });
        return this._openPairing();
      }

      case 'pairsave':
        return this._savePairSetup();

      // Explicit control, because the operator sometimes wants to READ a line
      // rather than watch the newest one arrive.
      case 'pairfollow': {
        this._pairing.follow = !this._pairing.follow;
        if (this._pairing.follow) this._pairing.unread = 0;
        this._syncPairFollow();
        if (this._pairing.follow) this._scrollPairLog();
        return undefined;
      }

      case 'pairopen': {
        const paired = this._pairDevice();
        if (paired && paired.device_id) this._openHaDevice(paired.device_id);
        return undefined;
      }

      case 'groupadd': {
        const name = this._textValue('gcreate');
        if (!name) return undefined;
        return this._groupWrite('z2m/group/add', { name }, (res) => {
          // The field is cleared by dropping the form's state: the next render builds
          // it again from an empty value.
          delete this._forms.gcreate;
          if (res && res.id !== undefined) this._go({ name: 'group', group: res.id });
        });
      }

      case 'grouprename': {
        const group = this._view.group;
        const to = this._textValue(`grename:${group}`);
        const current = this._group(group);
        if (!to || !current || to === current.friendly_name) return undefined;
        return this._groupWrite('z2m/group/rename', { group, to });
      }

      case 'groupremove':
      case 'groupforce': {
        const group = this._view.group;
        const force = act === 'groupforce';
        const current = this._group(group);
        if (!current) return undefined;
        if (
          !confirm(
            force
              ? `Force delete ${current.friendly_name}?\n\nThe members are NOT told to leave, so they stay programmed with this group address. Use this only when a member cannot be reached.`
              : `Delete ${current.friendly_name}?`
          )
        )
          return undefined;
        return this._groupWrite('z2m/group/remove', { group, force }, () =>
          this._leaveTo({ name: 'groups' })
        );
      }

      case 'memberadd': {
        const select = r.getElementById('gmember');
        const value = select && select.value;
        if (!value) return undefined;
        const [ieee, endpoint] = value.split('|');
        return this._groupWrite('z2m/group/members/add', {
          group: this._view.group,
          device: ieee,
          endpoint: endpoint === 'default' ? 'default' : Number(endpoint),
        });
      }

      case 'memberremove': {
        const ieee = el && el.dataset && el.dataset.device;
        const endpoint = el && el.dataset && el.dataset.endpoint;
        if (!ieee || endpoint === undefined) return undefined;
        return this._groupWrite('z2m/group/members/remove', {
          group: this._view.group,
          device: ieee,
          endpoint: endpoint === 'default' ? 'default' : Number(endpoint),
        });
      }

      case 'restart':
        if (!confirm('Restart Zigbee2MQTT? All Zigbee devices are briefly unavailable.')) return;
        return this._act('z2m/restart');

      case 'backup':
        try {
          await this._downloadBackup();
        } catch (err) {
          this._error = (err && (err.message || err.code)) || 'Backup failed';
          this._render();
        }
        return;

      // Verify now in the settings sheet: the on-demand check, kept as a chip.
      case 'health': {
        const diag = this._diag;
        if (diag.verifying) return undefined;
        diag.verifying = true;
        this._syncMesh();
        try {
          diag.verify = await this._call('z2m/health_check');
          diag.error = null;
        } catch (err) {
          diag.error = (err && (err.message || err.code)) || 'Health check failed';
        }
        diag.verifying = false;
        // A failed check shows its error above the cards, which needs a full render.
        return diag.error ? this._render() : this._syncMesh();
      }

      // Diagnostics: response-time window, tests.
      case 'latwin':
        this._latSetWindow(el.dataset.v);
        return undefined;
      case 'dgstop':
        return this._diagStop(el.dataset.v);
      case 'dgrelay': {
        const open = this._lat.ui.relays;
        if (open.has(el.dataset.v)) open.delete(el.dataset.v);
        else open.add(el.dataset.v);
        return this._syncMesh();
      }
      case 'dgfine':
        this._lat.ui.fine = !this._lat.ui.fine;
        return this._syncMesh();
      case 'dglook': {
        const first = this._latModel().look[4];
        this._lat.ui.lookAll = true;
        this._diagSetQuery(this._lat.ui.q);
        const again = first && Array.from(this.shadowRoot.querySelectorAll('[data-fk]')).find((e) => e.dataset.fk === `dg-${first.ieee}`);
        if (again && again.focus) again.focus();
        return undefined;
      }
      case 'dgqclear': {
        const box = this.shadowRoot.getElementById('dgq')
          || Array.from(this.shadowRoot.querySelectorAll('[data-dgq]'))[0];
        return this._diagSetQuery('', box);
      }
      case 'dgsettings':
        return this._diagLayerOpen({ kind: 'settings' });
      case 'dgclose':
        return this._diagLayerClose();
      case 'dgdevice':
        return this._go({ name: 'device', ieee: el.dataset.dgd });
      case 'dgmap':
        this._map.focusIeee = el.dataset.dgd;
        return this._go({ name: 'map' });
      case 'lattest':
        return this._latRunTest();
      case 'latcancel':
        this._lat.test.cancel = true;
        return this._syncLatProg();
      case 'latclear':
        this._lat.test = this._newLatTest();
        return this._syncLatProg();
      case 'latretry':
        this._lat.error = null;
        this._lat.dev.error = null;
        this._loadLatency();
        if (this._view.name === 'device') this._loadLatencyDevice();
        this._syncMesh();
        return this._syncLatDevice();
      case 'latdevtest':
        return this._latRunDevTest(this._lat.dev.ieee);
      case 'latwake':
        return this._latWakeStart(this._lat.dev.ieee);
      case 'latwakecancel':
        return this._latWakeCancel();

      case 'coordcheck':
        this._diag.routers = null;
        this._runCoordinatorCheck();
        return this._render();

      case 'bindnew': {
        const s = this._bindsAll;
        s.create = !s.create;
        if (!s.create) {
          s.source = null;
          s.clusters = null;
          s.clustersError = null;
        }
        return this._render();
      }

      case 'escan':
        this._diag.scan.confirm = true;
        return this._render();

      case 'escancancel':
        this._diag.scan.confirm = false;
        return this._render();

      case 'escango':
        return this._runEnergyScan();

      case 'scandel': {
        const scanId = el && el.dataset && el.dataset.scanid;
        if (!scanId) return undefined;
        try {
          await this._call('z2m/energy_scan/delete', { scan: scanId });
        } catch (err) {
          this._diag.scansError = this._feedMessage(err, 'Could not delete the scan');
        }
        if (this._diag.scanSel === scanId) this._diag.scanSel = null;
        return this._loadScans();
      }

      case 'logbottom': {
        this._logPinned = true;
        const chip = r && r.getElementById('logpaused');
        if (chip) chip.hidden = true;
        return this._paintLogs();
      }

      // Stagger deliberately. A burst of per-device queries is real load on the
      // coordinator, and Z2M serialises them per device with a 10s timeout each.
      case 'checkall': {
        const cap = this._devices.filter((x) => x.update_entity);
        if (
          !confirm(
            `Check firmware on ${cap.length} devices?\n\nSpread ~4s apart to stay gentle on the coordinator.`
          )
        )
          return;
        for (const dev of cap) {
          try {
            await this._call('z2m/ota/check', { device: dev.ieee_address });
          } catch (_) {
            /* one unreachable device must not stop the sweep */
          }
          await new Promise((done) => setTimeout(done, 4000));
        }
        return this._refresh();
      }

      case 'fwcheck':
        return this._act('z2m/ota/check', { device });

      case 'fwabort':
        if (!confirm('Abort the firmware update in progress?')) return;
        return this._act('z2m/ota/abort', { device });

      case 'fwinstall':
        if (
          !confirm(
            `Install firmware on ${d.friendly_name}?\n\nDo not cut power during an update. ` +
              'A mains device is unusable while it flashes.'
          )
        )
          return;
        return this._act('z2m/ota/update', { device });

      case 'fwsched':
        return this._act('z2m/ota/schedule', { device });

      case 'fwunsched':
        return this._act('z2m/ota/unschedule', { device });

      case 'openbinds':
        return this._go({ name: 'binds', ieee: device });

      case 'bind': {
        // The overview's Bind button names its picked source; the device page's
        // names the device whose page it is. Both share the same form state.
        const source = (el && el.dataset && el.dataset.source) || this._binds.ieee;
        const spec = (this._forms || {})[`bind:${source}`];
        if (!spec) return undefined;
        const { endpoint, target, clusters } = spec.data;
        if (!target || !(clusters || []).length) {
          this._binds.error = 'Choose a target and at least one cluster first.';
          this._render();
          return undefined;
        }
        return this._bindWrite('z2m/device/bind', {
          from: source,
          from_endpoint: Number(endpoint),
          ...this._bindTarget(target),
          clusters,
        });
      }

      case 'unbind': {
        // Rows carry their whole triple, so removal works from any page: the device's
        // own list, the "controlled by" section, and the mesh overview.
        if (el.dataset.guard === 'report'
            && !confirm('This device would stop reporting these values to Zigbee2MQTT, '
              + 'so Home Assistant would stop seeing its state changes. Remove it anyway?')) {
          return undefined;
        }
        return this._bindWrite('z2m/device/unbind', {
          from: el.dataset.from || this._binds.ieee,
          from_endpoint: Number(el.dataset.endpoint),
          ...this._bindTarget(el.dataset.target),
          clusters: (el.dataset.clusters || el.dataset.cluster || '').split(',').filter(Boolean),
        });
      }

      case 'gotobinds':
        return this._go({ name: 'binds', ieee: el.dataset.fromieee });

      case 'configure':
        return this._act('z2m/device/configure', { device });

      case 'readvalues':
        // The manual path exists for exactly two cases the automatic read skips:
        // battery devices, and "I just changed something at the wall, show me now".
        return this._readDeviceValues(this._view.ieee);

      case 'interview':
        return this._act('z2m/device/interview', { device });

      case 'remove': {
        if (!confirm(`Remove ${d.friendly_name} from the Zigbee network?`)) return;
        const force = confirm(
          'Device unreachable? OK = force removal (needs a factory reset before it can pair again).'
        );
        // The device is gone: leave its page for the list rather than stay on a
        // "Device not found" for something that no longer exists.
        if (await this._act('z2m/device/remove', { device, force })) {
          this._leaveTo({ name: 'devices' });
        }
        return undefined;
      }

      case 'rename': {
        const to = this._textValue(`rename:${device}`);
        if (!to || to === d.friendly_name) return undefined;
        return this._act('z2m/device/rename', { from: d.friendly_name, to });
      }

      case 'setfilterclear':
        return this._clearSettingsFilter();

      default:
        return undefined;
    }
  }

  /** Sends one command. Answers whether Zigbee2MQTT accepted it. */
  async _act(type, extra = {}) {
    if (this._busy) return false;
    this._busy = true;
    try {
      await this._call(type, extra);
      // Z2M answers by republishing its retained topics; give it a beat.
      setTimeout(() => this._refresh(), 1200);
      return true;
    } catch (err) {
      this._error = (err && (err.message || err.code)) || 'Request failed';
      this._render();
      return false;
    } finally {
      this._busy = false;
    }
  }
}

// Guarded, because this module can legitimately be evaluated twice: Home Assistant
// caches panel modules per URL, but a scoped custom-element registry (and a soft
// re-navigation to /z2m) can re-run it, and a bare define() then throws
// "the name z2m-panel has already been used with this registry" -- which was
// observed in the live log and leaves the operator on a dead page.
if (!customElements.get('z2m-panel')) {
  customElements.define('z2m-panel', Z2MPanel);
}
