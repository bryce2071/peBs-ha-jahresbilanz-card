# peBs Jahresbilanz Strom

Zeigt den Stromverbrauch des Hauses über ein ganzes Jahr: oben die Summe, darunter jedes bekannte Gerät, die
**Grundlast** und der **unbekannte Rest**. Jede Zeile ist aufgeteilt in **Kaufstrom**, **Solarstrom** und
**Batteriestrom**, jeweils mit Kosten. Einzelne Verbraucher lassen sich per Haken aus der Summe herausnehmen, und die
Spalte „Info“ zeigt, seit wann ein Gerät gemessen wird, ob Werte fehlen und wie sie ergänzt werden.

*English: Yearly household electricity consumption per device, base load and unknown rest – each split into grid,
solar and battery energy with costs; optional reference meter to correct a mis-measuring smart meter. German user
interface.*

## Installation

1. **Einstellungen → Marketplace → Über Link hinzufügen** und
   `https://github.com/bryce2071/peBs-ha-jahresbilanz-card` eintragen (Typ *Dashboard*), dann
   **peBs Jahresbilanz Strom** herunterladen. Die Ressource trägt der Marketplace selbst ein.
2. Browser bzw. App einmal neu laden. Danach steht die Karte in der Kartenauswahl.

Ohne weitere Angaben nimmt die Karte Zähler, Geräte und Preise aus den **Energie-Einstellungen** von Home Assistant.

## Was die Karte zeigt

- **Zeitraum** oben umschaltbar: letzte 12 Monate, laufendes Jahr oder Vorjahr.
- **⟳ oben rechts:** holt die Werte neu und dreht sich, bis alles gerechnet ist; darunter steht immer
  „Zuletzt aktualisiert: TT.MM.JJJJ, HH:MM Uhr“. Von selbst holt die Karte neue Werte, wenn die letzten älter als
  eine Stunde sind.
- **Kacheln:** Verbrauch (mit kWh am Tag), Kosten gesamt (davon Kaufstrom), gespart durch PV und Akku, Eingespeist
  mit Vergütung. Darunter ein Balken mit den Anteilen von Kaufstrom, Solarstrom und Batteriestrom.
- **Tabelle:** je Zeile Gesamt, Anteil, Kaufstrom, Solarstrom und Batteriestrom (je kWh und €), Kosten und Info.
  Nach den Geräten folgen „Grundlast (ungemessen)“ – der mittlere Rest in den Nachtstunden (Standard 1–5 Uhr), je
  Monat – und „Unbekannt (Rest)“, also was danach übrig bleibt.
- **Haken je Zeile:** nimmt einen Verbraucher aus der Summe heraus, z. B. das Laden des E-Autos; „alle wieder
  einbeziehen“ setzt das zurück. Zeitraum und Haken merkt sich jedes Gerät.
- **Info:** Ein Tipp öffnet die Details: seit wann gemessen wird, ob der Zeitraum vollständig ist, verworfene
  Zählersprünge, nachgeholte Werte – und bei Lücken die Wahl, wie ergänzt wird: „Nicht hochrechnen“,
  „Gleichmäßig“ (für Dauerläufer wie Kühlschrank oder Aquarium) oder „Wie Hausverbrauch“ (für Geräte, die im Winter
  mehr brauchen). Auf Wunsch sucht die Karte auch die erste Messung überhaupt. Unten in den Details steht
  „Zuklappen“.
- **Unten:** mit welchen Preisen bewertet wurde, Stand der Daten und „Zwischenspeicher leeren“.

## Rechnung

Grundlage sind die Stundenwerte der Langzeitstatistik. Je Stunde:

- Hausverbrauch = Summe der `plus`-Zähler − Summe der `minus`-Zähler
- Kaufstrom = Netzbezug (höchstens der Hausverbrauch), Batteriestrom = Akku-Entladung (höchstens der Rest),
  Solarstrom = Rest
- Jedes Gerät bekommt in jeder Stunde den Strommix des Hauses.
- Kosten: Kaufstrom zum Bezugspreis, Solarstrom zur entgangenen Einspeisevergütung, Batteriestrom zum Akku-Preis
  (Standard wie Solarstrom) plus Ladeverluste.

Unplausible Sprünge eines Zählers (z. B. wenn er kurz 0 meldet) verwirft die Karte; das Energie-Dashboard zählt
solche Sprünge mit.

## Beispiel

```yaml
type: custom:pebs-jahresbilanz-card
zeitraum: 12m
plus:
  - sensor.netz_bezug
  - sensor.wechselrichter_ac_energie
minus:
  - sensor.netz_einspeisung
netz: sensor.netz_bezug
akku: sensor.akku_entladung
akku_laden: sensor.akku_ladung
einspeisung: sensor.netz_einspeisung
preise:
  netz: input_number.strompreis_bezug
  pv: input_number.strompreis_einspeisung
geraete:
  - name: Wärmepumpe
    entity: sensor.waermepumpe_energie
  - name: Wallbox
    entity: sensor.wallbox_energie
```

## Einstellungen

| Einstellung | Bedeutung |
| --- | --- |
| `titel` | Überschrift (Standard „Jahresstromverbrauch“, leer = keine) |
| `zeitraum` | Zeitraum beim Öffnen: `12m` (12 Monate, Standard), `jahr` (laufendes Jahr), `vorjahr` oder `zuletzt` (zuletzt gewählter) |
| `sortierung` | `verbrauch` (größte zuerst, Standard) oder `liste` (Reihenfolge wie angegeben) |
| `plus`, `minus` | Zähler für den Hausverbrauch: Summe plus − Summe minus |
| `netz` | Netzbezug (Kaufstrom) |
| `akku`, `akku_laden` | Akku-Entladung (Batteriestrom) und Akku-Ladung (für die Ladeverluste) |
| `einspeisung` | Einspeisung (Kachel „Eingespeist“) |
| `geraete` | Liste mit `name`, `entity` (auch mehrere als `entities`) und `teil_von` (Gerät, in dem es enthalten ist); leer = Geräte aus dem Energie-Dashboard |
| `preise` | `netz`, `pv`, `akku`: Zahl in €/kWh, Entität (auch in ct/kWh) oder Liste wie `[{ab: "2026-01-01", preis: 0.35}]` |
| `akku_verluste` | Ladeverluste: `auto` (aus Ladung und Entladung, Standard) oder ein Anteil wie `0.07` |
| `grundlast_nacht` | Nachtstunden für die Grundlast, Standard `1-5` |
| `grundlast` | `false` = keine Grundlast-Zeile (alles bleibt im unbekannten Rest) |
| `hochrechnen` | je Statistik `aus`, `gleich` oder `haus` – Vorgabe für die Wahl unter „Info“ |
| `referenz` | Zähler → genauerer Zähler, siehe unten |
| `referenz_schaetzen_bis` | Datum (`JJJJ-MM-TT`): Stunden ohne Referenz nur in Monaten davor mit dem Referenz-Faktor schätzen |
| `speicher_id` | eigener Name für die gemerkte Auswahl und das zuletzt gezeigte Ergebnis, wenn zwei Karten auf derselben Seite den gleichen Titel haben |

Bis auf `referenz_schaetzen_bis`, `grundlast` und `speicher_id` lässt sich alles auch im Bearbeiten-Dialog der Karte
einstellen (YAML-Modus für die übrigen).

## Referenzzähler

Misst ein Zähler falsch – etwa ein Smartmeter mit falsch angeschlossenen Stromwandlern –, kann ihn die Karte an einen
genaueren, aber groben Zähler angleichen, z. B. an den offiziellen Zähler, den ein Lesekopf in ganzen kWh liefert:

```yaml
referenz:
  sensor.netz_bezug: sensor.offizieller_zaehler_bezug
  sensor.netz_einspeisung: sensor.offizieller_zaehler_einspeisung
```

- Die Karte nimmt die **Zählerstände** des genaueren Zählers, nicht seine Statistik-Summen – die springen, wenn der
  Lesekopf kurz 0 meldet. Stände von 0, einzelne Ausreißer, Rücksprünge und Sprünge über 50 kWh je Stunde zählen
  nicht; nach 12 stimmigen, aber abgelehnten Ständen nimmt sie einen Zählertausch an.
- Jeder Anstieg wird im Verlauf des ungenauen Zählers auf die Stunden seit dem letzten Anstieg verteilt: Der
  Stundenverlauf bleibt, die Summen stimmen mit dem genaueren Zähler überein.
- Stunden ohne Referenz (bevor es sie gab, bei Ausfällen) schätzt die Karte mit dem Faktor des Kalendermonats.
  Ist der ungenaue Zähler repariert, `referenz_schaetzen_bis` auf das Reparaturdatum setzen.

## Zwischenspeicher

Abgeschlossene Monate und der laufende Monat bis gestern liegen im Browser (IndexedDB); geholt wird nur der Rest.
Beim Öffnen zeigt die Karte sofort das zuletzt berechnete Ergebnis (blass, „Stand … · wird aktualisiert …“) und
rechnet im Hintergrund neu. „Zwischenspeicher leeren“ unten in der Karte holt alles neu.

## Erklärung in der Karte

Unter der Tabelle erklären „Wichtig zu wissen“ und „So liest du die Karte“ (beide zugeklappt), was die Karte zeigt
und wie sie rechnet – neue Funktionen sind dort mit „neu in …“ markiert. Was aufgeklappt ist, bleibt beim
Neuzeichnen offen.

## Markieren und kopieren

Texte und Zahlen lassen sich markieren – am Handy lange antippen, am Rechner mit der Maus ziehen oder doppelt
klicken – und dann wie gewohnt kopieren. Home Assistant sperrt das im Dashboard sonst. Solange etwas markiert ist,
zeichnet die Karte nicht neu, damit die Markierung bleibt; danach holt sie es nach.

## Ansicht bleibt stehen

Was du antippst – „Info“, einen Haken, einen Zeitraum –, bleibt beim Neuzeichnen an seiner Stelle auf dem
Bildschirm; die Seite springt nicht nach oben.

## Hinweise

- Wer die Datei vorher von Hand eingebunden hatte (`/local/peBs-jahresbilanz-card/peBs-jahresbilanz-card.js`),
  entfernt diese Ressource (**Einstellungen → Dashboards → ⋮ → Ressourcen**), sonst lädt der Browser die ältere
  Fassung.

## Lizenz

MIT

## Haftungsausschluss

Privates Hobbyprojekt – kostenlos und ohne Gewähr. Die Nutzung erfolgt auf eigene Gefahr; prüfe Ergebnisse und
Einstellungen selbst, bevor du dich darauf verlässt.

*Private hobby project, provided free of charge and without any warranty – use at your own risk.*
