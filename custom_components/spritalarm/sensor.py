"""Sensors: cheapest price per fuel type, petrol stations, charging stations and the commute."""

from __future__ import annotations

from homeassistant.components.sensor import SensorEntity, SensorStateClass
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from . import SpritAlarmConfigEntry
from .const import FAST_CHARGER_KW, FUEL_NAMES
from .coordinator import SpritAlarmCoordinator
from .entity import SpritAlarmEntity
from .sources import commute, econtrol

MAX_ROWS_ATTR = 40


async def async_setup_entry(
    hass: HomeAssistant,
    entry: SpritAlarmConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    coordinator = entry.runtime_data
    entities: list[SensorEntity] = [StationsSensor(coordinator)]
    entities += [BestPriceSensor(coordinator, fuel) for fuel in coordinator.fuel_types]
    if coordinator.charging_enabled:
        entities.append(ChargingSensor(coordinator))
    if coordinator.commute_enabled:
        entities.append(CommuteSensor(coordinator))
        entities += [CommuteBestPriceSensor(coordinator, fuel) for fuel in coordinator.fuel_types]
    async_add_entities(entities)


class StationsSensor(SpritAlarmEntity, SensorEntity):
    """Number of petrol stations in the radius; the attributes carry the lists for the card."""

    _attr_icon = "mdi:gas-station"
    _attr_translation_key = "stations"
    _attr_state_class = SensorStateClass.MEASUREMENT
    _attr_native_unit_of_measurement = "Tankstellen"
    # The full lists are for dashboards only, keep them out of the database.
    _unrecorded_attributes = frozenset({"fuels", "start_address", "errors"})

    def __init__(self, coordinator: SpritAlarmCoordinator) -> None:
        super().__init__(coordinator, "stations")

    @property
    def native_value(self) -> int:
        return len({s.id for stations in self.coordinator.data.fuels.values() for s in stations})

    @property
    def extra_state_attributes(self) -> dict:
        c = self.coordinator
        data = c.data
        return {
            "radius_km": c.radius_km,
            "start_address": data.home_address,
            "errors": data.errors,
            "alarms": {FUEL_NAMES[f]: sid for f, sid in data.alarms.items()},
            "fuel_names": {f: FUEL_NAMES[f] for f in c.fuel_types},
            "fuels": {
                fuel: [
                    {
                        "id": s.id,
                        "name": s.name,
                        "brand": s.brand,
                        "address": s.address,
                        "city": s.city,
                        "lat": s.lat,
                        "lon": s.lon,
                        "price": s.price,
                        "open": s.open,
                        "distance_km": s.distance_km,
                        "favorite": c.is_favorite(s),
                        "alarm": data.alarms.get(fuel) == s.id,
                    }
                    for s in stations[:MAX_ROWS_ATTR]
                ]
                for fuel, stations in data.fuels.items()
            },
        }


class BestPriceSensor(SpritAlarmEntity, SensorEntity):
    """Cheapest open station for one fuel type (€/l)."""

    _attr_icon = "mdi:cash-check"
    _attr_translation_key = "best_price"
    _attr_native_unit_of_measurement = "€/l"
    _attr_suggested_display_precision = 3
    _attr_state_class = SensorStateClass.MEASUREMENT

    def __init__(self, coordinator: SpritAlarmCoordinator, fuel: str) -> None:
        super().__init__(coordinator, f"best_price_{fuel.lower()}")
        self.fuel = fuel
        self._attr_translation_placeholders = {"fuel": FUEL_NAMES[fuel]}

    def _best(self):
        return econtrol.cheapest(self.coordinator.data.fuels.get(self.fuel, []))

    @property
    def native_value(self) -> float | None:
        best = self._best()
        return best.price if best else None

    @property
    def extra_state_attributes(self) -> dict:
        best = self._best()
        attrs = {"fuel": self.fuel, "fuel_name": FUEL_NAMES[self.fuel], "limit": self.coordinator.limit(self.fuel)}
        if best:
            attrs.update(
                {
                    "station": best.name,
                    "address": ", ".join(x for x in (best.address, f"{best.postal_code} {best.city}".strip()) if x),
                    "distance_km": best.distance_km,
                    "latitude": best.lat,
                    "longitude": best.lon,
                    "alarm": self.coordinator.data.alarms.get(self.fuel) == best.id,
                }
            )
        return attrs


class ChargingSensor(SpritAlarmEntity, SensorEntity):
    """Number of charging stations in the radius."""

    _attr_icon = "mdi:ev-station"
    _attr_translation_key = "charging"
    _attr_state_class = SensorStateClass.MEASUREMENT
    _attr_native_unit_of_measurement = "Ladestationen"
    _unrecorded_attributes = frozenset({"stations"})

    def __init__(self, coordinator: SpritAlarmCoordinator) -> None:
        super().__init__(coordinator, "charging")

    @property
    def native_value(self) -> int | None:
        stations = self.coordinator.data.charging
        return None if stations is None else len(stations)

    @property
    def extra_state_attributes(self) -> dict:
        stations = self.coordinator.data.charging or []
        fast = [s for s in stations if (s.max_power_kw or 0) >= FAST_CHARGER_KW]
        nearest_fast = fast[0] if fast else None
        priced = [s for s in stations if s.price_kwh is not None]
        cheapest = min(priced, key=lambda s: (s.price_kwh, s.distance_km or 0)) if priced else None
        return {
            "source": self.coordinator.data.charging_source,
            "fast_chargers": len(fast),
            "nearest_fast_charger": nearest_fast.name if nearest_fast else None,
            "nearest_fast_charger_km": nearest_fast.distance_km if nearest_fast else None,
            "stations_with_price": len(priced),
            "adhoc_stations": sum(1 for s in stations if s.adhoc),
            "cheapest_price_kwh": cheapest.price_kwh if cheapest else None,
            "cheapest_price_station": cheapest.name if cheapest else None,
            "stations": [s.as_dict() for s in stations[:MAX_ROWS_ATTR]],
        }


def _commute_row(c: SpritAlarmCoordinator, s, fuel: str) -> dict:
    alarms = c.data.alarms if c.data else {}
    return {
        "id": s.id, "name": s.name, "brand": s.brand, "address": s.address, "city": s.city,
        "lat": s.lat, "lon": s.lon, "price": s.price, "open": s.open,
        "route_km": s.route_km, "detour_km": s.detour_km,
        "favorite": c.is_favorite(s), "alarm": alarms.get(fuel) == s.id,
    }


class CommuteSensor(SpritAlarmEntity, SensorEntity):
    """Commuter mode: petrol stations along the route; the attributes carry the lists for the card."""

    _attr_icon = "mdi:car-arrow-right"
    _attr_translation_key = "commute"
    _attr_state_class = SensorStateClass.MEASUREMENT
    _attr_native_unit_of_measurement = "Tankstellen"
    _unrecorded_attributes = frozenset({"fuels", "from", "to"})

    def __init__(self, coordinator: SpritAlarmCoordinator) -> None:
        super().__init__(coordinator, "commute")

    @property
    def native_value(self) -> int | None:
        c = self.coordinator
        if not c.data or not c.data.commute:
            return None
        return len({s.id for fuel in c.fuel_types for s in c.commute_stations(fuel)})

    @property
    def extra_state_attributes(self) -> dict:
        c = self.coordinator
        info = (c.data.commute if c.data else None) or {}
        best = {f: commute.best(c.commute_stations(f)) for f in c.fuel_types}
        return {
            "from": info.get("from") or c.commute_from,
            "to": info.get("to") or c.commute_to,
            "distance_km": info.get("distance_km"),
            "duration_min": info.get("duration_min"),
            "max_detour_km": c.commute_detour_km,
            "avoid_motorways": c.commute_avoid_motorways,
            "best": {f: s.id for f, s in best.items() if s},
            "fuels": {
                f: [_commute_row(c, s, f) for s in c.commute_stations(f)[:MAX_ROWS_ATTR]] for f in c.fuel_types
            },
        }


class CommuteBestPriceSensor(SpritAlarmEntity, SensorEntity):
    """Commuter mode: cheapest open station on the way for one fuel type (€/l)."""

    _attr_icon = "mdi:car-arrow-right"
    _attr_translation_key = "commute_best_price"
    _attr_native_unit_of_measurement = "€/l"
    _attr_suggested_display_precision = 3
    _attr_state_class = SensorStateClass.MEASUREMENT

    def __init__(self, coordinator: SpritAlarmCoordinator, fuel: str) -> None:
        super().__init__(coordinator, f"commute_best_price_{fuel.lower()}")
        self.fuel = fuel
        self._attr_translation_placeholders = {"fuel": FUEL_NAMES[fuel]}

    def _best(self):
        return commute.best(self.coordinator.commute_stations(self.fuel))

    @property
    def native_value(self) -> float | None:
        best = self._best()
        return best.price if best else None

    @property
    def extra_state_attributes(self) -> dict:
        best = self._best()
        attrs = {"fuel": self.fuel, "fuel_name": FUEL_NAMES[self.fuel]}
        if best:
            home = econtrol.cheapest(self.coordinator.data.fuels.get(self.fuel, [])) if self.coordinator.data else None
            attrs.update(
                {
                    "station": best.name,
                    "address": ", ".join(x for x in (best.address, f"{best.postal_code} {best.city}".strip()) if x),
                    "route_km": best.route_km,
                    "detour_km": best.detour_km,
                    "latitude": best.lat,
                    "longitude": best.lon,
                    # positive = cheaper on the way than the cheapest station at home
                    "saving_cent": round((home.price - best.price) * 100, 1) if home and home.price else None,
                }
            )
        return attrs
