"""Config and options flow for SpritAlarm."""

from __future__ import annotations

from typing import Any

import voluptuous as vol

from homeassistant.config_entries import ConfigEntry, ConfigFlow, ConfigFlowResult, OptionsFlow
from homeassistant.core import callback
from homeassistant.helpers import selector

from .const import (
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
    DEFAULT_RADIUS_KM,
    DOMAIN,
    FUEL_NAMES,
    limit_key,
)


def _schema(values: dict[str, Any]) -> vol.Schema:
    def default(key: str, fallback: Any = None) -> dict:
        value = values.get(key, fallback)
        return {"default": value} if value not in (None, "") else {}

    limits = {
        vol.Optional(limit_key(fuel), **default(limit_key(fuel))): selector.NumberSelector(
            selector.NumberSelectorConfig(
                min=0, max=3, step=0.001, unit_of_measurement="€/l", mode=selector.NumberSelectorMode.BOX
            )
        )
        for fuel in FUEL_NAMES
    }
    return vol.Schema(
        {
            vol.Required(CONF_FUEL_TYPES, **default(CONF_FUEL_TYPES, DEFAULT_FUEL_TYPES)): selector.SelectSelector(
                selector.SelectSelectorConfig(
                    options=[selector.SelectOptionDict(value=k, label=v) for k, v in FUEL_NAMES.items()],
                    multiple=True,
                    mode=selector.SelectSelectorMode.LIST,
                )
            ),
            vol.Optional(CONF_RADIUS_KM, **default(CONF_RADIUS_KM, DEFAULT_RADIUS_KM)): selector.NumberSelector(
                selector.NumberSelectorConfig(
                    min=0, max=100, step=1, unit_of_measurement="km", mode=selector.NumberSelectorMode.BOX
                )
            ),
            **limits,
            vol.Optional(CONF_FAVORITE_BRANDS, **default(CONF_FAVORITE_BRANDS)): selector.TextSelector(),
            vol.Optional(CONF_NOTIFY_ENTITY, **default(CONF_NOTIFY_ENTITY)): selector.EntitySelector(
                selector.EntitySelectorConfig(domain="notify")
            ),
            vol.Optional(CONF_COMMUTE_FROM, **default(CONF_COMMUTE_FROM)): selector.TextSelector(),
            vol.Optional(CONF_COMMUTE_TO, **default(CONF_COMMUTE_TO)): selector.TextSelector(),
            vol.Optional(CONF_COMMUTE_DETOUR, **default(CONF_COMMUTE_DETOUR, 2)): selector.NumberSelector(
                selector.NumberSelectorConfig(
                    min=0, max=5, step=0.5, unit_of_measurement="km", mode=selector.NumberSelectorMode.BOX
                )
            ),
            vol.Optional(
                CONF_COMMUTE_AVOID_MOTORWAYS, default=bool(values.get(CONF_COMMUTE_AVOID_MOTORWAYS, False))
            ): selector.BooleanSelector(),
            vol.Optional(CONF_CHARGING, default=values.get(CONF_CHARGING, DEFAULT_CHARGING)): selector.BooleanSelector(),
            vol.Optional(CONF_MIN_POWER_KW, **default(CONF_MIN_POWER_KW)): selector.NumberSelector(
                selector.NumberSelectorConfig(
                    min=0, max=400, step=1, unit_of_measurement="kW", mode=selector.NumberSelectorMode.BOX
                )
            ),
            vol.Optional(CONF_OCM_API_KEY, **default(CONF_OCM_API_KEY)): selector.TextSelector(
                selector.TextSelectorConfig(type=selector.TextSelectorType.PASSWORD)
            ),
        }
    )


def _validate(user_input: dict[str, Any]) -> dict[str, str]:
    errors: dict[str, str] = {}
    if not user_input.get(CONF_FUEL_TYPES) and not user_input.get(CONF_CHARGING):
        errors[CONF_FUEL_TYPES] = "nothing_selected"
    if bool(str(user_input.get(CONF_COMMUTE_FROM) or "").strip()) != bool(str(user_input.get(CONF_COMMUTE_TO) or "").strip()):
        errors[CONF_COMMUTE_TO if user_input.get(CONF_COMMUTE_FROM) else CONF_COMMUTE_FROM] = "commute_incomplete"
    return errors


class SpritAlarmConfigFlow(ConfigFlow, domain=DOMAIN):
    VERSION = 1

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            errors = _validate(user_input)
            if not errors:
                return self.async_create_entry(title="SpritAlarm", data={}, options=user_input)
        return self.async_show_form(step_id="user", data_schema=_schema(user_input or {}), errors=errors)

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> OptionsFlow:
        return SpritAlarmOptionsFlow()


class SpritAlarmOptionsFlow(OptionsFlow):
    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            errors = _validate(user_input)
            if not errors:
                return self.async_create_entry(data=user_input)
        values = user_input or dict(self.config_entry.options)
        return self.async_show_form(step_id="init", data_schema=_schema(values), errors=errors)
