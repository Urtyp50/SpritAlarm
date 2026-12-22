"""Parser tests on real answers (Steyr, December 2026), without Home Assistant."""

import json

from conftest import FIXTURES

from spritalarm.const import BRANDS
from spritalarm.models import ChargingStation, brand_of, matches_brand
from spritalarm.sources import charging, econtrol, osm

HOME = (48.039, 14.419)  # Steyr


def _load(name):
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def test_econtrol_diesel():
    stations = econtrol.parse(_load("econtrol_die.json"), "DIE", *HOME, BRANDS)
    assert len(stations) == 10
    priced = [s for s in stations if s.price is not None]
    assert len(priced) == 5  # only the cheapest come with a price
    first = stations[0]
    assert (first.brand, first.price, first.fuel) == ("Avanti", 1.945, "DIE")
    assert first.distance_km is not None and 0 < first.distance_km < 5
    # cheapest first, stations without price last
    assert [s.price for s in stations[:5]] == sorted(s.price for s in priced)
    assert all(s.price is None for s in stations[5:])
    assert {s.brand for s in stations} >= {"Avanti", "JET", "Turmöl", "BP", "Genol", "OMV", "IQ"}
    assert first.opening_hours and first.opening_hours[0]["day"] == "MO"


def test_econtrol_radius_and_cheapest():
    stations = econtrol.parse(_load("econtrol_gas.json"), "GAS", *HOME, BRANDS)
    assert econtrol.within(stations, None) == stations
    near = econtrol.within(stations, 30)
    assert near and all(s.distance_km <= 30 for s in near)
    best = econtrol.cheapest(stations)
    assert best.price == 1.49
    closed = [dataclass_replace(s, open=False) if s.id == best.id else s for s in stations]
    assert econtrol.cheapest(closed).id != best.id


def dataclass_replace(obj, **kw):
    from dataclasses import replace

    return replace(obj, **kw)


def test_econtrol_params_round_position():
    p = econtrol.params(48.0391234, 14.4187654, "SUP")
    assert (p["latitude"], p["longitude"], p["fuelType"]) == ("48.039", "14.419", "SUP")


def test_brand_matching():
    assert matches_brand("Turmöl Steyr", ["turmöl"])
    assert matches_brand("AVANTI - Steyr Ennser Straße 16", ["Avanti"])
    assert not matches_brand("Bpsomething", ["BP"])
    assert brand_of("eni Behamberg / Steyr", BRANDS) == "Eni"
    assert brand_of("Genol Lagerhaus Inn Traun Donau eGen", BRANDS) == "Genol"
    assert brand_of("Autohaus Resch GmbH", BRANDS) is None


def test_overpass_charging():
    stations = charging.parse_overpass(_load("overpass_charging.json"), *HOME, 5)
    assert stations and all(s.distance_km <= 5 for s in stations)
    assert stations == sorted(stations, key=lambda s: s.distance_km)
    smatrics = next(s for s in stations if s.operator == "SMATRICS" and any(c.type == "CCS" for c in s.connectors))
    assert smatrics.max_power_kw == 150
    assert {c.type for c in smatrics.connectors} == {"CCS", "Typ 2"}
    assert smatrics.fast and smatrics.points == 4
    # round trip through the cache
    assert ChargingStation.from_dict(smatrics.as_dict()) == smatrics


def test_power_parsing():
    assert charging.parse_power_kw("22 kW") == 22
    assert charging.parse_power_kw("3,7 kW") == 3.7
    assert charging.parse_power_kw("22000 W") == 22
    assert charging.parse_power_kw("50 kW;22 kW") == 50
    assert charging.parse_power_kw(None) is None


def test_overpass_query_uses_rounded_box():
    q = charging.overpass_query(48.03912, 14.41876, 5)
    assert "48.0391" not in q and '"amenity"="charging_station"' in q


def test_ocm_parsing():
    data = [
        {
            "ID": 1,
            "NumberOfPoints": 2,
            "UsageCost": "0,59 €/kWh",
            "OperatorInfo": {"Title": "Energie AG"},
            "AddressInfo": {"Title": "Stadtplatz", "AddressLine1": "Stadtplatz 1", "Town": "Steyr", "Postcode": "4400",
                            "Latitude": 48.0385, "Longitude": 14.4195},
            "Connections": [{"ConnectionTypeID": 33, "PowerKW": 75, "Quantity": 1}, {"ConnectionTypeID": 25, "PowerKW": 22}],
        },
        {"ID": 2, "AddressInfo": {"Title": "Weit weg", "Latitude": 47.0, "Longitude": 15.0}, "Connections": []},
    ]
    stations = charging.parse_ocm(data, *HOME, 5)
    assert len(stations) == 1
    s = stations[0]
    assert (s.id, s.operator, s.max_power_kw, s.fee) == ("ocm-1", "Energie AG", 75, "0,59 €/kWh")
    assert s.address == "Stadtplatz 1, 4400 Steyr"
    assert (s.price_kwh, s.price_min) == (0.59, None)


def test_charge_price():
    p = charging.parse_charge_price
    assert p("0,59 €/kWh") == (0.59, None)
    assert p("EUR 0.49 per kWh; 0,10 EUR/min") == (0.49, 0.1)
    assert p("AC 0,45 €/kWh, DC 0,69 €/kWh") == (0.45, None)
    assert p("€0.79/kWh") == (0.79, None)
    assert p("59 ct/kWh") == (0.59, None)
    assert p("0,05 Euro pro Minute") == (None, 0.05)
    assert p("kostenlos") == (None, None)
    assert p("22 €/kWh") == (None, None)
    assert p(None) == (None, None)


def test_charging_station_from_old_cache():
    """Stations cached by an older version (no price fields, extra keys) still load."""
    s = charging.ChargingStation.from_dict({"id": "x", "name": "A", "operator": None, "address": None,
                                            "lat": 1.0, "lon": 2.0, "fast": False, "gone": 1})
    assert s.price_kwh is None and s.as_dict()["price_kwh"] is None


def test_address():
    data = {"address": {"road": "Stadtplatz", "house_number": "27", "postcode": "4400", "city": "Steyr"}}
    assert osm.parse_address(data) == "Stadtplatz 27, 4400 Steyr"


def test_published_charging_file():
    """The nightly file of the web app: compact rows, distances worked out here."""
    data = {"updated": "2026-12-06T02:17:00+00:00", "stations": [
        {"id": "osm-node-1", "name": "Nah", "lat": 48.04, "lon": 14.42, "max_power_kw": 150,
         "connectors": [{"type": "CCS", "power_kw": 150, "count": 2}], "price_kwh": 0.59},
        {"id": "osm-node-2", "lat": 48.2, "lon": 16.37},  # Wien: outside 5 km
        {"id": "osm-node-3", "name": "Ohne Leistung", "lat": 48.05, "lon": 14.41, "connectors": [{"type": "Typ 2"}]},
        {"name": "kaputt"},
    ]}
    stations = charging.parse_published(data, *HOME, 5)
    assert [s.id for s in stations] == ["osm-node-1", "osm-node-3"]
    assert stations[0].fast and stations[0].price_kwh == 0.59 and stations[0].connectors[0].count == 2
    assert stations[1].connectors[0].power_kw is None and stations[1].max_power_kw is None
    assert charging.parse_published({}, *HOME, 5) == [] and charging.parse_published(None, *HOME, 5) == []


# ------------------------------------------------------------------ commuter mode
from spritalarm.models import FuelStation  # noqa: E402
from spritalarm.sources import commute  # noqa: E402

LINZ, STEYR = (48.306, 14.286), (48.039, 14.419)


def _route():
    return commute.parse_route(_load("osrm_linz_steyr.json"))


def _station(id_, lat, lon, price=None, open_=True):
    return FuelStation(id=id_, fuel="DIE", name=f"S{id_}", address="", postal_code="", city="",
                       lat=lat, lon=lon, open=open_, price=price)


def test_route_parse_and_url():
    r = _route()
    assert r["distance_km"] == 44.7 and r["duration_min"] == 41
    assert abs(r["points"][0][0] - LINZ[0]) < 0.01 and abs(r["points"][-1][0] - STEYR[0]) < 0.01
    assert 100 < len(r["points"]) < 1286  # thinned
    url = commute.route_url((48.30612, 14.28593), (48.03912, 14.41876))
    assert "14.286,48.306;14.419,48.039" in url  # lon,lat and rounded to ~100 m
    assert commute.parse_route({"code": "NoRoute", "routes": []}) is None


def test_valhalla_route_without_motorways():
    r = commute.parse_valhalla(_load("valhalla_linz_steyr_no_motorway.json"))
    assert r["distance_km"] == 43.0 and r["duration_min"] == 66  # longer than the 41 min over the A1/A9 junction
    assert abs(r["points"][0][0] - LINZ[0]) < 0.01 and abs(r["points"][-1][0] - STEYR[0]) < 0.01
    assert all(commute._km(a, b) >= 0.05 for a, b in zip(r["points"], r["points"][1:-1]))  # thinned
    params = commute.valhalla_params((48.30612, 14.28593), (48.03912, 14.41876))
    q = json.loads(params["json"])
    assert q["locations"][0] == {"lat": 48.306, "lon": 14.286}  # rounded to ~100 m
    assert q["costing_options"]["auto"]["use_highways"] == 0
    assert commute.parse_valhalla({"error_code": 442, "error": "No path could be found"}) is None
    assert commute.decode_polyline("_izlhA~rlgdF_{geC~ywl@_kwzCn`{nI", 6) == [(38.5, -120.2), (40.7, -120.95), (43.252, -126.453)]


def test_samples_every_5_km():
    pts = commute.sample_points(_route()["points"])
    assert 9 <= len(pts) <= 12  # 44.7 km
    assert all(len(str(v).split(".")[1]) <= 3 for p in pts for v in p)  # rounded


def test_locate_and_merge():
    points = _route()["points"]
    on_route = points[len(points) // 2]
    offset, along = commute.locate(points, *on_route)
    assert offset < 0.05 and 10 < along < 35
    far = _station(3, 48.2, 14.0)  # far away from the road
    a = _station(1, on_route[0], on_route[1] + 0.005)  # ~0.37 km beside the road
    a_priced = _station(1, a.lat, a.lon, price=1.867)
    b = _station(2, *points[-1], price=1.929)
    merged = commute.merge(points, [[a, far], [a_priced, b]])
    assert [s.id for s in merged] == [1, 2]  # by route order, far one dropped
    assert merged[0].price == 1.867  # price from the other sample point wins
    assert 0.6 <= merged[0].detour_km <= 0.9 and merged[1].detour_km == 0.0
    assert merged[0].distance_km is None
    assert commute.best(merged).id == 1
    assert [s.id for s in commute.within_detour(merged, 0.5)] == [2]


def test_search_parse():
    assert commute.parse_search([{"lat": "48.3", "lon": "14.29", "display_name": "Hauptplatz, Innere Stadt, Linz, Oberösterreich"}]) == (
        48.3, 14.29, "Hauptplatz, Innere Stadt, Linz")
    assert commute.parse_search([{"lat": "48.04", "lon": "14.42", "display_name": "Stadtplatz, Steyr, Oberösterreich, 4400, Österreich",
                                  "address": {"road": "Stadtplatz", "town": "Steyr", "state": "Oberösterreich"}}])[2] == "Stadtplatz, Steyr"
    assert commute.parse_search([]) is None and commute.parse_search(None) is None
    assert commute.search_params(" Linz ")["q"] == "Linz" and commute.search_params("x")["countrycodes"] == "at"


def test_adhoc_osm():
    p = charging.parse_adhoc_osm
    assert p({}) == (None, [])
    assert p({"payment:credit_cards": "yes", "payment:visa_contactless": "yes", "payment:mastercard": "yes"}) == (
        True, ["Kreditkarte", "kontaktlos"])
    assert p({"authentication:none": "yes"}) == (True, ["ohne Anmeldung"])
    assert p({"payment:cards": "no", "payment:membership_card": "yes"}) == (False, [])
    assert p({"payment:cash": "no"}) == (None, [])  # card-only stations say this too
    assert p({"payment:app": "yes"}) == (None, [])  # an app usually needs an account
    assert p({"description": "Ad-hoc Laden per QR-Code"}) == (True, ["Ad-hoc"])
    assert p({"payment:qr_code": "no", "payment:contactless": "yes"}) == (True, ["kontaktlos"])


def test_adhoc_in_stations():
    stations = {s.id: s for s in charging.parse_overpass(_load("overpass_charging.json"), *HOME, 50)}
    assert any(s.adhoc for s in stations.values())
    assert all(s.adhoc is None and not s.adhoc_via for s in stations.values() if s.id == "osm-node-8825211511")
    s = next(s for s in stations.values() if s.adhoc)
    assert ChargingStation.from_dict(s.as_dict()) == s
    assert charging.parse_adhoc_ocm({"UsageTypeID": 5}) == (True, ["vor Ort zahlen"])
    assert charging.parse_adhoc_ocm({"UsageTypeID": 4}) == (False, [])
    assert charging.parse_adhoc_ocm({"UsageTypeID": 1, "UsageCost": "Adhoc 0,69 €/kWh"}) == (True, ["Ad-hoc"])
    assert charging.parse_adhoc_ocm({}) == (None, [])


def test_econtrol_probe_points_ring():
    from spritalarm.models import distance_km

    points = econtrol.probe_points(*HOME, 5)
    assert points[0] == HOME and len(points) == 1 + econtrol.RING_POINTS
    for lat, lon in points[1:]:
        assert abs(distance_km(*HOME, lat, lon) - 3.5) < 0.05  # 0.7 x radius
    # small, large and no radius stay within the bounds
    for radius, want in ((1, 1.5), (20, 4.0), (None, 3.0)):
        lat, lon = econtrol.probe_points(*HOME, radius)[1]
        assert abs(distance_km(*HOME, lat, lon) - want) < 0.05


def test_econtrol_merge_any_price_wins():
    home = econtrol.parse(_load("econtrol_die.json"), "DIE", *HOME, BRANDS)
    unpriced = next(s for s in home if s.price is None)
    # around a ring point the same station is among the cheapest
    ring = [dataclass_replace(s, price=1.5) if s.id == unpriced.id else dataclass_replace(s, price=None) for s in home]
    merged = econtrol.merge([home, ring])
    assert len(merged) == len(home)  # each station once
    assert merged[0].id == unpriced.id and merged[0].price == 1.5  # cheapest first
    assert sum(s.price is not None for s in merged) == 6
    # a price from home is not replaced by a missing one
    assert all(s.price is not None for s in merged if any(h.id == s.id and h.price for h in home))
