"""Constants for SpritAlarm."""

from __future__ import annotations

from datetime import timedelta

DOMAIN = "spritalarm"

CONF_FUEL_TYPES = "fuel_types"
CONF_RADIUS_KM = "radius_km"
CONF_FAVORITE_BRANDS = "favorite_brands"
CONF_NOTIFY_ENTITY = "notify_entity"
CONF_CHARGING = "charging"
CONF_MIN_POWER_KW = "min_power_kw"
CONF_OCM_API_KEY = "ocm_api_key"
# Commuter mode: start and destination as addresses, maximum detour in km
CONF_COMMUTE_FROM = "commute_from"
CONF_COMMUTE_TO = "commute_to"
CONF_COMMUTE_DETOUR = "commute_detour_km"
CONF_COMMUTE_AVOID_MOTORWAYS = "commute_avoid_motorways"
# Price alarm per fuel type, e.g. "limit_DIE": 1.55 (€/l, 0 or empty = off)
CONF_LIMIT_PREFIX = "limit_"

FUEL_DIESEL = "DIE"
FUEL_SUPER = "SUP"
FUEL_CNG = "GAS"

FUEL_NAMES = {
    FUEL_DIESEL: "Diesel",
    FUEL_SUPER: "Super 95",
    FUEL_CNG: "CNG",
}

DEFAULT_FUEL_TYPES = [FUEL_DIESEL, FUEL_SUPER]
DEFAULT_RADIUS_KM = 10
DEFAULT_CHARGING = True

UPDATE_INTERVAL = timedelta(minutes=15)
REQUEST_TIMEOUT = 30
# Charging stations change rarely: ask once a day.
CHARGING_MAX_AGE = timedelta(days=1)
# The route of the commute changes only with the addresses: ask again once a week.
ROUTE_MAX_AGE = timedelta(days=7)
# Without a radius, charging stations are still searched in this circle.
CHARGING_FALLBACK_RADIUS_KM = 5
FAST_CHARGER_KW = 50

USER_AGENT = "SpritAlarm-HomeAssistant (+https://github.com/Urtyp50/SpritAlarm)"

EVENT_PRICE_ALARM = f"{DOMAIN}_price_alarm"
SERVICE_REFRESH = "refresh"

PANEL_URL_PATH = "spritalarm"
PANEL_COMPONENT = "spritalarm-panel"
PANEL_STATIC_URL = "/spritalarm_static"

STORAGE_VERSION = 1
STORAGE_KEY = f"{DOMAIN}.cache"

# Brands that get an on/off switch ("Benachrichtigen bei ..."). A station matches when
# its name contains the brand as a word. Favourites typed in the options get a switch too.
BRANDS = [
    "OMV",
    "Avanti",
    "BP",
    "Shell",
    "Eni",
    "JET",
    "Turmöl",
    "Genol",
    "Avia",
    "IQ",
    "SOCAR",
    "Diskont",
]

FILTER_ALL = "Alle"


def limit_key(fuel: str) -> str:
    return f"{CONF_LIMIT_PREFIX}{fuel}"
