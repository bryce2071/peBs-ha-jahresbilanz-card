# Hinweise für Claude

Karte `custom:pebs-jahresbilanz-card` („peBs Jahresbilanz Strom“). Alles steht in `peBs-jahresbilanz-card.js`
(reines JavaScript mit Shadow DOM, ohne Bibliotheken). Bis 28.12.2026 lag die Karte nur als Handkopie in Home
Assistant (`www/peBs-jahresbilanz-card/`); seitdem kommt sie über den Marketplace aus diesem Repo.

## Was die Karte kann (Stand 1.3.0)

- **Jahresbilanz:** Hausverbrauch je Stunde aus der Langzeitstatistik = Summe `plus` − Summe `minus`, aufgeteilt in
  Kaufstrom (Netzbezug, höchstens der Verbrauch), Batteriestrom (Akku-Entladung, höchstens der Rest) und Solarstrom
  (Rest). Jedes Gerät bekommt in jeder Stunde den Strommix des Hauses. Zeilen: Geräte, „Grundlast (ungemessen)“
  (Ø-Rest in den Nachtstunden `grundlast_nacht`, Standard 1–5 Uhr, je Monat), „Unbekannt (Rest)“.
- **Kacheln** Verbrauch, Kosten, gespart durch PV & Akku, Eingespeist; Strommix-Balken; Tabelle mit kWh und € je
  Herkunft. Preise: Kaufstrom = Bezugspreis, Solarstrom = entgangene Einspeisevergütung, Batteriestrom = Akku-Preis
  (Standard wie PV) plus Ladeverluste (`akku_verluste`, `auto` aus Ladung/Entladung). Ohne Angaben kommen Zähler,
  Geräte und Preise aus den Energie-Einstellungen (`energy/get_prefs`).
- **Haken je Zeile** nimmt Verbraucher aus der Summe; **Info** je Zeile: Messbeginn, Vollständigkeit, verworfene
  Sprünge, Nachträge, Hochrechnung fehlender Zeit (`METHODEN`: aus / gleichmäßig / wie Hausverbrauch), erste Messung
  überhaupt (`_ermittleBeginn`).
- **Referenzzähler** (ab 1.1.0, `referenz`: Zähler → genauerer Zähler): nimmt die Zählerstände (Statistik-Typ
  `state`) des genaueren Zählers, nicht dessen Summen; prüft sie (`pruefeStaende`: 0/leer ungültig, einzelne
  Ausreißer, Rücksprünge und Sprünge über 50 kWh/h übersprungen, nach 12 stimmigen abgelehnten Ständen neuer Anker =
  Zählertausch) und verteilt jeden Anstieg anteilig zum Verlauf des ungenauen Zählers auf die Stunden seit dem
  letzten Anstieg (`angleiche`). Stunden ohne Referenz: Faktor des Kalendermonats (`referenzFaktoren`, bevorzugt aus
  dem Zeitraum, sonst aus der Monatsstatistik der Nachbarmonate). Startstand = letzter Stand in den 48 h vor dem
  Zeitraum. `referenz_schaetzen_bis` (Datum): Faktor-Schätzung nur für Monate davor.
- **Zwischenspeicher** (ab 1.2.0): abgeschlossene Monate und der laufende Monat bis gestern in IndexedDB (Schlüssel
  je Statistik und Monat, laufender Monat mit `|teil`); beim Öffnen sofort das letzte Ergebnis aus `localStorage`
  (`|bild|<zeitraum>`, höchstens 400 KB, blass mit „Stand … · wird aktualisiert …“, Klicks bis zu frischen Daten
  gesperrt). „Zeitraum beim Öffnen“ (`zeitraum`: `12m`, `jahr`, `vorjahr`, `zuletzt`).
- **Gemeinsame peBs-Bausteine** (ab 1.3.0): Position halten, Markieren und kopieren, animierter ⟳ mit
  „Zuletzt aktualisiert: …“, zugeklappte Erklärungen „Wichtig zu wissen“ und „So liest du die Karte“, „Zuklappen“
  unten in jeder aufgeklappten Info – siehe unten.

## Aufbau (`peBs-jahresbilanz-card.js`)

| Thema | Stelle |
| --- | --- |
| Zeitzone, Zeiträume, Stundenachse | `zeitzone()`, `berechneZeitraum()`, `monatsListe()`, `zeitachse()` |
| Zählerwerte bereinigen (Sprünge, Nachträge, Lücken) | `bereinige()`, `verteileGleich()`, Grenzen `GRENZEN` |
| Referenzzähler | `pruefeStaende()`, `faktorTabelle()`, `referenzFaktoren()`, `angleiche()` |
| Stundenreihen, Geräte, Hausverbrauch vorbereiten | `vorbereite()` |
| Mix, Kosten, Grundlast, Rest, Hochrechnung | `auswerte()`, `addiere()`, `METHODEN` |
| Preise | `preisWert()`, `preisReihe()` |
| IndexedDB | `idbOeffnen()`, `idbLesen()`, `idbSchreiben()`, `idbLoeschen()` |
| Einstellungen | `normKonfig()`, `LABELS`, Editor `getConfigForm()` |
| Laden | `_vielleichtLaden()` → `_effektiv()` (Energie-Einstellungen, Geräte, Preise) → `_lade()` (Statistik, Cache, `parallel()`) → `_auswerten()` |
| Gemerkte Auswahl, letztes Ergebnis | `_ladeUi()`/`_speichereUi()`, `_bildLesen()`/`_bildSpeichern()`, Schlüssel `_speicherSchluessel()` |
| Zeichnen | `_render()` → `_htmlInhalt()`, `_htmlZeile()`, `_htmlInfo()`, `_htmlDetail()` |
| Klicks | `_klick()` (`data-akt`: zeitraum, info, hoch, alle, neu, cache, beginn), Haken `_aenderung()` |
| Knopf ⟳ | `_aktualisieren()` (wartet auf `_ladeLauf`, Antwort true bzw. Fehlertext), Klick über `PebsAktualisieren.aktualisieren()` |
| Erklärungen | `_hilfe()` (Baustein), Inhalte in `_hilfeHtml()` |
| Gemeinsame Bausteine | `PebsPosition`, `PebsAktualisieren`, `pebsStand`, `PebsMarkieren` in `definiereKarte()` vor der Karte |
| Tests ohne Browser | `globalThis.PebsJahresbilanz` am Dateiende |

- Einstellungen stehen im Kopf der Datei, in `LABELS`/`getConfigForm()` und in der README – alles mitpflegen.
- Die Karte wird nur in einem Browser mit `customElements` definiert (`definiereKarte()`); in Node laufen nur die
  Rechenfunktionen.

## Einsatz in seinem Home Assistant

- Dashboard „Haus“ (`dashboard-hausanalyse`), Tab „Energie“ (Pfad `stromverbrauch`).
- `referenz` (seit 5.12.2026): `sensor.pv_smartmeter_bezogene_wirkenergie` → `sensor.fsz_bezug` und
  `sensor.pv_smartmeter_eingespeiste_wirkenergie` → `sensor.fsz_einspeisung` (offizieller Zähler über einen
  FRITZ!-Lesekopf, ganze kWh). Der Fronius Smart Meter misst zu wenig (Stromwandler); nach seiner Reparatur
  `referenz_schaetzen_bis` auf das Reparaturdatum setzen. Die Zähler-Felder der Karte nicht leer lassen: in den
  Energie-Einstellungen stehen seit 5.12.2026 die FSZ-Zähler, deren Summen bei Lesekopf-Aussetzern springen können.
- Installiert über den Marketplace unter `www/community/peBs-jahresbilanz-card/`.
- Geplant: die Grundlast-Zeile soll den geprüften Wert aus peBs Grundlast übernehmen, sobald es den gibt – was dabei
  zu beachten ist, steht in der CLAUDE.md von peBs-ha-grundlastberechnung, Abschnitt „Anzeige“.

## Testen

- `node test/test.js`, `node test/test2.js`, `node test/test3.js`: Rechentests mit erfundenen Stundenreihen aus
  `test/synth.js` (Hausverbrauch, Mix, Grundlast, Hochrechnung, Preise, Referenzzähler samt Ausfall und
  Zählertausch). Laufen auch in der Action „Prüfen“.
- Darstellung: Karte headless in Chrome (Playwright) mit nachgebautem `hass` laden; `callWS` beantwortet
  `energy/get_prefs` und `recorder/statistics_during_period` (Typen `change` und `state`). Uhr mit
  `page.clock.setFixedTime`, `timezoneId: "Europe/Berlin"`, Seite über `page.route` ausliefern (sonst weder
  `localStorage` noch IndexedDB). Breiten 680 px und 360 px, hell und dunkel prüfen. Bei 1.3.0 geprüft: ⟳ dreht sich
  beim Drücken und beim Laden im Hintergrund, danach ✓ und neue Zeit; Erklärungen bleiben beim Neuzeichnen offen;
  „Zuklappen“ schließt die Info; bei markiertem Text wartet das Neuzeichnen; keine Fehler in der Konsole.

## Versionsnummern und Releases

- Umbenannt am 28.12.2026: Das Repo hieß bis dahin `peBs-jahresbilanz-card`. GitHub leitet alte Adressen weiter; der Marketplace
  behält in Home Assistant Ordner, Domain und Karten-Adresse unverändert – dort heißt also nichts neu.
- Jede Änderung an `peBs-jahresbilanz-card.js` bekommt eine neue Versionsnummer `x.y.z` (`VERSION` in der Datei):
  Fehlerbehebung → z, neue Funktion → y, große Umstellung → x.
- Nach dem Push auf `main` legt die Action „Release“ (`.github/workflows/release.yml`) Tag und GitHub-Release mit
  dieser Nummer an (ohne „v“). Die Commit-Texte seit dem letzten Release werden zu den Release-Notes – deshalb als
  Betreff „x.y.z: Was ist neu“ und darunter kurz auf Deutsch, was sich ändert. Tags und Releases nicht von Hand
  anlegen oder verschieben.
- In Home Assistant installieren: warten, bis
  `gh api repos/bryce2071/peBs-ha-jahresbilanz-card/releases --jq '.[0].tag_name'` die Nummer zeigt, dann im
  Marketplace `update_information` und `download` mit genau dieser Nummer (nie den Zweig `main`), danach App bzw.
  Browser neu laden. Ein HA-Neustart ist nicht nötig.
- `hacs.json` nur mit Schlüsseln aus der HACS-Doku (kein `render_readme`, das lehnt die Prüfung ab).

## Veröffentlichung: Lizenz, Haftungsausschluss, keine echten Daten

Das Repo ist öffentlich. Seit 6.12.2026 gilt (so für alle peBs-Repos festgelegt):

- Lizenz MIT (Datei `LICENSE`). Die README endet mit dem Abschnitt „Haftungsausschluss“ (privates Hobbyprojekt,
  kostenlos und ohne Gewähr, Nutzung auf eigene Gefahr, darunter eine englische Zeile) – beim Überarbeiten der
  README stehen lassen.
- Tests, Beispiele und Kommentare nur mit erfundenen Namen und Orten (z. B. „Musterstadt“): keine echten Namen,
  Adressen, Koordinaten, Kennzeichen, Vertrags- oder Versichertennummern, Zugangsdaten oder Messwerte. Die
  Stundenreihen in `test/` sind erfunden.

## Gemeinsame peBs-Bausteine (ab 1.3.0)

Die Bausteine stehen in `definiereKarte()` vor der Karte und sind in allen peBs-Karten gleich – hier nicht für sich
ändern, sondern aus einer aktuellen Karte übernehmen (Stand 28.12.2026 aus peBs-ha-einkaeufe) und Änderungen in allen
Karten mitziehen.

- **Position halten** (`PebsPosition`): `PebsPosition.anbinden(this.shadowRoot)` direkt nach `attachShadow`. Der
  Baustein fängt `shadowRoot.innerHTML = …` in `_render()` ab und hält die Höhe der Karte, bis die neue `ha-card` ihren
  Inhalt zeigt; Angetipptes bleibt beim Neuzeichnen an seiner Stelle. Von selbst nie nach oben rollen (kein
  `scrollIntoView` mit `block: "start"`), höchstens `PebsPosition.zeigen(el)`.
- **Markieren und kopieren** (`PebsMarkieren`): `this._mk = new PebsMarkieren(this.shadowRoot, { aktionen:
  "[data-akt]" })` – Elemente mit `data-akt` tun selbst etwas (dort kein Zettel). `_render()` beginnt mit
  `if (this._mk.halten(() => this._render())) return;`: Solange etwas markiert ist, wird nicht neu gezeichnet.
- **Aktualisieren-Knopf** (`PebsAktualisieren`, `pebsStand`): ⟳ im Kopf mit `data-pebs-ak` (`"laeuft"`, solange
  `_laedt`), darunter `.stand` = `pebsStand(_erfolgUm)` bzw. die Zeit des gespeicherten Bilds. Die Links „Erneut
  versuchen“ laden ohne Animation.
- **Erklärungen** (`_hilfe(key, titel, punkte)`, `<details class="pebs-hilfe">`, Aufgeklapptes bleibt offen):
  „Wichtig zu wissen“ und „So liest du die Karte“ unter der Tabelle (`_hilfeHtml()`). Bei jeder neuen Funktion dort
  einen Punkt mit „neu in x.y“ ergänzen – und in der README.
- **Zuklappen:** Jede aufgeklappte Info hat unten „Zuklappen“ (`data-akt="info"`), oben schließt die Info-Zelle.

Bewusst nicht eingebaut: `PebsLeeren` (keine eigenen Eingabefelder – der Bearbeiten-Dialog ist der von HA),
`PebsSpeichern` (die Karte speichert nichts in HA), „Weitergeben“/„Claude fragen“/`PebsVerbund` (keine Einträge,
die weitergegeben werden).

## Fragezeichen und Zahnrad (ab 1.4.0, gemeinsamer Baustein `PebsLeiste`)

- Regel des Nutzers für alle peBs-Karten (30.12.2026, Muster: peBs FRITZ!Box-Infos 1.14.0): Erklärungen stehen nur hinter
  einem Fragezeichen, Einstellungen nur hinter einem Zahnrad – beide rechts außen in einer schmalen Zeile über der Karte.
  Nur die Zeichen öffnen (nicht die Zeile, kein Pfeil nach unten). Der Bereich geht direkt darunter auf: Erklärungen grün
  umrandet, Einstellungen blau (`#1976d2`), Kopf- und Fußzeile in der Rahmenfarbe mit Pfeil nach oben, beide schließen auf
  ganzer Breite. Abschnitte der Erklärungen als kräftige Balken: „Zu den Einstellungen“ (nur solange sie offen sind),
  „Zum Reiter …“ (nur der gerade offene Reiter – nicht überall dieselbe Hilfe), „Allgemein“.
- Baustein `PebsLeiste` (Block „Fragezeichen und Zahnrad (gleich in allen peBs-Karten)“, Vorlage: peBs-ha-update-ueberwachung (ab 1.3.0)) –
  unverändert übernehmen. Er hält Zeile und Bereiche in einem eigenen Knoten (`#pl`) und setzt ihn nach jedem Zeichnen an
  den Anfang des Schattenbaums: `PebsLeiste.zeichnen(this, { hilfe, einst, einstHilfe, geaendert, neu })` direkt nach
  dem Zeichnen, vor dem Anbinden der Klicks. Offen/zu: `PebsLeiste.offen(karte, name)`, `PebsLeiste.oeffnen(…)`.
- peBs Menü-Zahlen (ab 2.14.0): `pebsEinstellungenPlatz()` gibt `PebsLeiste.platz(this)` zurück – bei offenen
  Einstellungen `#pl-mz`, sonst `null`. Dort stehen die Schalter „Im Menü mitzählen“; Menü-Zahlen zeigt für die Karte kein
  eigenes Zahnrad mehr. Hat die Karte keine eigenen Einstellungen, zeigt sie das Zahnrad nur, wenn Menü-Zahlen nachfragt.
- In dieser Karte:
  - Keine eigenen Einstellungen (die stehen im Karten-Editor): nur das Fragezeichen.
  - `_render` ruft `PebsLeiste.zeichnen`; `_hilfeHtml()` liefert dabei „Allgemein“, alle anderen `_hilfe`-Blöcke landen über `this._plTeile` unter „Zu dieser Karte“. Den Block `.hilfen` unten in der Karte gibt es nicht mehr.
- Auf- und Zuklappen: gemeinsamer Baustein `PebsKlappen` (unverändert aus peBs News 1.10.0), eingebunden mit
  `PebsKlappen.anbinden(shadowRoot)` – Doppelpfeil rechts an jeder aufklappbaren Zeile, ganze Zeile antippbar, Zeile
  „Zuklappen“ am Ende; ausnehmen mit `data-pebs-klapp="aus"`. Keine eigene `summary::after`-Gestaltung in der Karte.
- Neue Erklärungen weiter mit `_hilfe(…)` im betroffenen Reiter schreiben – sie landen von selbst hinter dem Fragezeichen.
  Nicht wieder unten in den Reiter oder als eigenen Reiter „Hilfe“/„Einstellungen“ bauen.
- Geprüft am 30.12.2026 im Test-Browser (echtes Chrome mit nachgebautem Home Assistant: Fragezeichen, Reiterwechsel,
  Zuklappen, Platz für Menü-Zahlen übersteht das Neuzeichnen); im echten Home Assistant vom Nutzer noch nicht angesehen.

### Zeilenfarben, Version in der Kopfzeile (ab 1.4.1, Baustein `PebsLeiste` wie in peBs-ha-youtube 1.26.5)

- Aufklappbare Zeilen im grünen und blauen Bereich hinterlegt (`--pl-zeile` grau, `--pl-zeile-offen` hellgrün/hellblau, oben und „Zuklappen“ unten) und schmaler.
- Im blauen Bereich keine Trennlinien (`section`, `hr`) und kein Leerraum vor den Überschriften-Balken.
- Versionsnummer rechts in der Kopfzeile: Getter `pebsVersion` der Karte (oder `version` an `PebsLeiste.zeichnen`); eigene Versionszeilen in Erklärungen/Einstellungen entfernt.
