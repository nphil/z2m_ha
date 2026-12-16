"""Setting the integration up and taking it down again: the flow, the panel, the card and the label."""

from __future__ import annotations

from unittest.mock import patch

from homeassistant.config_entries import SOURCE_USER, ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers import label_registry as lr
from pytest_homeassistant.common import MockConfigEntry

from custom_components.z2m import naming_scan
from custom_components.z2m.const import (
    CARD_JS,
    CONF_BASE_TOPIC,
    CONF_LABEL_ID,
    DOMAIN,
    LABEL_NAME,
    PANEL_URL_PATH,
)
from custom_components.z2m.repairs import async_create_fix_flow


async def test_the_config_flow_asks_for_the_base_topic_and_allows_one_entry(
    hass: HomeAssistant, mqtt
) -> None:
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": SOURCE_USER}
    )
    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "user"

    with patch("custom_components.z2m.async_setup_entry", return_value=True):
        result = await hass.config_entries.flow.async_configure(
            result["flow_id"], {CONF_BASE_TOPIC: "garage-zigbee"}
        )
        await hass.async_block_till_done()
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["title"] == "Zigbee"
    assert result["data"] == {CONF_BASE_TOPIC: "garage-zigbee"}

    again = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": SOURCE_USER}
    )
    assert again["type"] is FlowResultType.ABORT
    assert again["reason"] == "single_instance_allowed"


async def test_the_entry_puts_the_panel_the_card_and_the_label_in_place_and_takes_them_away_again(
    hass: HomeAssistant, mqtt
) -> None:
    entry = MockConfigEntry(
        domain=DOMAIN, title="Zigbee", data={CONF_BASE_TOPIC: "zigbee2mqtt"}
    )
    entry.add_to_hass(hass)

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    assert entry.state is ConfigEntryState.LOADED
    panel = hass.data["frontend_panels"][PANEL_URL_PATH]
    assert panel.config_panel_domain == DOMAIN, "the Configure button opens the panel"
    assert any(CARD_JS in url for url in hass.data["frontend_extra_module_url"].urls), (
        "the map card is a dashboard resource"
    )
    label_id = entry.data[CONF_LABEL_ID]
    assert lr.async_get(hass).async_get_label(label_id).name == LABEL_NAME
    assert naming_scan.async_get_watcher(hass) is not None

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()

    assert entry.state is ConfigEntryState.NOT_LOADED
    assert PANEL_URL_PATH not in hass.data["frontend_panels"]
    assert not any(
        CARD_JS in url for url in hass.data["frontend_extra_module_url"].urls
    )
    assert naming_scan.async_get_watcher(hass) is None
    assert lr.async_get(hass).async_get_label(label_id) is not None, (
        "the label outlives a reload"
    )


async def test_the_naming_issue_is_raised_for_curly_punctuation_and_the_fix_flow_clears_it(
    hass: HomeAssistant,
) -> None:
    from homeassistant.helpers import area_registry as ar

    areas = ar.async_get(hass)
    study = areas.async_create("Dad\u2019s study")

    naming_scan.async_refresh_issue(hass)
    issue = ir.async_get(hass).async_get_issue(DOMAIN, naming_scan.ISSUE_ID)
    assert issue is not None and issue.is_fixable

    flow = await async_create_fix_flow(hass, naming_scan.ISSUE_ID, None)
    flow.hass = hass
    menu = await flow.async_step_init()
    assert menu["type"] is FlowResultType.MENU
    assert set(menu["menu_options"]) == {"names", "everything"}

    done = await flow.async_step_names()
    assert done["type"] is FlowResultType.CREATE_ENTRY
    assert areas.async_get_area(study.id).name == "Dad's study"
    assert ir.async_get(hass).async_get_issue(DOMAIN, naming_scan.ISSUE_ID) is None


async def test_the_panel_is_registered_as_handling_its_own_safe_area(
    hass: HomeAssistant, mqtt
) -> None:
    """Otherwise HA pads the container and the header pads again: a band on iOS."""
    entry = MockConfigEntry(
        domain=DOMAIN, title="Zigbee", data={CONF_BASE_TOPIC: "zigbee2mqtt"}
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    custom = hass.data["frontend_panels"][PANEL_URL_PATH].config["_panel_custom"]
    assert custom["handle_safe_area"] is True


def test_a_release_without_the_safe_area_option_still_registers_the_panel() -> None:
    """The option is looked up on the function, never assumed."""
    from custom_components.z2m import _safe_area_kwargs

    async def old_release(hass, frontend_url_path, webcomponent_name):  # noqa: ARG001
        return None

    async def new_release(
        hass, frontend_url_path, webcomponent_name, handle_safe_area=False
    ):  # noqa: ARG001
        return None

    with patch("custom_components.z2m.panel_custom.async_register_panel", old_release):
        assert _safe_area_kwargs() == {}
    with patch("custom_components.z2m.panel_custom.async_register_panel", new_release):
        assert _safe_area_kwargs() == {"handle_safe_area": True}
