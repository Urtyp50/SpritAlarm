"""Fetch fuel prices and charging stations, and announce price alarms."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from datetime import datetime
import logging
from typing import Any

import aiohttp

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.storage import Store
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed
from homeassistant.util import dt as dt_util

from .const import (
    BRANDS,
    CHARGING_FALLBACK_RADIUS_KM,
    CHARGING_MAX_AGE,
    CONF_CHARGING,
    CONF_COMMUTE_AVOID_MOTORWAYS,
    CONF_COMMUTE_DETOUR,
    CONF_COMMUTE_FROM,
    CONF_COMMUTE_TO,
    CONF_FAVORITE_BRANDS,
    CONF_FUEL_TYPES,
    CONF_MIN_POWER_KW,
    CONF_NOTIFY_ENTITY,
    CONF_OCM_API_KEY,
    CONF_RADIUS_KM,
    DEFAULT_CHARGING,
    DEFAULT_FUEL_TYPES,
    DOMAIN,
    EVENT_PRICE_ALARM,
    FUEL_NAMES,
    REQUEST_TIMEOUT,
    ROUTE_MAX_AGE,
    STORAGE_KEY,
    STORAGE_VERSION,
    UPDATE_INTERVAL,
    USER_AGENT,
    limit_key,
)
from .models import ChargingStation, FuelStation, matches_brand
from .sources import charging, commute, econtrol, osm

_LOGGER = logging.getLogger(__name__)

CHARGING = "charging"
COMMUTE = "commute"
# E-Control is asked for this many points of the route at the same time
COMMUTE_PARALLEL = 4


@dataclass
class SpritData:
    # fuel type -> stations within the radius, cheapest first
    fuels: dict[str, list[FuelStation]] = field(default_factory=dict)
    charging: list[ChargingStation] | None = None
    charging_source: str | None = None
    errors: dict[str, str] = field(default_factory=dict)
    updated: datetime | None = None
    # fuel type -> id of the station that triggers the price alarm
    alarms: dict[str, int] = field(default_factory=dict)
    home_address: str | None = None
    # commuter mode: {'from', 'to', 'distance_km', 'duration_min', 'fuels': {fuel: [stations by route order]}}
    commute: dict | None = None


class SpritAlarmCoordinator(DataUpdateCoordinator[SpritData]):
    """Coordinates fetching for one SpritAlarm config entry."""

    config_entry: ConfigEntry

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        super().__init__(
            hass,
            _LOGGER,
            config_entry=entry,
            name=DOMAIN,
            update_interval=UPDATE_INTERVAL,
        )
        self._session = async_get_clientsession(hass)
        self._store: Store[dict[str, Any]] = Store(hass, STORAGE_VERSION, f"{STORAGE_KEY}.{entry.entry_id}")
        self._cache: dict[str, Any] = {}

    # ---------------------------------------------------------------- options
    @property
    def opts(self) -> dict[str, Any]:
        return {**self.config_entry.data, **self.config_entry.options}

    @property
    def fuel_types(self) -> list[str]:
        return [f for f in self.opts.get(CONF_FUEL_TYPES, DEFAULT_FUEL_TYPES) if f in FUEL_NAMES]

    @property
    def radius_km(self) -> float | None:
        value = self.opts.get(CONF_RADIUS_KM)
        return float(value) if value else None

    @property
    def commute_from(self) -> str:
        return str(self.opts.get(CONF_COMMUTE_FROM) or "").strip()

    @property
    def commute_to(self) -> str:
        return str(self.opts.get(CONF_COMMUTE_TO) or "").strip()

    @property
    def commute_enabled(self) -> bool:
        return bool(self.commute_from and self.commute_to)

    @property
    def commute_avoid_motorways(self) -> bool:
        return bool(self.opts.get(CONF_COMMUTE_AVOID_MOTORWAYS))

    @property
    def commute_detour_km(self) -> float:
        value = self.opts.get(CONF_COMMUTE_DETOUR)
        return float(value) if value not in (None, "") else commute.DEFAULT_MAX_DETOUR_KM

    def commute_stations(self, fuel: str, data: SpritData | None = None) -> list[FuelStation]:
        """Stations of the commute within the maximum detour, by route order."""
        data = data or self.data
        if not data or not data.commute:
            return []
        return commute.within_detour(data.commute["fuels"].get(fuel, []), self.commute_detour_km)

    @property
    def charging_enabled(self) -> bool:
        return bool(self.opts.get(CONF_CHARGING, DEFAULT_CHARGING))

    @property
    def min_power_kw(self) -> float:
        return float(self.opts.get(CONF_MIN_POWER_KW) or 0)

    @property
    def favorite_brands(self) -> list[str]:
        raw = self.opts.get(CONF_FAVORITE_BRANDS) or ""
        return [b.strip() for b in raw.split(",") if b.strip()]

    @property
    def brand_names(self) -> list[str]:
        """Brands that get a switch: the fixed list plus any typed favourite."""
        known = {b.lower() for b in BRANDS}
        return BRANDS + [b for b in self.favorite_brands if b.lower() not in known]

    def limit(self, fuel: str) -> float | None:
        value = self.opts.get(limit_key(fuel))
        return float(value) if value else None

    def favorite_options(self, brand: str, on: bool) -> dict[str, Any]:
        """Options with `brand` added to or removed from the favourite brands."""
        brands = [b for b in self.favorite_brands if b.lower() != brand.lower()]
        if on:
            brands.append(brand)
        return {**self.config_entry.options, CONF_FAVORITE_BRANDS: ", ".join(brands)}

    def avoid_motorways_options(self, on: bool) -> dict[str, Any]:
        return {**self.config_entry.options, CONF_COMMUTE_AVOID_MOTORWAYS: on}

    def is_favorite(self, station: FuelStation) -> bool:
        brands = self.favorite_brands
        return bool(brands) and matches_brand(station.name, brands)

    @property
    def home(self) -> tuple[float, float]:
        return self.hass.config.latitude, self.hass.config.longitude

    # ----------------------------------------------------------------- update
    async def async_load_cache(self) -> None:
        self._cache = await self._store.async_load() or {}
        self._cache.setdefault("alarm_state", {})

    async def _async_update_data(self) -> SpritData:
        data = SpritData()
        jobs: dict[str, Any] = {fuel: self._fetch_fuel(fuel) for fuel in self.fuel_types}
        if self.charging_enabled:
            jobs[CHARGING] = self._fetch_charging()
        if self.commute_enabled:
            jobs[COMMUTE] = self._fetch_commute()
        jobs["address"] = self._home_address()

        results = await asyncio.gather(*jobs.values(), return_exceptions=True)
        for name, result in zip(jobs, results, strict=True):
            if name == "address":
                data.home_address = None if isinstance(result, BaseException) else result
                continue
            if isinstance(result, BaseException):
                _LOGGER.warning("SpritAlarm: %s failed: %s", name, result)
                data.errors[name] = str(result) or type(result).__name__
                # Keep showing what we had until the source works again.
                if self.data:
                    if name == CHARGING:
                        data.charging = self.data.charging
                        data.charging_source = self.data.charging_source
                    elif name in self.data.fuels:
                        data.fuels[name] = self.data.fuels[name]
                    elif name == COMMUTE:
                        data.commute = self.data.commute
            elif name == CHARGING:
                data.charging, data.charging_source = result
            elif name == COMMUTE:
                data.commute = result
            else:
                data.fuels[name] = result

        sources = [n for n in jobs if n != "address"]
        if sources and all(n in data.errors for n in sources) and self.data is None:
            raise UpdateFailed(f"Alle Quellen fehlgeschlagen: {data.errors}")

        data.updated = dt_util.utcnow()
        data.alarms = await self._check_alarms(data)
        await self._store.async_save(self._cache)
        return data

    async def async_recheck(self) -> None:
        """Alarm limits or favourites changed: re-evaluate without fetching again."""
        if self.data is None:
            return
        self.data.alarms = await self._check_alarms(self.data)
        await self._store.async_save(self._cache)
        self.async_update_listeners()

    # ---------------------------------------------------------------- sources
    async def _get_json(self, url: str, params: dict, headers: dict | None = None) -> Any:
        async with self._session.get(
            url,
            params=params,
            headers={"User-Agent": USER_AGENT, "Accept": "application/json", **(headers or {})},
            timeout=aiohttp.ClientTimeout(total=REQUEST_TIMEOUT),
        ) as resp:
            if resp.status in (401, 403):
                raise UpdateFailed(f"{url}: Zugriff verweigert ({resp.status})")
            resp.raise_for_status()
            return await resp.json(content_type=None)

    async def _fetch_fuel(self, fuel: str) -> list[FuelStation]:
        """Around home and a ring of points about it (see sources/econtrol.py), merged."""
        lat, lon = self.home
        home, *ring = econtrol.probe_points(lat, lon, self.radius_km)
        limit = asyncio.Semaphore(COMMUTE_PARALLEL)

        async def around(point: tuple[float, float], must: bool) -> list[FuelStation]:
            try:
                async with limit:
                    raw = await self._get_json(econtrol.URL, econtrol.params(*point, fuel))
            except Exception:
                if must:
                    raise
                return []  # a ring point only adds prices: without it the list is still right
            return econtrol.parse(raw, fuel, lat, lon, self.brand_names)

        batches = await asyncio.gather(around(home, True), *(around(p, False) for p in ring))
        return econtrol.within(econtrol.merge(list(batches)), self.radius_km)

    async def _fetch_commute(self) -> dict:
        """Stations along the commute for every fuel type (see sources/commute.py)."""
        start = await self._geocode(self.commute_from)
        end = await self._geocode(self.commute_to)
        route = await self._route(start, end)
        samples = commute.sample_points(route["points"])
        limit = asyncio.Semaphore(COMMUTE_PARALLEL)

        async def around(fuel: str, lat: float, lon: float) -> list[FuelStation]:
            async with limit:
                raw = await self._get_json(econtrol.URL, econtrol.params(lat, lon, fuel))
            return econtrol.parse(raw, fuel, lat, lon, self.brand_names)

        fuels: dict[str, list[FuelStation]] = {}
        for fuel in self.fuel_types:
            batches = await asyncio.gather(*(around(fuel, lat, lon) for lat, lon in samples))
            fuels[fuel] = commute.merge(route["points"], list(batches))
        return {
            "from": start[2],
            "to": end[2],
            "distance_km": route["distance_km"],
            "duration_min": route["duration_min"],
            "avoid_motorways": self.commute_avoid_motorways,
            "fuels": fuels,
        }

    async def _geocode(self, text: str) -> tuple[float, float, str]:
        """An address typed in the options, looked up once (OpenStreetMap Nominatim)."""
        cache = self._cache.setdefault("geocode", {})
        if text in cache:
            return tuple(cache[text])  # type: ignore[return-value]
        hit = commute.parse_search(await self._get_json(commute.SEARCH_URL, commute.search_params(text)))
        if hit is None:
            raise UpdateFailed(f"Adresse nicht gefunden: {text}")
        cache[text] = list(hit)
        return hit

    async def _route(self, start: tuple, end: tuple) -> dict:
        """Route of the commute, kept for a week (it only changes with the addresses or "avoid motorways")."""
        avoid = self.commute_avoid_motorways
        key = f"{start[0]:.3f},{start[1]:.3f};{end[0]:.3f},{end[1]:.3f}" + (";no-motorway" if avoid else "")
        cached = self._cache.get("route") or {}
        if cached.get("key") == key and (
            dt_util.utcnow() - dt_util.parse_datetime(cached["fetched"]) < ROUTE_MAX_AGE
        ):
            return cached["route"]
        if avoid:
            route = commute.parse_valhalla(await self._get_json(commute.VALHALLA_URL, commute.valhalla_params(start, end)))
        else:
            route = commute.parse_route(await self._get_json(commute.route_url(start, end), commute.ROUTE_PARAMS))
        if route is None:
            raise UpdateFailed("Keine Route zwischen Start und Ziel gefunden")
        self._cache["route"] = {"key": key, "fetched": dt_util.utcnow().isoformat(), "route": route}
        return route

    async def _fetch_charging(self) -> tuple[list[ChargingStation], str]:
        lat, lon = self.home
        radius = self.radius_km or CHARGING_FALLBACK_RADIUS_KM
        api_key = (self.opts.get(CONF_OCM_API_KEY) or "").strip()
        source = "openchargemap" if api_key else "openstreetmap"
        key = f"v1,{source},{lat:.4f},{lon:.4f},{radius}"
        cached = self._cache.get(CHARGING) or {}
        if cached.get("key") == key and (
            dt_util.utcnow() - dt_util.parse_datetime(cached["fetched"]) < CHARGING_MAX_AGE
        ):
            stations = [ChargingStation.from_dict(s) for s in cached["stations"]]
        else:
            if api_key:
                raw = await self._get_json(
                    charging.OCM_URL, charging.ocm_params(lat, lon, radius), {"X-API-Key": api_key}
                )
                stations = charging.parse_ocm(raw, lat, lon, radius)
            else:
                stations = await self._published_charging(lat, lon, radius)
                if stations is None:
                    stations = charging.parse_overpass(await self._overpass(lat, lon, radius), lat, lon, radius)
            self._cache[CHARGING] = {
                "key": key,
                "fetched": dt_util.utcnow().isoformat(),
                "stations": [s.as_dict() for s in stations],
            }
        if self.min_power_kw:
            stations = [s for s in stations if (s.max_power_kw or 0) >= self.min_power_kw]
        return stations, source

    async def _published_charging(self, lat: float, lon: float, radius: float) -> list[ChargingStation] | None:
        """Stations from the nightly file of the web app; None when it cannot be loaded."""
        try:
            data = await self._get_json(charging.PUBLISHED_URL, {})
            if not isinstance(data, dict) or not data.get("stations"):
                return None
            return charging.parse_published(data, lat, lon, radius)
        except (aiohttp.ClientError, TimeoutError, ValueError, UpdateFailed) as err:
            _LOGGER.debug("SpritAlarm: published charging stations not available: %s", err)
            return None

    async def _overpass(self, lat: float, lon: float, radius: float) -> dict:
        query = charging.overpass_query(lat, lon, radius)
        timeout = aiohttp.ClientTimeout(total=REQUEST_TIMEOUT * 2)
        last_err: Exception | None = None
        for url in charging.OVERPASS_URLS:
            try:
                async with self._session.post(
                    url, data={"data": query}, headers={"User-Agent": USER_AGENT}, timeout=timeout
                ) as resp:
                    resp.raise_for_status()
                    # A busy server answers 200 with an HTML error page.
                    return await resp.json(content_type=None)
            except (aiohttp.ClientError, TimeoutError, ValueError) as err:
                last_err = err
        raise UpdateFailed(f"OpenStreetMap: {last_err}")

    async def _home_address(self) -> str | None:
        """Address of the start point, looked up once and cached (shown in the card)."""
        # Rounded to about 100 m: OpenStreetMap does not get the exact home position.
        lat, lon = (round(v, 3) for v in self.home)
        key = f"{lat:.3f},{lon:.3f}"
        cached = self._cache.get("home_address") or {}
        if cached.get("key") == key:
            return cached.get("text")
        try:
            text = osm.parse_address(await self._get_json(osm.REVERSE_URL, osm.reverse_params(lat, lon)))
        except (aiohttp.ClientError, TimeoutError, ValueError, UpdateFailed) as err:
            _LOGGER.debug("SpritAlarm: address lookup failed: %s", err)
            return cached.get("text")  # try again next update
        self._cache["home_address"] = {"key": key, "text": text}
        return text

    # ----------------------------------------------------------- price alarm
    def alarm_candidate(self, stations: list[FuelStation]) -> FuelStation | None:
        """Cheapest open station, only favourite brands if any are chosen."""
        if self.favorite_brands:
            stations = [s for s in stations if self.is_favorite(s)]
        return econtrol.cheapest(stations)

    async def _check_alarms(self, data: SpritData) -> dict[str, int]:
        """A fuel alarms when its cheapest station costs at most the limit.

        It is announced once, and again only when the price drops further. When the price
        rises above the limit, the alarm is reset.
        """
        state: dict[str, dict] = self._cache.setdefault("alarm_state", {})
        alarms: dict[str, int] = {}
        new: list[tuple[str, FuelStation]] = []
        for fuel in self.fuel_types:
            limit = self.limit(fuel)
            best = self.alarm_candidate(data.fuels.get(fuel, []) + self.commute_stations(fuel, data))
            if not limit or best is None or best.price is None or best.price > limit + 1e-9:
                if fuel not in data.errors:
                    state.pop(fuel, None)
                continue
            alarms[fuel] = best.id
            last = state.get(fuel)
            if last is None or best.price < float(last["price"]) - 1e-9:
                state[fuel] = {"price": best.price, "station": best.id}
                new.append((fuel, best))
        if new:
            await self._announce(new)
        return alarms

    async def _announce(self, new: list[tuple[str, FuelStation]]) -> None:
        for fuel, station in new:
            self.hass.bus.async_fire(
                EVENT_PRICE_ALARM,
                {**station.as_dict(), "fuel_name": FUEL_NAMES[fuel], "limit": self.limit(fuel)},
            )
        lines = [_line(fuel, s, self.limit(fuel)) for fuel, s in new]
        if len(new) == 1:
            fuel, s = new[0]
            title = f"⛽ SpritAlarm: {FUEL_NAMES[fuel]} um {_eur(s.price)}"
        else:
            title = f"⛽ SpritAlarm: {len(new)} Preis-Alarme"
        message = "\n".join(lines)
        notify_entity = self.opts.get(CONF_NOTIFY_ENTITY)
        try:
            if notify_entity:
                await self.hass.services.async_call(
                    "notify",
                    "send_message",
                    {"entity_id": notify_entity, "title": title, "message": message},
                    blocking=True,
                )
            else:
                await self.hass.services.async_call(
                    "persistent_notification",
                    "create",
                    {"title": title, "message": message, "notification_id": f"{DOMAIN}_alarm"},
                    blocking=True,
                )
        except Exception as err:  # noqa: BLE001 - a broken notifier must not break updates
            _LOGGER.warning("SpritAlarm: Benachrichtigung fehlgeschlagen: %s", err)


def _eur(value: float | None) -> str:
    return "?" if value is None else f"€ {value:.3f}".replace(".", ",")


def _line(fuel: str, s: FuelStation, limit: float | None) -> str:
    where = ", ".join(x for x in (s.address, s.city) if x)
    if s.route_km is not None:  # commuter mode
        dist = f" · auf der Strecke nach {s.route_km:.0f} km, Umweg {s.detour_km:.1f} km".replace(".", ",")
    else:
        dist = f" · {s.distance_km:.1f} km".replace(".", ",") if s.distance_km is not None else ""
    lim = f" (Alarm unter {_eur(limit)})" if limit else ""
    return f"• {FUEL_NAMES[fuel]} {_eur(s.price)}: {s.name}, {where}{dist}{lim}"
