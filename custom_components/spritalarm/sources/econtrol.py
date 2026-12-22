"""Fuel prices from the official Spritpreisrechner of E-Control (Austria).

The API needs no key. It answers with the ten stations around a point; by law only
the cheapest five of them come with a price (the others are listed without one). Which
stations get a price therefore depends on the point asked about: a station that is not
among the cheapest five around home can be among them around a point next to it. So the
prices are asked for around home and around a ring of points about it, and merged.
"""

from __future__ import annotations

from math import cos, pi, radians, sin

from ..models import FuelStation, brand_of, distance_km

URL = "https://api.e-control.at/sprit/1.0/search/gas-stations/by-address"


def params(lat: float, lon: float, fuel: str) -> dict:
    """The position is rounded to about 100 m before it is sent."""
    return {
        "latitude": f"{lat:.3f}",
        "longitude": f"{lon:.3f}",
        "fuelType": fuel,
        "includeClosed": "true",
    }


RING_POINTS = 6
RING_SHARE = 0.7  # ring distance as a share of the radius ...
RING_MIN_KM, RING_MAX_KM = 1.5, 4.0  # ... within these bounds
RING_DEFAULT_KM = 3.0  # without a radius


def probe_points(lat: float, lon: float, radius_km: float | None) -> list[tuple[float, float]]:
    """Home first, then a ring of points around it to ask E-Control about."""
    d = min(max(radius_km * RING_SHARE, RING_MIN_KM), RING_MAX_KM) if radius_km else RING_DEFAULT_KM
    dlat = d / 111.32
    dlon = d / (111.32 * max(cos(radians(lat)), 0.1))
    ring = [
        (lat + dlat * cos(2 * pi * i / RING_POINTS), lon + dlon * sin(2 * pi * i / RING_POINTS))
        for i in range(RING_POINTS)
    ]
    return [(lat, lon), *ring]


def merge(batches: list[list[FuelStation]]) -> list[FuelStation]:
    """Each station once, cheapest first; a price found around any point wins."""
    by_id: dict[int, FuelStation] = {}
    for batch in batches:
        for s in batch:
            have = by_id.get(s.id)
            if have is None:
                by_id[s.id] = s
            elif have.price is None and s.price is not None:
                have.price = s.price
    return sorted(by_id.values(), key=sort_key)


def parse(data: list, fuel: str, home_lat: float, home_lon: float, brands: list[str]) -> list[FuelStation]:
    """Stations with exact distances from home, cheapest first, stations without price last."""
    stations: list[FuelStation] = []
    for raw in data if isinstance(data, list) else []:
        loc = raw.get("location") or {}
        lat, lon = loc.get("latitude"), loc.get("longitude")
        if not isinstance(lat, (int, float)) or not isinstance(lon, (int, float)) or "id" not in raw:
            continue
        price = next(
            (p.get("amount") for p in raw.get("prices") or [] if p.get("fuelType") == fuel and p.get("amount")),
            None,
        )
        name = " ".join(str(raw.get("name") or "").split())
        pay = raw.get("paymentMethods") or {}
        stations.append(
            FuelStation(
                id=int(raw["id"]),
                fuel=fuel,
                name=name,
                address=str(loc.get("address") or "").strip(),
                postal_code=str(loc.get("postalCode") or ""),
                city=str(loc.get("city") or "").strip(),
                lat=round(float(lat), 6),
                lon=round(float(lon), 6),
                open=bool(raw.get("open")),
                price=float(price) if price is not None else None,
                distance_km=round(distance_km(home_lat, home_lon, lat, lon), 2),
                brand=brand_of(name, brands),
                opening_hours=[
                    {"day": h.get("day"), "label": h.get("label"), "from": h.get("from"), "to": h.get("to")}
                    for h in raw.get("openingHours") or []
                ],
                payment={k: bool(pay.get(k)) for k in ("cash", "debitCard", "creditCard")},
            )
        )
    stations.sort(key=sort_key)
    return stations


def sort_key(s: FuelStation) -> tuple:
    return (s.price is None, s.price or 0, s.distance_km or 0)


def within(stations: list[FuelStation], radius_km: float | None) -> list[FuelStation]:
    if not radius_km:
        return stations
    return [s for s in stations if s.distance_km is not None and s.distance_km <= radius_km]


def cheapest(stations: list[FuelStation]) -> FuelStation | None:
    """Cheapest open station with a price."""
    return next((s for s in sorted(stations, key=sort_key) if s.price is not None and s.open), None)
