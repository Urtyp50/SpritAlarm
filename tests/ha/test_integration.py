"""Integration test inside a real Home Assistant core (pytest-homeassistant-custom-component)."""

import json
from pathlib import Path
from unittest.mock import patch

import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry

from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType

from custom_components.spritalarm.const import DOMAIN, EVENT_PRICE_ALARM
from custom_components.spritalarm.sources import charging, econtrol, osm

FIXTURES = Path(__file__).parents[1] / "fixtures"

OPTIONS = {
    "fuel_types": ["DIE", "GAS"],
    "radius_km": 5,
    "limit_DIE": 1.95,
    "charging": True,
}


@pytest.fixture(autouse=True)
def _custom(enable_custom_integrations):
    yield


@pytest.fixture
async def steyr(hass: HomeAssistant):
    await hass.config.async_update(latitude=48.039, longitude=14.419)


@pytest.fixture
def mock_sources(aioclient_mock):
    aioclient_mock.get(
        econtrol.URL, params=econtrol.params(48.039, 14.419, "DIE"), text=(FIXTURES / "econtrol_die.json").read_text()
    )
    aioclient_mock.get(
        econtrol.URL, params=econtrol.params(48.039, 14.419, "GAS"), text=(FIXTURES / "econtrol_gas.json").read_text()
    )
    # nightly file not reachable: the integration falls back to Overpass
    aioclient_mock.get(charging.PUBLISHED_URL, status=404)
    aioclient_mock.post(charging.OVERPASS_URLS[0], text=(FIXTURES / "overpass_charging.json").read_text())
    aioclient_mock.get(osm.REVERSE_URL, text=json.dumps({"address": {"road": "Stadtplatz", "postcode": "4400", "city": "Steyr"}}))
    return aioclient_mock


async def _setup(hass: HomeAssistant, options: dict) -> MockConfigEntry:
    entry = MockConfigEntry(domain=DOMAIN, title="SpritAlarm", data={}, options=options)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


async def test_config_flow(hass: HomeAssistant) -> None:
    result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": "user"})
    assert result["type"] is FlowResultType.FORM
    result2 = await hass.config_entries.flow.async_configure(result["flow_id"], {"fuel_types": [], "charging": False})
    assert result2["errors"] == {"fuel_types": "nothing_selected"}
    with patch("custom_components.spritalarm.async_setup_entry", return_value=True):
        result3 = await hass.config_entries.flow.async_configure(result["flow_id"], OPTIONS)
    assert result3["type"] is FlowResultType.CREATE_ENTRY


async def test_setup_entities_and_alarm(hass: HomeAssistant, steyr, mock_sources) -> None:
    events = []
    hass.bus.async_listen(EVENT_PRICE_ALARM, events.append)
    entry = await _setup(hass, OPTIONS)
    data = entry.runtime_data.data
    assert not data.errors
    assert data.home_address == "Stadtplatz, 4400 Steyr"

    best = hass.states.get("sensor.spritalarm_bester_preis_diesel") or hass.states.get("sensor.spritalarm_best_price_diesel")
    assert best is not None and float(best.state) == 1.945
    # CNG: no station within 5 km
    assert all(s.distance_km <= 5 for s in data.fuels["GAS"])

    # Diesel 1,945 <= 1,95: one alarm, announced once
    assert "DIE" in data.alarms
    assert len(events) == 1 and events[0].data["price"] == 1.945
    await entry.runtime_data.async_refresh()
    await hass.async_block_till_done()
    assert len(events) == 1  # same price: no second alarm

    stations = hass.states.get("sensor.spritalarm_tankstellen") or hass.states.get("sensor.spritalarm_petrol_stations")
    assert stations is not None and int(stations.state) >= 5
    assert stations.attributes["fuels"]["DIE"][0]["alarm"] is True

    charging_state = hass.states.get("sensor.spritalarm_ladestationen") or hass.states.get("sensor.spritalarm_charging_stations")
    assert charging_state is not None and int(charging_state.state) > 0
    assert charging_state.attributes["fast_chargers"] >= 1


async def test_limit_change_rechecks_without_fetch(hass: HomeAssistant, steyr, mock_sources) -> None:
    entry = await _setup(hass, {**OPTIONS, "limit_DIE": 1.9})
    assert "DIE" not in entry.runtime_data.data.alarms
    calls = mock_sources.call_count
    limit = next(
        s.entity_id for s in hass.states.async_all("number") if s.attributes.get("fuel") == "DIE"
    )
    await hass.services.async_call("number", "set_value", {"entity_id": limit, "value": 1.95}, blocking=True)
    await hass.async_block_till_done()
    assert "DIE" in entry.runtime_data.data.alarms
    assert mock_sources.call_count == calls  # nothing downloaded again


async def test_favorite_brand_limits_alarm(hass: HomeAssistant, steyr, mock_sources) -> None:
    # Only Turmöl counts: its diesel price (1,949) is above 1,947
    entry = await _setup(hass, {**OPTIONS, "limit_DIE": 1.947, "favorite_brands": "Turmöl"})
    assert "DIE" not in entry.runtime_data.data.alarms
    switch = next(
        s.entity_id for s in hass.states.async_all("switch") if s.attributes.get("brand") == "Turmöl"
    )
    assert hass.states.get(switch).state == "on"
    await hass.services.async_call("switch", "turn_off", {"entity_id": switch}, blocking=True)
    await hass.async_block_till_done()
    # all brands again: Avanti at 1,945 alarms
    assert "DIE" in entry.runtime_data.data.alarms


async def test_websocket(hass: HomeAssistant, steyr, mock_sources, hass_ws_client) -> None:
    await _setup(hass, OPTIONS)
    client = await hass_ws_client(hass)
    await client.send_json({"id": 1, "type": "spritalarm/data"})
    msg = await client.receive_json()
    assert msg["success"]
    result = msg["result"]
    assert result["configured"] and result["fuel_names"] == {"DIE": "Diesel", "GAS": "CNG"}
    assert result["fuels"]["DIE"][0]["alarm"] is True
    assert result["charging"] and result["charging_source"] == "openstreetmap"


# ------------------------------------------------------------------ commuter mode
import re  # noqa: E402

from custom_components.spritalarm.sources import commute  # noqa: E402

COMMUTE = {**OPTIONS, "commute_from": "Linz, Hauptplatz", "commute_to": "Steyr, Stadtplatz", "commute_detour_km": 2}


@pytest.fixture
def mock_commute(mock_sources):
    m = mock_sources
    m.get(re.compile(r"nominatim\.openstreetmap\.org/search.*q=Linz"), text=json.dumps(
        [{"lat": "48.306", "lon": "14.286", "display_name": "Hauptplatz, Innere Stadt, Linz, Oberösterreich"}]))
    m.get(re.compile(r"nominatim\.openstreetmap\.org/search.*q=Steyr"), text=json.dumps(
        [{"lat": "48.039", "lon": "14.419", "display_name": "Stadtplatz, Steyr, Oberösterreich"}]))
    m.get(re.compile(r"routing\.openstreetmap\.de/routed-car/route/v1/driving/14\.286,48\.306;14\.419,48\.039"),
          text=(FIXTURES / "osrm_linz_steyr.json").read_text())
    # every point along the route: the Steyr answer (stations near the destination)
    m.get(re.compile(r"by-address\?.*fuelType=DIE"), text=(FIXTURES / "econtrol_die.json").read_text())
    m.get(re.compile(r"by-address\?.*fuelType=GAS"), text=(FIXTURES / "econtrol_gas.json").read_text())
    return m


async def test_commute(hass: HomeAssistant, steyr, mock_commute) -> None:
    entry = await _setup(hass, COMMUTE)
    c = entry.runtime_data
    assert not c.data.errors, c.data.errors
    info = c.data.commute
    assert info["from"] == "Hauptplatz, Innere Stadt, Linz" and info["distance_km"] == 44.7
    die = c.commute_stations("DIE")
    assert die and all(s.detour_km <= 2 and s.route_km is not None for s in die)
    assert [s.route_km for s in die] == sorted(s.route_km for s in die)

    sensor = next(s for s in hass.states.async_all("sensor") if s.attributes.get("max_detour_km") is not None)
    assert int(sensor.state) >= 1 and sensor.attributes["to"] == "Stadtplatz, Steyr, Oberösterreich"
    assert sensor.attributes["fuels"]["DIE"][0]["route_km"] is not None
    best = next(s for s in hass.states.async_all("sensor")
                if s.attributes.get("fuel") == "DIE" and "route_km" in s.attributes)
    assert float(best.state) == commute.best(die).price and best.attributes["saving_cent"] is not None

    # smaller detour: filtered at once, nothing downloaded again
    calls = mock_commute.call_count
    detour = next(s.entity_id for s in hass.states.async_all("number") if s.attributes.get("unit_of_measurement") == "km"
                  and s.state == "2.0")
    await hass.services.async_call("number", "set_value", {"entity_id": detour, "value": 0}, blocking=True)
    await hass.async_block_till_done()
    assert mock_commute.call_count == calls
    assert all(s.detour_km == 0 for s in c.commute_stations("DIE"))

    # second update: addresses and route come from the cache
    geo_route = [u for _, u, *_ in mock_commute.mock_calls if "nominatim.openstreetmap.org/search" in str(u) or "routing" in str(u)]
    await c.async_refresh()
    await hass.async_block_till_done()
    again = [u for _, u, *_ in mock_commute.mock_calls if "nominatim.openstreetmap.org/search" in str(u) or "routing" in str(u)]
    assert len(again) == len(geo_route) == 3


async def test_commute_avoid_motorways(hass: HomeAssistant, steyr, mock_commute) -> None:
    mock_commute.get(commute.VALHALLA_URL, text=(FIXTURES / "valhalla_linz_steyr_no_motorway.json").read_text())
    entry = await _setup(hass, COMMUTE)
    assert entry.runtime_data.data.commute["distance_km"] == 44.7  # OSRM, with motorways
    switch = next(s.entity_id for s in hass.states.async_all("switch") if s.attributes.get("icon") == "mdi:highway")
    assert hass.states.get(switch).state == "off"

    await hass.services.async_call("switch", "turn_on", {"entity_id": switch}, blocking=True)
    await hass.async_block_till_done()
    c = entry.runtime_data
    assert entry.options["commute_avoid_motorways"] is True
    assert c.data.commute["distance_km"] == 43.0 and c.data.commute["avoid_motorways"] is True
    assert any("valhalla1.openstreetmap.de" in str(u) for _, u, *_ in mock_commute.mock_calls)
    assert c.commute_stations("DIE")
    assert hass.states.get(switch).state == "on"


async def test_commute_needs_both_addresses(hass: HomeAssistant) -> None:
    result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": "user"})
    result2 = await hass.config_entries.flow.async_configure(result["flow_id"], {**OPTIONS, "commute_from": "Linz"})
    assert result2["errors"] == {"commute_to": "commute_incomplete"}
