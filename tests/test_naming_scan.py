"""Smart punctuation in names: the scan finds it and the fix straightens it in the registries."""

from __future__ import annotations

import attr
import pytest
from homeassistant.core import HomeAssistant
from homeassistant.helpers import area_registry as ar
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import floor_registry as fr
from pytest_homeassistant.common import MockConfigEntry

from custom_components.z2m import naming_scan

STRAIGHT = "Indigo's Room"
CURLY = "Indigo\u2019s Room"
LAMP = "0x00158d0001234567"


@pytest.fixture
def owner(hass: HomeAssistant) -> MockConfigEntry:
    """The MQTT integration's config entry, which owns the devices Zigbee2MQTT announces."""
    entry = MockConfigEntry(domain="mqtt", data={})
    entry.add_to_hass(hass)
    return entry


def add_device(
    hass: HomeAssistant, owner: MockConfigEntry, identifier: str, name: str
) -> dr.DeviceEntry:
    return dr.async_get(hass).async_get_or_create(
        config_entry_id=owner.entry_id, identifiers={("mqtt", identifier)}, name=name
    )


def add_entity(
    hass: HomeAssistant,
    owner: MockConfigEntry,
    device: dr.DeviceEntry,
    domain: str,
    unique_id: str,
    object_id: str,
    name: str | None = None,
) -> er.RegistryEntry:
    """An entity of the device; with a `name` it has one of its own, without it stands for the device."""
    return er.async_get(hass).async_get_or_create(
        domain,
        "mqtt",
        unique_id,
        config_entry=owner,
        device_id=device.id,
        suggested_object_id=object_id,
        has_entity_name=True,
        original_name=name,
    )


async def test_the_curly_duplicate_of_an_area_is_merged_into_the_straight_one_with_everything_that_stood_in_it(
    hass: HomeAssistant, owner: MockConfigEntry
) -> None:
    areas, devices, entities = (
        ar.async_get(hass),
        dr.async_get(hass),
        er.async_get(hass),
    )
    floor = fr.async_get(hass).async_create("Upstairs")
    keep = areas.async_create(STRAIGHT, floor_id=floor.floor_id)
    drop = areas.async_create(CURLY)

    lamp = add_device(hass, owner, "lamp", "Lamp")
    devices.async_update_device(lamp.id, area_id=drop.id)
    night_light = add_entity(
        hass, owner, lamp, "light", "lamp_night", "lamp_night", name="Night light"
    )
    entities.async_update_entity(night_light.entity_id, area_id=drop.id)
    # A part of a device can stand in a room of its own, and removing the room clears it.
    socket = devices.async_get_or_create_child(
        config_entry_id=owner.entry_id,
        identifiers={("mqtt", "lamp_socket")},
        name="Socket",
        parent_device_id=lamp.id,
    )
    devices.async_update_child_device(socket.id, area_id=drop.id)

    findings = naming_scan.async_scan(hass)
    assert findings["duplicate_areas"] == [
        {
            "keep": keep.id,
            "keep_name": STRAIGHT,
            "drop": drop.id,
            "drop_name": CURLY,
            "devices": 1,
        }
    ]

    done = naming_scan.async_apply(hass, findings, include_entity_ids=False)

    assert done["duplicate_areas"] == 1
    assert areas.async_get_area(drop.id) is None
    assert areas.async_get_area(keep.id).name == STRAIGHT
    assert devices.async_get(lamp.id).area_id == keep.id
    assert entities.async_get(night_light.entity_id).area_id == keep.id
    assert devices.async_get(socket.id).area_id == keep.id, (
        "the part of the device lost its room with the duplicate"
    )


async def test_an_entity_that_may_not_have_an_area_of_its_own_does_not_stop_the_merge(
    hass: HomeAssistant, owner: MockConfigEntry
) -> None:
    """Home Assistant refuses an area on an entity with no name of its own, but registries written before that rule hold some."""
    areas, devices, entities = (
        ar.async_get(hass),
        dr.async_get(hass),
        er.async_get(hass),
    )
    keep = areas.async_create(
        STRAIGHT, floor_id=fr.async_get(hass).async_create("Upstairs").floor_id
    )
    drop = areas.async_create(CURLY)
    lamp = add_device(hass, owner, "lamp", "Lamp")
    devices.async_update_device(lamp.id, area_id=drop.id)
    main = add_entity(hass, owner, lamp, "light", "lamp_main", "lamp_main")
    entities.entities[main.entity_id] = attr.evolve(main, area_id=drop.id)
    night_light = add_entity(
        hass, owner, lamp, "light", "lamp_night", "lamp_night", name="Night light"
    )
    entities.async_update_entity(night_light.entity_id, area_id=drop.id)

    done = naming_scan.async_apply(
        hass, naming_scan.async_scan(hass), include_entity_ids=False
    )

    assert done["duplicate_areas"] == 1
    assert areas.async_get_area(drop.id) is None
    assert devices.async_get(lamp.id).area_id == keep.id
    assert entities.async_get(night_light.entity_id).area_id == keep.id, (
        "the entity that can hold an area still moves"
    )
    assert entities.async_get(main.entity_id).area_id is None, (
        "the one that cannot is left to its device's area"
    )


async def test_a_lone_area_with_a_curly_name_is_renamed_in_place(
    hass: HomeAssistant,
) -> None:
    areas = ar.async_get(hass)
    study = areas.async_create("Dad\u2019s study")

    findings = naming_scan.async_scan(hass)
    assert findings["areas"] == [
        {"area_id": study.id, "current": "Dad\u2019s study", "fixed": "Dad's study"}
    ]
    naming_scan.async_apply(hass, findings, include_entity_ids=False)

    assert areas.async_get_area(study.id).name == "Dad's study"
    assert naming_scan.async_scan(hass) == {
        "devices": [],
        "areas": [],
        "duplicate_areas": [],
        "entities": [],
    }


@pytest.mark.parametrize(
    ("include_entity_ids", "entity_id"),
    [(False, "light.indigos_lamp"), (True, "light.indigo_s_lamp")],
)
async def test_a_curly_device_name_is_overridden_and_its_entity_ids_follow_only_when_the_operator_agreed(
    hass: HomeAssistant,
    owner: MockConfigEntry,
    include_entity_ids: bool,
    entity_id: str,
) -> None:
    devices = dr.async_get(hass)
    lamp = add_device(hass, owner, "indigo_lamp", "Indigo\u2019s Lamp")
    light = add_entity(hass, owner, lamp, "light", "indigo_lamp", "indigos_lamp")
    assert light.entity_id == "light.indigos_lamp"

    findings = naming_scan.async_scan(hass)
    assert [item["fixed"] for item in findings["devices"]] == ["Indigo's Lamp"]
    assert [
        (item["entity_id"], item["new_entity_id"]) for item in findings["entities"]
    ] == [("light.indigos_lamp", "light.indigo_s_lamp")]
    naming_scan.async_apply(hass, findings, include_entity_ids=include_entity_ids)

    assert devices.async_get(lamp.id).name_by_user == "Indigo's Lamp"
    assert devices.async_get(lamp.id).name == "Indigo\u2019s Lamp", (
        "the integration's own name is left to the integration"
    )
    assert er.async_get(hass).async_get(entity_id).device_id == lamp.id


async def test_entity_ids_still_keyed_to_a_zigbee_address_are_renamed_to_the_device_name(
    hass: HomeAssistant, owner: MockConfigEntry
) -> None:
    lamp = add_device(hass, owner, f"zigbee2mqtt_{LAMP}", "Hall lamp")
    unnamed = add_device(
        hass, owner, "zigbee2mqtt_0x00158d0001234999", "0x00158d0001234999"
    )
    light = add_entity(hass, owner, lamp, "light", "lamp", LAMP)
    add_entity(hass, owner, lamp, "sensor", "lamp_battery", f"{LAMP}_battery")
    waiting = add_entity(hass, owner, unnamed, "light", "waiting", "0x00158d0001234999")
    assert light.entity_id == f"light.{LAMP}"

    assert naming_scan.async_normalize_machine_ids(hass) == 2

    registry = er.async_get(hass)
    assert registry.async_get(light.entity_id) is None
    assert registry.async_get("light.hall_lamp").unique_id == "lamp"
    assert registry.async_get("sensor.hall_lamp_battery").unique_id == "lamp_battery"
    assert registry.async_get(waiting.entity_id) is not None, (
        "a device that has no name yet keeps its id"
    )
