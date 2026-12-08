"""Commuter mode: petrol stations along a fixed route, e.g. home in Linz -> work in Steyr.

1. Start and destination are typed as addresses and looked up once (Nominatim).
2. The route comes from the public OSRM server of FOSSGIS (OpenStreetMap data, no key).
   "Avoid motorways" asks the Valhalla server of FOSSGIS instead: OSRM cannot leave them out.
3. Every few km along the route E-Control is asked for the stations around that point.
4. Every station gets its position along the route ("after 18 km") and the detour it costs:
   there and back from the nearest point of the route.

The web app (pwa/app.js) does the same in JavaScript; keep both in step.
"""

from __future__ import annotations

import json
from math import asin, cos, hypot, radians, sin, sqrt

from ..models import FuelStation

ROUTE_URL = "https://routing.openstreetmap.de/routed-car/route/v1/driving/{lon1:.3f},{lat1:.3f};{lon2:.3f},{lat2:.3f}"
ROUTE_PARAMS = {"overview": "full", "geometries": "geojson", "steps": "false"}
# Valhalla, also run by FOSSGIS: the only free server that can leave out motorways
VALHALLA_URL = "https://valhalla1.openstreetmap.de/route"
SEARCH_URL = "https://nominatim.openstreetmap.org/search"

STEP_KM = 5.0  # E-Control returns the 10 nearest stations: every 5 km finds all along the road
MAX_SAMPLES = 30  # routes longer than ~150 km are sampled more thinly
KEEP_OFFSET_KM = 2.5  # stations further from the route are dropped (detour > 5 km)
DEFAULT_MAX_DETOUR_KM = 2.0
_KM_PER_DEG_LAT = 110.57


def search_params(text: str) -> dict:
    """A typed address, searched in Austria only."""
    return {"format": "jsonv2", "q": text.strip(), "countrycodes": "at", "limit": 1, "addressdetails": 1, "accept-language": "de"}


def parse_search(data: list) -> tuple[float, float, str] | None:
    """(lat, lon, short name) of the first hit."""
    hit = (data or [None])[0] if isinstance(data, list) else None
    if not hit or "lat" not in hit or "lon" not in hit:
        return None
    return float(hit["lat"]), float(hit["lon"]), short_name(hit)


def short_name(hit: dict) -> str:
    """'Stadtplatz, Steyr': street and town, the town last (the card shows 'Linz → Steyr')."""
    a = hit.get("address") or {}
    street = a.get("road") or a.get("pedestrian") or a.get("square") or a.get("hamlet")
    town = a.get("city") or a.get("town") or a.get("village") or a.get("municipality")
    if town:
        return ", ".join(x for x in (street, town) if x)
    return ", ".join(str(hit.get("display_name") or "").split(", ")[:3])


def route_url(start: tuple[float, float], end: tuple[float, float]) -> str:
    """Start and destination go to the routing server rounded to about 100 m."""
    return ROUTE_URL.format(lat1=start[0], lon1=start[1], lat2=end[0], lon2=end[1])


def parse_route(data: dict) -> dict | None:
    """OSRM: {'points': [[lat, lon], ...], 'distance_km', 'duration_min'}; points thinned to >= 50 m apart."""
    routes = (data or {}).get("routes") if isinstance(data, dict) else None
    if not routes or (data or {}).get("code") != "Ok":
        return None
    r = routes[0]
    coords = ((r.get("geometry") or {}).get("coordinates")) or []
    return _route([(lat, lon) for lon, lat, *_ in coords], float(r.get("distance") or 0) / 1000, float(r.get("duration") or 0))


def valhalla_params(start: tuple[float, float], end: tuple[float, float]) -> dict:
    """Route without motorways; start and destination rounded to about 100 m like for OSRM."""
    query = {
        "locations": [{"lat": round(start[0], 3), "lon": round(start[1], 3)}, {"lat": round(end[0], 3), "lon": round(end[1], 3)}],
        "costing": "auto",
        "costing_options": {"auto": {"use_highways": 0}},
        "directions_type": "none",
        "units": "kilometers",
    }
    return {"json": json.dumps(query, separators=(",", ":"))}


def parse_valhalla(data: dict) -> dict | None:
    """Valhalla: same result as parse_route."""
    trip = (data or {}).get("trip") if isinstance(data, dict) else None
    if not trip or trip.get("status") != 0 or not trip.get("legs"):
        return None
    coords = [p for leg in trip["legs"] for p in decode_polyline(leg.get("shape") or "")]
    summary = trip.get("summary") or {}
    return _route(coords, float(summary.get("length") or 0), float(summary.get("time") or 0))


def decode_polyline(text: str, precision: int = 6) -> list[tuple[float, float]]:
    """Encoded polyline (Valhalla uses 6 decimals) -> [(lat, lon), ...]."""
    out: list[tuple[float, float]] = []
    index = lat = lon = 0
    factor = 10**precision
    while index < len(text):
        for is_lat in (True, False):
            shift = result = 0
            while True:
                b = ord(text[index]) - 63
                index += 1
                result |= (b & 0x1F) << shift
                shift += 5
                if b < 0x20:
                    break
            delta = ~(result >> 1) if result & 1 else result >> 1
            if is_lat:
                lat += delta
            else:
                lon += delta
        out.append((lat / factor, lon / factor))
    return out


def _route(coords: list[tuple[float, float]], distance_km: float, duration_s: float) -> dict | None:
    points: list[list[float]] = []
    for lat, lon in coords:
        p = [round(float(lat), 5), round(float(lon), 5)]
        if not points or _km(points[-1], p) >= 0.05:
            points.append(p)
    if coords and points[-1] != [round(coords[-1][0], 5), round(coords[-1][1], 5)]:
        points.append([round(coords[-1][0], 5), round(coords[-1][1], 5)])
    if len(points) < 2:
        return None
    return {"points": points, "distance_km": round(distance_km, 1), "duration_min": round(duration_s / 60)}


def _km(a: list[float], b: list[float]) -> float:
    la1, lo1, la2, lo2 = map(radians, (a[0], a[1], b[0], b[1]))
    h = sin((la2 - la1) / 2) ** 2 + cos(la1) * cos(la2) * sin((lo2 - lo1) / 2) ** 2
    return 2 * 6371.0 * asin(sqrt(h))


def sample_points(points: list[list[float]], step_km: float = STEP_KM, max_samples: int = MAX_SAMPLES) -> list[list[float]]:
    """Start, a point every `step_km` along the route, destination; rounded to ~100 m."""
    total = sum(_km(a, b) for a, b in zip(points, points[1:], strict=False))
    step = max(step_km, total / max(max_samples - 1, 1))
    out = [points[0]]
    acc, nxt = 0.0, step
    for a, b in zip(points, points[1:], strict=False):
        d = _km(a, b)
        while d > 0 and acc + d >= nxt:
            t = (nxt - acc) / d
            out.append([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])
            nxt += step
        acc += d
    if _km(out[-1], points[-1]) > 0.5:
        out.append(points[-1])
    rounded: list[list[float]] = []
    for lat, lon in out:
        p = [round(lat, 3), round(lon, 3)]
        if p not in rounded:
            rounded.append(p)
    return rounded


def locate(points: list[list[float]], lat: float, lon: float) -> tuple[float, float]:
    """(distance from the route in km, km along the route to the nearest point)."""
    kx = 111.32 * cos(radians(lat))
    best, best_along, acc = float("inf"), 0.0, 0.0
    for a, b in zip(points, points[1:], strict=False):
        ax, ay = (a[1] - lon) * kx, (a[0] - lat) * _KM_PER_DEG_LAT
        bx, by = (b[1] - lon) * kx, (b[0] - lat) * _KM_PER_DEG_LAT
        dx, dy = bx - ax, by - ay
        seg2 = dx * dx + dy * dy
        t = 0.0 if seg2 == 0 else max(0.0, min(1.0, -(ax * dx + ay * dy) / seg2))
        dist = hypot(ax + dx * t, ay + dy * t)
        seg = sqrt(seg2)
        if dist < best:
            best, best_along = dist, acc + seg * t
        acc += seg
    return best, best_along


def merge(points: list[list[float]], batches: list[list[FuelStation]]) -> list[FuelStation]:
    """Stations from all sample points, each once, with route_km and detour_km; by route order.

    E-Control prices only the cheapest stations of each answer, so a station may come with a
    price from one sample point and without from the next: any price found wins.
    """
    by_id: dict[int, FuelStation] = {}
    for batch in batches:
        for s in batch:
            have = by_id.get(s.id)
            if have is None:
                by_id[s.id] = s
            elif have.price is None and s.price is not None:
                have.price = s.price
    out: list[FuelStation] = []
    for s in by_id.values():
        offset, along = locate(points, s.lat, s.lon)
        if offset > KEEP_OFFSET_KM:
            continue
        s.route_km = round(along, 1)
        s.detour_km = round(2 * offset, 1)  # there and back
        s.distance_km = None  # not meaningful on a route
        out.append(s)
    out.sort(key=lambda s: s.route_km or 0)
    return out


def within_detour(stations: list[FuelStation], max_detour_km: float) -> list[FuelStation]:
    return [s for s in stations if s.detour_km is not None and s.detour_km <= max_detour_km + 1e-9]


def best(stations: list[FuelStation]) -> FuelStation | None:
    """Cheapest open station with a price; on a tie the smaller detour."""
    priced = [s for s in stations if s.price is not None and s.open]
    return min(priced, key=lambda s: (s.price, s.detour_km or 0, s.route_km or 0)) if priced else None
