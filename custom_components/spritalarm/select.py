"""Fuel type shown in the dashboard card."""

from __future__ import annotations

from homeassistant.components.select import SelectEntity
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.helpers.restore_state import RestoreEntity

from . import SpritAlarmConfigEntry
from .const import FUEL_NAMES
from .coordinator import SpritAlarmCoordinator
from .entity import SpritAlarmEntity


async def async_setup_entry(
    hass: HomeAssistant,
    entry: SpritAlarmConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    if entry.runtime_data.fuel_types:
        async_add_entities([FuelFilter(entry.runtime_data)])


class FuelFilter(SpritAlarmEntity, SelectEntity, RestoreEntity):
    _attr_icon = "mdi:fuel"
    _attr_translation_key = "fuel_filter"

    def __init__(self, coordinator: SpritAlarmCoordinator) -> None:
        super().__init__(coordinator, "fuel_filter")
        self._attr_options = [FUEL_NAMES[f] for f in coordinator.fuel_types]
        self._attr_current_option = self._attr_options[0]

    @property
    def extra_state_attributes(self) -> dict:
        return {"fuel": next((k for k, v in FUEL_NAMES.items() if v == self.current_option), None)}

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        if (last := await self.async_get_last_state()) and last.state in self.options:
            self._attr_current_option = last.state

    async def async_select_option(self, option: str) -> None:
        self._attr_current_option = option
        self.async_write_ha_state()
