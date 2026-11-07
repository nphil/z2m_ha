"""The `Zigbee` label: it goes on the devices Zigbee2MQTT reports and on their entities, and it is taken off everything else."""

from __future__ import annotations

from collections.abc import AsyncGenerator
from datetime import timedelta

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import label_registry as lr
from homeassistant.util import dt as dt_util
from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from custom_components.z2m.const import (
    CONF_BASE_TOPIC,
    CONF_LABEL_ID,
    DOMAIN,
    LABEL_DEBOUNCE,
    LABEL_NAME,
)
from custom_components.z2m.coordinator import Z2MData, Z2MLabels

LAMP = "0x00158d0001234567"
PLUG = "0x00158d0001234568"
COORDINATOR = "0x00124b0000abcdef"


@pytest.fixture
def mqtt_entry(hass: HomeAssistant) -> MockConfigEntry:
    """The MQTT integration's config entry: it owns every device Zigbee2MQTT and the other bridges announce."""
    entry = MockConfigEntry(domain="mqtt", data={})
    entry.add_to_hass(hass)
    return entry


@pytest.fixture
def z2m_entry(hass: HomeAssistant) -> MockConfigEntry:
    entry = MockConfigEntry(domain=DOMAIN, data={CONF_BASE_TOPIC: "zigbee2mqtt"})
    entry.add_to_hass(hass)
    return entry


@pytest.fixture
def bridge_data(hass: HomeAssistant) -> Z2MData:
    """What Zigbee2MQTT reports on bridge/devices: a lamp and the coordinator."""
    data = Z2MData(hass, "zigbee2mqtt")
    data.devices = [{"ieee_address": LAMP}, {"ieee_address": COORDINATOR}]
    return data


@pytest.fixture
async def labels(
    hass: HomeAssistant, z2m_entry: MockConfigEntry, bridge_data: Z2MData
) -> AsyncGenerator[Z2MLabels]:
    keeper = Z2MLabels(hass, z2m_entry, bridge_data)
    yield keeper
    keeper._debouncer.async_shutdown()


def add_device(
    hass: HomeAssistant, entry: MockConfigEntry, identifier: str, name: str
) -> dr.DeviceEntry:
    return dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("mqtt", identifier)}, name=name
    )


def add_entity(
    hass: HomeAssistant,
    entry: MockConfigEntry,
    device: dr.DeviceEntry,
    domain: str,
    unique_id: str,
) -> er.RegistryEntry:
    return er.async_get(hass).async_get_or_create(
        domain,
        "mqtt",
        unique_id,
        config_entry=entry,
        device_id=device.id,
        suggested_object_id=unique_id,
    )


async def test_a_device_is_found_by_either_identifier_shape_without_a_deprecated_registry_call(
    hass: HomeAssistant,
    mqtt_entry: MockConfigEntry,
    bridge_data: Z2MData,
    caplog: pytest.LogCaptureFixture,
) -> None:
    lamp = add_device(hass, mqtt_entry, f"zigbee2mqtt_{LAMP}", "Lamp")
    bridge = add_device(
        hass, mqtt_entry, f"zigbee2mqtt_bridge_{COORDINATOR}", "Zigbee2MQTT Bridge"
    )
    registry = dr.async_get(hass)
    assert bridge_data.device_id(registry, LAMP) == lamp.id
    assert bridge_data.device_id(registry, COORDINATOR) == bridge.id
    assert bridge_data.device_id(registry, "0x00158d00deadbeef") is None
    assert "async_get_device" not in caplog.text


async def test_the_label_lands_on_the_reported_devices_and_their_entities_and_leaves_the_others_alone(
    hass: HomeAssistant,
    mqtt_entry: MockConfigEntry,
    z2m_entry: MockConfigEntry,
    labels: Z2MLabels,
) -> None:
    lamp = add_device(hass, mqtt_entry, f"zigbee2mqtt_{LAMP}", "Lamp")
    bridge = add_device(
        hass, mqtt_entry, f"zigbee2mqtt_bridge_{COORDINATOR}", "Zigbee2MQTT Bridge"
    )
    other_bridge = add_device(hass, mqtt_entry, "govee2mqtt_H6199", "Govee strip")
    unreported = add_device(
        hass, mqtt_entry, f"zigbee2mqtt_{PLUG}", "Plug that left the network"
    )
    lamp_light = add_entity(hass, mqtt_entry, lamp, "light", "lamp")
    bridge_update = add_entity(hass, mqtt_entry, bridge, "update", "coordinator_update")
    strip_light = add_entity(hass, mqtt_entry, other_bridge, "light", "strip")
    plug_switch = add_entity(hass, mqtt_entry, unreported, "switch", "plug")

    kitchen = lr.async_get(hass).async_create("Kitchen")
    registry, entities = dr.async_get(hass), er.async_get(hass)
    registry.async_update_device(lamp.id, labels={kitchen.label_id})
    await labels.async_start()

    label_id = z2m_entry.data[CONF_LABEL_ID]
    assert lr.async_get(hass).async_get_label(label_id).name == LABEL_NAME
    assert registry.async_get(lamp.id).labels == {kitchen.label_id, label_id}, (
        "a label the operator set stays"
    )
    assert registry.async_get(bridge.id).labels == {label_id}
    assert registry.async_get(other_bridge.id).labels == set()
    assert entities.async_get(lamp_light.entity_id).labels == {label_id}
    assert entities.async_get(bridge_update.entity_id).labels == {label_id}
    assert entities.async_get(strip_light.entity_id).labels == set()

    # The plug is not reported by Zigbee2MQTT any more, so it does not keep a label somebody put on it.
    registry.async_update_device(unreported.id, labels={label_id})
    entities.async_update_entity(plug_switch.entity_id, labels={label_id})
    await labels._async_reconcile()
    assert registry.async_get(unreported.id).labels == set()
    assert entities.async_get(plug_switch.entity_id).labels == set()


async def test_a_part_of_a_device_that_carries_the_label_loses_it_without_stopping_the_pass(
    hass: HomeAssistant,
    mqtt_entry: MockConfigEntry,
    z2m_entry: MockConfigEntry,
    labels: Z2MLabels,
) -> None:
    """A child device is listed with the devices that carry a label, and the registry refuses to update it as a main device."""
    registry = dr.async_get(hass)
    await labels.async_start()
    label_id = z2m_entry.data[CONF_LABEL_ID]

    outlet = add_device(hass, mqtt_entry, "govee2mqtt_double_outlet", "Double outlet")
    socket = registry.async_get_or_create_child(
        config_entry_id=mqtt_entry.entry_id,
        identifiers={("mqtt", "govee2mqtt_double_outlet_1")},
        name="Socket 1",
        parent_device_id=outlet.id,
    )
    registry.async_update_child_device(socket.id, labels={label_id})
    lamp = add_device(hass, mqtt_entry, f"zigbee2mqtt_{LAMP}", "Lamp")
    assert registry.async_get(lamp.id).labels == set()

    await labels._async_reconcile()

    assert registry.async_get(socket.id).labels == set()
    assert registry.async_get(lamp.id).labels == {label_id}, (
        "the pass did not stop at the child device"
    )


async def test_a_device_that_turns_up_after_the_inventory_gets_the_label_when_its_registry_entry_appears(
    hass: HomeAssistant,
    mqtt_entry: MockConfigEntry,
    z2m_entry: MockConfigEntry,
    labels: Z2MLabels,
) -> None:
    """Zigbee2MQTT publishes bridge/devices before Home Assistant's MQTT discovery has made the device: the registry entry appearing is the retry."""
    await labels.async_start()
    label_id = z2m_entry.data[CONF_LABEL_ID]

    lamp = add_device(hass, mqtt_entry, f"zigbee2mqtt_{LAMP}", "Lamp")
    light = add_entity(hass, mqtt_entry, lamp, "light", "lamp")
    assert dr.async_get(hass).async_get(lamp.id).labels == set()

    async_fire_time_changed(
        hass, dt_util.utcnow() + timedelta(seconds=LABEL_DEBOUNCE + 1)
    )
    await hass.async_block_till_done()

    assert dr.async_get(hass).async_get(lamp.id).labels == {label_id}
    assert er.async_get(hass).async_get(light.entity_id).labels == {label_id}
