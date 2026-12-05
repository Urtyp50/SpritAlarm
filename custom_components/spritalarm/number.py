"""Radius around home and the price alarm per fuel type, as editable numbers."""

from __future__ import annotations

from homeassistant.components.number import NumberEntity, NumberMode
from homeassistant.const import UnitOfLength
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from . import SpritAlarmConfigEntry
from .const import CONF_RADIUS_KM, FUEL_NAMES, limit_key
from .coordinator import SpritAlarmCoordinator
from .entity import SpritAlarmEntity


async def async_setup_entry(
    hass: HomeAssistant,
    entry: SpritAlarmConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    coordinator = entry.runtime_data
    async_add_entities(
        [RadiusNumber(coordinator, "radius")] + [PriceLimit(coordinator, fuel) for fuel in coordinator.fuel_types]
    )


class RadiusNumber(SpritAlarmEntity, NumberEntity):
    """Stored in the options, so the settings dialog shows the same value."""

    _attr_icon = "mdi:map-marker-radius"
    _attr_translation_key = "radius"
    _attr_native_min_value = 0
    _attr_native_max_value = 100
    _attr_native_step = 1
    _attr_native_unit_of_measurement = UnitOfLength.KILOMETERS
    _attr_mode = NumberMode.BOX

    @property
    def native_value(self) -> float:
        return self.coordinator.radius_km or 0

    @property
    def extra_state_attributes(self) -> dict:
        data = self.coordinator.data
        return {"start_address": data.home_address if data else None}

    async def async_set_native_value(self, value: float) -> None:
        entry = self.coordinator.config_entry
        # Changing the radius reloads the entry: stations are looked up again.
        self.hass.config_entries.async_update_entry(entry, options={**entry.options, CONF_RADIUS_KM: int(value)})


class PriceLimit(SpritAlarmEntity, NumberEntity):
    """Alarm when the cheapest station sells this fuel for at most this much (0 = off)."""

    _attr_icon = "mdi:bell-ring-outline"
    _attr_translation_key = "limit"
    _attr_native_min_value = 0
    _attr_native_max_value = 3
    _attr_native_step = 0.001
    _attr_native_unit_of_measurement = "€/l"
    _attr_mode = NumberMode.BOX

    def __init__(self, coordinator: SpritAlarmCoordinator, fuel: str) -> None:
        super().__init__(coordinator, f"limit_{fuel.lower()}")
        self.fuel = fuel
        self._attr_translation_placeholders = {"fuel": FUEL_NAMES[fuel]}

    @property
    def native_value(self) -> float:
        return self.coordinator.limit(self.fuel) or 0

    @property
    def extra_state_attributes(self) -> dict:
        return {"fuel": self.fuel, "fuel_name": FUEL_NAMES[self.fuel]}

    async def async_set_native_value(self, value: float) -> None:
        entry = self.coordinator.config_entry
        # No reload: the alarm is re-evaluated with the prices already fetched.
        self.hass.config_entries.async_update_entry(
            entry, options={**entry.options, limit_key(self.fuel): round(value, 3)}
        )
        self.async_write_ha_state()
