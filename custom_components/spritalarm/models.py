"""Plain data classes and helpers (no Home Assistant imports, so tests run without HA)."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from math import asin, cos, radians, sin, sqrt
import re


def distance_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    lat1, lon1, lat2, lon2 = map(radians, (lat1, lon1, lat2, lon2))
    a = sin((lat2 - lat1) / 2) ** 2 + cos(lat1) * cos(lat2) * sin((lon2 - lon1) / 2) ** 2
    return 2 * 6371.0 * asin(sqrt(a))


def _words(text: str) -> list[str]:
    return re.findall(r"[0-9a-zäöüß]+", text.lower())


def matches_brand(name: str, brands: list[str]) -> bool:
    """'Turmöl Steyr' matches 'Turmöl'; every word of a brand must appear as a word."""
    words = set(_words(name))
    return any(b_words and all(w in words for w in b_words) for b_words in (_words(b) for b in brands))


def brand_of(name: str, brands: list[str]) -> str | None:
    """First known brand in a station name, e.g. 'AVANTI - Steyr Ennser Straße' -> 'Avanti'."""
    return next((b for b in brands if matches_brand(name, [b])), None)


@dataclass
class FuelStation:
    """One petrol station with the price of one fuel type (E-Control)."""

    id: int
    fuel: str
    name: str
    address: str
    postal_code: str
    city: str
    lat: float
    lon: float
    open: bool
    # E-Control publishes prices of the cheapest stations only; others have None.
    price: float | None
    distance_km: float | None = None
    brand: str | None = None
    opening_hours: list[dict] = field(default_factory=list)
    payment: dict = field(default_factory=dict)
    # commuter mode: km along the route and the detour there and back
    route_km: float | None = None
    detour_km: float | None = None

    def as_dict(self) -> dict:
        return asdict(self)


@dataclass
class Connector:
    type: str
    power_kw: float | None
    count: int = 1


@dataclass
class ChargingStation:
    id: str
    name: str
    operator: str | None
    address: str | None
    lat: float
    lon: float
    distance_km: float | None = None
    max_power_kw: float | None = None
    points: int | None = None
    connectors: list[Connector] = field(default_factory=list)
    opening_hours: str | None = None
    fee: str | None = None
    # parsed from the fee text when it names a price, e.g. "0,59 €/kWh"
    price_kwh: float | None = None
    price_min: float | None = None
    # ad hoc charging (without a contract or a charging card): True, False or None when unknown,
    # and how to pay, e.g. ["Kreditkarte", "kontaktlos"]
    adhoc: bool | None = None
    adhoc_via: list[str] = field(default_factory=list)
    source: str = "openstreetmap"

    @property
    def fast(self) -> bool:
        return bool(self.max_power_kw and self.max_power_kw >= 50)

    def as_dict(self) -> dict:
        data = asdict(self)
        data["fast"] = self.fast
        return data

    @classmethod
    def from_dict(cls, data: dict) -> ChargingStation:
        known = cls.__dataclass_fields__
        data = {k: v for k, v in data.items() if k in known}
        data["connectors"] = [Connector(**c) for c in data.get("connectors") or []]
        return cls(**data)
