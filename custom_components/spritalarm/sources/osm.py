"""Address of the start point (Nominatim reverse lookup), shown in the card."""

from __future__ import annotations

REVERSE_URL = "https://nominatim.openstreetmap.org/reverse"


def reverse_params(lat: float, lon: float) -> dict:
    """Ask OpenStreetMap once for the street near the start point (position rounded to ~100 m)."""
    return {
        "format": "jsonv2",
        "lat": f"{lat:.3f}",
        "lon": f"{lon:.3f}",
        "zoom": 17,
        "addressdetails": 1,
        "accept-language": "de",
    }


def parse_address(data: dict) -> str | None:
    """'Musterstraße 1, 4400 Steyr' from a Nominatim reverse answer."""
    a = (data or {}).get("address") or {}
    street = a.get("road") or a.get("pedestrian") or a.get("path") or a.get("hamlet")
    line1 = " ".join(x for x in (street, a.get("house_number")) if x)
    place = a.get("city") or a.get("town") or a.get("village") or a.get("municipality")
    line2 = " ".join(x for x in (a.get("postcode"), place) if x)
    text = ", ".join(x for x in (line1, line2) if x)
    return text or (data or {}).get("display_name")
