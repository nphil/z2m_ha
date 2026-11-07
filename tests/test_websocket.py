"""The panel talks to Home Assistant in websocket commands.

Every command the panel's JavaScript sends has to exist on the Python side, and the
ones with a schema have to turn away what does not fit it before anything is sent on
to Zigbee2MQTT.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator
import json
from pathlib import Path
import re

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import MockConfigEntry, async_fire_mqtt_message

from custom_components.z2m.const import CONF_BASE_TOPIC, DOMAIN

INTEGRATION = Path(__file__).parent.parent / "custom_components" / "z2m"
PANEL_SCRIPTS = [*(INTEGRATION / "panel").glob("*.js"), INTEGRATION / "z2m_ha_lqi.js"]
COMMAND = re.compile(r"""['"`](z2m/[a-z_/]+)['"`]""")
PANEL_COMMANDS = sorted(
    {command for js in PANEL_SCRIPTS for command in COMMAND.findall(js.read_text())}
)

LAMP = "0x00158d0001234567"
COORDINATOR = "0x00124b0000abcdef"


@pytest.fixture
async def zigbee(hass: HomeAssistant, mqtt) -> AsyncGenerator[MockConfigEntry]:
    """The integration, set up the way Home Assistant sets it up."""
    entry = MockConfigEntry(
        domain=DOMAIN, title="Zigbee", data={CONF_BASE_TOPIC: "zigbee2mqtt"}
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    yield entry
    await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()


async def ask(client, number: int, message: dict) -> dict:
    await client.send_json({"id": number, **message})
    return await client.receive_json()


def test_the_panel_scripts_were_found() -> None:
    """A path or pattern that stopped matching would make the contract test vacuous."""
    assert len(PANEL_SCRIPTS) == 3
    assert len(PANEL_COMMANDS) > 40, PANEL_COMMANDS


async def test_every_command_the_panel_sends_is_registered(
    hass: HomeAssistant, mqtt, hass_ws_client
) -> None:
    assert await async_setup_component(hass, DOMAIN, {})
    client = await hass_ws_client(hass)

    unknown = []
    for number, command in enumerate(PANEL_COMMANDS, start=1):
        reply = await ask(client, number, {"type": command})
        if not reply["success"] and reply["error"]["code"] == "unknown_command":
            unknown.append(command)

    assert not unknown, f"the panel sends commands nothing answers: {unknown}"


@pytest.mark.parametrize(
    ("message", "code"),
    [
        ({"type": "z2m/info"}, "not_loaded"),
        ({"type": "z2m/permit_join", "time": 254}, "not_loaded"),
        ({"type": "z2m/permit_join", "time": 0}, "not_loaded"),
        ({"type": "z2m/group/add", "name": "Lounge"}, "not_loaded"),
        ({"type": "z2m/log_level", "value": "debug"}, "not_loaded"),
        ({"type": "z2m/permit_join", "time": 255}, "invalid_format"),
        ({"type": "z2m/permit_join"}, "invalid_format"),
        ({"type": "z2m/permit_join", "time": "forever"}, "invalid_format"),
        ({"type": "z2m/group/add", "name": ""}, "invalid_format"),
        ({"type": "z2m/log_level", "value": "loud"}, "invalid_format"),
    ],
)
async def test_a_command_is_refused_for_the_right_reason(
    hass: HomeAssistant, mqtt, hass_ws_client, message: dict, code: str
) -> None:
    assert await async_setup_component(hass, DOMAIN, {})
    client = await hass_ws_client(hass)

    reply = await ask(client, 1, message)

    assert not reply["success"]
    assert reply["error"]["code"] == code


async def test_each_device_in_the_list_carries_the_ids_of_its_registry_entries(
    hass: HomeAssistant, zigbee: MockConfigEntry, hass_ws_client
) -> None:
    mqtt_entry = hass.config_entries.async_entries("mqtt")[0]
    lamp = dr.async_get(hass).async_get_or_create(
        config_entry_id=mqtt_entry.entry_id,
        identifiers={("mqtt", f"zigbee2mqtt_{LAMP}")},
        name="Lamp",
    )
    firmware = er.async_get(hass).async_get_or_create(
        "update",
        "mqtt",
        "lamp_firmware",
        config_entry=mqtt_entry,
        device_id=lamp.id,
        suggested_object_id="lamp_firmware",
    )
    async_fire_mqtt_message(
        hass,
        "zigbee2mqtt/bridge/devices",
        json.dumps(
            [
                {
                    "ieee_address": COORDINATOR,
                    "friendly_name": "Coordinator",
                    "type": "Coordinator",
                },
                {
                    "ieee_address": LAMP,
                    "friendly_name": "Lamp",
                    "type": "Router",
                    "supported": True,
                    "definition": {"vendor": "IKEA", "model": "LED2201G8"},
                },
            ]
        ),
    )
    await hass.async_block_till_done()
    client = await hass_ws_client(hass)

    devices = await ask(client, 1, {"type": "z2m/devices"})
    summary = await ask(client, 2, {"type": "z2m/info"})

    assert devices["success"], devices
    [device] = devices["result"]
    assert device["friendly_name"] == "Lamp"
    assert device["vendor"] == "IKEA"
    assert device["device_id"] == lamp.id
    assert device["update_entity"] == firmware.entity_id
    assert summary["result"]["device_count"] == 1
    assert summary["result"]["base_topic"] == "zigbee2mqtt"
