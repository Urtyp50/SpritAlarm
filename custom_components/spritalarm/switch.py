"""Switches: one per brand ('OMV': on = only alarm for these brands) and "avoid motorways" for the commute."""

from __future__ import annotations

from typing import Any

from homeassistant.components.switch import SwitchEntity
from homeassistant.const import EntityCategory
from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.util import slugify

from . import SpritAlarmConfigEntry
from .coordinator import SpritAlarmCoordinator
from .entity import SpritAlarmEntity
from .models import matches_brand


async def async_setup_entry(
    hass: HomeAssistant,
    entry: SpritAlarmConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    coordinator = entry.runtime_data
    switches = [BrandSwitch(coordinator, brand) for brand in coordinator.brand_names]
    # Drop switches of brands that were removed from the favourites.
    registry = er.async_get(hass)
    wanted = {s.unique_id for s in switches}
    prefix = f"{entry.entry_id}_brand_"
    for reg in er.async_entries_for_config_entry(registry, entry.entry_id):
        if reg.domain == "switch" and reg.unique_id.startswith(prefix) and reg.unique_id not in wanted:
            registry.async_remove(reg.entity_id)
    if coordinator.commute_enabled:
        switches.append(AvoidMotorwaysSwitch(coordinator))
    async_add_entities(switches)


class BrandSwitch(SpritAlarmEntity, SwitchEntity):
    """Stored in the favourite brands option, so options flow and switch stay in sync."""

    _attr_icon = "mdi:bell-ring-outline"
    _attr_entity_category = EntityCategory.CONFIG

    def __init__(self, coordinator: SpritAlarmCoordinator, brand: str) -> None:
        super().__init__(coordinator, f"brand_{slugify(brand)}")
        self._brand = brand
        self._attr_translation_key = "brand"
        self._attr_translation_placeholders = {"brand": brand}

    @property
    def is_on(self) -> bool:
        return any(b.lower() == self._brand.lower() for b in self.coordinator.favorite_brands)

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        data = self.coordinator.data
        stations = {
            s.id for fuel in (data.fuels.values() if data else []) for s in fuel if matches_brand(s.name, [self._brand])
        }
        return {"brand": self._brand, "stations": len(stations)}

    async def async_turn_on(self, **kwargs: Any) -> None:
        await self._set(True)

    async def async_turn_off(self, **kwargs: Any) -> None:
        await self._set(False)

    async def _set(self, on: bool) -> None:
        self.hass.config_entries.async_update_entry(
            self.coordinator.config_entry,
            options=self.coordinator.favorite_options(self._brand, on),
        )
        self.async_write_ha_state()


class AvoidMotorwaysSwitch(SpritAlarmEntity, SwitchEntity):
    """Commuter mode: plan the route without motorways. Stored in the options; changing it fetches the new route."""

    _attr_icon = "mdi:highway"
    _attr_entity_category = EntityCategory.CONFIG
    _attr_translation_key = "avoid_motorways"

    def __init__(self, coordinator: SpritAlarmCoordinator) -> None:
        super().__init__(coordinator, "avoid_motorways")

    @property
    def is_on(self) -> bool:
        return self.coordinator.commute_avoid_motorways

    async def async_turn_on(self, **kwargs: Any) -> None:
        await self._set(True)

    async def async_turn_off(self, **kwargs: Any) -> None:
        await self._set(False)

    async def _set(self, on: bool) -> None:
        if on == self.is_on:
            return
        self.hass.config_entries.async_update_entry(
            self.coordinator.config_entry, options=self.coordinator.avoid_motorways_options(on)
        )
