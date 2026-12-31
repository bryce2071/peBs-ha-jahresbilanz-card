/*
 * peBs Jahresbilanz Strom  –  custom:pebs-jahresbilanz-card
 *
 * Jahresstromverbrauch des Hauses: Gesamt oben, darunter die bekannten Geräte,
 * die Grundlast und der unbekannte Rest – jeweils aufgeteilt in Kaufstrom,
 * Solarstrom und Batteriestrom mit Kosten.
 *
 * Grundlage sind die Stundenwerte der Langzeitstatistik von Home Assistant.
 * Je Stunde wird der Hausverbrauch wie im Paket „Stromherkunft“ aufgeteilt:
 *   Hausverbrauch  = Summe(plus) − Summe(minus)
 *   Kaufstrom      = Netzbezug (höchstens der Hausverbrauch)
 *   Batteriestrom  = Akku-Entladung (höchstens der Rest)
 *   Solarstrom     = Rest
 * Jedes Gerät bekommt in jeder Stunde den Strommix des Hauses.
 *
 * Referenzzähler (ab 1.1.0): Misst ein Hauszähler falsch (z. B. ein falsch
 * angeschlossenes Smartmeter), kann er an einen genaueren, aber groben Zähler
 * angeglichen werden (z. B. den offiziellen Zähler mit ganzen kWh). Der
 * Stundenverlauf bleibt, die Summen kommen von der Referenz.
 *
 * Zwischenspeicher (ab 1.2.0): Abgeschlossene Monate und der laufende Monat bis
 * gestern liegen im Browser (IndexedDB); geholt wird nur der Rest. Beim Öffnen
 * zeigt die Karte sofort das zuletzt berechnete Ergebnis und rechnet im
 * Hintergrund neu. Der Startzeitraum ist einstellbar (fest oder zuletzt gewählt).
 *
 * Gemeinsame peBs-Bausteine (ab 1.3.0): Position halten (PebsPosition), Markieren
 * und kopieren (PebsMarkieren), animierter Aktualisieren-Knopf mit „Zuletzt
 * aktualisiert“ (PebsAktualisieren, pebsStand) – unverändert aus peBs Einkäufe
 * übernommen, hier nicht für sich ändern. Dazu zugeklappte Erklärungen (_hilfe).
 */
const VERSION = "1.4.1";
const KARTE = "pebs-jahresbilanz-card";
const STUNDE = 3600000;
const CACHE_VERSION = 1;
const ZEITRAEUME = ["12m", "jahr", "vorjahr"];
// kurzer Fingerabdruck eines Textes (für Speicherschlüssel)
const fnv = (txt) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < txt.length; i++) {
    h ^= txt.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
};
const FARBEN = { netz: "#488fc2", pv: "#ff9800", akku: "#4db6ac" };
const MONATE = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];
const METHODEN = {
  aus: "Nicht hochrechnen",
  gleich: "Gleichmäßig",
  haus: "Wie Hausverbrauch",
};

/* ------------------------------------------------------------------ */
/* Formatierung                                                        */
/* ------------------------------------------------------------------ */
const zahlFormat = (min, max) =>
  new Intl.NumberFormat("de-DE", { minimumFractionDigits: min, maximumFractionDigits: max });
const F0 = zahlFormat(0, 0);
const F1 = zahlFormat(1, 1);
const F2 = zahlFormat(2, 2);

function fKwh(x) {
  if (!Number.isFinite(x)) return "–";
  const a = Math.abs(x);
  if (a < 0.005) return "0";
  if (a >= 100) return F0.format(x);
  if (a >= 1) return F1.format(x);
  return F2.format(x);
}
function fEur(x) {
  if (!Number.isFinite(x)) return "–";
  return `${F2.format(Math.abs(x) < 0.005 ? 0 : x)} €`;
}
function fEurRund(x) {
  if (!Number.isFinite(x)) return "–";
  return `${(Math.abs(x) >= 1000 ? F0 : F2).format(x)} €`;
}
function fProz(x) {
  if (!Number.isFinite(x)) return "–";
  if (x > 0 && x < 0.005) return "<1 %";
  return `${F0.format(x * 100)} %`;
}
function fCent(x) {
  return Number.isFinite(x) ? `${F2.format(x * 100)} ct/kWh` : "–";
}
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
function dauerText(stunden) {
  if (stunden < 48) return `${stunden} Std.`;
  return `${F0.format(stunden / 24)} Tage`;
}

/* ------------------------------------------------------------------ */
/* Zeitzone (Zeitzone von Home Assistant, nicht die des Browsers)      */
/* ------------------------------------------------------------------ */
function zeitzone(name) {
  const optionen = { hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" };
  let fmt;
  try {
    fmt = new Intl.DateTimeFormat("en-US", { ...optionen, timeZone: name || undefined });
  } catch (e) {
    fmt = new Intl.DateTimeFormat("en-US", optionen);
  }
  const teile = (ms) => {
    const o = {};
    for (const p of fmt.formatToParts(new Date(ms))) if (p.type !== "literal") o[p.type] = +p.value;
    return { y: o.year, m: o.month, d: o.day, h: o.hour === 24 ? 0 : o.hour, mi: o.minute };
  };
  const versatz = (ms) => {
    const p = teile(ms);
    return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi) - Math.floor(ms / 60000) * 60000;
  };
  // Ortszeit -> UTC-Millisekunden (Monat 13 = Januar des Folgejahres usw.)
  const utc = (y, m, d, h = 0) => {
    const g = Date.UTC(y, m - 1, d, h);
    let t = g - versatz(g);
    const v2 = versatz(t);
    if (g - v2 !== t) t = g - v2;
    return t;
  };
  const datum = (ms, mitJahr = true) => {
    const p = teile(ms);
    const tt = `${String(p.d).padStart(2, "0")}.${String(p.m).padStart(2, "0")}.`;
    return mitJahr ? `${tt}${p.y}` : tt;
  };
  return { teile, versatz, utc, datum };
}

function berechneZeitraum(art, tz, jetzt) {
  const p = tz.teile(jetzt);
  let start;
  let ende;
  let titel;
  if (art === "jahr") {
    start = tz.utc(p.y, 1, 1);
    // die letzte volle Stunde wird erst gegen :12 in die Statistik geschrieben
    ende = Math.floor((jetzt - 13 * 60000) / STUNDE) * STUNDE;
    titel = `${p.y} bis heute`;
  } else if (art === "vorjahr") {
    start = tz.utc(p.y - 1, 1, 1);
    ende = tz.utc(p.y, 1, 1);
    titel = `${p.y - 1}`;
  } else {
    ende = tz.utc(p.y, p.m, p.d);
    start = tz.utc(p.y - 1, p.m, p.d);
    titel = "Letzte 12 Monate";
  }
  if (ende <= start) ende = start + STUNDE;
  return { art, start, ende, n: Math.round((ende - start) / STUNDE), titel };
}

function monatsListe(zr, tz) {
  const out = [];
  const p = tz.teile(zr.start);
  let y = p.y;
  let m = p.m;
  let s = tz.utc(y, m, 1);
  while (s < zr.ende) {
    const e = tz.utc(y, m + 1, 1);
    out.push({ start: s, ende: e });
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    s = e;
  }
  return out;
}

function zeitachse(start, n, tz) {
  const monat = new Int32Array(n);
  const stunde = new Uint8Array(n);
  const datum = new Int32Array(n);
  const monate = [];
  const index = new Map();
  for (let i = 0; i < n; i++) {
    const p = tz.teile(start + i * STUNDE);
    const k = p.y * 100 + p.m;
    let mi = index.get(k);
    if (mi === undefined) {
      mi = monate.length;
      index.set(k, mi);
      monate.push({ y: p.y, m: p.m });
    }
    monat[i] = mi;
    stunde[i] = p.h;
    datum[i] = p.y * 10000 + p.m * 100 + p.d;
  }
  return { monat, stunde, datum, monate };
}

/* ------------------------------------------------------------------ */
/* Rechnen (ohne Browser, damit es testbar bleibt)                     */
/* ------------------------------------------------------------------ */
const GRENZEN = { faktor: 5, min: 1, max: 60 };

function quantil(sortiert, q) {
  if (!sortiert.length) return 0;
  const pos = (sortiert.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sortiert[lo] + (sortiert[hi] - sortiert[lo]) * (pos - lo);
}

/**
 * Bereinigt eine Stundenreihe (kWh je Stunde, NaN = keine Statistikzeile).
 * 1. Negative Werte werden mit einem großen positiven Wert in der Nähe
 *    verrechnet (Zähler springt vor und korrigiert sich später, z. B. die
 *    Wärmepumpe: abends +28, morgens −11). Was übrig bleibt, wird verworfen.
 * 2. Ein Wert, der für eine Stunde zu groß ist, gilt als Nachtrag, wenn davor
 *    eine Lücke oder Stunden ohne Zählerfortschritt lagen (oder danach), und
 *    wird auf diese Stunden verteilt. Passt er auch dafür nicht: Sprung,
 *    verworfen.
 * 3. War Home Assistant selbst aus (sys), wird der erste Wert danach auf die
 *    Stunden ohne Home Assistant verteilt.
 * sys: Uint8Array, 1 = in dieser Stunde fehlt der Netzzähler (HA lief nicht)
 */
function bereinige(roh, sys, geraet = false, grenzen = GRENZEN) {
  const n = roh.length;
  const arr = Float64Array.from(roh);
  const positiv = [];
  let ersteRoh = -1;
  let letzteRoh = -1;
  for (let i = 0; i < n; i++) {
    const c = arr[i];
    if (c !== c) continue;
    if (ersteRoh < 0) ersteRoh = i;
    letzteRoh = i;
    if (c > 0.0005) positiv.push(c);
  }
  positiv.sort((a, b) => a - b);
  const q95 = quantil(positiv, 0.95);
  const median = quantil(positiv, 0.5);
  const grenze = Math.min(grenzen.max, Math.max(grenzen.min, grenzen.faktor * q95));
  const vals = new Float64Array(n).fill(NaN);
  const nach = new Uint8Array(n);
  const korrigiert = new Uint8Array(n);
  const verworfen = [];
  const nachtraege = [];
  let verrechnet = 0;

  // 1. Korrekturen verrechnen: Gegenstück in der Nähe und mindestens 30 % so groß,
  //    damit normale kleine Verbräuche unberührt bleiben
  for (let i = 0; i < n; i++) {
    const c = arr[i];
    if (!(c < 0)) continue;
    if (c > -0.001) {
      arr[i] = 0;
      continue;
    }
    let rest = -c;
    const schwelle = Math.max(0.3 * rest, 0.001);
    const kandidaten = [];
    for (let k = Math.max(0, i - 48); k <= Math.min(n - 1, i + 48); k++) if (k !== i && arr[k] >= schwelle) kandidaten.push(k);
    kandidaten.sort((a, b) => Math.abs(a - i) - Math.abs(b - i));
    for (const k of kandidaten) {
      const nimm = Math.min(arr[k], rest);
      arr[k] -= nimm;
      rest -= nimm;
      korrigiert[k] = 1;
      if (rest <= 0.001) break;
    }
    if (rest < -c - 0.001) verrechnet += 1;
    arr[i] = 0;
    if (rest > 0.001) verworfen.push({ i, kwh: -rest });
  }

  // 2. große Werte, bei Geräten auch auffällige Buchungen neben Stunden ohne Fortschritt
  //    (z. B. Zähler meldet nachts nichts und bucht morgens nach); 3. HA war aus
  const ruhig = (x) => x !== x || Math.abs(x) < 0.0005;
  let luecke = 0;
  for (let i = 0; i < n; i++) {
    const c = arr[i];
    if (c !== c) {
      luecke += 1;
      continue;
    }
    const gap = luecke;
    luecke = 0;
    const auffaellig = geraet && c > 0.05 && (c > 1.5 * median || korrigiert[i] === 1);
    if (c > grenze || auffaellig) {
      let vor = 0; // fehlende Stunden und Stunden ohne Fortschritt davor
      let vorNull = 0; // nur Stunden ohne Fortschritt direkt davor
      let nullen = 0;
      let nurNull = true;
      for (let k = i - 1; k >= 0 && ruhig(arr[k]); k--) {
        if (arr[k] === arr[k]) {
          if (nullen >= 168) break;
          nullen += 1;
          if (nurNull) vorNull += 1;
        } else nurNull = false;
        vor += 1;
      }
      let danach = 0;
      for (let k = i + 1; k < n && arr[k] === arr[k] && Math.abs(arr[k]) < 0.0005 && nullen < 168; k++) {
        nullen += 1;
        danach += 1;
      }
      if (c <= grenze) {
        if (vorNull + danach >= 3) {
          nachtraege.push({ von: i - vorNull, bis: i + danach, kwh: c, still: true });
          vals[i] = 0;
        } else vals[i] = c;
        continue;
      }
      if (c <= grenze * (vor + danach + 1)) {
        nachtraege.push({ von: i - vor, bis: i + danach, kwh: c });
      } else {
        verworfen.push({ i, kwh: c });
      }
      vals[i] = 0; // Platzhalter, wird beim Verteilen ersetzt
      continue;
    }
    if (gap > 0 && c > 0 && sys && sys[i - 1] === 1) {
      // nur über die Stunden verteilen, in denen Home Assistant aus war
      let j = i - 1;
      while (j >= i - gap && sys[j] === 1) j -= 1;
      nachtraege.push({ von: j + 1, bis: i, kwh: c });
      vals[i] = 0;
      continue;
    }
    vals[i] = c;
  }
  return { vals, nach, verworfen, nachtraege, verrechnet, grenze, q95, median, ersteRoh, letzteRoh };
}

function verteileGleich(b, na) {
  const len = na.bis - na.von + 1;
  for (let i = na.von; i <= na.bis; i++) {
    b.vals[i] = na.kwh / len;
    b.nach[i] = 1;
  }
}

/* ------------------------------------------------------------------ */
/* Angleichen an einen Referenzzähler (z. B. den offiziellen Zähler)  */
/* ------------------------------------------------------------------ */
const REF = { maxRate: 50, minMonat: 5 };

/**
 * Zählerstände (z. B. des offiziellen Zählers) prüfen: 0 oder leer ist
 * ungültig, ebenso einzelne Ausreißer – ein Wert, der nicht zwischen seinen
 * gültigen Nachbarn liegt, obwohl die Nachbarn zueinander passen.
 */
function pruefeStaende(s) {
  const n = s.length;
  const ok = new Uint8Array(n);
  for (let i = 0; i < n; i++) ok[i] = s[i] > 0 ? 1 : 0;
  const aus = [];
  let p = -1;
  for (let i = 0; i < n; i++) {
    if (!ok[i]) continue;
    let q = i + 1;
    while (q < n && !ok[q]) q += 1;
    if (p >= 0 && q < n && s[p] <= s[q] && (s[i] < s[p] || s[i] > s[q])) {
      ok[i] = 0;
      aus.push(i);
      continue;
    }
    p = i;
  }
  return { ok, aus };
}

/* Faktor Referenz ÷ eigener Zähler je Kalendermonat; Lücken aus den Nachbarmonaten */
function faktorTabelle(sZ, sR) {
  const roh = Array.from(sZ, (v, m) => (v >= REF.minMonat && sR[m] >= REF.minMonat ? sR[m] / v : NaN));
  const tabelle = roh.slice();
  for (let m = 0; m < 12; m++) {
    if (roh[m] === roh[m]) continue;
    for (let d = 1; d <= 6; d++) {
      const a = (m + d) % 12;
      const b = (m + 12 - d) % 12;
      const okA = roh[a] === roh[a];
      const okB = b !== a && roh[b] === roh[b];
      if (okA || okB) {
        tabelle[m] = ((okA ? sR[a] : 0) + (okB ? sR[b] : 0)) / ((okA ? sZ[a] : 0) + (okB ? sZ[b] : 0));
        break;
      }
    }
  }
  let gZ = 0;
  let gR = 0;
  for (let m = 0; m < 12; m++) {
    gZ += sZ[m];
    gR += sR[m];
  }
  return { roh, tabelle, gesamt: gZ >= REF.minMonat && gR > 0 ? gR / gZ : NaN };
}

/**
 * Summen je Kalendermonat aus Monatsstatistiken (alle verfügbaren Jahre):
 * eigener Zähler als Änderung, Referenz als Zählerstand am Monatsende.
 * Nur direkt aufeinanderfolgende Monate mit gültigen Ständen zählen.
 * bis: Datumszahl JJJJMMTT – nur Monate davor (z. B. vor einer Reparatur)
 */
function referenzFaktoren(zeilenZ, zeilenR, tz, bis = 0) {
  const ms = (x) => (typeof x === "number" ? x : Date.parse(x));
  const eigen = new Map();
  for (const r of zeilenZ || []) eigen.set(ms(r.start), r.change);
  const rs = [...(zeilenR || [])].sort((a, b) => ms(a.start) - ms(b.start));
  const st = Float64Array.from(rs, (r) => (r.state == null ? NaN : r.state));
  const { ok } = pruefeStaende(st);
  const sZ = new Float64Array(12);
  const sR = new Float64Array(12);
  let monate = 0;
  let p = -1;
  for (let i = 0; i < rs.length; i++) {
    if (!ok[i]) continue;
    if (p >= 0) {
      const tp = tz.teile(ms(rs[p].start));
      const ti = tz.teile(ms(rs[i].start));
      const d = st[i] - st[p];
      const cz = eigen.get(ms(rs[i].start));
      const benachbart = ti.y * 12 + ti.m - (tp.y * 12 + tp.m) === 1;
      const vorStichtag = !bis || ti.y * 100 + ti.m < Math.floor(bis / 100);
      if (benachbart && vorStichtag && d >= 0 && cz >= 0) {
        sZ[ti.m - 1] += cz;
        sR[ti.m - 1] += d;
        monate += 1;
      }
      if (d < 0) continue;
    }
    p = i;
  }
  return { sZ, sR, monate };
}

/**
 * Gleicht einen bereinigten Hauszähler b (b.vals, wird geändert) an die
 * Zählerstände eines genaueren, aber groben Zählers an (z. B. den offiziellen
 * Zähler mit ganzen kWh): Jeder Zuwachs der Referenz wird auf die Stunden seit
 * dem letzten Zuwachs verteilt, und zwar im Verhältnis des eigenen Zählers.
 * Ausfälle, Nullwerte und Rücksetzer der Referenz stören so nicht: Was danach
 * dazukommt, wird auf den Ausfall verteilt. Stunden ohne Referenz (vor dem
 * ersten Stand, nach dem letzten Zuwachs) werden mit dem Faktor des
 * Kalendermonats geschätzt – aus dem Zeitraum selbst, sonst aus den
 * Monatsstatistiken (global = referenzFaktoren()).
 * startWert: Stand der Referenz direkt vor Beginn des Zeitraums (oder NaN)
 */
function angleiche(b, stand, zeit, global, startWert = NaN) {
  const w = b.vals;
  const n = w.length;
  const eigen = Float64Array.from(w);
  const art = new Uint8Array(n); // 1 aus der Referenz verteilt, 2 geschätzt
  const { ok, aus } = pruefeStaende(stand);
  const info = {
    erste: -1,
    letzte: -1,
    vorher: 0,
    nachher: 0,
    refKwh: 0,
    eigenImRef: 0,
    geschaetztStunden: 0,
    geschaetztVorher: 0,
    geschaetztKwh: 0,
    gleichmaessig: 0,
    nichtZugeordnet: 0,
    ohneFaktor: 0,
    ausreisser: aus.length,
    verworfen: [],
    neuAngesetzt: 0,
  };
  for (let i = 0; i < n; i++) if (eigen[i] === eigen[i]) info.vorher += eigen[i];
  // Ausfälle der Referenz (Stand 0) zählen
  info.ausfaelle = 0;
  info.laengsterAusfall = 0;
  for (let i = 0, lauf = 0; i <= n; i++) {
    if (i < n && stand[i] === 0) lauf += 1;
    else if (lauf) {
      info.ausfaelle += 1;
      info.laengsterAusfall = Math.max(info.laengsterAusfall, lauf);
      lauf = 0;
    }
  }
  const verteile = (von, bis, d) => {
    let sF = 0;
    let mit = 0;
    for (let k = von; k <= bis; k++) {
      if (eigen[k] === eigen[k]) {
        sF += eigen[k];
        mit += 1;
      }
    }
    if (!mit) {
      info.nichtZugeordnet += d;
      return;
    }
    for (let k = von; k <= bis; k++) {
      if (eigen[k] !== eigen[k]) continue;
      w[k] = sF > 1e-6 ? (d * eigen[k]) / sF : d / mit;
      art[k] = 1;
    }
    if (!(sF > 1e-6)) info.gleichmaessig += d;
    info.refKwh += d;
    info.eigenImRef += sF;
  };
  const offen = []; // [von, bis] ohne Referenz → schätzen
  // Startwert nur, wenn er zum ersten Stand im Zeitraum passt
  const ersterOk = ok.indexOf(1);
  if (startWert > 0 && ersterOk >= 0) {
    const d0 = stand[ersterOk] - startWert;
    if (d0 < 0 || d0 > REF.maxRate * (ersterOk + 1)) startWert = NaN;
  }
  if (startWert > 0) info.erste = 0;
  let A = startWert > 0 ? startWert : NaN;
  let iA = -1;
  let von = 0;
  let abgelehnt = 0;
  let ersteAbgelehnt = -1;
  for (let i = 0; i < n; i++) {
    if (!ok[i]) continue;
    const s = stand[i];
    if (A !== A) {
      // erster Stand im Zeitraum: was davor verbraucht wurde, ist unbekannt
      offen.push([von, i]);
      A = s;
      iA = i;
      von = i + 1;
      info.erste = i;
      continue;
    }
    const d = s - A;
    if (d < 0 || d > REF.maxRate * (i - iA)) {
      info.verworfen.push({ i, kwh: d });
      if (!abgelehnt) ersteAbgelehnt = i;
      abgelehnt += 1;
      // neuer Stand hat sich über einen halben Tag bestätigt (z. B. Zählertausch): neu ansetzen
      if (abgelehnt >= 12 && s >= stand[ersteAbgelehnt] && s - stand[ersteAbgelehnt] <= REF.maxRate * (i - ersteAbgelehnt)) {
        offen.push([von, i]);
        A = s;
        iA = i;
        von = i + 1;
        abgelehnt = 0;
        info.neuAngesetzt += 1;
      }
      continue;
    }
    abgelehnt = 0;
    if (d === 0) continue;
    verteile(von, i, d);
    A = s;
    iA = i;
    von = i + 1;
    info.letzte = i;
  }
  if (von < n) offen.push([von, n - 1]);

  // Faktoren je Kalendermonat: aus dem Zeitraum, sonst aus den Monatsstatistiken
  const sZ = new Float64Array(12);
  const sR = new Float64Array(12);
  for (let i = 0; i < n; i++) {
    if (art[i] !== 1) continue;
    const m = zeit.monate[zeit.monat[i]].m - 1;
    sZ[m] += eigen[i];
    sR[m] += w[i];
  }
  for (let m = 0; m < 12; m++) {
    const imZeitraum = sZ[m] >= REF.minMonat && sR[m] >= REF.minMonat;
    if (!imZeitraum && global && global.sZ[m] >= REF.minMonat && global.sR[m] >= REF.minMonat) {
      sZ[m] = global.sZ[m];
      sR[m] = global.sR[m];
    }
  }
  const tab = faktorTabelle(sZ, sR);
  for (const [a, z] of offen) {
    for (let k = a; k <= z; k++) {
      const x = eigen[k];
      if (x !== x || art[k] === 1) continue;
      let f = tab.tabelle[zeit.monate[zeit.monat[k]].m - 1];
      if (f !== f) f = tab.gesamt;
      if (f !== f) {
        info.ohneFaktor += 1;
        continue;
      }
      w[k] = x * f;
      art[k] = 2;
      info.geschaetztStunden += 1;
      info.geschaetztVorher += x;
      info.geschaetztKwh += w[k];
    }
  }
  for (let i = 0; i < n; i++) if (w[i] === w[i]) info.nachher += w[i];
  info.faktor = info.eigenImRef > 0 ? info.refKwh / info.eigenImRef : NaN;
  info.schaetzFaktor = info.geschaetztVorher > 0 ? info.geschaetztKwh / info.geschaetztVorher : NaN;
  info.faktoren = tab.tabelle;
  info.art = art;
  return info;
}

/**
 * Bereitet die Stundenreihen auf: Hauszähler, Strommix je Stunde, Geräte.
 * inp = { n, zeit, reihen: {statId: Float64Array}, quellen: {plus, minus, netz,
 *         akku, akkuLaden, einspeisung}, geraete: [{id, name, stats, teilVon}],
 *         referenz: {statId: refStatId}, refFaktoren: {statId: referenzFaktoren()} }
 */
function vorbereite(inp) {
  const { n, zeit, quellen } = inp;
  const leer = () => new Float64Array(n).fill(NaN);
  const roh = (id) => inp.reihen[id] || leer();
  const anker = quellen.netz[0] || quellen.plus[0];
  const ankerRoh = roh(anker);
  const sys = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (ankerRoh[i] !== ankerRoh[i]) sys[i] = 1;

  // Hauszähler
  const hausIds = [...new Set([...quellen.plus, ...quellen.minus, ...quellen.netz, ...quellen.akku, ...quellen.akkuLaden, ...quellen.einspeisung])];
  const zaehler = {};
  for (const id of hausIds) {
    const b = bereinige(roh(id), sys);
    for (const na of b.nachtraege) verteileGleich(b, na);
    zaehler[id] = b;
  }
  // Angleichen an Referenzzähler (Zählerstände, z. B. offizieller Zähler mit ganzen kWh)
  for (const id of hausIds) {
    const refId = inp.referenz && inp.referenz[id];
    if (!refId || refId === id) continue;
    const stand = (inp.staende && inp.staende[refId]) || leer();
    const start = inp.startWerte ? inp.startWerte[refId] : NaN;
    const info = angleiche(zaehler[id], stand, zeit, inp.refFaktoren ? inp.refFaktoren[id] : null, start);
    info.ref = refId;
    zaehler[id].ref = info;
  }
  const summe = (ids, i) => {
    let s = 0;
    for (const id of ids) {
      const v = zaehler[id].vals[i];
      if (v === v) s += v;
    }
    return s;
  };
  const ankerVals = zaehler[anker] ? zaehler[anker].vals : leer();
  const haus = new Float64Array(n);
  const hausOk = new Uint8Array(n);
  const mN = new Float64Array(n).fill(NaN);
  const mP = new Float64Array(n);
  const mA = new Float64Array(n);
  let hausStunden = 0;
  for (let i = 0; i < n; i++) {
    if (ankerVals[i] !== ankerVals[i]) continue;
    hausOk[i] = 1;
    hausStunden += 1;
    const hv = Math.max(0, summe(quellen.plus, i) - summe(quellen.minus, i));
    haus[i] = hv;
    if (hv > 0.0005) {
      const eN = Math.min(summe(quellen.netz, i), hv);
      const eA = Math.max(0, Math.min(summe(quellen.akku, i), hv - eN));
      mN[i] = eN / hv;
      mA[i] = eA / hv;
      mP[i] = Math.max(0, 1 - mN[i] - mA[i]);
    }
  }
  // Strommix für Stunden ohne Wert: gleiche Uhrzeit im gleichen Monat, sonst Monat, sonst alles
  const M = zeit.monate.length;
  const sStd = new Float64Array(M * 24 * 4);
  const sMon = new Float64Array(M * 4);
  const sAll = new Float64Array(4);
  const sammle = (arr, k, i) => {
    arr[k] += mN[i] * haus[i];
    arr[k + 1] += mP[i] * haus[i];
    arr[k + 2] += mA[i] * haus[i];
    arr[k + 3] += haus[i];
  };
  for (let i = 0; i < n; i++) {
    if (mN[i] !== mN[i]) continue;
    sammle(sStd, (zeit.monat[i] * 24 + zeit.stunde[i]) * 4, i);
    sammle(sMon, zeit.monat[i] * 4, i);
    sammle(sAll, 0, i);
  }
  for (let i = 0; i < n; i++) {
    if (mN[i] === mN[i]) continue;
    let arr = sStd;
    let k = (zeit.monat[i] * 24 + zeit.stunde[i]) * 4;
    if (!(arr[k + 3] > 0)) {
      arr = sMon;
      k = zeit.monat[i] * 4;
    }
    if (!(arr[k + 3] > 0)) {
      arr = sAll;
      k = 0;
    }
    if (arr[k + 3] > 0) {
      mN[i] = arr[k] / arr[k + 3];
      mP[i] = arr[k + 1] / arr[k + 3];
      mA[i] = arr[k + 2] / arr[k + 3];
    } else {
      mN[i] = 1;
      mP[i] = 0;
      mA[i] = 0;
    }
  }

  // Geräte (jede Statistik eines Geräts einzeln bereinigt)
  const geraete = inp.geraete.map((g) => ({ ...g, teile: g.stats.map((id) => bereinige(roh(id), sys, true)) }));
  const kombiniere = (g) => {
    const v = leer();
    const na = new Uint8Array(n);
    for (const t of g.teile) {
      for (let i = 0; i < n; i++) {
        const x = t.vals[i];
        if (x === x) v[i] = (v[i] === v[i] ? v[i] : 0) + x;
        if (t.nach[i]) na[i] = 1;
      }
    }
    g.vals = v;
    g.nach = na;
  };
  geraete.forEach(kombiniere);
  const geraetSumme = new Float64Array(n);
  for (const g of geraete) {
    if (g.teilVon) continue;
    for (let i = 0; i < n; i++) {
      const x = g.vals[i];
      if (x === x) geraetSumme[i] += x;
    }
  }
  // Nachträge auf die Lücke verteilen: zuerst in die Stunden mit dem größten
  // ungeklärten Hausverbrauch, je Stunde höchstens die typische Höchstleistung
  // des Geräts; was übrig bleibt, gleichmäßig.
  const alleNachtraege = [];
  for (const g of geraete) for (const t of g.teile) for (const na of t.nachtraege) alleNachtraege.push({ g, t, na });
  alleNachtraege.sort((a, b) => b.na.kwh - a.na.kwh);
  const geaendert = new Set();
  for (const { g, t, na } of alleNachtraege) {
    const len = na.bis - na.von + 1;
    const zuteilung = new Float64Array(len);
    let uebrig = na.kwh;
    if (!g.teilVon) {
      const kandidaten = [];
      for (let k = 0; k < len; k++) {
        const i = na.von + k;
        if (!hausOk[i]) continue;
        // noch ungeklärter Verbrauch in dieser Stunde (bereits verteilte Nachträge zählen mit)
        kandidaten.push({ k, r: haus[i] - geraetSumme[i] });
      }
      if (kandidaten.length >= Math.max(3, len * 0.5)) {
        const sockel = quantil(kandidaten.map((x) => x.r).sort((a, b) => a - b), 0.1);
        const deckel = Math.max(t.q95, 0.001);
        if (na.still) {
          // kleine Buchung nach Stillstand: anteilig zum ungeklärten Verbrauch (Gerät lief vermutlich gleichmäßig mit)
          let summeR = 0;
          for (const kd of kandidaten) summeR += Math.max(0, kd.r - sockel);
          if (summeR > 1e-6) {
            const f = Math.min(1, uebrig / summeR);
            for (const kd of kandidaten) {
              const a = Math.min(Math.max(0, kd.r - sockel) * f, deckel);
              zuteilung[kd.k] += a;
              uebrig -= a;
            }
          }
        } else {
          // großer Nachtrag: zuerst in die Stunden mit dem meisten ungeklärten Verbrauch
          kandidaten.sort((a, b) => b.r - a.r);
          for (const kd of kandidaten) {
            if (uebrig <= 1e-9) break;
            const a = Math.min(Math.max(0, kd.r - sockel), deckel, uebrig);
            zuteilung[kd.k] += a;
            uebrig -= a;
          }
        }
      }
    }
    for (let k = 0; k < len; k++) {
      const i = na.von + k;
      const dazu = zuteilung[k] + uebrig / len;
      t.vals[i] = (t.vals[i] === t.vals[i] ? t.vals[i] : 0) + dazu;
      t.nach[i] = 1;
      if (!g.teilVon) geraetSumme[i] += dazu;
      if (g.vals[i] !== g.vals[i]) g.vals[i] = 0;
      g.vals[i] += dazu;
    }
    geaendert.add(g);
  }
  for (const g of geaendert) kombiniere(g);
  // Abdeckung je Gerät
  for (const g of geraete) {
    let gedeckt = 0;
    let erste = -1;
    let letzte = -1;
    for (let i = 0; i < n; i++) {
      if (g.vals[i] === g.vals[i]) {
        gedeckt += 1;
        if (erste < 0) erste = i;
        letzte = i;
      }
    }
    const luecken = [];
    let lv = -1;
    for (let i = Math.max(0, erste); erste >= 0 && i <= letzte; i++) {
      const fehlt = g.vals[i] !== g.vals[i];
      if (fehlt && lv < 0) lv = i;
      if (!fehlt && lv >= 0) {
        luecken.push({ von: lv, bis: i - 1 });
        lv = -1;
      }
    }
    g.info = {
      n,
      gedeckt,
      erste,
      letzte,
      luecken,
      verworfen: g.teile.flatMap((t) => t.verworfen),
      nachtraege: g.teile.flatMap((t) => t.nachtraege),
      verrechnet: g.teile.reduce((a, t) => a + t.verrechnet, 0),
    };
  }
  // Akku-Ladeverluste (Ladung / Entladung im Zeitraum)
  let laden = 0;
  let entladen = 0;
  for (const id of quellen.akkuLaden) for (const v of zaehler[id].vals) if (v === v) laden += v;
  for (const id of quellen.akku) for (const v of zaehler[id].vals) if (v === v) entladen += v;
  const akkuVerhaeltnis = laden > 1 && entladen > 1 ? laden / entladen : NaN;

  return { n, zeit, quellen, anker, zaehler, haus, hausOk, hausStunden, mN, mP, mA, geraete, akkuVerhaeltnis };
}

const neueSumme = () => ({ kwh: 0, n: 0, p: 0, a: 0, cn: 0, cp: 0, ca: 0, er: 0, gem: 0, est: 0, nach: 0 });

function addiere(z, e, fn, fp, fa, pn, pp, pa) {
  const en = e * fn;
  const ep = e * fp;
  const ea = e * fa;
  z.kwh += e;
  z.n += en;
  z.p += ep;
  z.a += ea;
  z.cn += en * pn;
  z.cp += ep * pp;
  z.ca += ea * pa;
  z.er += (ep + ea) * pn - ep * pp - ea * pa;
}

/**
 * Rechnet Zeilen und Summen aus.
 * opt = { hochrechnen: {id: 'aus'|'gleich'|'haus'}, preisNetz, preisPv, preisAkku
 *         (Float64Array je Stunde), akkuFaktor, nacht: [von, bis], grundlast }
 */
function auswerte(prep, opt) {
  const { n, zeit, haus, hausOk, mN, mP, mA } = prep;
  const akkuF = opt.akkuFaktor || 1;
  const geraete = prep.geraete.map((g) => {
    const methode = opt.hochrechnen[g.id] || "aus";
    const v = new Float64Array(n);
    const est = new Uint8Array(n);
    let sC = 0;
    let nC = 0;
    let sDH = 0;
    let sHH = 0;
    for (let i = 0; i < n; i++) {
      const x = g.vals[i];
      if (x === x) {
        sC += x;
        nC += 1;
        if (hausOk[i]) {
          sDH += x;
          sHH += haus[i];
        }
      }
    }
    const avg = nC ? sC / nC : 0;
    const k = sHH > 0 ? sDH / sHH : NaN;
    const schaetzen = methode !== "aus" && nC >= 24;
    for (let i = 0; i < n; i++) {
      const x = g.vals[i];
      if (x === x) v[i] = x;
      else if (schaetzen) {
        v[i] = methode === "haus" && hausOk[i] && k === k ? k * haus[i] : avg;
        est[i] = 1;
      }
    }
    return { g, methode, schaetzen, v, est, avg, k, z: neueSumme() };
  });
  const top = geraete.filter((x) => !x.g.teilVon);
  const dev = new Float64Array(n);
  for (const x of top) for (let i = 0; i < n; i++) dev[i] += x.v[i];

  // Grundlast: Ø-Rest nachts je Monat (Mittelwert, damit grobe Zähler wie 1-kWh-Schritte nicht verfälschen)
  const M = zeit.monate.length;
  const gS = new Float64Array(M);
  const gC = new Float64Array(M);
  const [na, nb] = opt.nacht;
  const inNacht = (h) => (na <= nb ? h >= na && h < nb : h >= na || h < nb);
  for (let i = 0; i < n; i++) {
    if (!hausOk[i] || !inNacht(zeit.stunde[i])) continue;
    gS[zeit.monat[i]] += haus[i] - dev[i];
    gC[zeit.monat[i]] += 1;
  }
  let aS = 0;
  let aC = 0;
  for (let m = 0; m < M; m++) {
    aS += gS[m];
    aC += gC[m];
  }
  const gAlle = aC ? Math.max(0, aS / aC) : 0;
  const gMon = new Float64Array(M);
  for (let m = 0; m < M; m++) {
    gMon[m] = opt.grundlast === false ? 0 : gC[m] >= 10 ? Math.max(0, gS[m] / gC[m]) : gAlle;
  }

  const zG = neueSumme();
  const zGr = neueSumme();
  const zU = neueSumme();
  let einKwh = 0;
  let einEur = 0;
  const einIds = prep.quellen.einspeisung;
  for (let i = 0; i < n; i++) {
    const fn = mN[i];
    const fp = mP[i];
    const fa = mA[i];
    const pn = opt.preisNetz[i];
    const pp = opt.preisPv[i];
    const pa = opt.preisAkku[i] * akkuF;
    for (const x of geraete) {
      const e = x.v[i];
      if (!e) continue;
      addiere(x.z, e, fn, fp, fa, pn, pp, pa);
      if (x.est[i]) x.z.est += e;
      else if (x.g.nach[i]) x.z.nach += e;
      else x.z.gem += e;
    }
    const gl = gMon[zeit.monat[i]];
    const hv = hausOk[i] ? haus[i] : dev[i] + gl;
    if (gl) addiere(zGr, gl, fn, fp, fa, pn, pp, pa);
    const rest = hv - dev[i] - gl;
    if (rest) addiere(zU, rest, fn, fp, fa, pn, pp, pa);
    if (hv) addiere(zG, hv, fn, fp, fa, pn, pp, pa);
    for (const id of einIds) {
      const v = prep.zaehler[id].vals[i];
      if (v === v) {
        einKwh += v;
        einEur += v * pp;
      }
    }
  }
  return {
    geraete: geraete.map((x) => ({
      id: x.g.id,
      name: x.g.name,
      stats: x.g.stats,
      teilVon: x.g.teilVon,
      reihenfolge: x.g.reihenfolge,
      z: x.z,
      methode: x.methode,
      schaetzen: x.schaetzen,
      avg: x.avg,
      info: x.g.info,
    })),
    grund: { z: zGr, monate: Array.from(gMon, (v, m) => ({ ...zeit.monate[m], w: v * 1000, nacht: gC[m] })) },
    unbekannt: { z: zU },
    gesamt: { z: zG },
    einspeisung: { kwh: einKwh, eur: einEur },
    akkuFaktor: akkuF,
  };
}

/* Preise je Stunde: Zahl, Entität oder Liste [{ab: "2026-01-01", preis: …}] */
function datumZahl(s) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(String(s || ""));
  return m ? +m[1] * 10000 + +m[2] * 100 + +m[3] : 0;
}
function preisWert(spec, states) {
  if (typeof spec === "number") return spec;
  if (typeof spec === "string") {
    const st = states && states[spec];
    if (st) {
      const v = parseFloat(st.state);
      if (!Number.isFinite(v)) return NaN;
      const einheit = String((st.attributes && st.attributes.unit_of_measurement) || "");
      return /ct/i.test(einheit) ? v / 100 : v;
    }
    const z = parseFloat(spec.replace(",", "."));
    return Number.isFinite(z) ? z : NaN;
  }
  return NaN;
}
function preisReihe(spec, zeit, states, ersatz) {
  const n = zeit.datum.length;
  const arr = new Float64Array(n);
  if (Array.isArray(spec)) {
    const liste = spec
      .map((e) => ({ ab: datumZahl(e && e.ab), p: preisWert(e && e.preis, states) }))
      .filter((e) => Number.isFinite(e.p))
      .sort((a, b) => a.ab - b.ab);
    for (let i = 0; i < n; i++) {
      let p = liste.length ? liste[0].p : ersatz;
      for (const e of liste) if (zeit.datum[i] >= e.ab) p = e.p;
      arr[i] = p;
    }
  } else {
    const p = preisWert(spec, states);
    arr.fill(Number.isFinite(p) ? p : ersatz);
  }
  return arr;
}

/* ------------------------------------------------------------------ */
/* Zwischenspeicher (IndexedDB) für abgeschlossene Monate             */
/* ------------------------------------------------------------------ */
const IDB_NAME = "pebs-jahresbilanz";
const IDB_STORE = "stunden";
function idbOeffnen() {
  return new Promise((res) => {
    try {
      const r = indexedDB.open(IDB_NAME, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(IDB_STORE);
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(null);
      r.onblocked = () => res(null);
    } catch (e) {
      res(null);
    }
  });
}
function idbLesen(db, schluessel) {
  return new Promise((res) => {
    try {
      const tx = db.transaction(IDB_STORE, "readonly");
      const st = tx.objectStore(IDB_STORE);
      const out = {};
      let offen = schluessel.length;
      if (!offen) res(out);
      for (const k of schluessel) {
        const q = st.get(k);
        q.onsuccess = () => {
          out[k] = q.result;
          offen -= 1;
          if (!offen) res(out);
        };
        q.onerror = () => {
          offen -= 1;
          if (!offen) res(out);
        };
      }
    } catch (e) {
      res({});
    }
  });
}
function idbSchreiben(db, eintraege) {
  return new Promise((res) => {
    try {
      const tx = db.transaction(IDB_STORE, "readwrite");
      const st = tx.objectStore(IDB_STORE);
      for (const [k, v] of eintraege) st.put(v, k);
      tx.oncomplete = () => res(true);
      tx.onerror = () => res(false);
      tx.onabort = () => res(false);
    } catch (e) {
      res(false);
    }
  });
}
function idbLoeschen() {
  return new Promise((res) => {
    try {
      const r = indexedDB.deleteDatabase(IDB_NAME);
      r.onsuccess = () => res(true);
      r.onerror = () => res(false);
      r.onblocked = () => res(false);
    } catch (e) {
      res(false);
    }
  });
}

async function parallel(aufgaben, anzahl) {
  let next = 0;
  const arbeiter = async () => {
    while (next < aufgaben.length) {
      const i = next;
      next += 1;
      await aufgaben[i]();
    }
  };
  await Promise.all(Array.from({ length: Math.min(anzahl, aufgaben.length) }, arbeiter));
}

/* ------------------------------------------------------------------ */
/* Konfiguration                                                       */
/* ------------------------------------------------------------------ */
const liste = (x) => (x == null || x === "" ? [] : Array.isArray(x) ? x : [x]).filter((v) => typeof v === "string" && v);

function normKonfig(c) {
  const nacht = /^\s*(\d{1,2})\s*[-–]\s*(\d{1,2})\s*$/.exec(String(c.grundlast_nacht || "1-5"));
  return {
    titel: c.titel === undefined ? "Jahresstromverbrauch" : String(c.titel || ""),
    zeitraum: [...ZEITRAEUME, "zuletzt"].includes(c.zeitraum) ? c.zeitraum : "12m",
    sortierung: c.sortierung === "liste" ? "liste" : "verbrauch",
    plus: liste(c.plus),
    minus: liste(c.minus),
    netz: liste(c.netz),
    akku: liste(c.akku),
    akku_laden: liste(c.akku_laden),
    einspeisung: liste(c.einspeisung),
    referenz:
      c.referenz && typeof c.referenz === "object" && !Array.isArray(c.referenz)
        ? Object.fromEntries(Object.entries(c.referenz).filter(([a, b]) => a && typeof b === "string" && b && a !== b))
        : {},
    referenz_bis: datumZahl(c.referenz_schaetzen_bis),
    geraete: Array.isArray(c.geraete) && c.geraete.length ? c.geraete : null,
    preise: c.preise && typeof c.preise === "object" ? c.preise : {},
    akku_verluste: c.akku_verluste === undefined || c.akku_verluste === "" ? "auto" : c.akku_verluste,
    hochrechnen: c.hochrechnen && typeof c.hochrechnen === "object" ? c.hochrechnen : {},
    nacht: nacht ? [Math.min(23, +nacht[1]), Math.min(24, +nacht[2])] : [1, 5],
    grundlast: c.grundlast !== false,
    speicher_id: c.speicher_id ? String(c.speicher_id) : "",
  };
}

const LABELS = {
  titel: "Titel (leer = keiner)",
  zeitraum: "Zeitraum beim Öffnen",
  sortierung: "Reihenfolge der Geräte",
  plus: "Hausverbrauch: Zähler plus",
  minus: "Hausverbrauch: Zähler minus",
  netz: "Netzbezug (Kaufstrom)",
  akku: "Akku-Entladung (Batteriestrom)",
  akku_laden: "Akku-Ladung (für Ladeverluste)",
  einspeisung: "Einspeisung",
  referenz: "Referenzzähler: Statistik → genauerer Zähler (z. B. offizieller Zähler)",
  preise: "Preise: netz, pv, akku (Zahl, Entität oder Liste mit „ab“)",
  akku_verluste: "Akku-Ladeverluste (auto oder z. B. 0.07)",
  grundlast_nacht: "Grundlast aus diesen Nachtstunden (z. B. 1-5)",
  hochrechnen: "Hochrechnen je Statistik: aus, gleich oder haus",
  geraete: "Geräte (leer = Geräte aus dem Energie-Dashboard)",
};

/* ------------------------------------------------------------------ */
/* Darstellung                                                         */
/* ------------------------------------------------------------------ */
const CSS = `
:host { display: block; }
ha-card { overflow: hidden; padding: 12px 0 10px; }
.kopf { display: flex; align-items: center; gap: 8px; padding: 0 16px 6px; flex-wrap: wrap; }
.titel { font-size: 18px; font-weight: 500; line-height: 1.3; flex: 1 1 auto; }
.chips { display: flex; gap: 6px; flex-wrap: wrap; flex: 1 1 auto; }
.titel + .chips { flex: 0 1 auto; }
.chip { font: inherit; font-size: 13px; padding: 4px 12px; border-radius: 16px; cursor: pointer;
  border: 1px solid var(--divider-color, #ccc); background: transparent; color: var(--primary-text-color); }
.chip.an { background: var(--primary-color); border-color: var(--primary-color); color: var(--text-primary-color, #fff); }
.knopf { font: inherit; background: none; border: none; cursor: pointer; color: var(--secondary-text-color);
  padding: 4px; border-radius: 50%; display: inline-flex; --mdc-icon-size: 20px; }
.knopf:hover { color: var(--primary-color); }
.zr { color: var(--secondary-text-color); font-size: 12px; padding: 0 16px 10px; }
.kacheln { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; padding: 0 16px 10px; }
.kachel { background: var(--secondary-background-color, rgba(127,127,127,.08)); border-radius: 12px; padding: 8px 12px; min-width: 0; }
.kachel .w { font-size: 19px; font-weight: 600; white-space: nowrap; }
.kachel .l { font-size: 12px; color: var(--secondary-text-color); }
.kachel .s { font-size: 12px; color: var(--secondary-text-color); margin-top: 2px; }
.mix { display: flex; height: 10px; border-radius: 5px; overflow: hidden; margin: 2px 16px 6px; background: var(--divider-color, #ddd); }
.mix span, .mini span { display: block; height: 100%; }
.leg { display: flex; gap: 14px; flex-wrap: wrap; font-size: 12px; color: var(--secondary-text-color); padding: 0 16px 10px; }
.leg i, th i { display: inline-block; width: 9px; height: 9px; border-radius: 50%; margin-right: 5px; vertical-align: 0; }
.tw { overflow-x: auto; -webkit-overflow-scrolling: touch; }
table { border-collapse: separate; border-spacing: 0; width: 100%; min-width: 820px; font-size: 13px; }
th { text-align: right; font-weight: 500; font-size: 12px; color: var(--secondary-text-color); padding: 6px 8px;
  border-bottom: 1px solid var(--divider-color, #ddd); white-space: nowrap; vertical-align: bottom; }
th .u { display: block; font-weight: 400; font-size: 11px; opacity: .8; }
td { padding: 7px 8px; text-align: right; border-bottom: 1px solid var(--divider-color, #ddd); white-space: nowrap; vertical-align: middle; }
th:first-child, td:first-child { position: sticky; left: 0; z-index: 1; text-align: left;
  background: var(--ha-card-background, var(--card-background-color, #fff)); }
th:first-child { z-index: 2; }
td.name { white-space: normal; min-width: 150px; max-width: 210px; box-shadow: 1px 0 0 var(--divider-color, #ddd); }
th:first-child { box-shadow: 1px 0 0 var(--divider-color, #ddd); }
.nmz { display: flex; align-items: center; gap: 8px; }
.nmz input { margin: 0; width: 17px; height: 17px; flex: none; accent-color: var(--primary-color); cursor: pointer; }
.nm { line-height: 1.25; hyphens: auto; -webkit-hyphens: auto; overflow-wrap: anywhere; }
.platz { width: 17px; flex: none; }
.mini { display: flex; height: 4px; border-radius: 2px; overflow: hidden; margin: 4px 0 0 25px; background: var(--divider-color, #ddd); }
.kind .nmz { padding-left: 18px; }
.kind .mini { margin-left: 43px; }
.kind .nm::before { content: "↳ "; color: var(--secondary-text-color); }
td .e { display: block; font-size: 11.5px; color: var(--secondary-text-color); margin-top: 1px; }
td.k { font-weight: 600; }
.sum td { font-weight: 600; background: rgba(127,127,127,.07); }
.sum td:first-child { background: var(--ha-card-background, var(--card-background-color, #fff));
  background-image: linear-gradient(rgba(127,127,127,.07), rgba(127,127,127,.07)); }
.sum td .e { font-weight: 400; }
.sum .nm { font-size: 14px; }
tr.weg td:not(:first-child), tr.weg .nm, tr.weg .mini { opacity: .42; }
tr.weg .nm { text-decoration: line-through; }
.schaetz { font-style: italic; }
.neg { color: var(--error-color, #db4437); }
td.info { text-align: left; cursor: pointer; min-width: 150px; white-space: normal; }
td.info:hover .ik { text-decoration: underline; }
.ik { display: flex; align-items: center; gap: 4px; font-size: 12.5px; --mdc-icon-size: 16px; }
.is { font-size: 11.5px; color: var(--secondary-text-color); margin: 1px 0 0 20px; }
.ok { color: var(--success-color, #43a047); }
.warn { color: var(--warning-color, #ffa600); }
.blau { color: var(--info-color, #039be5); }
.grau { color: var(--secondary-text-color); }
tr.det td { background: var(--secondary-background-color, rgba(127,127,127,.06)); white-space: normal; text-align: left; padding: 0; }
tr.det td:first-child { background: var(--secondary-background-color, rgba(127,127,127,.06)); }
.di { position: sticky; left: 0; box-sizing: border-box; width: var(--sb, 360px); max-width: 100%; padding: 10px 16px 12px;
  font-size: 13px; line-height: 1.45; }
.di p { margin: 0 0 6px; }
.di code { font-size: 11.5px; word-break: break-all; }
.di .knoepfe { display: flex; flex-wrap: wrap; gap: 6px; margin: 6px 0; }
.di .chip { font-size: 12.5px; padding: 3px 10px; }
.fuss { font-size: 12px; color: var(--secondary-text-color); padding: 10px 16px 0; line-height: 1.5; }
.fuss p { margin: 0 0 4px; }
.link { background: none; border: none; padding: 0; font: inherit; color: var(--primary-color); cursor: pointer; text-decoration: underline; }
.laden { padding: 18px 16px; color: var(--secondary-text-color); font-size: 14px; }
.balken { height: 4px; border-radius: 2px; background: var(--divider-color, #ddd); overflow: hidden; margin-top: 10px; }
.balken span { display: block; height: 100%; background: var(--primary-color); transition: width .3s; }
.fehler { padding: 16px; color: var(--error-color, #db4437); }
.auffrischen { font-size: 12px; color: var(--secondary-text-color); padding: 0 16px 6px; }
.bild { opacity: 0.75; }
.stand { font-size: 12px; color: var(--secondary-text-color); padding: 0 16px 8px; }
.hilfen { padding: 8px 16px 0; }
.di .zu { margin: 8px 0 0; }
details.pebs-hilfe { border:1px dashed var(--divider-color); border-radius:10px; padding:6px 10px; margin:6px 0 8px; }
details.pebs-hilfe > summary { cursor:pointer; list-style:none; display:flex; gap:6px; align-items:center; color:var(--primary-color); font-size:.86rem; font-weight:500; }
details.pebs-hilfe > summary::-webkit-details-marker { display:none; }
details.pebs-hilfe > summary ha-icon { --mdc-icon-size:18px; flex:none; }
details.pebs-hilfe .pebs-hilfe-pfeil { margin-left:auto; transition:transform .2s; }
details.pebs-hilfe[open] .pebs-hilfe-pfeil { transform:rotate(180deg); }
.pebs-hilfe-text { font-size:.84rem; line-height:1.45; padding-top:6px; color:var(--primary-text-color); }
.pebs-hilfe-text ul { margin:0; padding-left:18px; display:flex; flex-direction:column; gap:5px; }
.pebs-hilfe-text p { margin:6px 0 0; } .pebs-hilfe-text b { font-weight:600; }
@media (prefers-reduced-motion: reduce) { details.pebs-hilfe .pebs-hilfe-pfeil { transition:none; } }
@media (max-width: 600px) {
  table { font-size: 12.5px; min-width: 760px; }
  th, td { padding-left: 6px; padding-right: 6px; }
  td.name { min-width: 116px; max-width: 150px; }
  .kachel .w { font-size: 17px; }
}
`;

function miniBalken(z, klasse = "mini") {
  const t = Math.abs(z.n) + Math.abs(z.p) + Math.abs(z.a);
  if (!(t > 0)) return `<div class="${klasse}"></div>`;
  const w = (x) => `${((Math.max(0, x) / t) * 100).toFixed(2)}%`;
  return `<div class="${klasse}"><span style="width:${w(z.n)};background:${FARBEN.netz}"></span><span style="width:${w(z.p)};background:${FARBEN.pv}"></span><span style="width:${w(z.a)};background:${FARBEN.akku}"></span></div>`;
}

function definiereKarte() {
  if (customElements.get(KARTE)) return;

  // ------------------------------------------------------------------ Position halten (gleich in allen peBs-Karten)
  // Was man antippt, bleibt beim Neuzeichnen der Karte genau an seiner Stelle auf dem Bildschirm – auch wenn sie kurz
  // nachlädt (solange hält die Karte ihre Höhe). Verschwindet es (z. B. ein erledigter Eintrag), rückt das Nächste an
  // seine Stelle. Zeichnet die Karte ohne Tippen neu (neue Daten), bleibt stehen, was oben im Bild ist. Rollt man selbst
  // (Wischen, Mausrad, Tasten), tippt man außerhalb der Karte oder ändert sich die Größe des Bildes (Tastatur auf dem
  // Handy), hält der Baustein nichts mehr fest; Elemente in einem Fenster über der Seite hält er nie. Von selbst rollt
  // eine Karte nie mehr ganz nach oben: PebsPosition.zeigen(el) bringt Aufgeklapptes nur so weit ins Bild, dass sein
  // Anfang zu sehen ist ({ ganz: true }: das ganze Element, wenn es passt); nur Sprünge aus einer anderen Karte dürfen
  // mit { oben: true } an den oberen Rand. Erkannt werden Elemente am Merkmal (data-…, id, name, for, href; sonst Tag und
  // Klassen) und ihrer Nummer darunter – so übersteht der Halt das Neuzeichnen (innerHTML).
  // „Weitere zeigen“ (Attribut data-pebs-weiter am Knopf, bei Umschaltern nur im zugeklappten Zustand): gehalten wird,
  // was über dem Knopf steht, nicht der Knopf oder das Nächste – neue Zeilen wachsen nach unten, die Ansicht bleibt stehen.
  // Einbinden: PebsPosition.anbinden(this.shadowRoot) direkt nach attachShadow; mehrfaches Anbinden schadet nicht.
  class PebsPosition {
    static anbinden(wurzel) {
      if (!wurzel || typeof MutationObserver === "undefined" || typeof wurzel.addEventListener !== "function") return null;
      let p = PebsPosition.gebunden.get(wurzel);
      if (!p) {
        try {
          p = new PebsPosition(wurzel);
        } catch (_e) {
          return null; // Tests ohne echtes DOM: ohne Halt
        }
        PebsPosition.gebunden.set(wurzel, p);
      }
      return p;
    }

    // Element ins Bild bringen, ohne zu springen: nur wenn sein Anfang nicht zu sehen ist, und nur so weit wie nötig.
    static zeigen(el, { oben = false, ganz = false, glatt = true } = {}) {
      if (!el?.isConnected || typeof el.getBoundingClientRect !== "function") return;
      for (const w of [el.shadowRoot, el.getRootNode?.()]) {
        const p = w && PebsPosition.gebunden.get(w);
        if (!p) continue;
        p.loslassen(); // die Karte will selbst dorthin – nichts mehr festhalten …
        p.frei = Date.now() + 1200; // … auch nicht beim gleich folgenden Neuzeichnen
      }
      const r = el.getBoundingClientRect();
      if (!r.height && !r.width) return;
      const kopf = PebsPosition.kopf(el);
      const hoehe = window.innerHeight || document.documentElement.clientHeight || 0;
      let dy = 0;
      if (oben || r.top < kopf) dy = r.top - kopf - 8;
      else {
        // so viel vom Anfang soll zu sehen sein: ein Drittel des Bildes – mit ganz das ganze Element, wenn es passt
        const passt = ganz && r.height <= hoehe - kopf - 16;
        const anfang = passt ? r.height : Math.min(r.height, Math.max(80, (hoehe - kopf) * 0.33));
        if (r.top + anfang > hoehe) dy = Math.min(r.top + anfang - hoehe + 8, r.top - kopf - 8);
      }
      if (Math.abs(dy) >= 1) PebsPosition.rollen(el, dy, glatt);
    }

    // Unterkante der Kopfleiste von Home Assistant (Titel und Tabs) – darunter beginnt das Sichtbare
    static kopf(start) {
      let n = start;
      for (let i = 0; i < 40 && n; i += 1) {
        const host = n.getRootNode?.()?.host;
        if (!host) break;
        if (host.localName === "hui-root") {
          const r = host.shadowRoot?.querySelector(".header")?.getBoundingClientRect();
          if (r) return r.height > 0 ? Math.max(0, r.bottom) : 0;
          break;
        }
        n = host;
      }
      try {
        const h = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--header-height"));
        return Number.isFinite(h) && h > 0 ? h : 56;
      } catch (_e) {
        return 56;
      }
    }

    // Der Bereich, in dem die Karte rollt (in Home Assistant meist die ganze Seite)
    static rollbar(start) {
      for (let n = start; n;) {
        n = n.assignedSlot || n.parentElement || n.parentNode?.host || null;
        if (!n || n === document.body || n === document.documentElement) break;
        let oy = "";
        try {
          oy = getComputedStyle(n).overflowY;
        } catch (_e) {
          oy = "";
        }
        if (["auto", "scroll", "overlay"].includes(oy) && n.scrollHeight > n.clientHeight + 1) return n;
      }
      return document.scrollingElement || document.documentElement;
    }

    // Rollen; gibt den Bereich zurück und wie weit er sich (sofort) bewegt hat
    static rollen(start, dy, glatt = false) {
      const s = PebsPosition.rollbar(start);
      const vorher = s.scrollTop;
      let ruhig = false;
      try {
        ruhig = matchMedia("(prefers-reduced-motion: reduce)").matches;
      } catch (_e) {
        ruhig = false;
      }
      try {
        s.scrollBy({ top: dy, behavior: glatt && !ruhig ? "smooth" : "instant" });
      } catch (_e) {
        s.scrollTop += dy;
      }
      return { s, bewegt: s.scrollTop - vorher };
    }

    // Merkmal eines Elements, das das Neuzeichnen übersteht (leer: keins)
    static merkmal(el) {
      if (!el || el.nodeType !== 1 || !el.attributes) return "";
      const teile = [];
      for (const a of el.attributes) {
        const stark = (a.name.startsWith("data-") && !a.name.startsWith("data-pebs")) ||
          ["id", "name", "for", "href"].includes(a.name);
        if (stark && a.value.length <= 300) teile.push(`[${a.name}="${window.CSS.escape(a.value)}"]`);
      }
      if (teile.length) return el.localName + teile.join("");
      const klassen = [...(el.classList || [])].filter((k) => !/^(auf|zu|offen|aktiv|an|aus|busy|laeuft|neu|gewaehlt|markiert)$/.test(k));
      return klassen.length ? el.localName + klassen.map((k) => `.${window.CSS.escape(k)}`).join("") : "";
    }

    static global() {
      if (PebsPosition.angemeldet) return;
      PebsPosition.angemeldet = true;
      const nutzer = () => {
        const t = Date.now();
        for (const p of PebsPosition.alle) {
          if (!p.wurzel.host?.isConnected) PebsPosition.alle.delete(p); // kommt beim nächsten Tippen wieder dazu
          p.bewegt = t;
          p.loslassen();
        }
      };
      let startY = null;
      window.addEventListener("wheel", nutzer, { passive: true, capture: true });
      window.addEventListener("touchstart", (ev) => { startY = ev.touches?.[0]?.clientY ?? null; }, { passive: true, capture: true });
      window.addEventListener("touchmove", (ev) => {
        const y = ev.touches?.[0]?.clientY;
        if (startY === null || y === undefined || Math.abs(y - startY) > 10) nutzer(); // kleines Zittern beim Tippen zählt nicht
      }, { passive: true, capture: true });
      window.addEventListener("keydown", (ev) => {
        const t = ev.composedPath?.()[0];
        if (t && (t.isContentEditable || ["input", "textarea", "select"].includes(t.localName))) return;
        if (["PageDown", "PageUp", "ArrowDown", "ArrowUp", "Home", "End", " "].includes(ev.key)) nutzer();
      }, true);
      // Ein Tipp außerhalb einer Karte (auch auf die Bildlaufleiste) beendet ihren Halt
      window.addEventListener("pointerdown", (ev) => {
        const pfad = ev.composedPath?.() || [];
        for (const p of PebsPosition.alle) if (!pfad.includes(p.wurzel)) p.loslassen();
      }, { passive: true, capture: true });
      // Tastatur auf dem Handy, Drehen, anderes Fenster: das Bild ändert sich – der Browser rollt dann selbst
      window.addEventListener("resize", nutzer, { passive: true });
      window.visualViewport?.addEventListener("resize", nutzer, { passive: true });
    }

    constructor(wurzel) {
      this.wurzel = wurzel;
      this.halt = null; // nach dem Tippen: { kette, seit, ende, max, hoehe }
      this.oben = null; // ohne Tippen: was oben im Bild ist
      this.bewegt = 0;
      this.gerollt = 0;
      this.min = null;
      this.box = null;
      this.uhr = null;
      this.bild = 0;
      this.frei = 0; // bis dahin hält der Baustein nichts fest (die Karte rollt selbst, zeigen)
      const merken = (ev) => this.tippen(ev);
      wurzel.addEventListener("pointerdown", merken, true);
      wurzel.addEventListener("click", merken, true);
      wurzel.addEventListener("change", merken, true);
      wurzel.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") merken(ev); }, true);
      PebsPosition.global();
      this.zeichnenAbfangen();
      this.beob = new MutationObserver(() => this.neu());
      this.beob.observe(wurzel, { childList: true, subtree: true });
    }

    // Zeichnet die Karte alles neu (wurzel.innerHTML = …), ist die neue ha-card einen Moment lang leer. Der Browser
    // rollte dann ganz nach oben. Deshalb vorher die Höhe festhalten; neu() gibt sie wieder frei.
    zeichnenAbfangen() {
      const art = typeof ShadowRoot === "undefined" ? null : Object.getOwnPropertyDescriptor(ShadowRoot.prototype, "innerHTML")
        || Object.getOwnPropertyDescriptor(window.Element?.prototype || {}, "innerHTML");
      if (!art?.set || !(this.wurzel instanceof ShadowRoot)) return;
      const p = this;
      Object.defineProperty(this.wurzel, "innerHTML", {
        configurable: true,
        get() { return art.get.call(this); },
        set(html) {
          const host = this.host;
          if (!p.min && host?.isConnected && host.style) {
            const h = host.getBoundingClientRect().height;
            if (h && PebsPosition.rollbar(host).scrollTop >= 1) {
              p.min = { alt: host.style.minHeight };
              host.style.minHeight = `${Math.round(h)}px`;
            }
          }
          art.set.call(this, html);
        },
      });
    }

    // Die neue ha-card, solange sie ihren Inhalt noch nicht zeigt (Lit zeichnet erst im nächsten Schritt)
    unfertig() {
      const k = this.wurzel.querySelector("ha-card");
      return k?.shadowRoot && !k.shadowRoot.querySelector("slot") ? k : null;
    }

    tippen(ev) {
      const jetzt = Date.now();
      if (ev.type !== "pointerdown" && this.halt && jetzt - this.halt.seit < 800) return; // schon gemerkt
      const host = this.wurzel.host;
      if (!host?.isConnected) return;
      const pfad = ev.composedPath?.() || [];
      const ziel = pfad.find((n) => n?.nodeType === 1 && n.getRootNode?.() === this.wurzel);
      const kette = [];
      for (let el = ziel; el && kette.length < 8; el = el.parentElement) {
        const k = this.eintrag(el);
        if (k) kette.push(k);
      }
      // Eindeutige Merkmale (data-…, id) zuerst: Klassen allein treffen nach dem Aufklappen leicht die nächste Zeile
      kette.sort((a, b) => b.sel.includes("[") - a.sel.includes("["));
      const oben = this.obenFinden();
      if (oben) kette.push(oben); // zur Not: was oben im Bild ist
      const weiter = pfad.find((n) => n?.nodeType === 1 && n.hasAttribute?.("data-pebs-weiter"));
      const fest = weiter ? this.darueber(weiter) : null;
      if (fest) kette.splice(0, kette.length, fest);
      if (!kette.length) return;
      PebsPosition.alle.add(this);
      this.anschliessen();
      this.mindestEnde();
      this.halt = { kette, seit: jetzt, ende: jetzt + PebsPosition.FENSTER, max: jetzt + PebsPosition.MAX,
        hoehe: host.getBoundingClientRect().height || 0 };
      this.wecker();
    }

    // Was über einem Knopf „Weitere zeigen“ steht (am Knopf hochsteigen, bis davor etwas mit Merkmal kommt)
    darueber(knopf) {
      for (let n = knopf; n && n.getRootNode?.() === this.wurzel; n = n.parentElement) {
        const oben = n.getBoundingClientRect().top;
        for (let v = n.previousElementSibling; v; v = v.previousElementSibling) {
          const k = v.getBoundingClientRect().bottom <= oben + 1 ? this.eintrag(v) : null;
          if (k) return { ...k, danach: null, davor: null };
        }
      }
      return null;
    }

    eintrag(el) {
      const sel = PebsPosition.merkmal(el);
      if (!sel) return null;
      const r = el.getBoundingClientRect();
      if (!r.height && !r.width) return null;
      return { sel, nr: this.nummer(el, sel), top: r.top, danach: this.nachbar(el, "nextElementSibling"),
        davor: this.nachbar(el, "previousElementSibling") };
    }

    nachbar(el, richtung) {
      let n = el[richtung];
      for (let i = 0; n && i < 6; i += 1, n = n[richtung]) {
        const sel = PebsPosition.merkmal(n);
        const r = n.getBoundingClientRect();
        if (sel && (r.height || r.width)) return { sel, nr: this.nummer(n, sel), top: r.top };
      }
      return null;
    }

    nummer(el, sel) {
      try {
        return Math.max(0, [...this.wurzel.querySelectorAll(sel)].indexOf(el));
      } catch (_e) {
        return 0;
      }
    }

    finden(sel, nr) {
      try {
        return this.wurzel.querySelectorAll(sel)[nr] || null;
      } catch (_e) {
        return null;
      }
    }

    // Nach dem Neuzeichnen (MutationObserver – noch vor dem nächsten Bild)
    neu(versuch = 0) {
      const jetzt = Date.now();
      if (this.halt && jetzt > this.halt.ende) this.loslassen(false);
      const host = this.wurzel.host;
      if (!host?.isConnected) {
        this.mindestEnde();
        return;
      }
      const karte = versuch < 5 ? this.unfertig() : null;
      if (karte) { // erst messen, wenn die ha-card fertig ist – noch vor dem nächsten Bild, notfalls im nächsten
        const weiter = () => this.neu(versuch + 1);
        if (versuch < 4) Promise.resolve(karte.updateComplete).then(weiter, weiter);
        else requestAnimationFrame(weiter);
        return;
      }
      PebsPosition.alle.add(this);
      this.anschliessen(); // ab jetzt merkt sich der Baustein beim Rollen, was oben im Bild ist
      if (jetzt < this.frei) {
        // die Karte rollt gerade selbst (zeigen) – nichts festhalten
      } else if (this.halt) {
        this.halt.ende = Math.min(this.halt.max, Math.max(this.halt.ende, jetzt + PebsPosition.NACHLAUF));
        this.mindestHalten(); // erst die Höhe halten, dann messen – sonst rollt der Browser schon nach oben
        if (this.halten(this.halt.kette, true)) this.mindestEnde();
        this.wecker();
      } else if (this.oben && jetzt - this.bewegt > 400 && jetzt - this.gerollt > 200) {
        this.halten([this.oben], false); // nicht, während die Seite noch rollt (Schwung nach dem Wischen)
      }
      if (!this.halt) this.mindestEnde();
      this.oben = this.obenFinden();
    }

    halten(kette, tipp) {
      for (const k of kette) {
        let el = this.finden(k.sel, k.nr);
        let soll = k.top;
        if (!el && k.danach) el = this.finden(k.danach.sel, k.danach.nr); // das Nächste rückt an die Stelle
        if (!el && k.davor) {
          el = this.finden(k.davor.sel, k.davor.nr);
          soll = k.davor.top;
        }
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (!r.height && !r.width) continue;
        const dy = r.top - soll;
        if (Math.abs(dy) < 1) return true;
        const { s, bewegt } = PebsPosition.rollen(this.wurzel.host, dy, false);
        if (Math.abs(bewegt) >= 1 && Math.abs(el.getBoundingClientRect().top - r.top) < 0.5) {
          // bleibt beim Rollen stehen (z. B. in einem Fenster über der Seite): zurück, das Nächste versuchen
          try {
            s.scrollBy({ top: -bewegt, behavior: "instant" });
          } catch (_e) {
            s.scrollTop -= bewegt;
          }
          continue;
        }
        return true;
      }
      return !tipp;
    }

    // Was oben im Bild ist (nur wenn die Karte oben aus dem Bild ragt)
    obenFinden() {
      const host = this.wurzel.host;
      if (!host?.isConnected || typeof this.wurzel.elementFromPoint !== "function") return null;
      const kopf = PebsPosition.kopf(host);
      const h = host.getBoundingClientRect();
      if (h.top >= kopf || h.bottom <= kopf + 20) return null;
      const x = Math.min(Math.max(h.left + h.width / 2, 1), (window.innerWidth || 1) - 1);
      let el = this.wurzel.elementFromPoint(x, kopf + 12);
      for (; el && el.getRootNode?.() === this.wurzel; el = el.parentElement) {
        const k = this.eintrag(el);
        if (k) return k;
      }
      return null;
    }

    anschliessen() {
      const s = PebsPosition.rollbar(this.wurzel.host);
      if (s === this.box) return;
      const auf = s === document.scrollingElement || s === document.documentElement ? window : s;
      if (this.box) (this.box === document.scrollingElement || this.box === document.documentElement ? window : this.box)
        .removeEventListener("scroll", this.beimRollen);
      this.beimRollen = this.beimRollen || (() => {
        this.gerollt = Date.now();
        if (this.bild) return;
        this.bild = requestAnimationFrame(() => {
          this.bild = 0;
          if (!this.halt) this.oben = this.obenFinden();
        });
      });
      auf.addEventListener("scroll", this.beimRollen, { passive: true });
      this.box = s;
    }

    mindestHalten() {
      const host = this.wurzel.host;
      if (this.min || !host?.style || !this.halt?.hoehe) return;
      this.min = { alt: host.style.minHeight };
      host.style.minHeight = `${Math.round(this.halt.hoehe)}px`;
    }

    mindestEnde() {
      const host = this.wurzel.host;
      if (!this.min) return;
      if (host?.style) host.style.minHeight = this.min.alt;
      this.min = null;
    }

    wecker() {
      clearTimeout(this.uhr);
      const h = this.halt;
      if (!h) return;
      this.uhr = setTimeout(() => {
        if (this.halt === h && Date.now() >= h.ende) this.loslassen();
        else if (this.halt === h) this.wecker();
      }, Math.max(50, h.ende - Date.now() + 20));
    }

    loslassen(freigeben = true) {
      this.halt = null;
      clearTimeout(this.uhr);
      if (freigeben) this.mindestEnde();
    }
  }
  PebsPosition.gebunden = new WeakMap();
  PebsPosition.alle = new Set();
  PebsPosition.angemeldet = false;
  PebsPosition.FENSTER = 2500; // so lange nach dem Tippen hält der Baustein fest …
  PebsPosition.NACHLAUF = 1500; // … und nach jedem Neuzeichnen noch so lange (die Antwort des Diensts kommt später) …
  PebsPosition.MAX = 10000; // … höchstens aber so lange

  // ------------------------------------------------------------------ Animierter Aktualisieren-Knopf (gleich in allen peBs-Karten)
  // Knöpfe, die Daten neu holen, tragen data-pebs-ak. Gedrückt dreht sich das ⟳, ein Lichtstreifen läuft über den Knopf und
  // dort steht „Wird aktualisiert …“; danach steht kurz „Aktualisiert“ mit ✓ (grün) oder „Nicht aktualisiert“ (rot, Grund
  // darunter). Läuft eine Aktualisierung im Hintergrund (Zeitplan, anderes Gerät), setzt die Karte data-pebs-ak="laeuft" –
  // dann dreht sich der Knopf ebenso (ohne ✓ am Ende). Der Zustand hängt am Merkmal des Knopfs (Aktion,
  // Kennung, Beschriftung) und übersteht das Neuzeichnen der Karte; die Drehung läuft dabei ohne Sprung weiter. Eigene
  // Texte: data-pebs-ak-text="Wird eingelesen …|Eingelesen|Nicht eingelesen" am Knopf oder optionen beim Drücken.
  // Einbinden: PebsAktualisieren.anbinden(shadowRoot) – auch für Fenster mit eigener Wurzel; mehrfaches Anbinden schadet nicht.
  // Drücken: PebsAktualisieren.anbinden(wurzel).aktualisieren(knopf, arbeit, optionen). arbeit() meldet: false = nicht
  // aktualisiert, Text = nicht aktualisiert mit Grund, Fehler werfen = nicht aktualisiert mit Fehlertext, null = abgebrochen
  // (keine Anzeige), alles andere = aktualisiert. optionen: { laeuft, ok, fehler } ersetzt die Texte; warten (ms, Standard
  // 15 s): so lange weiterdrehen, wie die Karte den Knopf danach noch als laufend zeigt.
  class PebsAktualisieren {
    static anbinden(wurzel) {
      if (!wurzel) return null;
      let a = PebsAktualisieren.gebunden.get(wurzel);
      if (!a) {
        a = new PebsAktualisieren(wurzel);
        PebsAktualisieren.gebunden.set(wurzel, a);
      }
      return a;
    }

    constructor(wurzel) {
      this.wurzel = wurzel;
      this.staende = new Map(); // Merkmal → { phase, beginn, texte, grund }
      this.extern = new Map(); // Merkmal → Beginn einer Aktualisierung, die die Karte als laufend zeigt
      this.geaendert = new Set();
      try {
        const blatt = new CSSStyleSheet();
        blatt.replaceSync(PebsAktualisieren.STIL);
        wurzel.adoptedStyleSheets = [...wurzel.adoptedStyleSheets, blatt];
      } catch (e) {
        /* ohne eigenen Stil: nur Symbol und Text wechseln */
      }
      this.beobachter = typeof MutationObserver === "undefined" ? null : new MutationObserver(() => this.anwenden());
      this.anwenden();
    }

    static merkmal(knopf) {
      if (knopf._pebsAk) return knopf._pebsAk.merkmal;
      const attr = (el) => [...el.attributes]
        .filter((a) => /^(data-|id$|name$|value$|type$)/.test(a.name) && !a.name.startsWith("data-pebs-"))
        .map((a) => `${a.name}=${a.value}`).join(",");
      const teile = [`${knopf.tagName}[${attr(knopf)}]`];
      for (let el = knopf.parentElement; el; el = el.parentElement) {
        const d = el.dataset || {};
        if (d.id || d.key || d.uid) {
          teile.push(`${el.tagName}[${d.id || ""},${d.key || ""},${d.uid || ""}]`);
          break;
        }
      }
      teile.push((knopf.textContent || "").trim());
      return teile.join("|");
    }

    static texte(knopf, s) {
      const [laeuft, ok, fehler] = String(knopf.getAttribute("data-pebs-ak-text") || "").split("|");
      const eigen = Object.fromEntries(Object.entries({ laeuft, ok, fehler }).filter(([, t]) => t));
      return { ...PebsAktualisieren.TEXTE, ...eigen, ...(s ? s.texte : {}) };
    }

    // Zeigt die Karte den Knopf (nach dem Neuzeichnen) als laufend?
    laeuftExtern(merkmal) {
      if (typeof this.wurzel.querySelectorAll !== "function") return false;
      return [...this.wurzel.querySelectorAll('[data-pebs-ak="laeuft"]')].some((k) => PebsAktualisieren.merkmal(k) === merkmal);
    }

    // arbeit ausführen und den Stand am Knopf zeigen
    async aktualisieren(knopf, arbeit, optionen = {}) {
      if (!knopf || !knopf.isConnected) return arbeit();
      if (!knopf.hasAttribute("data-pebs-ak")) knopf.setAttribute("data-pebs-ak", "");
      const merkmal = PebsAktualisieren.merkmal(knopf);
      const alt = this.staende.get(merkmal);
      if (alt && alt.phase === "laeuft") return undefined; // läuft schon
      clearTimeout(alt?.uhr);
      const { warten = 15000, ...texte } = optionen || {};
      const s = { merkmal, phase: "laeuft", beginn: this.extern.get(merkmal) ?? Date.now(), grund: "", texte };
      this.staende.set(merkmal, s);
      this.anwenden();
      const start = Date.now();
      let ergebnis;
      let grund = "";
      try {
        ergebnis = await arbeit();
      } catch (e) {
        ergebnis = false;
        grund = String(e?.message || e || "");
      }
      if (ergebnis === null && !grund) {
        if (this.staende.get(merkmal) === s) this.loesen(merkmal);
        return null;
      }
      if (typeof ergebnis === "string") grund = ergebnis;
      const ok = ergebnis !== false && typeof ergebnis !== "string" && !grund;
      const rest = 1000 - (Date.now() - start); // mindestens eine Umdrehung – man sieht, dass der Druck ankam
      if (rest > 0) await new Promise((fertig) => setTimeout(fertig, rest));
      // Zeigt die Karte noch „läuft“ (Arbeit im Hintergrund), weiterdrehen, bis sie fertig meldet
      const bis = Date.now() + warten;
      while (ok && this.staende.get(merkmal) === s && Date.now() < bis && this.laeuftExtern(merkmal)) {
        await new Promise((fertig) => setTimeout(fertig, 250));
      }
      if (this.staende.get(merkmal) !== s) return ergebnis;
      this.extern.delete(merkmal); // das ✓ kommt von hier, nicht noch einmal vom Ende im Hintergrund
      s.phase = ok ? "ok" : "fehler";
      s.grund = ok ? "" : grund;
      this.anwenden();
      s.uhr = setTimeout(() => {
        if (this.staende.get(merkmal) === s) this.loesen(merkmal);
      }, ok ? 2200 : 6000);
      return ergebnis;
    }

    loesen(merkmal) {
      clearTimeout(this.staende.get(merkmal)?.uhr);
      this.staende.delete(merkmal);
      this.anwenden();
    }

    anwenden() {
      if (!this.wurzel || typeof this.wurzel.querySelectorAll !== "function") return;
      this.beobachter?.disconnect();
      try {
        const jetzt = Date.now();
        const knoepfe = [...this.wurzel.querySelectorAll("[data-pebs-ak]")];
        const gesehen = new Map(); // Merkmal → läuft laut Karte
        for (const k of knoepfe) {
          const m = PebsAktualisieren.merkmal(k);
          gesehen.set(m, gesehen.get(m) || k.getAttribute("data-pebs-ak") === "laeuft");
        }
        // Lauf im Hintergrund zu Ende (oder Knopf nicht mehr zu sehen): einfach wieder normal – das ✓ gibt es nur nach dem Drücken
        for (const m of this.extern.keys()) {
          if (!gesehen.get(m)) this.extern.delete(m);
        }
        for (const [m, laeuft] of gesehen) {
          if (laeuft && !this.extern.has(m)) this.extern.set(m, this.staende.get(m)?.beginn ?? jetzt);
        }
        for (const k of this.geaendert) {
          if (!k.isConnected) {
            k._pebsAkGrund?.remove();
            this.geaendert.delete(k);
          }
        }
        for (const k of knoepfe) {
          const m = PebsAktualisieren.merkmal(k);
          const s = this.staende.get(m);
          const phase = s ? s.phase : this.extern.has(m) ? "laeuft" : "";
          this.zeigen(k, phase, s, s?.beginn ?? this.extern.get(m) ?? jetzt);
        }
      } finally {
        this.beobachter?.observe(this.wurzel, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-pebs-ak"] });
      }
    }

    zeigen(k, phase, s, beginn) {
      if (!phase) {
        if (k._pebsAk) this.zuruecksetzen(k);
        return;
      }
      const grund = phase === "fehler" && s ? s.grund : "";
      if (!k._pebsAk) {
        k._pebsAk = {
          merkmal: PebsAktualisieren.merkmal(k), html: k.innerHTML, phase: "", grund: "",
          titel: k.getAttribute("title"), aria: k.getAttribute("aria-label"),
        };
        this.geaendert.add(k);
      }
      if (k._pebsAk.phase === phase && k._pebsAk.grund === grund) return;
      if (phase === "laeuft" && k._pebsAk.phase !== "laeuft") {
        k.style.setProperty("--pebs-ak-phase", `-${(Date.now() - beginn) % 1000}ms`); // Drehung ohne Sprung fortsetzen
      }
      k._pebsAk.phase = phase;
      k._pebsAk.grund = grund;
      const texte = PebsAktualisieren.texte(k, s);
      const vorlage = document.createElement("template");
      vorlage.innerHTML = k._pebsAk.html;
      const inhalt = vorlage.content;
      const symbol = { laeuft: "mdi:refresh", ok: "mdi:check", fehler: "mdi:alert-circle-outline" }[phase];
      let ikon = inhalt.querySelector("ha-icon");
      if (!ikon) {
        ikon = document.createElement("ha-icon");
        const anderes = inhalt.querySelector("ha-svg-icon, svg");
        if (anderes) anderes.replaceWith(ikon);
        else inhalt.prepend(ikon);
      }
      ikon.setAttribute("icon", symbol);
      ikon.classList.add("pebs-ak-ikon");
      // Beschriftung: der erste Text außerhalb des Symbols bekommt den neuen Text (Leerzeichen davor und danach bleiben),
      // weitere Texte werden leer
      let beschriftet = false;
      const gang = document.createTreeWalker(inhalt, NodeFilter.SHOW_TEXT);
      for (let t = gang.nextNode(); t; t = gang.nextNode()) {
        if (ikon.contains(t) || !t.nodeValue.trim()) continue;
        const [, vor, , nach] = t.nodeValue.match(/^(\s*)([\s\S]*?)(\s*)$/);
        t.nodeValue = beschriftet ? "" : vor + texte[phase] + nach;
        beschriftet = true;
      }
      k.replaceChildren(inhalt);
      k.classList.remove("pebs-ak-laeuft", "pebs-ak-ok", "pebs-ak-fehler");
      k.classList.add(`pebs-ak-${phase}`);
      k.classList.toggle("pebs-ak-rund", !beschriftet);
      if (phase === "laeuft") k.setAttribute("aria-busy", "true");
      else k.removeAttribute("aria-busy");
      const titel = grund ? `${texte[phase]}: ${grund}` : texte[phase];
      k.setAttribute("title", titel);
      if (!beschriftet) k.setAttribute("aria-label", titel);
      k._pebsAkGrund?.remove();
      k._pebsAkGrund = null;
      if (grund && beschriftet) {
        const g = document.createElement("span");
        g.className = "pebs-ak-grund";
        g.setAttribute("role", "alert");
        g.textContent = grund;
        if (k.parentElement) k.parentElement.appendChild(g); // unter die Knopfreihe, nicht zwischen die Knöpfe
        else k.insertAdjacentElement("afterend", g);
        k._pebsAkGrund = g;
      }
    }

    zuruecksetzen(k) {
      const a = k._pebsAk;
      k._pebsAkGrund?.remove();
      k.innerHTML = a.html;
      k.classList.remove("pebs-ak-laeuft", "pebs-ak-ok", "pebs-ak-fehler", "pebs-ak-rund");
      k.removeAttribute("aria-busy");
      k.style.removeProperty("--pebs-ak-phase");
      if (a.titel === null) k.removeAttribute("title");
      else k.setAttribute("title", a.titel);
      if (a.aria === null) k.removeAttribute("aria-label");
      else k.setAttribute("aria-label", a.aria);
      delete k._pebsAk;
      delete k._pebsAkGrund;
      this.geaendert.delete(k);
    }
  }
  PebsAktualisieren.gebunden = new WeakMap();
  PebsAktualisieren.TEXTE = { laeuft: "Wird aktualisiert …", ok: "Aktualisiert", fehler: "Nicht aktualisiert" };
  PebsAktualisieren.STIL = `
    [data-pebs-ak] { transition:transform .12s ease, background-color .25s ease, border-color .25s ease, color .25s ease; }
    [data-pebs-ak]:active { transform:scale(.94); }
    [data-pebs-ak] ha-icon { display:inline-flex; transition:transform .45s ease; }
    @media (hover: hover) {
      [data-pebs-ak]:not(.pebs-ak-laeuft, .pebs-ak-ok, .pebs-ak-fehler, :disabled):hover ha-icon { transform:rotate(180deg); }
    }
    .pebs-ak-laeuft, .pebs-ak-ok, .pebs-ak-fehler { position:relative; overflow:hidden; opacity:1 !important; }
    .pebs-ak-laeuft { pointer-events:none; cursor:progress; }
    .pebs-ak-laeuft .pebs-ak-ikon { animation:pebs-ak-drehen 1s linear infinite; animation-delay:var(--pebs-ak-phase, 0ms); }
    .pebs-ak-laeuft:not(.pebs-ak-rund)::after {
      content:""; position:absolute; inset:0; border-radius:inherit; pointer-events:none;
      background:linear-gradient(105deg, transparent 30%, rgba(255,255,255,.5) 50%, transparent 70%) no-repeat;
      background:linear-gradient(105deg, transparent 30%, color-mix(in srgb, currentColor 40%, transparent) 50%, transparent 70%) no-repeat;
      background-size:250% 100%; animation:pebs-ak-streifen 1.4s ease-in-out infinite;
    }
    .pebs-ak-laeuft.pebs-ak-rund { color:var(--primary-color, #03a9f4) !important; animation:pebs-ak-puls 1.2s ease-out infinite; }
    .pebs-ak-ok { background:var(--success-color, #43a047) !important; border-color:var(--success-color, #43a047) !important; color:#fff !important; }
    .pebs-ak-fehler { background:var(--error-color, #db4437) !important; border-color:var(--error-color, #db4437) !important; color:#fff !important;
      animation:pebs-ak-wackeln .45s ease-in-out; }
    .pebs-ak-ok .pebs-ak-ikon { animation:pebs-ak-hupf .5s cubic-bezier(.3, 1.6, .5, 1) both; }
    .pebs-ak-grund { display:block; flex-basis:100%; margin-top:4px; color:var(--error-color, #db4437); font-size:.8rem; line-height:1.3; }
    @keyframes pebs-ak-drehen { to { transform:rotate(360deg); } }
    @keyframes pebs-ak-streifen { from { background-position:130% 0; } to { background-position:-30% 0; } }
    @keyframes pebs-ak-puls {
      from { box-shadow:0 0 0 0 rgba(3, 169, 244, .45); box-shadow:0 0 0 0 color-mix(in srgb, var(--primary-color, #03a9f4) 45%, transparent); }
      to { box-shadow:0 0 0 10px rgba(3, 169, 244, 0); box-shadow:0 0 0 10px color-mix(in srgb, var(--primary-color, #03a9f4) 0%, transparent); }
    }
    @keyframes pebs-ak-hupf { from { transform:scale(.2) rotate(-120deg); opacity:0; } to { transform:none; opacity:1; } }
    @keyframes pebs-ak-wackeln { 20%, 60% { transform:translateX(-3px); } 40%, 80% { transform:translateX(3px); } }
    @media (prefers-reduced-motion: reduce) {
      .pebs-ak-laeuft .pebs-ak-ikon { animation-duration:2.5s; }
      .pebs-ak-laeuft::after, .pebs-ak-laeuft.pebs-ak-rund, .pebs-ak-ok .pebs-ak-ikon, .pebs-ak-fehler { animation:none; }
    }
  `;

  // ------------------------------------------------------------------ Zeile „Zuletzt aktualisiert“ (gleich in allen peBs-Karten)
  // Steht neben jedem Aktualisieren-Knopf: immer mit Datum und Uhrzeit, z. B. „Zuletzt aktualisiert: 27.12.2026, 17:13 Uhr“.
  // zeit: ISO-Text, Millisekunden oder leer (dann „noch nie“). Reiner Text ohne HTML.
  const pebsStand = (zeit) => {
    const d = new Date(typeof zeit === "string" ? zeit.trim().replace(/^(\d{4}-\d{2}-\d{2}) (?=\d)/, "$1T") : zeit || NaN);
    if (Number.isNaN(d.getTime())) return "Zuletzt aktualisiert: noch nie";
    const z = (n) => String(n).padStart(2, "0");
    return `Zuletzt aktualisiert: ${z(d.getDate())}.${z(d.getMonth() + 1)}.${d.getFullYear()}, ${z(d.getHours())}:${z(d.getMinutes())} Uhr`;
  };
  // ------------------------------------------------------------------ Ende „Animierter Aktualisieren-Knopf“

  // ------------------------------------------------------------------ Markieren und kopieren (gleich in allen peBs-Karten)
  // Home Assistant sperrt im Dashboard das Markieren (hui-root: user-select:none). Der Baustein macht Texte und Zahlen der
  // Karte wieder markierbar (am Handy lange drücken, am Rechner ziehen oder doppelklicken); Knöpfe, Reiter und Schalter
  // bleiben ausgenommen. Solange etwas markiert oder ein Zettel offen ist, hält halten() das Neuzeichnen an und holt es
  // danach nach. Der Klick am Ende einer Markierung löst nichts aus. In Diagrammen öffnet ein Tipp auf einen Teil mit
  // data-tip (HTML) oder SVG-<title> einen Zettel mit den Werten: Er bleibt stehen, bis woanders getippt wird, lässt sich
  // markieren und kopiert mit „Kopieren“ alles. zeigen(html|{text}, ereignis, element[, behaelter]) öffnet ihn auch für eigene Tooltips.
  // Optionen: nurIn = nur diese Teile markierbar, tips = eigene Tooltips der Karte (bei offenem Zettel ausgeblendet),
  // aktionen = weitere Teile, die selbst etwas tun (dort kein Zettel), titel = auch der Hinweistext (title) von HTML-Teilen.
  class PebsMarkieren {
    constructor(wurzel, optionen = {}) {
      this.wurzel = wurzel;
      this.opt = optionen;
      this.wartet = new Map(); // aufgeschobenes Neuzeichnen, je Aufruf nur das letzte
      this.zettelEl = null;
      this.tippsBlatt = null;
      try {
        const blatt = new CSSStyleSheet();
        blatt.replaceSync(PebsMarkieren.stil(optionen));
        const neu = [blatt];
        if (optionen.tips) {
          this.tippsBlatt = new CSSStyleSheet();
          this.tippsBlatt.replaceSync(`${optionen.tips} { visibility:hidden !important; }`);
          this.tippsBlatt.disabled = true;
          neu.push(this.tippsBlatt);
        }
        wurzel.adoptedStyleSheets = [...(wurzel.adoptedStyleSheets || []), ...neu];
      } catch (e) {
        /* ältere Browser: ohne eigenen Stil */
      }
      if (!wurzel || typeof wurzel.addEventListener !== "function") return; // ohne echtes DOM (Tests)
      wurzel.addEventListener("pointerdown", (e) => this._runter(e), true);
      wurzel.addEventListener("click", (e) => this._klickVorher(e), true);
      wurzel.addEventListener("click", (e) => this._klickNachher(e));
      PebsMarkieren.global();
    }

    static stil(o) {
      return `${o.nurIn || ":host"} { -webkit-user-select:text; user-select:text; -webkit-touch-callout:default; }
      ${PebsMarkieren.NICHT_MARKIERBAR} { -webkit-user-select:none; user-select:none; }
      input, textarea, [contenteditable]:not([contenteditable="false"]) { -webkit-user-select:text; user-select:text; }
      .pebs-mk-zettel { position:absolute; z-index:30; box-sizing:border-box; min-width:130px; max-width:min(300px, calc(100% - 8px));
        padding:8px 10px 6px; border-radius:10px; border:1px solid var(--divider-color, #ddd); text-align:left; white-space:normal;
        background:var(--card-background-color, var(--ha-card-background, #fff)); color:var(--primary-text-color, #212121);
        box-shadow:0 4px 14px rgba(0,0,0,.22); font-size:.82rem; line-height:1.4; font-weight:normal; letter-spacing:normal;
        -webkit-user-select:text; user-select:text; pointer-events:auto; cursor:auto; }
      .pebs-mk-inhalt { overflow-wrap:anywhere; }
      .pebs-mk-inhalt.pebs-mk-text { white-space:pre-line; }
      .pebs-mk-leiste { display:flex; justify-content:flex-end; gap:6px; margin-top:6px; }
      .pebs-mk-zettel button { all:unset; display:inline-flex; align-items:center; box-sizing:border-box; padding:3px 10px; min-height:26px;
        border-radius:13px; border:1px solid var(--divider-color, #ddd); font:inherit; font-size:.78rem; line-height:1.2;
        color:var(--primary-color, #03a9f4); background:transparent; cursor:pointer; -webkit-user-select:none; user-select:none; }
      .pebs-mk-zettel button:focus-visible { outline:2px solid var(--primary-color, #03a9f4); outline-offset:1px; }
      .pebs-mk-zettel button.pebs-mk-zu { color:var(--secondary-text-color, #727272); }`;
    }

    // Markierter Text in dieser Karte?
    markiert() {
      let s = null;
      try {
        s = this.wurzel.getSelection ? this.wurzel.getSelection() : document.getSelection();
      } catch (e) {
        s = null;
      }
      if (!s || s.isCollapsed || !s.rangeCount || !String(s).trim()) return false;
      const drin = (n) => !!n && (n === this.wurzel.host || this.wurzel.contains(n));
      if (drin(s.anchorNode) || drin(s.focusNode)) return true;
      try {
        const r = s.getComposedRanges ? s.getComposedRanges({ shadowRoots: [this.wurzel] })[0] : null;
        return !!r && (drin(r.startContainer) || drin(r.endContainer));
      } catch (e) {
        return false;
      }
    }

    belegt() {
      if (this.zettelEl && !this.zettelEl.isConnected) this.zettelZu(false);
      return !!this.zettelEl || this.markiert();
    }

    // Am Anfang des Neuzeichnens: if (this._mk.halten(() => this._render())) return; – später kommt jeder Aufruf einmal dran
    halten(weiter) {
      if (!this.belegt()) return false;
      const k = String(weiter);
      this.wartet.delete(k);
      this.wartet.set(k, weiter);
      PebsMarkieren.wartende.add(this);
      return true;
    }

    nachholen() {
      if (PebsMarkieren.unten || this.belegt()) return;
      PebsMarkieren.wartende.delete(this);
      const alle = [...this.wartet.values()];
      this.wartet.clear();
      alle.forEach((f) => {
        try {
          f();
        } catch (e) {
          console.error(e);
        }
      });
    }

    // Knopf antippen beendet die Markierung, damit er wirkt; in Text tippen erledigt der Browser selbst
    _runter(e) {
      if (e.button || !this.markiert()) return;
      let weg = !!this.opt.nurIn;
      for (const el of e.composedPath()) {
        if (el === this.wurzel) break;
        if (!el || el.nodeType !== 1) continue;
        if (el.matches(PebsMarkieren.STEUERUNG)) {
          weg = true;
          break;
        }
        const st = getComputedStyle(el);
        const us = st.userSelect || st.webkitUserSelect;
        if (us && us !== "auto") {
          weg = us === "none";
          break;
        }
      }
      if (weg) {
        try {
          document.getSelection().removeAllRanges();
        } catch (e2) {
          /* nichts */
        }
      }
    }

    // Ende einer Markierung (ziehen, doppelt oder dreifach klicken): nicht auf- und zuklappen oder auswählen
    _klickVorher(e) {
      if (e.button || !this.markiert()) return;
      let zusammenfassung = false;
      for (const el of e.composedPath()) {
        if (el === this.wurzel) break;
        if (!el || el.nodeType !== 1) continue;
        if (el.matches(PebsMarkieren.STEUERUNG)) return;
        if (el.localName === "summary") zusammenfassung = true;
      }
      e.stopImmediatePropagation();
      e.stopPropagation();
      if (zusammenfassung) e.preventDefault();
    }

    _klickNachher(e) {
      if (e.button || this.markiert()) return;
      let quelle = null;
      for (const el of e.composedPath()) {
        if (el === this.wurzel) break;
        if (!el || el.nodeType !== 1) continue;
        if (el.classList.contains("pebs-mk-zettel") || el.matches(PebsMarkieren.AKTION)) return;
        if (this.opt.aktionen && el.matches(this.opt.aktionen)) return;
        if (!quelle) quelle = PebsMarkieren.quelle(el, this.opt.titel);
      }
      if (!quelle) return;
      // erst nach den Klick-Handlern der Karte: zeichnet sie dabei neu, war es eine Aktion – dann kein Zettel
      const pfad = e.composedPath();
      const ort = { clientX: e.clientX, clientY: e.clientY, composedPath: () => pfad };
      setTimeout(() => {
        if (quelle.el.isConnected && !this.markiert()) {
          this.zeigen(quelle.html != null ? quelle.html : { text: quelle.text }, ort, quelle.el);
        }
      }, 0);
    }

    static quelle(el, mitTitel) {
      const tip = el.getAttribute("data-tip");
      if (tip && tip.trim()) return { el, html: tip };
      if (typeof SVGElement !== "undefined" && el instanceof SVGElement) {
        const t = [...el.children].find((k) => k.localName === "title");
        const text = t ? t.textContent.trim() : "";
        if (text) return { el, text };
      }
      const titel = mitTitel ? (el.getAttribute("title") || "").trim() : "";
      return titel ? { el, text: titel } : null;
    }

    // Zettel mit den Werten (html: Text mit HTML der Karte, sonst { text }); behaelter: wohin (auch die Wurzel selbst)
    zeigen(inhaltWert, ereignis, el, behaelter) {
      this.zettelZu(false);
      const pfad = ereignis && ereignis.composedPath ? ereignis.composedPath() : [];
      // Kind ohne eigenes Schatten-DOM (dort würde der Zettel nicht gezeigt), sonst die Wurzel selbst
      const ohne = (x) => x && x.nodeType === 1 && !x.shadowRoot && !/^(style|link|script|template)$/.test(x.localName);
      behaelter = behaelter
        || pfad.find((x) => x && x.localName === "ha-card" && this.wurzel.contains(x))
        || (el && el.closest && el.closest("ha-card"))
        || this.wurzel.querySelector("ha-card")
        || [...this.wurzel.children].find(ohne)
        || this.wurzel;
      const mass = behaelter.host || behaelter; // an der Wurzel selbst: an der Karte messen
      const z = document.createElement("div");
      z.className = "pebs-mk-zettel";
      z.setAttribute("role", "dialog");
      z.setAttribute("aria-label", "Werte");
      z.innerHTML = '<div class="pebs-mk-inhalt"></div><div class="pebs-mk-leiste">'
        + '<button type="button" class="pebs-mk-kopieren">Kopieren</button>'
        + '<button type="button" class="pebs-mk-zu" title="Schließen" aria-label="Schließen">✕</button></div>';
      const inhalt = z.firstElementChild;
      if (typeof inhaltWert === "string") inhalt.innerHTML = inhaltWert;
      else {
        inhalt.textContent = (inhaltWert && inhaltWert.text) || "";
        inhalt.classList.add("pebs-mk-text");
      }
      z.querySelector(".pebs-mk-kopieren").addEventListener("click", async (ev) => {
        ev.stopPropagation();
        const k = ev.currentTarget;
        const ok = await PebsMarkieren.kopieren(inhalt.innerText.trim());
        k.textContent = ok ? "✓ Kopiert" : "✗ Nicht kopiert";
        clearTimeout(k._uhr);
        k._uhr = setTimeout(() => { k.textContent = "Kopieren"; }, 1800);
      });
      z.querySelector(".pebs-mk-zu").addEventListener("click", (ev) => {
        ev.stopPropagation();
        this.zettelZu();
      });
      if (getComputedStyle(mass).position === "static") mass.style.position = "relative";
      behaelter.appendChild(z);
      this.zettelEl = z;
      PebsMarkieren.offen.add(this);
      if (this.tippsBlatt) this.tippsBlatt.disabled = false;
      this._legen(z, mass, ereignis, el);
    }

    _legen(z, b, e, el) {
      const er = el && el.getBoundingClientRect ? el.getBoundingClientRect() : b.getBoundingClientRect();
      const x = e && e.clientX ? e.clientX : er.left + er.width / 2;
      const y = e && e.clientY ? e.clientY : er.top + er.height / 2;
      const br = b.getBoundingClientRect();
      const ox = br.left + b.clientLeft;
      const oy = br.top + b.clientTop;
      const zb = z.offsetWidth;
      const zh = z.offsetHeight;
      const bb = b.clientWidth;
      const bh = b.clientHeight;
      const links = Math.max(4, Math.min(x - ox - zb / 2, bb - zb - 4));
      let oben = y - oy + 16;
      if (oben + zh > bh - 4 && y - oy - zh - 16 >= 4) oben = y - oy - zh - 16;
      const st = getComputedStyle(b);
      const schneidet = st.overflowX !== "visible" || st.overflowY !== "visible";
      if (schneidet && (oben + zh > bh - 2 || oben < 2 || zb > bb - 8)) {
        // Karte zu klein und schneidet ab: über allem am Bildschirm festmachen
        z.style.position = "fixed";
        const fl = Math.max(4, Math.min(x - zb / 2, window.innerWidth - zb - 4));
        const fo = y + 16 + zh > window.innerHeight - 4 ? Math.max(4, y - zh - 16) : y + 16;
        z.style.left = `${fl}px`;
        z.style.top = `${fo}px`;
        const ist = z.getBoundingClientRect(); // ein Vorfahr mit transform verschiebt „fixed“ – ausgleichen
        z.style.left = `${2 * fl - ist.left}px`;
        z.style.top = `${2 * fo - ist.top}px`;
        return;
      }
      z.style.left = `${links}px`;
      z.style.top = `${oben}px`;
    }

    zettelZu(nachholen = true) {
      if (this.zettelEl) this.zettelEl.remove();
      this.zettelEl = null;
      PebsMarkieren.offen.delete(this);
      if (this.tippsBlatt) this.tippsBlatt.disabled = true;
      if (nachholen) PebsMarkieren.spaeter();
    }

    static async kopieren(text) {
      try {
        if (navigator.clipboard && window.isSecureContext) {
          await navigator.clipboard.writeText(text);
          return true;
        }
      } catch (e) {
        /* weiter mit dem alten Weg */
      }
      const feld = document.createElement("textarea");
      feld.value = text;
      feld.setAttribute("readonly", "");
      feld.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;";
      document.body.appendChild(feld);
      feld.select();
      let ok = false;
      try {
        ok = document.execCommand("copy");
      } catch (e) {
        ok = false;
      }
      feld.remove();
      return ok;
    }

    static spaeter(ms = 150) {
      clearTimeout(PebsMarkieren.uhr);
      PebsMarkieren.uhr = setTimeout(() => [...PebsMarkieren.wartende].forEach((m) => m.nachholen()), ms);
    }

    static global() {
      if (PebsMarkieren.bereit || typeof document === "undefined" || typeof document.addEventListener !== "function") return;
      PebsMarkieren.bereit = true;
      document.addEventListener("selectionchange", () => PebsMarkieren.spaeter());
      window.addEventListener("pointerdown", (e) => {
        PebsMarkieren.unten = true;
        const pfad = e.composedPath();
        [...PebsMarkieren.offen].forEach((m) => {
          if (!pfad.includes(m.zettelEl)) m.zettelZu();
        });
        // Tipp außerhalb einer wartenden Karte beendet deren Markierung – wo nichts markierbar ist, hebt der Browser
        // sie sonst nicht auf und die Karte bliebe angehalten
        if (!e.button) {
          [...PebsMarkieren.wartende].forEach((m) => {
            if (!pfad.includes(m.wurzel.host) && m.markiert()) {
              try {
                document.getSelection().removeAllRanges();
              } catch (e2) {
                /* nichts */
              }
            }
          });
        }
      }, true);
      const hoch = () => {
        PebsMarkieren.unten = false;
        PebsMarkieren.spaeter(300);
      };
      window.addEventListener("pointerup", hoch, true);
      window.addEventListener("pointercancel", hoch, true);
      window.addEventListener("keydown", (e) => {
        if (e.key === "Escape") [...PebsMarkieren.offen].forEach((m) => m.zettelZu());
      }, true);
    }
  }
  PebsMarkieren.wartende = new Set();
  PebsMarkieren.offen = new Set();
  PebsMarkieren.unten = false;
  PebsMarkieren.LEER = { halten: () => false, zeigen() {}, zettelZu() {}, markiert: () => false };
  PebsMarkieren.STEUERUNG = "button, a[href], input, select, textarea, label, option, [role=tab], [role=link], [role=menuitem], "
    + "[role=option], [role=checkbox], [role=switch], [role=slider], [contenteditable]:not([contenteditable=false]), ha-icon-button, "
    + "ha-button, mwc-button, ha-switch, ha-checkbox, ha-radio, ha-select, ha-textfield, ha-slider, ha-formfield";
  PebsMarkieren.AKTION = `${PebsMarkieren.STEUERUNG}, summary, [role=button], [data-aktion], [data-action], [data-a], [data-tab], [data-pick], [onclick]`;
  PebsMarkieren.NICHT_MARKIERBAR = "button, label, select, option, [role=tab], [role=switch], [role=checkbox], [draggable=true], "
    + "ha-icon, ha-svg-icon, ha-state-icon, ha-icon-button, ha-button, mwc-button, ha-switch, ha-checkbox, ha-radio, ha-slider, ha-select";
  // ------------------------------------------------------------------ Ende „Markieren und kopieren“

  // ------------------------------------------------------------------ Auf- und Zuklappen (gleich in allen peBs-Karten)
  // Jeder aufklappbare Bereich (<details>) zeigt rechts in seiner Überschrift einen Doppelpfeil als Markierung: nach unten =
  // lässt sich aufklappen, nach oben = ist offen. Die ganze Zeile der Überschrift reagiert auf Tipp und Klick, ein Tipp auf
  // eine offene Überschrift klappt den Bereich wieder zu. Ist ein Bereich offen, steht an seinem Ende die Zeile „Zuklappen“
  // mit Doppelpfeil nach oben – auch sie reagiert auf ganzer Breite. Danach rollt die Überschrift wieder ins Bild, falls sie
  // nach oben hinausgeschoben war. Am Aufbau der Karte ändert sich nichts: Pfeil und Zeile unten sind reine Gestaltung
  // (::after), der Tipp auf die Zeile unten wird an der Wurzel abgefangen; die Karte erfährt das Zuklappen wie gewohnt über
  // „toggle“. Ausnehmen: <details data-pebs-klapp="aus"> (z. B. Menüs, die nur wie ein Aufklapp-Bereich gebaut sind).
  // Einbinden: PebsKlappen.anbinden(shadowRoot) – auch für Fenster mit eigener Wurzel; mehrfaches Anbinden schadet nicht.
  class PebsKlappen {
    static anbinden(wurzel) {
      if (!wurzel) return null;
      let k = PebsKlappen.gebunden.get(wurzel);
      if (!k) {
        k = new PebsKlappen(wurzel);
        PebsKlappen.gebunden.set(wurzel, k);
      }
      return k;
    }

    constructor(wurzel) {
      this.wurzel = wurzel;
      try {
        const blatt = new CSSStyleSheet();
        blatt.replaceSync(PebsKlappen.stil());
        wurzel.adoptedStyleSheets = [...(wurzel.adoptedStyleSheets || []), blatt];
      } catch (e) {
        return; // ältere Browser oder Tests ohne echtes DOM: ohne Pfeil und ohne Zeile unten
      }
      if (typeof wurzel.addEventListener !== "function") return;
      wurzel.addEventListener("click", (e) => this.klick(e));
    }

    // Ein Klick, der den Bereich selbst trifft (nicht seinen Inhalt), und zwar in der Zeile ganz unten
    klick(e) {
      const d = e.target;
      if (!d || d.localName !== "details" || !d.open || d.getAttribute("data-pebs-klapp") === "aus") return;
      if (!PebsKlappen.inZeileUnten(d, e.clientY)) return;
      e.preventDefault();
      d.open = false;
      const kopf = d.querySelector(":scope > summary") || d;
      const zeigen = () => {
        const r = kopf.getBoundingClientRect();
        const hoehe = window.innerHeight || document.documentElement.clientHeight;
        if (r.top < 64 || r.bottom > hoehe) kopf.scrollIntoView({ block: "center", behavior: "auto" });
      };
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(zeigen);
      else zeigen();
    }

    static inZeileUnten(d, y) {
      const r = d.getBoundingClientRect();
      let hoehe = 40, rand = 0;
      try {
        const zeile = getComputedStyle(d, "::after"), eigen = getComputedStyle(d);
        const px = (v) => parseFloat(v) || 0;
        hoehe = (px(zeile.height) || 20) + px(zeile.paddingTop) + px(zeile.paddingBottom) + px(zeile.borderTopWidth);
        rand = px(eigen.paddingBottom) + px(eigen.borderBottomWidth);
      } catch (e) {
        /* dann mit den üblichen Maßen */
      }
      return y >= r.bottom - rand - hoehe - 1 && y <= r.bottom;
    }

    static pfeil(pfad) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#8a8a8a" d="${pfad}"/></svg>`;
      return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
    }

    static stil() {
      const K = `details:not([data-pebs-klapp="aus"])`;
      const runter = PebsKlappen.pfeil("M16.59,5.59L18,7L12,13L6,7L7.41,5.59L12,10.17L16.59,5.59M16.59,11.59L18,13L12,19L6,13L7.41,11.59L12,16.17L16.59,11.59Z");
      const hoch = PebsKlappen.pfeil("M7.41,18.41L6,17L12,11L18,17L16.59,18.41L12,13.83L7.41,18.41M7.41,12.41L6,11L12,5L18,11L16.59,12.41L12,7.83L7.41,12.41Z");
      return `
        ${K} > summary { cursor: pointer; list-style: none; position: relative; box-sizing: border-box; padding-right: 30px;
          min-height: 28px; -webkit-tap-highlight-color: transparent; }
        ${K} > summary::-webkit-details-marker { display: none; }
        ${K} > summary::marker { content: ""; }
        ${K} > summary::after { content: ""; position: absolute; right: 4px; top: 50%; width: 22px; height: 22px;
          margin: -11px 0 0; padding: 0; border: 0; transform: none; background: ${runter} center / 22px 22px no-repeat; }
        ${K}[open] > summary::after { background-image: ${hoch}; }
        ${K}[open]::after { content: "Zuklappen"; display: block; box-sizing: content-box; height: 20px; line-height: 20px;
          margin: 8px 0 0; padding: 10px 30px 10px 4px; border-top: 1px solid var(--divider-color, rgba(127, 127, 127, 0.3));
          color: var(--secondary-text-color, #727272); font-size: 13px; font-weight: 400; text-align: left; cursor: pointer;
          background: ${hoch} right 4px center / 22px 22px no-repeat; -webkit-tap-highlight-color: transparent; }
      `;
    }
  }
  PebsKlappen.gebunden = new WeakMap();
  // ------------------------------------------------------------------ Ende „Auf- und Zuklappen“

  // ------------------------------------------------------------------ Fragezeichen und Zahnrad (gleich in allen peBs-Karten)
  // Über der Karte steht rechts außen eine schmale Zeile mit zwei Zeichen: Fragezeichen = Erklärungen (grün umrandet),
  // Zahnrad = Einstellungen (blau umrandet). Nur die Zeichen öffnen (nicht die Zeile, kein Pfeil nach unten); der Bereich
  // geht direkt darunter auf und schiebt die Karte nach unten. Oben und unten hat er je eine Zeile in der Rahmenfarbe mit
  // Pfeil nach oben, die auf ganzer Breite schließt. Die Erklärungen sind nach Abschnitten gegliedert (Balken über die
  // ganze Breite): „Zu den Einstellungen“ (nur solange sie offen sind), „Zum Reiter …“ (nur der gerade offene), „Allgemein“.
  // Muster: peBs FRITZ!Box-Infos 1.14.0 (Wünsche des Nutzers vom 30.12.2026); Stand des Bausteins: 30.12.2026.
  //
  // Einbinden (Karten, die alles neu zeichnen – shadowRoot.innerHTML = …):
  //   direkt nach dem Zeichnen, vor dem Anbinden der Klicks:
  //     PebsLeiste.zeichnen(this, { hilfe: () => [[titel, html], …], einst: () => html, geaendert: bool, neu: () => this._render() });
  //   hilfe  – Abschnitte der Erklärungen; leere fallen weg. Fehlt hilfe, gibt es kein Fragezeichen.
  //   einst  – eigene Einstellungen der Karte als HTML (wird in den blauen Bereich gesetzt). Fehlt einst, zeigt die Karte
  //            das Zahnrad nur, wenn „peBs Menü-Zahlen“ Schalter für sie hat (es fragt dann pebsEinstellungenPlatz() ab).
  //   einstHilfe – Erklärung zu den Einstellungen (HTML), steht bei offenen Einstellungen als erster Abschnitt.
  //   geaendert – oranger Punkt am Zahnrad (nicht gespeicherte Änderungen).
  //   schonen – true: Erklärungen und Einstellungen nur bei Änderung neu setzen, die Einstellungen nie, während darin
  //            getippt wird (für Karten, die nur Teile neu zeichnen und ihre Klicks an der Wurzel abfangen).
  //   neu    – zeichnet die Karte neu, wenn ein Bereich auf- oder zugeht. Fehlt neu (Karten, die ihr Gerüst nur einmal bauen),
  //            zeichnet nur der Baustein seine Zeile und Bereiche neu.
  //   In der Karte außerdem: pebsEinstellungenPlatz() { return PebsLeiste.platz(this); }
  // Der Baustein hält seine Zeile und die beiden Bereiche in einem eigenen Knoten und setzt ihn nach jedem Zeichnen wieder
  // an den Anfang – so überleben die Schalter von „peBs Menü-Zahlen“ das Neuzeichnen. Offen/zu merkt er sich selbst:
  // PebsLeiste.offen(karte, "einst" | "hilfe") und PebsLeiste.oeffnen(karte, name, auf = true, zeichnen = true).
  class PebsLeiste {
    static stand(karte) {
      return (karte._pl ||= { hilfe: false, einst: false, mz: 0, knoten: null, opt: {}, gebunden: false });
    }

    static offen(karte, name) { return !!PebsLeiste.stand(karte)[name === "hilfe" ? "hilfe" : "einst"]; }

    static oeffnen(karte, name, auf = true, zeichnen = true) {
      const p = PebsLeiste.stand(karte), n = name === "hilfe" ? "hilfe" : "einst";
      if (p[n] === !!auf) return;
      p[n] = !!auf;
      if (!zeichnen) return;
      if (typeof p.opt.neu === "function") p.opt.neu(); else PebsLeiste.zeichnen(karte, p.opt); // ohne „neu“ zeichnet nur der Baustein neu
    }

    // Für „peBs Menü-Zahlen“ (ab 2.14.0): Platz für seine Schalter, solange die Einstellungen offen sind
    static platz(karte) {
      const p = PebsLeiste.stand(karte), neu = !PebsLeiste.mzDa(p);
      p.mz = Date.now();
      if (neu && p.knoten) PebsLeiste.leiste(karte); // jetzt ist bekannt, dass es Schalter gibt: Zahnrad zeigen
      return p.einst && p.knoten ? p.knoten.querySelector("#pl-mz") : null;
    }

    static mzDa(p) { return Date.now() - p.mz < 20000; }

    static esc(s) { return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

    static bauen(karte) {
      const p = PebsLeiste.stand(karte);
      if (p.knoten) return p.knoten;
      const k = p.knoten = document.createElement("div");
      k.id = "pl";
      const zu = (name, icon, text) => `<div id="pl-${name}" class="pl pl-${name}" hidden><button type="button" class="pl-zu" data-pl="${name}-zu" title="${text} schließen"><ha-icon icon="${icon}"></ha-icon><span>${text}</span><i class="pl-version"></i><b>▴</b></button><div id="pl-${name}-inhalt" class="pl-inhalt"></div>${name === "einst" ? `<div id="pl-mz" class="pl-inhalt pl-mz"></div>` : ""}<button type="button" class="pl-zu unten" data-pl="${name}-zu" data-unten="1" title="${text} schließen"><b>▴</b>${text} schließen</button></div>`;
      k.innerHTML = `<style>${PebsLeiste.stil()}</style><div id="pl-leiste"></div>${zu("hilfe", "mdi:help-circle-outline", "Erklärungen")}${zu("einst", "mdi:cog-outline", "Einstellungen")}`;
      return k;
    }

    static binden(karte) {
      const p = PebsLeiste.stand(karte), w = karte.shadowRoot;
      if (p.gebunden || !w || typeof w.addEventListener !== "function") return;
      p.gebunden = true;
      w.addEventListener("click", (ev) => {
        const el = (ev.composedPath?.() || []).find((x) => x?.dataset?.pl);
        if (!el || !p.knoten?.contains(el)) return;
        ev.stopPropagation();
        const a = el.dataset.pl;
        if (a === "hilfe") PebsLeiste.oeffnen(karte, "hilfe", !p.hilfe);
        else if (a === "einst") PebsLeiste.oeffnen(karte, "einst", !p.einst);
        else if (a === "hilfe-zu" || a === "einst-zu") {
          PebsLeiste.oeffnen(karte, a.startsWith("hilfe") ? "hilfe" : "einst", false);
          // unten geschlossen: die Zeile mit den Zeichen wieder ins Bild holen (nur so weit wie nötig)
          if (el.dataset.unten) {
            const z = p.knoten.querySelector("#pl-leiste");
            if (typeof PebsPosition !== "undefined" && PebsPosition.zeigen) PebsPosition.zeigen(z);
          }
        }
      }, true);
    }

    static leiste(karte) {
      const p = PebsLeiste.stand(karte), o = p.opt, ziel = p.knoten.querySelector("#pl-leiste");
      const mitHilfe = typeof o.hilfe === "function", mitEinst = typeof o.einst === "function" || PebsLeiste.mzDa(p);
      if (!mitEinst && p.einst) p.einst = false;
      const html = !mitHilfe && !mitEinst ? "" : `<div class="pl-leiste">${mitHilfe ? `<button type="button" class="pl-knopf pl-k-hilfe${p.hilfe ? " an" : ""}" data-pl="hilfe" aria-expanded="${p.hilfe}" aria-label="Erklärungen" title="Erklärungen zu dem, was gerade offen ist"><ha-icon icon="mdi:help-circle-outline"></ha-icon></button>` : ""}${mitEinst ? `<button type="button" class="pl-knopf pl-k-einst${p.einst ? " an" : ""}" data-pl="einst" aria-expanded="${p.einst}" aria-label="Einstellungen" title="Einstellungen${o.geaendert ? " – nicht gespeicherte Änderungen" : ""}"><ha-icon icon="mdi:cog-outline"></ha-icon>${o.geaendert ? `<span class="pl-punkt">•</span>` : ""}</button>` : ""}</div>`;
      if (p.leisteHtml !== html) { ziel.innerHTML = html; p.leisteHtml = html; }
    }

    static zeichnen(karte, opt = {}) {
      const w = karte.shadowRoot;
      if (!w || typeof document === "undefined" || typeof w.insertBefore !== "function") return; // Tests ohne echtes DOM: ohne Zeile
      const p = PebsLeiste.stand(karte);
      p.opt = opt;
      const k = PebsLeiste.bauen(karte);
      PebsLeiste.binden(karte);
      if (w.firstChild !== k) w.insertBefore(k, w.firstChild);
      // Versionsnummer der Karte rechts in der Kopfzeile beider Bereiche (opt.version), statt unten in den Erklärungen
      k.querySelectorAll(".pl-version").forEach((v) => { const nr = opt.version || karte.pebsVersion; const s = nr ? `Version ${nr}` : ""; if (v.textContent !== s) v.textContent = s; });
      PebsLeiste.leiste(karte);
      const teil = (titel, html) => (html ? `<div class="pl-teil"><div class="pl-titel">${titel}</div>${html}</div>` : "");
      const hilfe = k.querySelector("#pl-hilfe"), einst = k.querySelector("#pl-einst");
      // zuerst die Einstellungen: Ihre Erklärung („Zu den Einstellungen“) kann dabei erst entstehen
      einst.hidden = !p.einst;
      const eigen = p.einst && typeof opt.einst === "function" ? opt.einst() || "" : "";
      const ziel = k.querySelector("#pl-einst-inhalt");
      // schonen: Bereich nur bei Änderung neu setzen und nie, während darin getippt wird (Karten, die nur Teile neu zeichnen)
      const aktiv = w.activeElement, tippt = opt.schonen && aktiv && ziel.contains(aktiv) && /^(INPUT|TEXTAREA|SELECT)$/.test(aktiv.tagName);
      if (!(opt.schonen && (tippt || p.einstHtml === eigen))) { ziel.innerHTML = eigen; p.einstHtml = eigen; }
      ziel.hidden = !eigen;
      const hilfeAuf = p.hilfe && typeof opt.hilfe === "function";
      hilfe.hidden = !hilfeAuf;
      const hilfeHtml = hilfeAuf
        ? (p.einst && opt.einstHilfe ? teil("Zu den Einstellungen", typeof opt.einstHilfe === "function" ? opt.einstHilfe() : opt.einstHilfe) : "")
          + (opt.hilfe() || []).filter(Boolean).map(([t, h]) => teil(t, h)).join("")
        : "";
      // schonen: Aufgeklapptes bleibt offen, solange sich der Text nicht ändert
      if (!(opt.schonen && p.hilfeHtml === hilfeHtml)) { k.querySelector("#pl-hilfe-inhalt").innerHTML = hilfeHtml; p.hilfeHtml = hilfeHtml; }
    }

    static stil() {
      const grund = "var(--card-background-color, var(--ha-card-background, #fff))";
      return `
        #pl { display: block; color: var(--primary-text-color); font-size: 14px; }
        .pl-leiste { display: flex; justify-content: flex-end; align-items: center; gap: 2px; min-height: 32px; padding: 0 8px; }
        .pl-knopf { position: relative; flex: none; display: flex; align-items: center; justify-content: center; width: 40px; height: 32px; padding: 0; border: 0; border-radius: 8px; background: none; color: var(--secondary-text-color); cursor: pointer; --mdc-icon-size: 20px; }
        .pl-knopf:hover, .pl-knopf:focus-visible { color: var(--primary-color); background: color-mix(in srgb, var(--primary-color) 10%, transparent); outline: none; }
        .pl-knopf.pl-k-einst.an { color: #1976d2; } .pl-knopf.pl-k-hilfe.an { color: var(--success-color, #43a047); }
        .pl-punkt { position: absolute; top: -2px; right: 4px; font-size: 20px; line-height: 1; color: var(--accent-color, #ff9800); }
        .pl { --pl-farbe: #1976d2; --pl-grund: color-mix(in srgb, var(--primary-text-color) 7%, ${grund}); --pl-kopf: color-mix(in srgb, var(--primary-text-color) 28%, ${grund});
          margin: 0 8px 8px; border: 2px solid var(--pl-farbe); border-radius: 12px; overflow: hidden; background: var(--pl-grund); color: var(--primary-text-color); }
        .pl[hidden], .pl-inhalt[hidden] { display: none; }
        .pl-hilfe { --pl-farbe: var(--success-color, #43a047); --pl-grund: color-mix(in srgb, var(--success-color, #43a047) 9%, ${grund}); --pl-kopf: color-mix(in srgb, var(--success-color, #43a047) 46%, ${grund}); }
        .pl-zu { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 26px; margin: 0; padding: 2px 12px; border: 0; border-radius: 0; background: var(--pl-farbe); font: inherit; font-size: 13px; font-weight: 600; color: #fff; cursor: pointer; text-align: left; --mdc-icon-size: 16px; }
        .pl-zu span { flex: 1; min-width: 0; } .pl-zu .pl-version { flex: none; font-style: normal; font-weight: 400; font-size: 12px; opacity: .9; } .pl-zu b { flex: none; font-size: 13px; padding: 0 6px; }
        .pl-zu.unten { justify-content: center; font-weight: 500; } .pl-zu.unten b { padding: 0 6px 0 0; }
        .pl-inhalt { padding: 6px 12px 8px; } .pl-mz:empty { display: none; } .pl-inhalt:not([hidden]) + .pl-mz { border-top: 1px solid var(--divider-color); }
        .pl-titel { margin: 10px -12px 4px; padding: 6px 12px; background: var(--pl-kopf); font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: var(--primary-text-color); }
        .pl-hilfe .pl-inhalt { padding-top: 0; } .pl-hilfe .pl-teil:first-child > .pl-titel { margin-top: 0; }
        .pl-einst #pl-einst-inhalt h3, .pl-einst #pl-einst-inhalt h4 { margin: 14px -12px 8px; padding: 6px 12px; background: var(--pl-kopf); font-size: 13.5px; font-weight: 700; display: flex; align-items: center; gap: 6px; }
        .pl-einst #pl-einst-inhalt > :first-child > h4:first-child, .pl-einst #pl-einst-inhalt > h4:first-child { margin-top: -6px; }
        /* Einstellungen, die die Karte bisher als eigenen Kasten (.einst) in sich zeigte: ohne dessen Rahmen */
        #pl .pl-einst .einst { border: 0; border-radius: 0; padding: 0; margin: 0; background: none; }
        /* Einstellungen, die die Karte bisher als Fenster (.dialog) zeigte: hier ohne Kasten, Schatten und feste Breite */
        #pl .pl-einst .dialog { position: static; width: auto; max-width: none; max-height: none; margin: 0; padding: 0; border: 0; border-radius: 0; box-shadow: none; background: none; overflow: visible; transform: none; animation: none; }
        /* … oder als Kasten in der Kopfzeile (.panel.settings mit eigener Überschrift .p-title) */
        #pl .pl-einst .panel { max-width: none; margin: 0; padding: 0; border: 0; border-radius: 0; box-shadow: none; background: none; }
        #pl .pl-einst .panel > .p-title:first-child { display: none; }
        /* Erklärungen als Zeilen – gleich, wie die Karte ihre zugeklappten Erklärungen baut (details.pebs-hilfe, .hilfe, .erkl …) */
        #pl .pl-hilfe details { margin: 0; padding: 0; border: 0; border-radius: 0; background: none; box-shadow: none; }
        #pl .pl-hilfe details + details { border-top: 1px solid color-mix(in srgb, var(--pl-farbe) 18%, transparent); }
        #pl .pl-hilfe details > summary { display: flex; align-items: center; gap: 6px; margin: 0; padding: 8px 0; font-size: 14px; font-weight: 400; color: var(--primary-text-color); cursor: pointer; list-style: none; }
        #pl .pl-hilfe details > summary::-webkit-details-marker { display: none; }
        #pl .pl-hilfe details > summary ha-icon { --mdc-icon-size: 18px; flex: none; color: var(--secondary-text-color); transform: none; }
        #pl .pl-hilfe details > summary .pebs-hilfe-pfeil, #pl .pl-hilfe details > summary .pfeil, #pl .pl-hilfe details > summary ha-icon[icon^="mdi:chevron"] { display: none; }
        #pl .pl-hilfe details > :not(summary) { font-size: 13.5px; line-height: 1.45; color: var(--primary-text-color); }
        #pl .pl-hilfe details ul { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 5px; }
        #pl .pl-hilfe details p { margin: 6px 0 0; }
        /* Aufklappbare Zeilen hinterlegt: zugeklappt grau, aufgeklappt oben und unten in der Farbe des Bereichs (hellgrün bzw. hellblau) */
        .pl { --pl-zeile: color-mix(in srgb, var(--primary-text-color) 9%, var(--pl-grund)); --pl-zeile-offen: color-mix(in srgb, var(--pl-farbe) 26%, var(--pl-grund)); }
        #pl .pl details > summary { background-color: var(--pl-zeile); }
        #pl .pl details[open] > summary, #pl .pl details[open]::after { background-color: var(--pl-zeile-offen); }
        #pl .pl details[open]::after { border-top: 0; color: var(--primary-text-color); }
        #pl .pl-hilfe details > summary { margin: 0 -12px; padding: 4px 42px 4px 12px; min-height: 0; }
        #pl .pl-hilfe details > summary::after { right: 12px; }
        #pl .pl-hilfe details[open]::after { margin: 10px -12px 0; padding: 2px 42px 2px 12px; background-position: right 12px center; }
        #pl .pl-einst details[open]::after { padding-top: 2px; padding-bottom: 2px; }
        /* Keine feinen Trennlinien zwischen den Abschnitten der Einstellungen: Die Überschriften-Balken trennen schon */
        #pl .pl-einst #pl-einst-inhalt section { border-top: 0; border-bottom: 0; margin: 0; padding: 0; }
        /* Kein Leerraum vor den Überschriften-Balken: oben direkt unter der Kopfzeile, dazwischen nur 6 px Luft zum Inhalt davor */
        #pl .pl-einst .pl-inhalt { padding-top: 0; }
        #pl .pl-einst #pl-einst-inhalt h3, #pl .pl-einst #pl-einst-inhalt h4 { margin-top: 6px; }
        #pl .pl-einst #pl-einst-inhalt > :first-child > h3:first-child, #pl .pl-einst #pl-einst-inhalt > :first-child > h4:first-child, #pl .pl-einst #pl-einst-inhalt > h3:first-child, #pl .pl-einst #pl-einst-inhalt > h4:first-child { margin-top: 0; }
        #pl .pl-einst #pl-einst-inhalt section > :last-child { margin-bottom: 0; }
        #pl .pl-einst #pl-einst-inhalt hr { display: none; }
        #pl .pl-hilfe details > :not(summary) { margin-top: 8px; }
        @media print { #pl { display: none; } }
      `;
    }
  }
  // ------------------------------------------------------------------ Ende „Fragezeichen und Zahnrad“

  class PebsJahresbilanzCard extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: "open" });
      PebsKlappen.anbinden(this.shadowRoot); // Doppelpfeil und „Zuklappen“ an jeder aufklappbaren Zeile
      PebsPosition.anbinden(this.shadowRoot); // Angetipptes bleibt beim Neuzeichnen an seiner Stelle
      this._mk = new PebsMarkieren(this.shadowRoot, { aktionen: "[data-akt]" }); // Texte und Zahlen markieren und kopieren
      PebsAktualisieren.anbinden(this.shadowRoot); // animierter Aktualisieren-Knopf
      this._ui = null;
      this._sichtbar = false;
      this.shadowRoot.addEventListener("click", (ev) => this._klick(ev));
      this.shadowRoot.addEventListener("change", (ev) => this._aenderung(ev));
    }

    static getConfigForm() {
      const ent = { entity: { multiple: true, filter: [{ domain: "sensor" }] } };
      return {
        schema: [
          { name: "titel", selector: { text: {} } },
          {
            type: "grid",
            name: "",
            schema: [
              {
                name: "zeitraum",
                selector: {
                  select: {
                    mode: "dropdown",
                    options: [
                      { value: "12m", label: "Letzte 12 Monate" },
                      { value: "jahr", label: "Laufendes Jahr" },
                      { value: "vorjahr", label: "Vorjahr" },
                      { value: "zuletzt", label: "Zuletzt gewählt" },
                    ],
                  },
                },
              },
              {
                name: "sortierung",
                selector: {
                  select: {
                    mode: "dropdown",
                    options: [
                      { value: "verbrauch", label: "Nach Verbrauch" },
                      { value: "liste", label: "Wie in der Geräteliste" },
                    ],
                  },
                },
              },
            ],
          },
          {
            type: "expandable",
            name: "hauszaehler",
            flatten: true,
            title: "Hauszähler (leer = aus dem Energie-Dashboard)",
            schema: [
              { name: "plus", selector: ent },
              { name: "minus", selector: ent },
              { name: "netz", selector: ent },
              { name: "akku", selector: ent },
              { name: "akku_laden", selector: ent },
              { name: "einspeisung", selector: ent },
              { name: "referenz", selector: { object: {} } },
            ],
          },
          {
            type: "expandable",
            name: "weiteres",
            flatten: true,
            title: "Preise, Grundlast, Geräte",
            schema: [
              { name: "preise", selector: { object: {} } },
              { name: "akku_verluste", selector: { text: {} } },
              { name: "grundlast_nacht", selector: { text: {} } },
              { name: "hochrechnen", selector: { object: {} } },
              { name: "geraete", selector: { object: {} } },
            ],
          },
        ],
        computeLabel: (s) => LABELS[s.name] || undefined,
      };
    }

    static getStubConfig() {
      return { zeitraum: "12m" };
    }

    setConfig(config) {
      if (!config || typeof config !== "object") throw new Error("Ungültige Konfiguration");
      if (config.geraete !== undefined && config.geraete !== null && !Array.isArray(config.geraete)) {
        throw new Error("„geraete“ muss eine Liste sein");
      }
      const neu = normKonfig(config);
      const schluessel = JSON.stringify([neu.plus, neu.minus, neu.netz, neu.akku, neu.akku_laden, neu.einspeisung, neu.geraete, neu.referenz, neu.referenz_bis]);
      const datenNeu = schluessel !== this._datenSchluessel;
      this._cfg = neu;
      this._datenSchluessel = schluessel;
      this._bildKonfig = fnv(JSON.stringify(neu));
      this._ladeUi();
      if (datenNeu) {
        this._eff = null;
        this._prep = null;
        this._erg = null;
        this._geladenUm = 0;
        this._erfolgUm = 0;
        this._geladenFuer = "";
      }
      if (this._hass) this._vielleichtLaden();
      this._render();
    }

    set hass(hass) {
      const alt = this._hass;
      this._hass = hass;
      if (!alt) {
        this._vielleichtLaden();
        return;
      }
      // Preise geändert? Dann neu rechnen (billig)
      if (this._prep && this._preisEntitaeten && this._preisEntitaeten.some((e) => alt.states[e] !== hass.states[e])) {
        this._auswerten();
        this._render();
      }
      this._vielleichtLaden();
    }

    get hass() {
      return this._hass;
    }

    connectedCallback() {
      if (!this._io && typeof IntersectionObserver !== "undefined") {
        this._io = new IntersectionObserver(
          (eintraege) => {
            if (eintraege.some((e) => e.isIntersecting)) {
              this._sichtbar = true;
              this._vielleichtLaden();
            }
          },
          { rootMargin: "300px" }
        );
        this._io.observe(this);
      } else if (!this._io) {
        this._sichtbar = true;
      }
      if (!this._ro && typeof ResizeObserver !== "undefined") {
        this._ro = new ResizeObserver(() => this._breite());
        this._ro.observe(this);
      }
      this._render();
      this._vielleichtLaden();
    }

    disconnectedCallback() {
      if (this._io) {
        this._io.disconnect();
        this._io = null;
      }
      if (this._ro) {
        this._ro.disconnect();
        this._ro = null;
      }
    }

    getCardSize() {
      return 12;
    }

    getGridOptions() {
      return { columns: "full", rows: "auto", min_columns: 6 };
    }

    /* ---------------- Zustand der Oberfläche ---------------- */
    _speicherSchluessel() {
      const c = this._cfg;
      const id = c.speicher_id || `${typeof location !== "undefined" ? location.pathname : ""}|${c.titel}`;
      return `pebs-jahresbilanz:${id}`;
    }

    _ladeUi() {
      let gespeichert = {};
      try {
        gespeichert = JSON.parse(localStorage.getItem(this._speicherSchluessel()) || "{}") || {};
      } catch (e) {
        gespeichert = {};
      }
      // Startzeitraum: fest aus der Konfiguration oder der zuletzt gewählte;
      // ein erneutes setConfig mit gleicher Einstellung behält die aktuelle Auswahl
      const einstellung = this._cfg.zeitraum;
      const start = einstellung === "zuletzt" ? (ZEITRAEUME.includes(gespeichert.zeitraum) ? gespeichert.zeitraum : "12m") : einstellung;
      const behalten = this._ui && this._startEinstellung === einstellung && ZEITRAEUME.includes(this._ui.zeitraum);
      this._startEinstellung = einstellung;
      this._ui = {
        zeitraum: behalten ? this._ui.zeitraum : start,
        aus: new Set(Array.isArray(gespeichert.aus) ? gespeichert.aus : []),
        hoch: gespeichert.hoch && typeof gespeichert.hoch === "object" ? gespeichert.hoch : {},
        beginn: gespeichert.beginn && typeof gespeichert.beginn === "object" ? gespeichert.beginn : {},
        offen: null,
      };
    }

    _speichereUi() {
      try {
        const u = this._ui;
        localStorage.setItem(
          this._speicherSchluessel(),
          JSON.stringify({ zeitraum: u.zeitraum, aus: [...u.aus], hoch: u.hoch, beginn: u.beginn })
        );
      } catch (e) {
        /* privat oder voll – dann eben nur bis zum Neuladen */
      }
    }

    /* ---------------- Letztes Ergebnis als Bild ---------------- */
    // Beim Öffnen sofort das zuletzt berechnete Ergebnis zeigen, während im Hintergrund neu geladen wird
    _bildSchluessel(zeitraum) {
      return `${this._speicherSchluessel()}|bild|${zeitraum}`;
    }

    _bildLesen() {
      try {
        const b = JSON.parse(localStorage.getItem(this._bildSchluessel(this._ui.zeitraum)) || "null");
        if (b && b.v === VERSION && b.k === this._bildKonfig && typeof b.html === "string") return b;
      } catch (e) {
        /* nichts gespeichert */
      }
      return null;
    }

    _bildSpeichern() {
      if (!this._erg || !this._prep || this._laedt || this._fehler) return;
      const offen = this._ui.offen;
      this._ui.offen = null;
      let html;
      try {
        html = this._htmlInhalt();
      } finally {
        this._ui.offen = offen;
      }
      const schluessel = this._bildSchluessel(this._ui.zeitraum);
      if (html.length > 400000 || this._bildZuletzt === schluessel + html) return;
      try {
        localStorage.setItem(schluessel, JSON.stringify({ v: VERSION, k: this._bildKonfig, t: this._geladenUm || Date.now(), html }));
        this._bildZuletzt = schluessel + html;
      } catch (e) {
        /* Speicher voll oder privat – dann eben ohne Bild */
      }
    }

    /* ---------------- Laden ---------------- */
    _vielleichtLaden() {
      if (this._laedt) return this._ladeLauf;
      if (!this._hass || !this._cfg || !this._sichtbar) return null;
      const fuer = `${this._datenSchluessel}|${this._ui.zeitraum}`;
      const alt = Date.now() - (this._geladenUm || 0) > 3600000;
      if (this._prep && this._geladenFuer === fuer && !alt) return null;
      if (this._fehler && this._geladenFuer === fuer && !alt) return null;
      this._ladeLauf = this._lade(fuer);
      return this._ladeLauf;
    }

    // Knopf ⟳: neu holen (abgeschlossene Monate kommen weiter aus dem Zwischenspeicher) und warten, bis alles gerechnet
    // ist. Antwort für PebsAktualisieren: true = aktualisiert, Text = nicht aktualisiert mit Grund.
    async _aktualisieren() {
      if (!this._laedt) {
        this._geladenUm = 0;
        this._eff = null;
        this._sichtbar = true; // wer drückt, sieht die Karte
      }
      let lauf = this._vielleichtLaden();
      while (lauf) {
        await lauf;
        lauf = this._laedt ? this._ladeLauf : null; // Zeitraum während des Ladens gewechselt: auch das abwarten
      }
      if (!this._hass) return "Home Assistant ist noch nicht verbunden.";
      return this._fehler ? String(this._fehler) : true;
    }

    async _effektiv() {
      if (this._eff) return this._eff;
      const c = this._cfg;
      const hass = this._hass;
      let prefs = null;
      const braucht = !c.plus.length || !c.geraete || c.preise.netz === undefined || c.preise.pv === undefined;
      if (braucht) {
        try {
          prefs = await hass.callWS({ type: "energy/get_prefs" });
        } catch (e) {
          prefs = null;
        }
      }
      const q = {
        plus: [...c.plus],
        minus: [...c.minus],
        netz: [...c.netz],
        akku: [...c.akku],
        akkuLaden: [...c.akku_laden],
        einspeisung: [...c.einspeisung],
        referenz: { ...c.referenz },
      };
      let preisNetz = c.preise.netz;
      let preisPv = c.preise.pv;
      const gridVon = [];
      const gridNach = [];
      const solar = [];
      const akkuVon = [];
      const akkuNach = [];
      if (prefs && Array.isArray(prefs.energy_sources)) {
        for (const s of prefs.energy_sources) {
          if (s.type === "grid") {
            if (s.stat_energy_from) gridVon.push(s.stat_energy_from);
            if (s.stat_energy_to) gridNach.push(s.stat_energy_to);
            if (preisNetz === undefined) preisNetz = s.entity_energy_price || (s.number_energy_price ?? undefined);
            if (preisPv === undefined) preisPv = s.entity_energy_price_export || (s.number_energy_price_export ?? undefined);
            for (const f of s.flow_from || []) {
              gridVon.push(f.stat_energy_from);
              if (preisNetz === undefined) preisNetz = f.entity_energy_price || (f.number_energy_price ?? undefined);
            }
            for (const f of s.flow_to || []) {
              gridNach.push(f.stat_energy_to);
              if (preisPv === undefined) preisPv = f.entity_energy_price || (f.number_energy_price ?? undefined);
            }
          } else if (s.type === "solar" && s.stat_energy_from) solar.push(s.stat_energy_from);
          else if (s.type === "battery") {
            if (s.stat_energy_from) akkuVon.push(s.stat_energy_from);
            if (s.stat_energy_to) akkuNach.push(s.stat_energy_to);
          }
        }
      }
      if (!q.plus.length) {
        q.plus = [...gridVon, ...solar, ...akkuVon];
        q.minus = [...gridNach, ...akkuNach];
        if (!q.akku.length) q.akku = [...akkuVon];
        if (!q.akkuLaden.length) q.akkuLaden = [...akkuNach];
      }
      if (!q.netz.length) q.netz = gridVon.length ? [...gridVon] : q.plus.slice(0, 1);
      if (!q.einspeisung.length) q.einspeisung = gridNach.length ? [...gridNach] : [];
      if (!q.plus.length) throw new Error("Keine Hauszähler gefunden – bitte „plus“ und „minus“ angeben oder das Energie-Dashboard einrichten.");

      const roheGeraete = c.geraete
        ? c.geraete
        : ((prefs && prefs.device_consumption) || []).map((d) => ({
            name: d.name,
            entity: d.stat_consumption,
            teil_von: d.included_in_stat,
          }));
      const anzeigeName = (id) => {
        const st = hass.states[id];
        return (st && st.attributes && st.attributes.friendly_name) || id;
      };
      const geraete = [];
      roheGeraete.forEach((r, idx) => {
        if (!r) return;
        const stats = liste(r.entity || r.entities || r.stat_consumption);
        if (!stats.length) return;
        geraete.push({
          id: stats[0],
          name: String(r.name || "").trim() || anzeigeName(stats[0]),
          stats,
          teilVonRoh: r.teil_von || r.included_in_stat || null,
          hochrechnen: r.hochrechnen,
          reihenfolge: idx,
        });
      });
      for (const g of geraete) {
        if (!g.teilVonRoh) continue;
        const ziel = geraete.find((x) => x !== g && (x.stats.includes(g.teilVonRoh) || x.name === g.teilVonRoh));
        g.teilVon = ziel ? ziel.id : null;
      }
      this._eff = { quellen: q, geraete, preisNetz, preisPv, preisAkku: c.preise.akku !== undefined ? c.preise.akku : preisPv };
      return this._eff;
    }

    async _lade(fuer) {
      this._laedt = true;
      this._fehler = null;
      this._fortschritt = { fertig: 0, gesamt: 0 };
      this._render();
      try {
        const eff = await this._effektiv();
        const hass = this._hass;
        const tz = zeitzone(hass.config && hass.config.time_zone);
        const zr = berechneZeitraum(this._ui.zeitraum, tz, Date.now());
        const q = eff.quellen;
        const hausIds = new Set([...q.plus, ...q.minus, ...q.netz, ...q.akku, ...q.akkuLaden, ...q.einspeisung]);
        const refPaare = Object.entries(q.referenz || {}).filter(([a, b]) => hausIds.has(a) && b && b !== a);
        const ids = [...new Set([...hausIds, ...eff.geraete.flatMap((g) => g.stats)])];
        const refIds = [...new Set(refPaare.map(([, b]) => b))];
        const reihen = {};
        for (const id of ids) reihen[id] = new Float64Array(zr.n).fill(NaN);
        const staende = {};
        for (const id of refIds) staende[id] = new Float64Array(zr.n).fill(NaN);
        const monate = monatsListe(zr, tz);
        this._fortschritt = { fertig: 0, gesamt: monate.length };
        if (!this._erg) this._render();
        const holen = async (anfrage) => {
          try {
            return await hass.callWS(anfrage);
          } catch (e) {
            await new Promise((r) => setTimeout(r, 1500));
            return hass.callWS(anfrage);
          }
        };
        const db = typeof indexedDB !== "undefined" ? await idbOeffnen() : null;
        const jetzt = Date.now();
        const zeitMs = (s) => (typeof s === "number" ? s : Date.parse(s));
        const eintragen = (ziel, id, startMs, wert) => {
          const i = Math.round((startMs - zr.start) / STUNDE);
          if (i >= 0 && i < zr.n) ziel[id][i] = wert;
        };
        // Stundenwerte eines Monats: Änderungen (Zähler) oder Zählerstände (Referenz).
        // Abgeschlossene Monate kommen ganz aus dem Zwischenspeicher, der laufende Monat bis
        // zum Beginn von gestern – geholt wird nur der Rest (meist ein bis zwei Tage).
        const heute = tz.teile(jetzt);
        const sicherBis = tz.utc(heute.y, heute.m, heute.d - 1);
        const ladeMonat = async (mo, liste, typ, ziel) => {
          if (!liste.length) return;
          const fertigerMonat = mo.ende <= jetzt - 86400000;
          const bis = fertigerMonat ? mo.ende : Math.min(mo.ende, zr.ende);
          if (bis <= mo.start) return;
          const voll = (id) => (typ === "change" ? `${id}|${mo.start}` : `${id}|${typ}|${mo.start}`);
          const teil = (id) => `${voll(id)}|teil`;
          const wert = (x) => (typ === "change" ? (x == null ? 0 : x) : x == null ? NaN : x);
          const roh = (r) => (r[typ] == null ? (typ === "change" ? 0 : null) : r[typ]);
          // was schon da ist: ganzer Monat oder Teil bis „bis“
          const vorhanden = {};
          if (db) {
            const cache = await idbLesen(db, fertigerMonat ? [...liste.map(voll), ...liste.map(teil)] : liste.map(teil));
            for (const id of liste) {
              const ganz = fertigerMonat ? cache[voll(id)] : null;
              if (ganz && ganz.v === CACHE_VERSION) {
                vorhanden[id] = { t: ganz.t, c: ganz.c, bis: mo.ende, ganz: true };
                continue;
              }
              const e = cache[teil(id)];
              if (e && e.v === CACHE_VERSION && e.bis > mo.start) vorhanden[id] = { t: e.t, c: e.c, bis: e.bis };
            }
          }
          // den Rest holen – Statistiken mit gleichem Beginn in einer Anfrage
          const gruppen = new Map();
          for (const id of liste) {
            const ab = vorhanden[id] ? Math.min(vorhanden[id].bis, bis) : mo.start;
            if (ab >= bis) continue;
            if (!gruppen.has(ab)) gruppen.set(ab, []);
            gruppen.get(ab).push(id);
          }
          const geholt = {};
          for (const [ab, gruppe] of gruppen) {
            const antwort = await holen({
              type: "recorder/statistics_during_period",
              start_time: new Date(ab).toISOString(),
              end_time: new Date(bis).toISOString(),
              statistic_ids: gruppe,
              period: "hour",
              types: [typ],
              units: { energy: "kWh" },
            });
            for (const id of gruppe) geholt[id] = (antwort && antwort[id]) || [];
          }
          // zusammenführen, eintragen und für das nächste Mal ablegen
          const schreiben = [];
          for (const id of liste) {
            const v = vorhanden[id];
            const grenze = v ? Math.min(v.bis, bis) : mo.start;
            const t = [];
            const c = [];
            if (v) {
              for (let k = 0; k < v.t.length; k++) {
                if (mo.start + v.t[k] * STUNDE < grenze) {
                  t.push(v.t[k]);
                  c.push(v.c[k]);
                }
              }
            }
            for (const r of geholt[id] || []) {
              const ms = zeitMs(r.start);
              if (ms < grenze) continue;
              t.push(Math.round((ms - mo.start) / STUNDE));
              c.push(roh(r));
            }
            for (let k = 0; k < t.length; k++) eintragen(ziel, id, mo.start + t[k] * STUNDE, wert(c[k]));
            if (!db) continue;
            if (fertigerMonat) {
              if (!(v && v.ganz)) schreiben.push([voll(id), { v: CACHE_VERSION, t, c }]);
            } else {
              const ablegenBis = Math.min(sicherBis, mo.ende);
              if (ablegenBis > mo.start && (!v || v.bis < ablegenBis)) {
                const tt = [];
                const cc = [];
                for (let k = 0; k < t.length; k++) {
                  if (mo.start + t[k] * STUNDE < ablegenBis) {
                    tt.push(t[k]);
                    cc.push(c[k]);
                  }
                }
                schreiben.push([teil(id), { v: CACHE_VERSION, bis: ablegenBis, t: tt, c: cc }]);
              }
            }
          }
          if (schreiben.length) await idbSchreiben(db, schreiben);
        };
        const aufgaben = monate.map((mo) => async () => {
          await ladeMonat(mo, ids, "change", reihen);
          await ladeMonat(mo, refIds, "state", staende);
          this._fortschritt = { fertig: this._fortschritt.fertig + 1, gesamt: monate.length };
          if (!this._erg) this._render();
        });
        await parallel(aufgaben, 2);
        if (db) db.close();

        // Referenz: Stand direkt vor dem Zeitraum und Monatssummen für Zeiten ohne Referenzwerte
        const startWerte = {};
        const refFaktoren = {};
        if (refPaare.length) {
          try {
            const vor = await holen({
              type: "recorder/statistics_during_period",
              start_time: new Date(zr.start - 48 * STUNDE).toISOString(),
              end_time: new Date(zr.start).toISOString(),
              statistic_ids: refIds,
              period: "hour",
              types: ["state"],
              units: { energy: "kWh" },
            });
            for (const id of refIds) {
              const zeilen = ((vor && vor[id]) || []).filter((r) => r.state > 0).sort((x, y) => zeitMs(x.start) - zeitMs(y.start));
              startWerte[id] = zeilen.length ? zeilen[zeilen.length - 1].state : NaN;
            }
          } catch (e) {
            /* dann ist der Anfang bis zum ersten Stand geschätzt */
          }
          try {
            const mon = await holen({
              type: "recorder/statistics_during_period",
              start_time: new Date(Date.UTC(2010, 0, 1)).toISOString(),
              end_time: new Date(jetzt).toISOString(),
              statistic_ids: [...new Set(refPaare.flat())],
              period: "month",
              types: ["change", "state"],
              units: { energy: "kWh" },
            });
            for (const [a, b] of refPaare) refFaktoren[a] = referenzFaktoren(mon && mon[a], mon && mon[b], tz, this._cfg.referenz_bis);
          } catch (e) {
            /* dann nur Faktoren aus dem Zeitraum selbst */
          }
        }

        const zeit = zeitachse(zr.start, zr.n, tz);
        const prep = vorbereite({
          n: zr.n,
          zeit,
          reihen,
          quellen: q,
          geraete: eff.geraete.map((g) => ({ id: g.id, name: g.name, stats: g.stats, teilVon: g.teilVon, reihenfolge: g.reihenfolge })),
          referenz: Object.fromEntries(refPaare),
          refFaktoren,
          staende,
          startWerte,
        });
        // nur übernehmen, wenn in der Zwischenzeit nicht der Zeitraum gewechselt wurde
        if (`${this._datenSchluessel}|${this._ui.zeitraum}` === fuer) {
          this._tz = tz;
          this._zr = zr;
          this._zeit = zeit;
          this._prep = prep;
          this._geladenUm = Date.now();
          this._erfolgUm = this._geladenUm;
          this._geladenFuer = fuer;
          this._auswerten();
        }
      } catch (e) {
        this._fehler = (e && (e.message || e.code)) || String(e);
        this._geladenUm = Date.now();
        this._geladenFuer = fuer;
      }
      this._laedt = false;
      this._render();
      // Zeitraum während des Ladens gewechselt?
      if (`${this._datenSchluessel}|${this._ui.zeitraum}` !== fuer) this._vielleichtLaden();
    }

    _methode(g) {
      const c = this._cfg;
      return (
        this._ui.hoch[g.id] ||
        g.hochrechnen ||
        c.hochrechnen[g.id] ||
        c.hochrechnen[g.name] ||
        c.hochrechnen.standard ||
        "aus"
      );
    }

    _auswerten() {
      if (!this._prep || !this._eff) return;
      const eff = this._eff;
      const states = this._hass ? this._hass.states : {};
      const preisNetz = preisReihe(eff.preisNetz, this._zeit, states, 0);
      const preisPv = preisReihe(eff.preisPv, this._zeit, states, 0);
      const preisAkku = preisReihe(eff.preisAkku, this._zeit, states, 0);
      this._preisEntitaeten = [eff.preisNetz, eff.preisPv, eff.preisAkku]
        .flatMap((p) => (Array.isArray(p) ? p.map((e) => e && e.preis) : [p]))
        .filter((p) => typeof p === "string" && p.includes("."));
      let akkuFaktor = 1;
      const v = this._cfg.akku_verluste;
      if (typeof v === "number" || (typeof v === "string" && v !== "auto" && v.trim() !== "")) {
        const z = parseFloat(String(v).replace(",", "."));
        if (Number.isFinite(z)) akkuFaktor = 1 + Math.max(0, Math.min(0.5, z));
      } else if (Number.isFinite(this._prep.akkuVerhaeltnis)) {
        akkuFaktor = Math.max(1, Math.min(1.5, this._prep.akkuVerhaeltnis));
      }
      const hochrechnen = {};
      for (const g of eff.geraete) hochrechnen[g.id] = this._methode(g);
      this._erg = auswerte(this._prep, {
        hochrechnen,
        preisNetz,
        preisPv,
        preisAkku,
        akkuFaktor,
        nacht: this._cfg.nacht,
        grundlast: this._cfg.grundlast,
      });
      const spanne = (arr) => {
        let lo = Infinity;
        let hi = -Infinity;
        for (const x of arr) {
          if (x < lo) lo = x;
          if (x > hi) hi = x;
        }
        return { lo, hi };
      };
      this._preise = { netz: spanne(preisNetz), pv: spanne(preisPv), akku: spanne(preisAkku), akkuFaktor };
    }

    /* ---------------- Bedienung ---------------- */
    _klick(ev) {
      const el = ev.composedPath().find((x) => x && x.dataset && x.dataset.akt);
      if (!el) return;
      const akt = el.dataset.akt;
      const id = el.dataset.id;
      if (!this._erg && !["zeitraum", "neu", "cache"].includes(akt)) return; // erst nach dem Laden
      if (akt === "zeitraum") {
        if (this._ui.zeitraum === el.dataset.wert) return;
        this._ui.zeitraum = el.dataset.wert;
        this._ui.offen = null;
        this._speichereUi();
        this._prep = null;
        this._erg = null;
        this._vielleichtLaden();
        this._render();
      } else if (akt === "info") {
        this._ui.offen = this._ui.offen === id ? null : id;
        this._render();
      } else if (akt === "hoch") {
        this._ui.hoch[id] = el.dataset.wert;
        this._speichereUi();
        this._auswerten();
        this._render();
      } else if (akt === "alle") {
        this._ui.aus.clear();
        this._speichereUi();
        this._render();
      } else if (akt === "neu") {
        if (el.hasAttribute("data-pebs-ak")) PebsAktualisieren.anbinden(this.shadowRoot).aktualisieren(el, () => this._aktualisieren());
        else this._aktualisieren();
      } else if (akt === "cache") {
        idbLoeschen().then(() => {
          this._geladenUm = 0;
          this._prep = null;
          this._erg = null;
          this._eff = null;
          this._vielleichtLaden();
        });
      } else if (akt === "beginn") {
        this._ermittleBeginn(id);
      }
    }

    _aenderung(ev) {
      const el = ev.composedPath().find((x) => x && x.dataset && x.dataset.akt === "zeile");
      if (!el) return;
      if (!this._erg) {
        this._render(); // Haken zurücksetzen, bis die Daten da sind
        return;
      }
      const id = el.dataset.id;
      if (el.checked) this._ui.aus.delete(id);
      else this._ui.aus.add(id);
      this._speichereUi();
      this._render();
    }

    async _ermittleBeginn(id) {
      const g = this._eff && this._eff.geraete.find((x) => x.id === id);
      if (!g || !this._zr) return;
      this._ui.beginn[id] = "laedt";
      this._render();
      try {
        const antwort = await this._hass.callWS({
          type: "recorder/statistics_during_period",
          start_time: new Date(Date.UTC(2010, 0, 1)).toISOString(),
          end_time: new Date(this._zr.ende).toISOString(),
          statistic_ids: g.stats,
          period: "month",
          types: ["change"],
        });
        let erste = Infinity;
        for (const s of g.stats) {
          const zeilen = (antwort && antwort[s]) || [];
          if (zeilen.length) {
            const t = typeof zeilen[0].start === "number" ? zeilen[0].start : Date.parse(zeilen[0].start);
            if (t < erste) erste = t;
          }
        }
        this._ui.beginn[id] = Number.isFinite(erste) ? erste : "keine";
      } catch (e) {
        this._ui.beginn[id] = "fehler";
      }
      this._speichereUi();
      this._render();
    }

    _breite() {
      const tw = this.shadowRoot.querySelector(".tw");
      if (tw) this.style.setProperty("--sb", `${tw.clientWidth}px`);
    }

    /* ---------------- HTML ---------------- */
    // ab 1.4.0: Platz für die Schalter von „peBs Menü-Zahlen“ im Einstellungsbereich hinter dem Zahnrad
    pebsEinstellungenPlatz() { return PebsLeiste.platz(this); }
    get pebsVersion() { return VERSION; } // steht rechts in der Kopfzeile des grünen und des blauen Bereichs

    _render() {
      if (!this.shadowRoot || !this._cfg) return;
      if (this._mk && this._mk.halten(() => this._render())) return; // solange etwas markiert ist, nicht neu zeichnen
      const altTw = this.shadowRoot.querySelector(".tw");
      const scrollLinks = altTw ? altTw.scrollLeft : 0;
      const c = this._cfg;
      const zeitraeume = [
        ["12m", "12 Monate"],
        ["jahr", this._jahrText(0)],
        ["vorjahr", this._jahrText(-1)],
      ];
      const chips = zeitraeume
        .map(([w, t]) => `<button class="chip${this._ui.zeitraum === w ? " an" : ""}" data-akt="zeitraum" data-wert="${w}">${esc(t)}</button>`)
        .join("");
      const mitDaten = !!(this._erg && this._prep);
      const bild = mitDaten || (this._fehler && !this._laedt) ? null : this._bildLesen();
      const zuletzt = this._erfolgUm || (bild && bild.t) || 0;
      const standZeile = zuletzt ? pebsStand(zuletzt) : "Noch nicht geladen";
      const kopf = `<div class="kopf">${c.titel ? `<div class="titel">${esc(c.titel)}</div>` : ""}<div class="chips">${chips}</div><button class="knopf" title="Neu laden" aria-label="Aktualisieren" data-akt="neu" data-pebs-ak="${this._laedt ? "laeuft" : ""}"><ha-icon icon="mdi:refresh"></ha-icon></button></div><div class="stand">${esc(standZeile)}</div>`;
      let inhalt;
      if (mitDaten) {
        // beim Auffrischen bleibt die alte Tabelle stehen
        let hinweis = "";
        if (this._laedt) hinweis = '<div class="auffrischen">Aktualisiere …</div>';
        else if (this._fehler) hinweis = `<div class="auffrischen">Aktualisieren fehlgeschlagen: ${esc(this._fehler)} · <button class="link" data-akt="neu">Erneut versuchen</button></div>`;
        inhalt = hinweis + this._htmlInhalt();
      } else if (this._fehler && !this._laedt) inhalt = this._htmlFehler();
      else {
        if (bild) {
          const f = this._fortschritt || { fertig: 0, gesamt: 0 };
          const stand = this._standText(bild.t);
          inhalt = `<div class="auffrischen">Stand ${esc(stand)} · wird aktualisiert${f.gesamt ? ` (${f.fertig}/${f.gesamt})` : ""} …</div><div class="bild">${bild.html}</div>`;
        } else inhalt = this._htmlLaden();
      }
      this.shadowRoot.innerHTML = `<style>${CSS}</style><ha-card lang="de">${kopf}${inhalt}</ha-card>`;
      // ab 1.4.0: Erklärungen stehen hinter dem Fragezeichen über der Karte
      PebsLeiste.zeichnen(this, {
        hilfe: () => { this._plTeile = []; const allgemein = this._hilfeHtml(); const karte = this._plTeile.join(""); this._plTeile = null; return [["Zu dieser Karte", karte], ["Allgemein", allgemein]]; },
        neu: () => this._render(),
      });
      this._bildSpeichern();
      const tw = this.shadowRoot.querySelector(".tw");
      if (tw) {
        tw.scrollLeft = scrollLinks;
        this.style.setProperty("--sb", `${tw.clientWidth}px`);
      }
    }

    _standText(t) {
      const tz = this._tz || zeitzone(this._hass && this._hass.config && this._hass.config.time_zone);
      const p = tz.teile(t);
      const h = tz.teile(Date.now());
      const zwei = (x) => String(x).padStart(2, "0");
      const uhr = `${zwei(p.h)}:${zwei(p.mi || 0)}`;
      return p.y === h.y && p.m === h.m && p.d === h.d ? `heute ${uhr}` : `${p.d}.${p.m}., ${uhr}`;
    }

    _jahrText(versatz) {
      const tz = this._tz || zeitzone(this._hass && this._hass.config && this._hass.config.time_zone);
      return String(tz.teile(Date.now()).y + versatz);
    }

    _htmlLaden() {
      const f = this._fortschritt || { fertig: 0, gesamt: 0 };
      const anteil = f.gesamt ? (f.fertig / f.gesamt) * 100 : 3;
      const text = f.gesamt ? `Lade Stundenwerte … ${f.fertig} von ${f.gesamt} Monaten` : "Warte auf Home Assistant …";
      return `<div class="laden">${text}<div class="balken"><span style="width:${anteil.toFixed(0)}%"></span></div></div>`;
    }

    _htmlFehler() {
      return `<div class="fehler">Die Daten konnten nicht geladen werden: ${esc(this._fehler)}<br><button class="link" data-akt="neu">Erneut versuchen</button></div>`;
    }

    _hilfe(key, titel, punkte, nachsatz = "") {
      if (!this._hilfeOffen) {
        this._hilfeOffen = new Set();
        const wurzel = this.shadowRoot || this;
        wurzel.addEventListener("click", (ev) => {
          const el = ev.target.closest?.("summary")?.parentElement;
          if (el?.dataset?.hilfe) { if (el.open) this._hilfeOffen.delete(el.dataset.hilfe); else this._hilfeOffen.add(el.dataset.hilfe); }
        }, true);
        wurzel.addEventListener("toggle", (ev) => {
          const el = ev.target;
          if (el?.dataset?.hilfe) { if (el.open) this._hilfeOffen.add(el.dataset.hilfe); else this._hilfeOffen.delete(el.dataset.hilfe); }
        }, true);
      }
      const html = `<details class="pebs-hilfe" data-hilfe="${key}"${this._hilfeOffen.has(key) ? " open" : ""}><summary><ha-icon icon="mdi:help-circle-outline"></ha-icon><span>${titel}</span><ha-icon class="pebs-hilfe-pfeil" icon="mdi:chevron-down"></ha-icon></summary><div class="pebs-hilfe-text"><ul>${punkte.filter(Boolean).map((p) => `<li>${p}</li>`).join("")}</ul>${nachsatz ? `<p>${nachsatz}</p>` : ""}</div></details>`;
      if (this._plTeile && key !== "allgemein") { this._plTeile.push(html); return ""; } // ab 1.4.0: hinter das Fragezeichen
      return html;
    }

    // Zugeklappte Erklärungen – bei jeder neuen Funktion mitpflegen und mit „neu in x.y“ markieren
    _hilfeHtml() {
      const [na, nb] = (this._cfg && this._cfg.nacht) || [1, 5];
      return (
        this._hilfe("allgemein", "Wichtig zu wissen", [
          "<b>Fragezeichen und Zahnrad (neu in 1.4):</b> Alle Erklärungen stehen jetzt hinter dem <b>Fragezeichen</b> rechts über der Karte – immer nur die zu dem, was gerade offen ist, und darunter „Allgemein“. Das <b>Zahnrad</b> daneben öffnet die Einstellungen; bei dieser Karte sind das die Schalter „Im Menü mitzählen“. Nur die beiden Zeichen öffnen. Der Bereich geht direkt darunter auf (Erklärungen grün, Einstellungen blau umrandet) und lässt sich oben und unten über die Zeile mit dem Pfeil schließen.",
          "<b>Auf- und Zuklappen (neu in 1.4):</b> Jede aufklappbare Zeile zeigt rechts einen Doppelpfeil und reagiert auf ganzer Breite. Ist sie offen, steht an ihrem Ende die Zeile „Zuklappen“; ein Tipp auf die offene Überschrift schließt sie ebenfalls. Neu in 1.4.1: Aufklappbare Zeilen sind hinterlegt (zugeklappt grau, offen hellgrün bzw. in den Einstellungen hellblau) und schmaler, in den Einstellungen gibt es keine Trennlinien und Leerräume mehr vor den Überschriften, und die Versionsnummer steht rechts in der Kopfzeile neben dem Pfeil.",
          "<b>Zuletzt aktualisiert (neu in 1.3):</b> Unter der Überschrift steht immer mit Datum und Uhrzeit, wann die Stundenwerte zuletzt geholt wurden. Drückst du auf ⟳, dreht es sich, bis alles neu gerechnet ist – danach steht dort die neue Zeit. Von selbst holt die Karte neue Werte, wenn die letzten älter als eine Stunde sind.",
          "<b>Markieren und kopieren (neu in 1.3):</b> Texte und Zahlen lassen sich markieren – am Handy lange antippen, am Rechner ziehen oder doppelt klicken – und dann wie gewohnt kopieren. Solange etwas markiert ist, zeichnet die Karte nicht neu, damit die Markierung bleibt.",
          "<b>Die Ansicht springt nicht (neu in 1.3):</b> Was du antippst – „Info“, einen Haken oder einen Zeitraum –, bleibt beim Neuzeichnen an seiner Stelle. Unter jeder aufgeklappten Info steht außerdem „Zuklappen“.",
          "<b>Sofort sichtbar (neu in 1.2):</b> Beim Öffnen zeigt die Karte gleich das zuletzt berechnete Ergebnis (blass) und rechnet im Hintergrund neu. Abgeschlossene Monate merkt sich der Browser; „Zwischenspeicher leeren“ unten holt alles neu.",
          "<b>Zeitraum beim Öffnen (neu in 1.2):</b> Im Bearbeiten-Dialog der Karte einstellbar: 12 Monate, laufendes Jahr, Vorjahr oder der zuletzt gewählte.",
          "<b>Referenzzähler (neu in 1.1):</b> Misst ein Zähler falsch, gleicht die Karte ihn an einen genaueren an, z. B. an den offiziellen Zähler. Der Stundenverlauf bleibt, die Summen stimmen mit dem genaueren Zähler überein. Stunden ohne genaueren Wert rechnet sie mit dem Faktor des Monats hoch.",
        ]) +
        this._hilfe("lesen", "So liest du die Karte", [
          "<b>Kacheln:</b> Verbrauch im Zeitraum (mit Durchschnitt am Tag), Kosten gesamt, was PV und Akku gegenüber reinem Kaufstrom gespart haben, und was eingespeist wurde.",
          "<b>Strommix:</b> Der Balken zeigt, welcher Anteil aus dem Netz (Kaufstrom), von der PV-Anlage (Solarstrom) und aus dem Akku (Batteriestrom) kam.",
          "<b>Tabelle:</b> Jede Zeile zeigt kWh und Euro je Herkunft. Ein Gerät bekommt in jeder Stunde den Strommix des ganzen Hauses – läuft es nachts, zählt bei ihm also mehr Kaufstrom oder Batteriestrom.",
          `<b>Grundlast (ungemessen):</b> Was nachts zwischen ${na} und ${nb} Uhr im Mittel ohne die gemessenen Geräte durchläuft, je Monat – etwa Router, Standby oder Geräte ohne eigene Messung.`,
          "<b>Unbekannt (Rest):</b> Was nach Geräten und Grundlast übrig bleibt. Ein großer Rest heißt: Hier verbraucht etwas, das nicht gemessen wird. Ist er negativ, zählen die Geräte mehr, als die Hauszähler messen.",
          "<b>Haken:</b> Nimmt einen Verbraucher aus der Summe, etwa das Laden des E-Autos; „alle wieder einbeziehen“ unten setzt das zurück. Zeitraum und Haken merkt sich jedes Gerät.",
          "<b>Info:</b> Antippen zeigt, seit wann gemessen wird, ob Werte fehlen und was mit Sprüngen des Zählers passiert ist. Bei Lücken wählst du, wie ergänzt wird: „Gleichmäßig“ für Dauerläufer, „Wie Hausverbrauch“ für Geräte, die im Winter mehr brauchen. Werte mit ≈ sind hochgerechnet.",
          "<b>Preise:</b> Kaufstrom zählt mit dem Bezugspreis, Solarstrom mit der entgangenen Einspeisevergütung, Batteriestrom (wenn nicht anders eingestellt) ebenso, dazu die Ladeverluste. Welche Preise galten, steht unten in der Karte.",
        ])
      );
    }

    _zeilenDaten() {
      const e = this._erg;
      const c = this._cfg;
      const geraete = [...e.geraete];
      const ordnen = (a, b) => (c.sortierung === "liste" ? a.reihenfolge - b.reihenfolge : b.z.kwh - a.z.kwh);
      const eltern = geraete.filter((g) => !g.teilVon).sort(ordnen);
      const zeilen = [];
      for (const g of eltern) {
        zeilen.push({ typ: "geraet", ...g });
        for (const k of geraete.filter((x) => x.teilVon === g.id).sort(ordnen)) zeilen.push({ typ: "geraet", kind: true, ...k });
      }
      zeilen.push({ typ: "grund", id: "__grundlast", name: "Grundlast (ungemessen)", z: e.grund.z });
      zeilen.push({ typ: "rest", id: "__unbekannt", name: "Unbekannt (Rest)", z: e.unbekannt.z });
      return zeilen;
    }

    _htmlInhalt() {
      const e = this._erg;
      const zr = this._zr;
      const tz = this._tz;
      const aus = this._ui.aus;
      const zeilen = this._zeilenDaten();
      // Summe der einbezogenen Zeilen (Kinder zählen nie extra)
      const s = neueSumme();
      for (const z of zeilen) {
        if (z.kind || aus.has(z.id)) continue;
        for (const k of Object.keys(s)) s[k] += z.z[k];
      }
      const ausgeblendet = zeilen.filter((z) => !z.kind && aus.has(z.id));
      const kosten = s.cn + s.cp + s.ca;
      const mixT = s.n + s.p + s.a;
      const tage = zr.n / 24;

      const zrText = `${tz.datum(zr.start)} – ${tz.datum(zr.ende - STUNDE)} · ${F0.format(tage)} Tage`;
      let geraeteSumme = 0;
      for (const z of zeilen) if (z.typ === "geraet" && !z.kind && !aus.has(z.id)) geraeteSumme += z.z.kwh;

      const kacheln = `
        <div class="kacheln">
          <div class="kachel"><div class="l">${ausgeblendet.length ? "Verbrauch (ohne Ausgeblendete)" : "Verbrauch"}</div><div class="w">${fKwh(s.kwh)} kWh</div><div class="s">${F0.format(s.kwh / tage)} kWh am Tag</div></div>
          <div class="kachel"><div class="l">Kosten gesamt</div><div class="w">${fEurRund(kosten)}</div><div class="s">davon Kaufstrom ${fEurRund(s.cn)}</div></div>
          <div class="kachel"><div class="l">Gespart durch PV &amp; Akku</div><div class="w">${fEurRund(s.er)}</div><div class="s">gegenüber nur Kaufstrom</div></div>
          <div class="kachel"><div class="l">Eingespeist</div><div class="w">${fKwh(e.einspeisung.kwh)} kWh</div><div class="s">${fEurRund(e.einspeisung.eur)} Vergütung</div></div>
        </div>`;
      const mix = mixT > 0
        ? `<div class="mix"><span style="width:${((s.n / mixT) * 100).toFixed(2)}%;background:${FARBEN.netz}"></span><span style="width:${((s.p / mixT) * 100).toFixed(2)}%;background:${FARBEN.pv}"></span><span style="width:${((s.a / mixT) * 100).toFixed(2)}%;background:${FARBEN.akku}"></span></div>
           <div class="leg"><span><i style="background:${FARBEN.netz}"></i>Kaufstrom ${fProz(s.n / mixT)}</span><span><i style="background:${FARBEN.pv}"></i>Solarstrom ${fProz(s.p / mixT)}</span><span><i style="background:${FARBEN.akku}"></i>Batteriestrom ${fProz(s.a / mixT)}</span><span>Geräte gemessen: ${fProz(s.kwh > 0 ? geraeteSumme / s.kwh : NaN)}</span></div>`
        : "";

      const kopfzeile = `<tr>
          <th>Verbraucher</th>
          <th>Gesamt<span class="u">kWh</span></th>
          <th>Anteil</th>
          <th><i style="background:${FARBEN.netz}"></i>Kaufstrom<span class="u">kWh · €</span></th>
          <th><i style="background:${FARBEN.pv}"></i>Solarstrom<span class="u">kWh · €</span></th>
          <th><i style="background:${FARBEN.akku}"></i>Batteriestrom<span class="u">kWh · €</span></th>
          <th>Kosten<span class="u">€</span></th>
          <th style="text-align:left">Info</th>
        </tr>`;
      const summenName = ausgeblendet.length
        ? `Summe ohne ${ausgeblendet.map((z) => esc(z.name)).join(", ")}`
        : zr.art === "12m"
          ? "Jahresverbrauch"
          : zr.art === "jahr"
            ? "Verbrauch bis heute"
            : `Jahresverbrauch ${esc(this._jahrText(-1))}`;
      const summenZeile = this._htmlZeile({ typ: "summe", id: "__gesamt", name: summenName, z: s }, s.kwh, true);
      const offen = this._ui.offen;
      let koerper = summenZeile;
      if (offen === "__gesamt") koerper += this._htmlDetail({ typ: "summe", id: "__gesamt" });
      for (const z of zeilen) {
        koerper += this._htmlZeile(z, s.kwh, false);
        if (offen === z.id) koerper += this._htmlDetail(z);
      }

      const p = this._preise;
      const preisText = (sp) => (Math.abs(sp.hi - sp.lo) < 1e-6 ? fCent(sp.lo) : `${fCent(sp.lo)} bis ${fCent(sp.hi)}`);
      const verlust = p.akkuFaktor > 1.0005 ? ` + ${F1.format((p.akkuFaktor - 1) * 100)} % Ladeverluste` : "";
      const fuss = `<div class="fuss">
          <p>Bewertung: Kaufstrom ${preisText(p.netz)} · Solarstrom ${preisText(p.pv)} (entgangene Einspeisevergütung) · Batteriestrom ${preisText(p.akku)}${verlust}.</p>
          ${ausgeblendet.length ? `<p>Ausgeblendet: ${ausgeblendet.map((z) => esc(z.name)).join(", ")} · <button class="link" data-akt="alle">alle wieder einbeziehen</button></p>` : ""}
          <p>${esc(zr.titel)}: ${zrText} · Stundenwerte aus der Langzeitstatistik, Stand ${tz.datum(zr.ende)} ${String(tz.teile(zr.ende).h).padStart(2, "0")}:00 Uhr · <button class="link" data-akt="cache">Zwischenspeicher leeren</button> · v${VERSION}</p>
        </div>`;

      return `<div class="zr">${esc(zr.titel)} · ${zrText}</div>${kacheln}${mix}<div class="tw"><table><thead>${kopfzeile}</thead><tbody>${koerper}</tbody></table></div>${fuss}`;
    }

    _htmlZeile(z, summe, istSumme) {
      const aus = !istSumme && !z.kind && this._ui.aus.has(z.id);
      const klasse = [istSumme ? "sum" : "", z.kind ? "kind" : "", aus ? "weg" : ""].filter(Boolean).join(" ");
      // Hochgerechnete Gerätewerte verschieben nur Energie aus dem Rest – die Summe bleibt gemessen
      const geschaetzt = !istSumme && z.z.est > 0.005;
      const schaetz = geschaetzt ? " schaetz" : "";
      const zeichen = geschaetzt ? "≈ " : "";
      const neg = z.z.kwh < -0.005 ? " neg" : "";
      const kasten = istSumme
        ? '<span class="platz"></span>'
        : z.kind
          ? '<span class="platz"></span>'
          : `<input type="checkbox" data-akt="zeile" data-id="${esc(z.id)}" ${aus ? "" : "checked"} title="In der Summe berücksichtigen">`;
      const anteil = istSumme ? "100 %" : aus || z.kind || !(summe > 0) ? (z.kind && summe > 0 ? `(${fProz(z.z.kwh / summe)})` : "–") : fProz(z.z.kwh / summe);
      const zelle = (kwh, eur) => `<td>${fKwh(kwh)}<span class="e">${fEur(eur)}</span></td>`;
      return `<tr class="${klasse}">
        <td class="name"><label class="nmz">${kasten}<span class="nm">${esc(z.name)}</span></label>${miniBalken(z.z)}</td>
        <td class="k${schaetz}${neg}">${zeichen}${fKwh(z.z.kwh)}</td>
        <td>${anteil}</td>
        ${zelle(z.z.n, z.z.cn)}
        ${zelle(z.z.p, z.z.cp)}
        ${zelle(z.z.a, z.z.ca)}
        <td class="k${neg}">${fEur(z.z.cn + z.z.cp + z.z.ca)}</td>
        <td class="info" data-akt="info" data-id="${esc(z.id)}">${this._htmlInfo(istSumme ? { typ: "summe" } : z)}</td>
      </tr>`;
    }

    /* Kurzinfo in der Info-Spalte */
    _htmlInfo(z) {
      const tz = this._tz;
      const zr = this._zr;
      const icon = (name, klasse) => `<ha-icon class="${klasse}" icon="${name}"></ha-icon>`;
      const ik = (i, k, text) => `<div class="ik">${icon(i, k)}<span>${text}</span></div>`;
      if (z.typ === "summe") {
        const prep = this._prep;
        const ant = prep.hausStunden / prep.n;
        const sprung = Object.values(prep.zaehler).reduce((a, b) => a + b.verworfen.length, 0);
        const nach = Object.values(prep.zaehler).reduce((a, b) => a + b.nachtraege.filter((x) => x.bis - x.von >= 24).length, 0);
        const zusatz = [
          nach ? `${nach} ${nach === 1 ? "Nachtrag" : "Nachträge"}` : "",
          sprung ? `${sprung} ${sprung === 1 ? "Sprung" : "Sprünge"} verworfen` : "",
        ]
          .filter(Boolean)
          .join(" · ");
        const refs = Object.values(prep.zaehler)
          .filter((b) => b.ref)
          .map((b) => b.ref);
        const refText = refs.length
          ? `<div class="is">an Referenz angeglichen${refs.some((r) => r.geschaetztVorher >= 0.5) ? (refs.every((r) => r.letzte < 0) ? ", geschätzt" : ", teils geschätzt") : ""}</div>`
          : "";
        return ant >= 0.995
          ? ik("mdi:check-circle-outline", "ok", "Hauszähler vollständig") + (zusatz ? `<div class="is">${zusatz}</div>` : "") + refText
          : ik("mdi:alert-circle-outline", "warn", `Hauszähler ${fProz(ant)}`) + `<div class="is">${zusatz || "Lücken im Netzzähler"}</div>` + refText;
      }
      if (z.typ === "grund") {
        const ws = this._erg.grund.monate.map((m) => m.w).filter((w) => Number.isFinite(w));
        const avg = (z.z.kwh / zr.n) * 1000;
        return ik("mdi:power-plug-outline", "grau", `Ø ${F0.format(avg)} W`) + `<div class="is">nachts ${this._cfg.nacht[0]}–${this._cfg.nacht[1]} Uhr, ${ws.length ? `${F0.format(Math.min(...ws))}–${F0.format(Math.max(...ws))} W` : ""}</div>`;
      }
      if (z.typ === "rest") {
        return z.z.kwh < -0.5
          ? ik("mdi:alert-outline", "warn", "negativ") + '<div class="is">Geräte zählen zu viel</div>'
          : ik("mdi:help-circle-outline", "grau", "ohne eigenen Zähler") + '<div class="is">Licht, Kochen, TV …</div>';
      }
      const inf = z.info;
      if (inf.erste < 0) return ik("mdi:help-circle-outline", "grau", "keine Daten") + '<div class="is">im Zeitraum</div>';
      const anteil = inf.gedeckt / inf.n;
      const zusatz = [];
      if (inf.nachtraege.some((x) => x.bis - x.von >= 24)) zusatz.push("Lücke nachgetragen");
      if (inf.verworfen.length) zusatz.push(`${inf.verworfen.length} ${inf.verworfen.length === 1 ? "Sprung" : "Sprünge"} verworfen`);
      if (anteil >= 0.995) {
        return ik("mdi:check-circle-outline", "ok", "vollständig") + (zusatz.length ? `<div class="is">${zusatz.join(" · ")}</div>` : "");
      }
      const t = (i) => tz.datum(zr.start + i * STUNDE);
      const spaetStart = inf.erste > 24;
      const fruehEnde = inf.letzte < inf.n - 25;
      const groesste = inf.luecken.reduce((a, l) => (!a || l.bis - l.von > a.bis - a.von ? l : a), null);
      let text = "Lücken";
      if (spaetStart && fruehEnde) text = `${t(inf.erste).slice(0, 6)}–${t(inf.letzte)}`;
      else if (spaetStart) text = `ab ${t(inf.erste)}`;
      else if (fruehEnde) text = `bis ${t(inf.letzte)}`;
      else if (groesste && groesste.bis - groesste.von >= 24 * 7) text = `Lücke ${t(groesste.von).slice(0, 6)}–${t(groesste.bis).slice(0, 6)}`;
      const tageText = `${F0.format(inf.gedeckt / 24)} von ${F0.format(inf.n / 24)} Tagen`;
      if (z.schaetzen && z.z.est > 0.005) {
        return ik("mdi:approximately-equal", "blau", `hochgerechnet`) + `<div class="is">gemessen ${text.startsWith("ab") || text.startsWith("bis") ? text : tageText}${text.startsWith("ab") || text.startsWith("bis") ? ` (${fProz(anteil)})` : ""}</div>`;
      }
      return ik("mdi:alert-circle-outline", "warn", text) + `<div class="is">${tageText} · tippen</div>`;
    }

    /* Ausführliche Infos unter der Zeile */
    _htmlDetail(z) {
      const tz = this._tz;
      const zr = this._zr;
      const prep = this._prep;
      const t = (i) => tz.datum(zr.start + i * STUNDE);
      const spanne = (von, bis) => (t(von) === t(bis) ? t(von) : `${t(von)} – ${t(bis)}`);
      const name = (id) => {
        const st = this._hass.states[id];
        return esc((st && st.attributes && st.attributes.friendly_name) || id);
      };
      let html = "";
      if (z.typ === "summe") {
        const q = prep.quellen;
        html += `<p><b>Hausverbrauch</b> = ${q.plus.map(name).join(" + ")}${q.minus.length ? ` − ${q.minus.map(name).join(" − ")}` : ""}, Stunde für Stunde.</p>`;
        html += `<p>Aufteilung je Stunde: <b>Kaufstrom</b> = Netzbezug, <b>Batteriestrom</b> = Akku-Entladung (höchstens der Rest), <b>Solarstrom</b> = Rest. Jedes Gerät bekommt in jeder Stunde diesen Mix.</p>`;
        html += `<p>Netzzähler hat Werte für ${F0.format(prep.hausStunden / 24)} von ${F0.format(prep.n / 24)} Tagen (${fProz(prep.hausStunden / prep.n)}).</p>`;
        for (const [id, b] of Object.entries(prep.zaehler)) {
          const r = b.ref;
          if (!r) continue;
          let p = `<b>${name(id)}</b> ist an die Zählerstände von <b>${name(r.ref)}</b> angeglichen: Jeder Zuwachs des Referenzzählers wird im Verlauf des eigenen Zählers auf die Stunden davor verteilt.`;
          if (r.letzte >= 0) p += ` ${spanne(Math.max(0, r.erste), r.letzte)}: ${fKwh(r.eigenImRef)} → ${fKwh(r.refKwh)} kWh (Faktor ${F2.format(r.faktor)}).`;
          else p += " Im Zeitraum gibt es noch keine Referenzwerte.";
          if (r.geschaetztStunden && r.geschaetztVorher >= 0.5) {
            p += ` Ohne Referenzwerte (${dauerText(r.geschaetztStunden)}) mit dem Faktor des gleichen Kalendermonats geschätzt: ${fKwh(r.geschaetztVorher)} → ${fKwh(r.geschaetztKwh)} kWh (Ø Faktor ${F2.format(r.schaetzFaktor)}).`;
          }
          if (r.ohneFaktor) p += ` ${dauerText(r.ohneFaktor)} ohne Referenz blieben unverändert, weil noch kein Faktor bekannt ist.`;
          if (r.gleichmaessig > 0.5) p += ` ${fKwh(r.gleichmaessig)} kWh gleichmäßig verteilt, weil der eigene Zähler dort fast nichts zeigte.`;
          if (r.nichtZugeordnet > 0.5) p += ` ${fKwh(r.nichtZugeordnet)} kWh der Referenz ließen sich keiner Stunde zuordnen.`;
          const unplausibel = r.verworfen.length + r.ausreisser;
          if (r.ausfaelle) {
            p += ` Der Referenzzähler hatte ${r.ausfaelle === 1 ? "einen Ausfall" : `${r.ausfaelle} Ausfälle`} (Stand 0${r.ausfaelle > 1 ? `, längster ${dauerText(r.laengsterAusfall)}` : `, ${dauerText(r.laengsterAusfall)}`}).`;
          }
          if (unplausibel) {
            p += ` ${unplausibel === 1 ? "Ein unplausibler Zählerstand" : `${unplausibel} unplausible Zählerstände`} (Rücksprung oder Ausreißer) übergangen.`;
          }
          if (r.ausfaelle || unplausibel) p += " Was danach dazukam, ist auf die Zeit dazwischen verteilt.";
          if (r.neuAngesetzt) p += ` ${r.neuAngesetzt}× neu angesetzt, weil sich ein neuer Zählerstand bestätigt hat (z. B. Zählertausch).`;
          html += `<p>${p}</p>`;
        }
        const zeilen = [];
        for (const [id, b] of Object.entries(prep.zaehler)) {
          const teile = [];
          if (b.nachtraege.length) teile.push(`${b.nachtraege.length}× nach einer Lücke nachgetragen (${fKwh(b.nachtraege.reduce((a, x) => a + x.kwh, 0))} kWh verteilt)`);
          if (b.verrechnet) teile.push(`${b.verrechnet}× Korrektur verrechnet`);
          if (b.verworfen.length) teile.push(`${b.verworfen.length} unplausible ${b.verworfen.length === 1 ? "Sprung" : "Sprünge"} verworfen (${fKwh(b.verworfen.reduce((a, x) => a + Math.abs(x.kwh), 0))} kWh)`);
          if (teile.length) zeilen.push(`${name(id)}: ${teile.join(", ")}`);
        }
        if (zeilen.length) html += `<p>${zeilen.join("<br>")}</p>`;
        html += `<p>Die Haken links nehmen Zeilen aus dieser Summe heraus. Das gilt nur für diese Ansicht und ändert nichts an den Daten.</p>`;
      } else if (z.typ === "grund") {
        const mon = this._erg.grund.monate.map((m) => `${MONATE[m.m - 1]}${m.m === 1 || m === this._erg.grund.monate[0] ? ` ${String(m.y).slice(2)}` : ""}: ${F0.format(m.w)} W`);
        html += `<p><b>Grundlast</b> = mittlerer Verbrauch nachts zwischen ${this._cfg.nacht[0]} und ${this._cfg.nacht[1]} Uhr, der keinem gemessenen Gerät gehört – je Monat berechnet und für alle Stunden angesetzt.</p>`;
        html += `<p>${mon.join(" · ")}</p>`;
        html += `<p>Gemessene Dauerläufer (z. B. Kühlschrank, NAS) stecken in ihren eigenen Zeilen. Eine Grundlast-Anzeige über das ganze Haus ist deshalb höher.</p>`;
      } else if (z.typ === "rest") {
        html += `<p><b>Unbekannt</b> = Hausverbrauch − gemessene Geräte − Grundlast: alles ohne eigenen Zähler, z. B. Licht, Kochen, Fernseher, Computer.</p>`;
        if (z.z.kwh < -0.5) {
          html += `<p class="warn">Der Rest ist negativ: Die Gerätezähler zeigen zusammen mehr, als der Hauszähler gemessen hat. Meist zählt ein Gerät zu viel, ein Verbrauch steckt doppelt drin – oder der Hauszähler misst zu wenig (z. B. ein falsch angeschlossenes Smartmeter; dann hilft ein Referenzzähler).</p>`;
        }
        const geschaetzt = this._erg.geraete.reduce((a, g) => a + (g.teilVon ? 0 : g.z.est), 0);
        if (geschaetzt > 0.5) html += `<p>Hochgerechnete Gerätewerte (${fKwh(geschaetzt)} kWh) sind hier schon abgezogen.</p>`;
      } else {
        const inf = z.info;
        html += `<p><b>${esc(z.name)}</b> · <code>${z.stats.map(esc).join(" + ")}</code></p>`;
        if (inf.erste < 0) {
          html += "<p>In diesem Zeitraum gibt es keine Messwerte.</p>";
        } else {
          html += `<p>Messwerte von ${t(inf.erste)} bis ${t(inf.letzte)} · ${F0.format(inf.gedeckt / 24)} von ${F0.format(inf.n / 24)} Tagen (${fProz(inf.gedeckt / inf.n)}).</p>`;
          const vorne = inf.erste;
          const hinten = inf.n - 1 - inf.letzte;
          const fehl = [];
          if (vorne > 0) fehl.push(`vor dem ${t(inf.erste)} (${dauerText(vorne)})`);
          const lu = [...inf.luecken].sort((a, b) => b.bis - b.von - (a.bis - a.von));
          for (const l of lu.slice(0, 3)) fehl.push(`${spanne(l.von, l.bis)} (${dauerText(l.bis - l.von + 1)})`);
          if (lu.length > 3) fehl.push(`${lu.length - 3} weitere kurze Lücken`);
          if (hinten > 0) fehl.push(`nach dem ${t(inf.letzte)} (${dauerText(hinten)})`);
          if (fehl.length) html += `<p>Keine Werte: ${fehl.join(" · ")}</p>`;
          const lange = inf.nachtraege.filter((x) => x.bis - x.von >= 24).sort((a, b) => b.kwh - a.kwh);
          const kurze = inf.nachtraege.filter((x) => x.bis - x.von < 24);
          for (const na of lange.slice(0, 3)) {
            html += `<p>Zwischen ${spanne(na.von, na.bis)} kam der Zählerstand nicht voran, danach kamen ${fKwh(na.kwh)} kWh auf einmal. Die wurden auf diese Zeit verteilt – vor allem auf die Stunden, in denen im Haus ungeklärter Verbrauch war.</p>`;
          }
          if (lange.length > 3) html += `<p>… und ${lange.length - 3} weitere solche Nachträge.</p>`;
          if (kurze.length) {
            html += `<p>${kurze.length} ${kurze.length === 1 ? "kurzer Nachtrag" : "kurze Nachträge"} (Zähler stand ein paar Stunden still oder Home Assistant war aus), zusammen ${fKwh(kurze.reduce((a, x) => a + x.kwh, 0))} kWh – auf die betroffenen Stunden verteilt.</p>`;
          }
          if (inf.verrechnet) {
            html += `<p>${inf.verrechnet}× hat sich der Zähler nachträglich nach unten korrigiert (erst zu viel, später zurück) – das wurde mit dem Sprung davor verrechnet.</p>`;
          }
          if (inf.verworfen.length) {
            const summe = inf.verworfen.reduce((a, x) => a + Math.abs(x.kwh), 0);
            const bsp = inf.verworfen
              .slice(0, 3)
              .map((x) => `${t(x.i)}: ${x.kwh < 0 ? "" : "+"}${fKwh(x.kwh)} kWh`)
              .join(", ");
            html += `<p>${inf.verworfen.length} unplausible Zählersprünge verworfen (zus. ${fKwh(summe)} kWh, z. B. ${bsp}). Das Energie-Dashboard zählt solche Sprünge mit.</p>`;
          }
          const fehlend = inf.n - inf.gedeckt;
          if (fehlend >= 24 || (fehlend > 0 && z.methode !== "aus")) {
            const m = z.methode;
            const knoepfe = Object.entries(METHODEN)
              .map(([w, txt]) => `<button class="chip${m === w ? " an" : ""}" data-akt="hoch" data-id="${esc(z.id)}" data-wert="${w}">${txt}</button>`)
              .join("");
            html += `<p><b>Fehlende ${dauerText(fehlend)} ergänzen?</b></p><div class="knoepfe">${knoepfe}</div>`;
            if (m === "gleich" && z.schaetzen) {
              html += `<p>Gleichmäßig: Ø ${fKwh(z.avg * 24)} kWh am Tag aus den gemessenen Tagen → ${fKwh(z.z.est)} kWh ergänzt. Passt für Dauerläufer wie Aquarium oder Kühlschrank.</p>`;
            } else if (m === "haus" && z.schaetzen) {
              html += `<p>Wie Hausverbrauch: Der gemessene Anteil am Hausverbrauch wird auf die fehlende Zeit übertragen → ${fKwh(z.z.est)} kWh ergänzt. Passt für Geräte, die wie das ganze Haus im Winter mehr brauchen.</p>`;
            } else if (m !== "aus" && !z.schaetzen) {
              html += "<p>Zu wenige Messwerte (mindestens ein Tag) – deshalb nichts ergänzt.</p>";
            } else {
              html += "<p>Nichts ergänzt: Was in der fehlenden Zeit verbraucht wurde, steckt im unbekannten Rest. Für Saisongeräte (Pool, Weihnachtsbeleuchtung) ist das richtig, wenn sie in der Zeit aus waren.</p>";
            }
          }
        }
        const b = this._ui.beginn[z.id];
        if (typeof b === "number") html += `<p>Erste Messung überhaupt: ${MONATE[tz.teile(b).m - 1]} ${tz.teile(b).y}</p>`;
        else if (b === "keine") html += "<p>Vor dem Ende des Zeitraums gibt es keine Messwerte.</p>";
        else if (b === "laedt") html += "<p>Suche erste Messung …</p>";
        else html += `<p><button class="link" data-akt="beginn" data-id="${esc(z.id)}">Erste Messung überhaupt ermitteln</button>${b === "fehler" ? " (letzter Versuch fehlgeschlagen)" : ""}</p>`;
      }
      return `<tr class="det"><td colspan="8"><div class="di">${html}<p class="zu"><button class="link" data-akt="info" data-id="${esc(z.id)}">Zuklappen</button></p></div></td></tr>`;
    }
  }

  customElements.define(KARTE, PebsJahresbilanzCard);
  window.customCards = window.customCards || [];
  if (!window.customCards.some((k) => k.type === KARTE)) {
    window.customCards.push({
      type: KARTE,
      name: "peBs Jahresbilanz Strom",
      description: "Jahresstromverbrauch nach Geräten mit Grundlast und unbekanntem Rest – je mit Kaufstrom, Solarstrom, Batteriestrom und Kosten.",
      preview: false,
    });
  }
  console.info(`%c peBs Jahresbilanz Strom %c v${VERSION} `, "background:#ff9800;color:#000;border-radius:3px 0 0 3px", "background:#488fc2;color:#fff;border-radius:0 3px 3px 0");
}

/* Für Tests ohne Browser */
globalThis.PebsJahresbilanz = {
  VERSION,
  zeitzone,
  berechneZeitraum,
  monatsListe,
  zeitachse,
  bereinige,
  angleiche,
  referenzFaktoren,
  pruefeStaende,
  faktorTabelle,
  REF,
  vorbereite,
  auswerte,
  preisReihe,
  normKonfig,
};

if (typeof HTMLElement !== "undefined" && typeof customElements !== "undefined") definiereKarte();
