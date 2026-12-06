"""All charging stations in Austria from OpenStreetMap, as one file for the web app.

Run by the Pages workflow (nightly and on every deploy): the app then loads the stations from
its own address instead of asking the often overloaded Overpass servers from the phone. When
every server fails, the file of the last deploy is kept, so the app never loses its stations.

    python pwa/build_charging.py _site/data/charging-at.json
"""

from __future__ import annotations

from datetime import datetime, timezone
from importlib.machinery import ModuleSpec
import json
from pathlib import Path
import sys
import time
import types
import urllib.parse
import urllib.request

# The package __init__ needs Home Assistant; the parser modules do not (same trick as the tests).
PKG_DIR = Path(__file__).resolve().parents[1] / "custom_components" / "spritalarm"
pkg = types.ModuleType("spritalarm")
pkg.__path__ = [str(PKG_DIR)]
pkg.__spec__ = ModuleSpec("spritalarm", None, is_package=True)
sys.modules["spritalarm"] = pkg

from spritalarm.sources import charging  # noqa: E402

SERVERS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
]
QUERY = '[out:json][timeout:180];area["ISO3166-1"="AT"][admin_level=2]->.at;nwr["amenity"="charging_station"](area.at);out center tags;'
PUBLISHED = "https://urtyp50.github.io/SpritAlarm/data/charging-at.json"
USER_AGENT = "SpritAlarm-WebApp-Build (+https://github.com/Urtyp50/SpritAlarm)"
CENTER = (47.6, 13.8)  # Austria; distances are worked out in the app
MIN_STATIONS = 1000  # fewer means a broken answer: keep the old file


def fetch() -> dict:
    body = urllib.parse.urlencode({"data": QUERY}).encode()
    last = None
    for attempt in range(3):
        for url in SERVERS:
            req = urllib.request.Request(url, data=body, headers={"User-Agent": USER_AGENT})
            try:
                with urllib.request.urlopen(req, timeout=240) as resp:
                    data = json.load(resp)  # a busy server answers 200 with an HTML page
                if len(data.get("elements", [])) >= MIN_STATIONS:
                    print(f"{url}: {len(data['elements'])} elements")
                    return data
                last = f"{url}: only {len(data.get('elements', []))} elements ({data.get('remark', '')})"
            except Exception as err:  # noqa: BLE001 - try the next server
                last = f"{url}: {err}"
            print(f"failed: {last}")
        time.sleep(60 * (attempt + 1))
    raise RuntimeError(last)


def main(out: Path) -> None:
    out.parent.mkdir(parents=True, exist_ok=True)
    try:
        stations = charging.parse_overpass(fetch(), *CENTER, 10_000)
    except RuntimeError as err:
        print(f"OpenStreetMap failed ({err}), keeping the published file")
        try:
            with urllib.request.urlopen(urllib.request.Request(PUBLISHED, headers={"User-Agent": USER_AGENT}), timeout=60) as resp:
                out.write_bytes(resp.read())
        except Exception as err2:  # noqa: BLE001 - first deploy: the app asks Overpass itself
            print(f"no published file either ({err2})")
        return
    rows = []
    for s in stations:
        d = s.as_dict()
        for key in ("distance_km", "fast", "source"):
            d.pop(key, None)
        d["connectors"] = [{k: v for k, v in c.items() if v is not None} for c in d["connectors"]]
        rows.append({k: v for k, v in d.items() if v not in (None, [], "")})
    payload = {"updated": datetime.now(timezone.utc).isoformat(timespec="seconds"), "source": "openstreetmap", "stations": rows}
    out.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{len(rows)} stations, {out.stat().st_size // 1024} KiB")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
