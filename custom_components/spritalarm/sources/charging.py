"""Charging stations for electric cars.

Without an API key they come from OpenStreetMap (Overpass API); only a box around a
rounded home position is sent there. With a free Open Charge Map key, Open Charge Map is
used instead (more details such as prices for many stations).
"""

from __future__ import annotations

from math import cos, radians
import re

from ..models import ChargingStation, Connector, distance_km

OVERPASS_URLS = (
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",  # only when the first two are busy
)
# All charging stations in Austria from OpenStreetMap, rebuilt every night by the web app's
# GitHub workflow (pwa/build_charging.py). Asking for it sends no position at all.
PUBLISHED_URL = "https://urtyp50.github.io/SpritAlarm/data/charging-at.json"
OCM_URL = "https://api.openchargemap.io/v3/poi/"

_KM_PER_DEG_LAT = 111.32
_MARGIN_KM = 2.0  # rounding the home position moves it by up to ~0.8 km

OSM_SOCKETS = {
    "type2_combo": "CCS",
    "type2": "Typ 2",
    "type2_cable": "Typ 2 (Kabel)",
    "chademo": "CHAdeMO",
    "type1_combo": "CCS (Typ 1)",
    "type1": "Typ 1",
    "tesla_supercharger": "Tesla",
    "tesla_supercharger_ccs": "Tesla (CCS)",
    "schuko": "Schuko",
    "cee_blue": "CEE blau",
    "cee_red_16a": "CEE rot 16 A",
    "cee_red_32a": "CEE rot 32 A",
}

# Open Charge Map connection type ids -> name
OCM_CONNECTORS = {
    1: "Typ 1",
    2: "CHAdeMO",
    25: "Typ 2",
    1036: "Typ 2",
    32: "CCS (Typ 1)",
    33: "CCS",
    27: "Tesla",
    30: "Tesla",
    28: "Schuko",
}


def overpass_query(lat: float, lon: float, radius_km: float) -> str:
    lat_r, lon_r = round(lat, 2), round(lon, 2)
    dlat = (radius_km + _MARGIN_KM) / _KM_PER_DEG_LAT
    dlon = (radius_km + _MARGIN_KM) / (_KM_PER_DEG_LAT * max(cos(radians(lat_r)), 0.1))
    bbox = f"{lat_r - dlat:.4f},{lon_r - dlon:.4f},{lat_r + dlat:.4f},{lon_r + dlon:.4f}"
    return f'[out:json][timeout:30];nwr["amenity"="charging_station"]({bbox});out center tags;'


def parse_power_kw(value: str | None) -> float | None:
    """'22 kW', '11', '3,7 kW', '22000 W', '50 kW;22 kW' -> highest value in kW."""
    if not value:
        return None
    best: float | None = None
    for num, unit in re.findall(r"(\d+(?:[.,]\d+)?)\s*(kw|w|kva)?", str(value).lower()):
        n = float(num.replace(",", "."))
        if unit == "w" or (not unit and n > 1000):
            n /= 1000
        best = n if best is None else max(best, n)
    return round(best, 1) if best is not None else None


_NUM = r"(\d+(?:[.,]\d+)?)"
_CUR = r"(?:€|eur(?:o|os)?)"
_PER = r"\s*(?:/|per|pro|je)\s*"
_UNIT = r"(kwh|min(?:ute|uten)?)\b"
_PRICE_RES = (
    re.compile(_NUM + r"\s*" + _CUR + _PER + _UNIT),  # 0,59 €/kWh
    re.compile(_CUR + r"\s*" + _NUM + _PER + _UNIT),  # € 0.59 per kWh
    re.compile(_NUM + r"\s*ct" + _PER + _UNIT),  # 59 ct/kWh
)


def parse_charge_price(text: str | None) -> tuple[float | None, float | None]:
    """Price per kWh and per minute from a free text such as '0,59 €/kWh; 0,10 €/min'.

    The lowest price of each unit wins (e.g. AC and DC prices in one text).
    """
    found: dict[str, float] = {}
    for i, rx in enumerate(_PRICE_RES):
        for num, unit in rx.findall(str(text or "").lower()):
            value = float(num.replace(",", ".")) / (100 if i == 2 else 1)
            key = "kwh" if unit == "kwh" else "min"
            if 0 < value < (5 if key == "kwh" else 2):  # ignore nonsense like '22 €/kWh'
                found[key] = min(found.get(key, value), value)
    return found.get("kwh"), found.get("min")


def _count(value: str | None) -> int | None:
    m = re.match(r"\d+", str(value or ""))
    return int(m.group()) if m else None


def parse_overpass(data: dict, lat: float, lon: float, radius_km: float) -> list[ChargingStation]:
    stations: list[ChargingStation] = []
    for el in data.get("elements", []) if isinstance(data, dict) else []:
        tags = el.get("tags") or {}
        point = el if "lat" in el else el.get("center") or {}
        if "lat" not in point or tags.get("access") in ("private", "no"):
            continue
        km = distance_km(lat, lon, point["lat"], point["lon"])
        if km > radius_km:
            continue
        connectors: list[Connector] = []
        for key, label in OSM_SOCKETS.items():
            value = tags.get(f"socket:{key}")
            if not value or value == "no":
                continue
            connectors.append(
                Connector(type=label, power_kw=parse_power_kw(tags.get(f"socket:{key}:output")), count=_count(value) or 1)
            )
        powers = [c.power_kw for c in connectors if c.power_kw] + [
            p for p in (parse_power_kw(tags.get("charging_station:output")), parse_power_kw(tags.get("maxpower"))) if p
        ]
        street = " ".join(x for x in (tags.get("addr:street"), tags.get("addr:housenumber")) if x)
        town = " ".join(x for x in (tags.get("addr:postcode"), tags.get("addr:city")) if x)
        operator = tags.get("operator") or tags.get("network") or tags.get("brand")
        fee = tags.get("charge") or {"no": "kostenlos", "yes": "kostenpflichtig"}.get(tags.get("fee", ""))
        price_kwh, price_min = parse_charge_price(tags.get("charge"))
        stations.append(
            ChargingStation(
                id=f"osm-{el.get('type', 'node')}-{el.get('id')}",
                name=tags.get("name") or operator or "Ladestation",
                operator=operator,
                address=", ".join(x for x in (street, town) if x) or None,
                lat=round(point["lat"], 6),
                lon=round(point["lon"], 6),
                distance_km=round(km, 2),
                max_power_kw=max(powers) if powers else None,
                points=_count(tags.get("capacity")) or _count(tags.get("capacity:motorcar")),
                connectors=connectors,
                opening_hours=tags.get("opening_hours"),
                fee=fee,
                price_kwh=price_kwh,
                price_min=price_min,
                source="openstreetmap",
            )
        )
    stations.sort(key=lambda s: s.distance_km or 0)
    return stations


def ocm_params(lat: float, lon: float, radius_km: float) -> dict:
    return {
        "output": "json",
        "countrycode": "AT",
        "latitude": f"{lat:.2f}",
        "longitude": f"{lon:.2f}",
        "distance": str(round(radius_km + _MARGIN_KM)),
        "distanceunit": "KM",
        "maxresults": "300",
        "compact": "true",
        "verbose": "false",
    }


def parse_ocm(data: list, lat: float, lon: float, radius_km: float) -> list[ChargingStation]:
    stations: list[ChargingStation] = []
    for poi in data if isinstance(data, list) else []:
        a = poi.get("AddressInfo") or {}
        p_lat, p_lon = a.get("Latitude"), a.get("Longitude")
        if not isinstance(p_lat, (int, float)) or not isinstance(p_lon, (int, float)):
            continue
        km = distance_km(lat, lon, p_lat, p_lon)
        if km > radius_km:
            continue
        connectors = [
            Connector(
                type=OCM_CONNECTORS.get(c.get("ConnectionTypeID"), "Sonstige"),
                power_kw=float(c["PowerKW"]) if isinstance(c.get("PowerKW"), (int, float)) else None,
                count=int(c.get("Quantity") or 1),
            )
            for c in poi.get("Connections") or []
        ]
        powers = [c.power_kw for c in connectors if c.power_kw]
        town = " ".join(str(x) for x in (a.get("Postcode"), a.get("Town")) if x)
        price_kwh, price_min = parse_charge_price(poi.get("UsageCost"))
        stations.append(
            ChargingStation(
                id=f"ocm-{poi.get('ID')}",
                name=a.get("Title") or "Ladestation",
                operator=(poi.get("OperatorInfo") or {}).get("Title"),
                address=", ".join(x for x in (a.get("AddressLine1"), town) if x) or None,
                lat=round(p_lat, 6),
                lon=round(p_lon, 6),
                distance_km=round(km, 2),
                max_power_kw=max(powers) if powers else None,
                points=poi.get("NumberOfPoints"),
                connectors=connectors,
                opening_hours=a.get("AccessComments"),
                fee=poi.get("UsageCost"),
                price_kwh=price_kwh,
                price_min=price_min,
                source="openchargemap",
            )
        )
    stations.sort(key=lambda s: s.distance_km or 0)
    return stations


def parse_published(data: dict, lat: float, lon: float, radius_km: float) -> list[ChargingStation]:
    """Stations within the radius from the nightly file (see PUBLISHED_URL), nearest first."""
    stations: list[ChargingStation] = []
    for raw in (data or {}).get("stations") or [] if isinstance(data, dict) else []:
        if not isinstance(raw.get("lat"), (int, float)) or not isinstance(raw.get("lon"), (int, float)) or "id" not in raw:
            continue
        km = distance_km(lat, lon, raw["lat"], raw["lon"])
        if km > radius_km:
            continue
        station = ChargingStation.from_dict(
            {"name": "Ladestation", "operator": None, "address": None, **raw,
             "connectors": [{"power_kw": None, "count": 1, **c} for c in raw.get("connectors") or []]}
        )
        station.distance_km = round(km, 2)
        station.source = "openstreetmap"
        stations.append(station)
    stations.sort(key=lambda s: s.distance_km or 0)
    return stations
