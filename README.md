<img src="custom_components/spritalarm/brand/icon@2x.png" width="128" align="right" alt="">

# SpritAlarm

[![Home Assistant Marketplace](https://img.shields.io/badge/Home%20Assistant-Marketplace-41BDF5.svg?logo=homeassistant&logoColor=white)](https://www.home-assistant.io/integrations/marketplace/)
[![Home Assistant](https://img.shields.io/badge/Home%20Assistant-2025.8%2B-18BCF2.svg?logo=homeassistant&logoColor=white)](https://www.home-assistant.io/)
[![Integration](https://img.shields.io/badge/Typ-Integration-blue.svg)](#installation)
[![Version](https://img.shields.io/github/v/release/Urtyp50/SpritAlarm?filter=v*&label=Version)](https://github.com/Urtyp50/SpritAlarm/releases)

Home-Assistant-Integration, die die **günstigsten Tankstellen** und **E-Ladestationen** rund um dein Zuhause in Österreich findet. Sie zeigt sie in einer eigenen Seite in der Seitenleiste an und schlägt Alarm, wenn der Spritpreis unter dein Limit fällt. Das Gegenstück zu [BierAlarm](https://github.com/Urtyp50/BierAlarm), nur für Sprit und Strom.

## Was es kann

| Daten | Quelle | Key nötig? |
|---|---|---|
| Spritpreise Diesel, Super 95, CNG | [Spritpreisrechner der E-Control](https://www.e-control.at/spritpreisrechner) (offizielle Preisdatenbank) | Nein |
| E-Ladestationen | OpenStreetMap (Overpass API) | Nein |
| E-Ladestationen (optional, oft mit Preisen) | [Open Charge Map](https://openchargemap.org) | Ja, kostenlos |

- **Seitenleiste „SpritAlarm“** mit zwei Reitern:
  - **Tanken**: alle Tankstellen als Karten, sortierbar nach Preis oder Entfernung, mit Suche, Filter nach Spritsorte und „nur Lieblingstankstellen“. Jede Karte zeigt die heutigen Öffnungszeiten, die Zahlungsarten und einen Link zur Route.
  - **Laden**: Ladestationen mit Leistung, Steckertypen, Ladepunkten, Ladepreis (€/kWh bzw. €/min, wo bekannt) und Route, filterbar ab 11, 50 oder 150 kW und sortierbar nach Entfernung oder Preis.
- **Sensoren**: `sensor.spritalarm_tankstellen` (Anzahl plus Listen), `sensor.spritalarm_bester_preis_diesel` usw. (ein Sensor pro Spritsorte, €/l, mit Verlauf) und `sensor.spritalarm_ladestationen` (Anzahl, Schnelllader, nächster Schnelllader, günstigster Preis pro kWh).
- **Umkreis** (`number.spritalarm_umkreis`, auch in der Karte mit − / + änderbar): nur Tankstellen und Ladestationen im Umkreis (z. B. 10 km) um den Standort aus den Home-Assistant-Einstellungen. 0 = alle, die E-Control liefert. Die Position geht auf ca. 100 m gerundet an E-Control und OpenStreetMap.
- **Preis-Alarm pro Spritsorte** (`number.spritalarm_alarm_unter_diesel_preis` usw., in der Karte mit − / + in 1-Cent-Schritten): Glocke und Benachrichtigung, wenn die günstigste offene Tankstelle im Umkreis höchstens so viel kostet. 0 = aus.
- **Marken-Schalter**: `switch.spritalarm_alarm_omv`, `switch.spritalarm_alarm_turmol` usw., ein Schalter pro Marke. Ist mindestens einer an, gilt der Preis-Alarm nur für diese Tankstellen, und sie werden mit ★ hervorgehoben. Alle aus = alle Tankstellen. Eigene Marken trägst du unter *Lieblingstankstellen* in den Einstellungen ein, sie bekommen dann auch einen Schalter.
- **Filter für Dashboards**: `text.spritalarm_filter` (Suchtext, z. B. `OMV` oder `Steyr`) und `select.spritalarm_spritsorte` (welche Sorte die Karte zeigt)
- **Alarm**: Benachrichtigung über eine `notify`-Entität (z. B. dein Handy) oder als Home-Assistant-Meldung. Ein Alarm kommt einmal und dann erst wieder, wenn der Preis weiter fällt. Steigt der Preis über das Limit, wird der Alarm zurückgesetzt.
- **Event** `spritalarm_price_alarm` für eigene Automationen
- **Aktion** `spritalarm.refresh`: alles sofort neu abrufen

## Installation

### Über den Marketplace

SpritAlarm gibt es im **Marketplace** von Home Assistant (ab Home Assistant 2026.11, ersetzt HACS):

1. *Einstellungen → Marketplace*, nach **SpritAlarm** suchen
2. **Installieren** wählen und bestätigen; die Einrichtung öffnet sich danach von selbst, ohne Neustart
3. Später einrichten: *Einstellungen → Geräte & Dienste → Integration hinzufügen → SpritAlarm*

Updates kommen ebenfalls über den Marketplace; danach Home Assistant neu starten (eine Reparaturmeldung erinnert daran). Wer SpritAlarm früher über HACS installiert hatte, muss nichts tun: Home Assistant übernimmt es beim Update auf 2026.11 automatisch in den Marketplace.

### Manuell (ältere Home-Assistant-Versionen ab 2025.8)

Den Ordner `custom_components/spritalarm` nach `config/custom_components/` kopieren und Home Assistant neu starten.

## Dashboard-Karte

Die Karte `custom:spritalarm-card` kommt mit der Integration mit, es muss keine Ressource eingetragen werden. Sie findet ihre Entitäten selbst:

```yaml
type: custom:spritalarm-card
```

Sie zeigt den billigsten Preis der gewählten Sorte, den Durchschnitt im Umkreis und die Zahl der Ladestationen. Dazu kommen eine kleine Karte mit Preis-Pins und Ladestationen rund um den Startpunkt, Suche und Sorten-Filter, alle Tankstellen mit Preis und Entfernung, die nächsten Ladestationen sowie die Preis-Alarme und Marken-Schalter. Ein Klick auf eine Tankstelle oder Ladestation öffnet die Route.

Optionen: `title`, `subtitle`, `map: false` (ohne Karte), `max_rows` (Tankstellen, Standard 10), `max_charging` (Ladestationen, Standard 6), `brand_logos: false` (nur farbige Marken-Kürzel statt Logos), `logos` (eigene Logos, z. B. `{ OMV: /local/omv.png }`).

Die Logos der Tankstellenmarken lädt der Browser direkt von der Website der jeweiligen Marke. Lädt ein Logo nicht, erscheint stattdessen das farbige Marken-Kürzel.

## Pendler-Modus

Für alle, die unterwegs tanken: Trag eine **Pendelstrecke** ein, z. B. *Linz, Hauptplatz → Steyr, Werkstraße*, und SpritAlarm empfiehlt Tankstellen **auf dem Weg**. Jede Tankstelle zeigt, nach wie vielen Kilometern sie kommt und wie viel Umweg sie kostet (hin und zurück).

- **Empfehlung**: die günstigste offene Tankstelle mit höchstens *X km* Umweg (Standard 2 km, mit − / + in 0,5-km-Schritten änderbar), dazu die Ersparnis in Cent gegenüber der günstigsten Tankstelle im Umkreis zuhause.
- **Autobahn vermeiden**: Häkchen in der Karte unter der Strecke (oder `switch.spritalarm_autobahn_vermeiden`, oder *Pendelstrecke: Autobahn vermeiden* in den Einstellungen). Die Route wird dann ohne Autobahn neu berechnet, etwa für die Bundesstraße statt A1/A9, und die Tankstellen entlang dieser Strecke gesucht.
- **Preis-Alarm** zählt auch die Tankstellen auf der Strecke: Die Benachrichtigung sagt dann z. B. „auf der Strecke nach 18 km, Umweg 0,6 km“.
- **Integration**: Einstellungen → Geräte & Dienste → SpritAlarm → Konfigurieren → *Pendelstrecke: Start* und *Ziel*. Dazu kommen `sensor.spritalarm_tankstellen_auf_der_pendelstrecke`, `sensor.spritalarm_bester_preis_unterwegs_diesel` usw. (mit `route_km`, `detour_km`, `saving_cent`) und `number.spritalarm_umweg_pendelstrecke`. Die Seitenleiste bekommt den Reiter **🚗 Unterwegs**, die Karte den Abschnitt **Auf dem Weg**.
- **Web-App**: oben auf **🚗 Strecke** tippen und Start und Ziel eingeben. Leer lassen schaltet den Modus wieder aus.
- **So funktioniert es**: Die Adressen sucht OpenStreetMap (Nominatim), die Route berechnet der [OSRM-Server der FOSSGIS](https://routing.openstreetmap.de) einmal pro Woche. Ohne Autobahn kommt sie vom [Valhalla-Server der FOSSGIS](https://valhalla1.openstreetmap.de), weil OSRM Autobahnen nicht auslassen kann. Entlang der Route fragt SpritAlarm alle 5 km die E-Control ab. Start und Ziel gehen nur auf ca. 100 m gerundet hinaus.

## Web-App (ohne Home Assistant)

SpritAlarm gibt es auch als Web-App fürs Handy: **https://urtyp50.github.io/SpritAlarm/**

Sie zeigt dieselbe Karte wie in Home Assistant, holt die Preise aber direkt von der E-Control und die Ladestationen von OpenStreetMap. Home Assistant ist dafür nicht nötig.

- **Installieren**: im Browser öffnen, dann *Zum Home-Bildschirm hinzufügen* (iPhone: Teilen-Menü in Safari, Android: ⋮ in Chrome)
- **Startpunkt**: 📍 nimmt den aktuellen Standort, 🔎 sucht einen Ort oder eine Adresse
- **Preis-Alarm**: Grenze pro Spritsorte mit − / +, die Benachrichtigung kommt, solange die App geöffnet oder im Hintergrund aktiv ist
- **Aktualisieren**: automatisch alle 15 Minuten und beim Öffnen, oder oben nach unten ziehen
- Standort, Umkreis und Alarme bleiben im Browser. E-Control und OpenStreetMap bekommen nur eine gerundete Position.

Der Code liegt in [`pwa/`](pwa). Bei jedem Push auf `main` veröffentlicht der Workflow *Web-App (GitHub Pages)* die Seite zusammen mit `spritalarm-card.js` aus der Integration.

## Einstellungen

| Option | Bedeutung |
|---|---|
| Spritsorten | Diesel, Super 95 und/oder CNG |
| Umkreis | z. B. `10` km um dein Zuhause, `0` = alle von E-Control |
| Alarm unter Diesel-/Super-/CNG-Preis | z. B. `1,55` €/l, leer = kein Alarm |
| Lieblingstankstellen | z. B. `OMV, Turmöl`: nur diese zählen für den Alarm und werden hervorgehoben |
| Benachrichtigung an | `notify`-Entität, leer = Home-Assistant-Meldung |
| E-Ladestationen anzeigen | an/aus |
| Ladestationen ab Leistung | z. B. `50` kW für nur Schnelllader |
| Open-Charge-Map-API-Key | optional, sonst OpenStreetMap |

## Beispiel-Automation

```yaml
triggers:
  - trigger: event
    event_type: spritalarm_price_alarm
actions:
  - action: notify.mobile_app_handy
    data:
      title: "⛽ {{ trigger.event.data.fuel_name }} um {{ trigger.event.data.price }} €"
      message: >
        {{ trigger.event.data.name }}, {{ trigger.event.data.address }}, {{ trigger.event.data.city }}
        ({{ trigger.event.data.distance_km }} km)
```

## Grenzen

- **Nur die günstigsten Tankstellen haben einen Preis.** E-Control liefert pro Abfrage zehn Tankstellen in der Nähe, aber laut Verordnung nur für die günstigsten einen Preis. Die anderen stehen mit „kein Preis“ in der Liste.
- In Österreich dürfen Spritpreise nur einmal am Tag um 12 Uhr steigen, sinken dürfen sie jederzeit. SpritAlarm fragt alle 15 Minuten nach.
- CNG-Tankstellen sind selten: bei kleinem Umkreis findet sich oft keine.
- Ladestationen werden einmal am Tag abgefragt. Ob eine Station gerade frei ist, weiß SpritAlarm nicht. Leistung, Stecker und Preise sind in OpenStreetMap nicht überall eingetragen.
- Preise ohne Gewähr. Inoffiziell, keine Verbindung zu E-Control, Open Charge Map oder einer Tankstellenkette.

## Entwicklung

Nur die Leser (schnell, ohne Home Assistant):

```bash
pip install pytest
pytest tests/test_parsers.py
```

Alles, inklusive Test in einem echten Home-Assistant-Kern:

```bash
pip install pytest-homeassistant-custom-component home-assistant-frontend
pytest
```

Die Testdaten in `tests/fixtures` sind echte Antworten von E-Control und OpenStreetMap für Steyr (Dezember 2026).
