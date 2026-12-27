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
 */
const VERSION = "1.2.0";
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

  class PebsJahresbilanzCard extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: "open" });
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
      if (!this._hass || !this._cfg || !this._sichtbar || this._laedt) return;
      const fuer = `${this._datenSchluessel}|${this._ui.zeitraum}`;
      const alt = Date.now() - (this._geladenUm || 0) > 3600000;
      if (this._prep && this._geladenFuer === fuer && !alt) return;
      if (this._fehler && this._geladenFuer === fuer && !alt) return;
      this._lade(fuer);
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
        this._geladenUm = 0;
        this._eff = null;
        this._vielleichtLaden();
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
    _render() {
      if (!this.shadowRoot || !this._cfg) return;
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
      const kopf = `<div class="kopf">${c.titel ? `<div class="titel">${esc(c.titel)}</div>` : ""}<div class="chips">${chips}</div><button class="knopf" title="Neu laden" data-akt="neu"><ha-icon icon="mdi:refresh"></ha-icon></button></div>`;
      let inhalt;
      if (this._erg && this._prep) {
        // beim Auffrischen bleibt die alte Tabelle stehen
        let hinweis = "";
        if (this._laedt) hinweis = '<div class="auffrischen">Aktualisiere …</div>';
        else if (this._fehler) hinweis = `<div class="auffrischen">Aktualisieren fehlgeschlagen: ${esc(this._fehler)} · <button class="link" data-akt="neu">Erneut versuchen</button></div>`;
        inhalt = hinweis + this._htmlInhalt();
      } else if (this._fehler && !this._laedt) inhalt = this._htmlFehler();
      else {
        const bild = this._bildLesen();
        if (bild) {
          const f = this._fortschritt || { fertig: 0, gesamt: 0 };
          const stand = this._standText(bild.t);
          inhalt = `<div class="auffrischen">Stand ${esc(stand)} · wird aktualisiert${f.gesamt ? ` (${f.fertig}/${f.gesamt})` : ""} …</div><div class="bild">${bild.html}</div>`;
        } else inhalt = this._htmlLaden();
      }
      this.shadowRoot.innerHTML = `<style>${CSS}</style><ha-card lang="de">${kopf}${inhalt}</ha-card>`;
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
      return `<tr class="det"><td colspan="8"><div class="di">${html}</div></td></tr>`;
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
