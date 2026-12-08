"""SpritAlarm: Spritpreise und E-Ladestationen in Österreich für Home Assistant."""

from __future__ import annotations

from pathlib import Path

import voluptuous as vol

from homeassistant.components import frontend, panel_custom, websocket_api
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant, ServiceCall, callback
import homeassistant.helpers.config_validation as cv
from homeassistant.loader import async_get_integration

from .const import (
    CONF_COMMUTE_DETOUR,
    CONF_FAVORITE_BRANDS,
    CONF_LIMIT_PREFIX,
    CONF_NOTIFY_ENTITY,
    DOMAIN,
    FUEL_NAMES,
    PANEL_COMPONENT,
    PANEL_STATIC_URL,
    PANEL_URL_PATH,
    SERVICE_REFRESH,
)
from .coordinator import SpritAlarmCoordinator

PLATFORMS = [Platform.NUMBER, Platform.SELECT, Platform.SENSOR, Platform.SWITCH, Platform.TEXT]
CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)

type SpritAlarmConfigEntry = ConfigEntry[SpritAlarmCoordinator]

FRONTEND_DIR = Path(__file__).parent / "frontend"


async def async_setup(hass: HomeAssistant, config: dict) -> bool:
    hass.data[f"{DOMAIN}_version"] = str((await async_get_integration(hass, DOMAIN)).version or "")
    websocket_api.async_register_command(hass, ws_data)

    async def refresh(call: ServiceCall) -> None:
        for entry in hass.config_entries.async_loaded_entries(DOMAIN):
            await entry.runtime_data.async_request_refresh()

    hass.services.async_register(DOMAIN, SERVICE_REFRESH, refresh, schema=vol.Schema({}))
    return True


async def async_setup_entry(hass: HomeAssistant, entry: SpritAlarmConfigEntry) -> bool:
    coordinator = SpritAlarmCoordinator(hass, entry)
    hass.data[f"{DOMAIN}_options_{entry.entry_id}"] = _reload_relevant(coordinator)
    await coordinator.async_load_cache()
    await coordinator.async_config_entry_first_refresh()
    entry.runtime_data = coordinator

    await _async_register_panel(hass)
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    entry.async_on_unload(entry.add_update_listener(_async_reload))
    return True


async def async_unload_entry(hass: HomeAssistant, entry: SpritAlarmConfigEntry) -> bool:
    unloaded = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if unloaded:
        hass.data.pop(f"{DOMAIN}_options_{entry.entry_id}", None)
    if unloaded and not [
        e for e in hass.config_entries.async_loaded_entries(DOMAIN) if e.entry_id != entry.entry_id
    ]:
        frontend.async_remove_panel(hass, PANEL_URL_PATH)
        hass.data.pop(f"{DOMAIN}_panel", None)
    return unloaded


def _reload_relevant(coordinator: SpritAlarmCoordinator) -> tuple:
    """Everything except the alarm rules (limits, favourites, notifier, detour) needs a reload (new fetch)."""
    opts = {
        k: v
        for k, v in coordinator.opts.items()
        if k not in (CONF_FAVORITE_BRANDS, CONF_NOTIFY_ENTITY, CONF_COMMUTE_DETOUR) and not k.startswith(CONF_LIMIT_PREFIX)
    }
    return (sorted(opts.items(), key=str), coordinator.brand_names)


async def _async_reload(hass: HomeAssistant, entry: SpritAlarmConfigEntry) -> None:
    coordinator = entry.runtime_data
    key = f"{DOMAIN}_options_{entry.entry_id}"
    if hass.data.get(key) == _reload_relevant(coordinator):
        # Only a limit or a brand switch changed: no need to download everything again.
        await coordinator.async_recheck()
        return
    await hass.config_entries.async_reload(entry.entry_id)


async def _async_register_panel(hass: HomeAssistant) -> None:
    if hass.data.get(f"{DOMAIN}_panel"):
        return
    if not hass.data.get(f"{DOMAIN}_static"):
        await hass.http.async_register_static_paths(
            [StaticPathConfig(PANEL_STATIC_URL, str(FRONTEND_DIR), cache_headers=False)]
        )
        hass.data[f"{DOMAIN}_static"] = True
    panel = await hass.async_add_executor_job((FRONTEND_DIR / "spritalarm-panel.js").stat)
    card = await hass.async_add_executor_job((FRONTEND_DIR / "spritalarm-card.js").stat)
    # Dashboard card "custom:spritalarm-card": loaded on every page, no resource to add by hand.
    if not hass.data.get(f"{DOMAIN}_card"):
        frontend.add_extra_js_url(hass, f"{PANEL_STATIC_URL}/spritalarm-card.js?v={card.st_mtime_ns}")
        hass.data[f"{DOMAIN}_card"] = True
    await panel_custom.async_register_panel(
        hass,
        frontend_url_path=PANEL_URL_PATH,
        webcomponent_name=PANEL_COMPONENT,
        sidebar_title="SpritAlarm",
        sidebar_icon="mdi:gas-station",
        module_url=f"{PANEL_STATIC_URL}/spritalarm-panel.js?v={panel.st_mtime_ns}",
        require_admin=False,
        config={},
    )
    hass.data[f"{DOMAIN}_panel"] = True


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/data"})
@callback
def ws_data(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    """Everything the sidebar panel needs in one call."""
    entries = hass.config_entries.async_loaded_entries(DOMAIN)
    if not entries:
        connection.send_result(msg["id"], {"configured": False})
        return
    coordinator: SpritAlarmCoordinator = entries[0].runtime_data
    data = coordinator.data
    alarms = data.alarms if data else {}
    connection.send_result(
        msg["id"],
        {
            "configured": True,
            "version": hass.data.get(f"{DOMAIN}_version"),
            "updated": data.updated.isoformat() if data and data.updated else None,
            "errors": data.errors if data else {},
            "fuel_names": {f: FUEL_NAMES[f] for f in coordinator.fuel_types},
            "favorite_brands": coordinator.favorite_brands,
            "limits": {f: coordinator.limit(f) for f in coordinator.fuel_types},
            "radius_km": coordinator.radius_km,
            "start_address": data.home_address if data else None,
            "home": {"lat": hass.config.latitude, "lon": hass.config.longitude},
            "fuels": {
                fuel: [
                    {**s.as_dict(), "favorite": coordinator.is_favorite(s), "alarm": alarms.get(fuel) == s.id}
                    for s in stations
                ]
                for fuel, stations in (data.fuels if data else {}).items()
            },
            "charging_enabled": coordinator.charging_enabled,
            "charging_source": data.charging_source if data else None,
            "charging": [s.as_dict() for s in (data.charging or [])] if data else [],
            "commute": _commute_ws(coordinator, data, alarms),
        },
    )


def _commute_ws(coordinator: SpritAlarmCoordinator, data, alarms: dict) -> dict | None:
    """Commuter mode for the panel: route and stations within the detour."""
    if not coordinator.commute_enabled:
        return None
    info = (data.commute if data else None) or {}
    return {
        "from": info.get("from") or coordinator.commute_from,
        "to": info.get("to") or coordinator.commute_to,
        "distance_km": info.get("distance_km"),
        "duration_min": info.get("duration_min"),
        "max_detour_km": coordinator.commute_detour_km,
        "avoid_motorways": coordinator.commute_avoid_motorways,
        "fuels": {
            fuel: [
                {**s.as_dict(), "favorite": coordinator.is_favorite(s), "alarm": alarms.get(fuel) == s.id}
                for s in coordinator.commute_stations(fuel, data)
            ]
            for fuel in coordinator.fuel_types
        },
    }
