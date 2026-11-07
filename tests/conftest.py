"""Fixtures for the Zigbee panel's tests.

The integration is loaded from this repository, MQTT is the test harness's own mock,
and every test fails if Home Assistant reports that the integration used something it
is retiring: those reports are a log line today and an exception the release after
the deadline, so a test is the cheapest place to learn about them.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator, Generator
from unittest.mock import MagicMock, Mock

import pytest
from homeassistant.core import HomeAssistant

from custom_components.z2m.const import DOMAIN


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(enable_custom_integrations: None) -> None:
    """Lets the tests load the integration from the repository."""


@pytest.fixture(autouse=True)
def no_deprecated_calls(caplog: pytest.LogCaptureFixture) -> Generator[None]:
    """Fails the test when Home Assistant says this integration used a retiring API."""
    yield
    # Teardown only sees its own records, so the report is looked up in the phases the
    # test itself ran in.
    records = [*caplog.get_records("setup"), *caplog.get_records("call")]
    reports = [
        record.getMessage()
        for record in records
        if record.name == "homeassistant.helpers.frame"
        and f"integration '{DOMAIN}'" in record.getMessage()
    ]
    assert not reports, "\n".join(reports)


@pytest.fixture
async def mqtt(
    hass: HomeAssistant, mqtt_mock: MagicMock, mqtt_client_mock: MagicMock
) -> AsyncGenerator[MagicMock]:
    """The harness's MQTT, with the socket its fake client opened closed again.

    MQTT keeps a housekeeping timer running for as long as its socket is open, and
    the fake client never closes the one it pretends to open, so without this every
    test that uses MQTT ends with a timer left over and fails the harness's check.
    """
    yield mqtt_mock
    mqtt_client_mock.on_socket_close(
        mqtt_client_mock, None, Mock(fileno=Mock(return_value=-1))
    )
