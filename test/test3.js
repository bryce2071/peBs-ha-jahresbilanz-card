// Referenzzähler: Fronius misst zu wenig, offizieller Zähler liefert Zählerstände in ganzen kWh
// ab 3.3.2026 – mit Ausfall (Stand 0 über 16 Tage), Ausreißern und Rücksprung
require("../peBs-jahresbilanz-card.js");
const J = globalThis.PebsJahresbilanz;
const { erzeuge } = require("./synth.js");
const H = 3600000;

const tz = J.zeitzone("Europe/Berlin");
const jetzt = tz.utc(2026, 12, 4, 22);
const zr = J.berechneZeitraum("12m", tz, jetzt);
const { ids, reihen, wahr } = erzeuge(tz, zr.start, zr.n);
const zeit = J.zeitachse(zr.start, zr.n, tz);

let s = 99;
const rnd = () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
const kBezug = (m) => 0.5 + 0.08 * Math.cos(((m - 1) / 12) * 2 * Math.PI);
const fron = { bezug: new Float64Array(zr.n).fill(NaN), einsp: new Float64Array(zr.n).fill(NaN) };
const refStart = tz.utc(2026, 3, 3, 14);
const ausfall = [tz.utc(2026, 3, 20, 5), tz.utc(2026, 4, 5, 9)]; // Stand 0
const stand = { bezug: new Float64Array(zr.n).fill(NaN), einsp: new Float64Array(zr.n).fill(NaN) };
const kum = { bezug: 17993.37, einsp: 11500.81 };
const wahrAb = { bezug: 0, einsp: 0 }; // ab dem ersten Stand (exakt prüfbar bis zum letzten Zuwachs)
const wahrVor = { bezug: 0, einsp: 0 };
let ersterStand = { bezug: NaN, einsp: NaN };
for (let i = 0; i < zr.n; i++) {
  const t = zr.start + i * H;
  const m = tz.teile(t).m;
  for (const k of ["bezug", "einsp"]) {
    const v = reihen[ids[k]][i];
    if (v === v) {
      fron[k][i] = k === "bezug" ? v * kBezug(m) * (0.85 + 0.3 * rnd()) : v * 0.88 * (0.95 + 0.1 * rnd());
      kum[k] += v;
      if (t > refStart) wahrAb[k] += v;
      else wahrVor[k] += v;
    } else if (t <= refStart) {
      // HA aus: Energie kommt mit dem Nachtrag, zählt zur Zeit davor/danach je nach Lage – hier unerheblich
    }
    if (t < refStart) continue;
    if (v !== v) continue; // HA aus: keine Statistikzeile
    let w = Math.floor(kum[k]);
    if (t >= ausfall[0] && t < ausfall[1]) w = 0;
    if (t === tz.utc(2026, 7, 9, 13)) w += 500; // Ausreißer nach oben
    if (t === tz.utc(2026, 10, 18, 3)) w -= 30; // Rücksprung
    stand[k][i] = w;
    if (ersterStand[k] !== ersterStand[k]) ersterStand[k] = w;
  }
}
const reihen2 = { ...reihen, "sensor.fr_bezug": fron.bezug, "sensor.fr_einsp": fron.einsp };
const quellen = {
  plus: ["sensor.fr_bezug", ids.gen24, ids.primo], minus: ["sensor.fr_einsp"], netz: ["sensor.fr_bezug"],
  akku: [ids.entl], akkuLaden: [ids.lad], einspeisung: ["sensor.fr_einsp"],
};
const geraete = [
  ["Kühlschrank", ids.kuehl], ["NAS", ids.nas], ["HomeAssistant", ids.ha], ["Aquarium", ids.aqua],
  ["WP Heizen", ids.wph], ["WP Warmwasser", ids.wpw], ["Wallbox", ids.wall], ["Geschirrspüler", ids.spuel],
  ["Waschmaschine", ids.wasch], ["Trockner", ids.trock], ["Pool", ids.pool], ["Weihnachten", ids.xmas],
].map(([name, id], k) => ({ id, name, stats: [id], teilVon: null, reihenfolge: k }));

// Monatsstatistik wie von Home Assistant: eigener Zähler als Änderung, Referenz als Stand am Monatsende
function monate(arr, artStand) {
  const map = new Map();
  for (let i = 0; i < zr.n; i++) {
    const v = arr[i];
    if (v !== v) continue;
    const p = tz.teile(zr.start + i * H);
    const st = tz.utc(p.y, p.m, 1);
    if (artStand) map.set(st, v);
    else map.set(st, (map.get(st) || 0) + v);
  }
  return [...map.entries()].map(([start, x]) => (artStand ? { start, state: x } : { start, change: x }));
}
const fakB = J.referenzFaktoren(monate(fron.bezug), monate(stand.bezug, true), tz);
const fakE = J.referenzFaktoren(monate(fron.einsp), monate(stand.einsp, true), tz);
const tb = J.faktorTabelle(fakB.sZ, fakB.sR);
console.log("Monatsfaktoren global Bezug:", tb.tabelle.map((x) => x.toFixed(2)).join(" "), "Monate", fakB.monate);
console.log("wahr 1/k:                   ", Array.from({ length: 12 }, (_, m) => (1 / kBezug(m + 1)).toFixed(2)).join(" "));

const prep = J.vorbereite({
  n: zr.n, zeit, reihen: reihen2, quellen, geraete,
  referenz: { "sensor.fr_bezug": "sensor.fsz_bezug", "sensor.fr_einsp": "sensor.fsz_einspeisung" },
  refFaktoren: { "sensor.fr_bezug": fakB, "sensor.fr_einsp": fakE },
  staende: { "sensor.fsz_bezug": stand.bezug, "sensor.fsz_einspeisung": stand.einsp },
  startWerte: {},
});
const preis = (p) => new Float64Array(zr.n).fill(p);
const opt = (pp) => ({
  hochrechnen: { [ids.aqua]: "gleich" }, preisNetz: preis(0.35), preisPv: preis(0.08), preisAkku: preis(0.08),
  akkuFaktor: pp.akkuVerhaeltnis, nacht: [1, 5], grundlast: true,
});
const e = J.auswerte(prep, opt(prep));

let fehler = 0;
const pruefe = (name, ist, soll, tol) => {
  const ok = Math.abs(ist - soll) <= tol;
  if (!ok) fehler++;
  console.log(`${ok ? "OK  " : "FEHL"} ${name}: ist ${ist.toFixed(2)} soll ${soll.toFixed(2)} (±${tol})`);
};
const rb = prep.zaehler["sensor.fr_bezug"].ref;
const re = prep.zaehler["sensor.fr_einsp"].ref;
const kurz = (r) => JSON.stringify({ ...r, art: undefined, faktoren: r.faktoren.map((x) => +x.toFixed(2)), verworfen: r.verworfen.length });
console.log("Info Bezug:", kurz(rb));
console.log("Info Einsp:", kurz(re));
// exakt: Summe der verteilten Zuwächse = letzter Stand − erster Stand
let letzterStand = NaN;
for (let i = zr.n - 1; i >= 0; i--) if (stand.bezug[i] > 0 && i === rb.letzte) { letzterStand = stand.bezug[i]; break; }
pruefe("verteilter Bezug = letzter − erster Stand", rb.refKwh, letzterStand - ersterStand.bezug, 1e-6);
pruefe("Ausreißer und Rücksprung erkannt", rb.ausreisser + rb.verworfen.length >= 2 ? 1 : 0, 1, 0);
pruefe("nichts gleichmäßig verteilt/verloren", rb.gleichmaessig + rb.nichtZugeordnet, 0, 1);
pruefe("Bezug ab Referenz ≈ wahr (±1 kWh Rundung)", rb.refKwh, wahrAb.bezug - (kum.bezug - Math.floor(kum.bezug)) + (17993.37 + wahrVor.bezug - Math.floor(17993.37 + wahrVor.bezug)), 3);
pruefe("geschätzter Bezug vor März ≈ wahr (Schätzung)", rb.geschaetztKwh, wahrVor.bezug, wahrVor.bezug * 0.06);
pruefe("Einspeisung gesamt ≈ wahr", e.einspeisung.kwh, wahrAb.einsp + wahrVor.einsp, (wahrAb.einsp + wahrVor.einsp) * 0.01);
pruefe("Gesamt ≈ wahrer Hausverbrauch", e.gesamt.z.kwh, wahr.haus, wahr.haus * 0.02);
pruefe("Kaufstrom ≈ wahr", e.gesamt.z.n, wahr.netz, wahr.netz * 0.03);
pruefe("Akku ≈ wahr", e.gesamt.z.a, wahr.akku, wahr.akku * 0.03);
pruefe("Solar ≈ wahr", e.gesamt.z.p, wahr.pv, wahr.pv * 0.03);
{
  // Abgeschnittene Stunden (Hausverbrauch < 0 → 0) erklären den Rest der Abweichung
  let neg = 0, nNeg = 0;
  const z = prep.zaehler;
  const v = (id, i) => (z[id].vals[i] === z[id].vals[i] ? z[id].vals[i] : 0);
  for (let i = 0; i < zr.n; i++) {
    const d = v("sensor.fr_bezug", i) + v(ids.gen24, i) + v(ids.primo, i) - v("sensor.fr_einsp", i);
    if (d < 0 && z[quellen.netz[0]].vals[i] === z[quellen.netz[0]].vals[i]) { neg -= d; nNeg++; }
  }
  console.log(`   ${nNeg} Stunden mit negativem Hausverbrauch, ${neg.toFixed(1)} kWh abgeschnitten`);
  pruefe("Grundlast + Unbekannt = wahr + Schätzfehler + Abgeschnittenes", e.grund.z.kwh + e.unbekannt.z.kwh, wahr.grund + wahr.unbekannt + (rb.geschaetztKwh - wahrVor.bezug) + neg, 15);
}
{
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, k = 0;
  for (let i = rb.erste + 1; i <= rb.letzte; i++) {
    const x = prep.zaehler["sensor.fr_bezug"].vals[i];
    const y = reihen[ids.bezug][i];
    if (x !== x || y !== y) continue;
    sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; k++;
  }
  const r = (k * sxy - sx * sy) / Math.sqrt((k * sxx - sx * sx) * (k * syy - sy * sy));
  pruefe("Stundenverlauf Korrelation ≥ 0,9", Math.min(r, 0.9), 0.9, 1e-9);
  console.log("   Korrelation", r.toFixed(3));
}
let schlecht = 0;
for (const id of ["sensor.fr_bezug", "sensor.fr_einsp"]) for (const v of prep.zaehler[id].vals) if (v === v && (v < 0 || !Number.isFinite(v))) schlecht++;
pruefe("keine negativen/unendlichen Werte", schlecht, 0, 0);
const prep0 = J.vorbereite({ n: zr.n, zeit, reihen: reihen2, quellen, geraete });
const e0 = J.auswerte(prep0, opt(prep0));
console.log(`ohne Referenz: Gesamt ${e0.gesamt.z.kwh.toFixed(0)} kWh (wahr ${wahr.haus.toFixed(0)}), Kaufstrom ${e0.gesamt.z.n.toFixed(0)} (wahr ${wahr.netz.toFixed(0)})`);
console.log(`mit Referenz:  Gesamt ${e.gesamt.z.kwh.toFixed(0)} kWh, Kaufstrom ${e.gesamt.z.n.toFixed(0)}, Unbekannt ${e.unbekannt.z.kwh.toFixed(0)}, Grundlast ${e.grund.z.kwh.toFixed(0)}`);
// Startwert vor dem Zeitraum: Anfang wird exakt statt geschätzt
{
  const st2 = Float64Array.from(stand.bezug);
  const p2 = J.vorbereite({
    n: zr.n, zeit, reihen: reihen2, quellen, geraete,
    referenz: { "sensor.fr_bezug": "sensor.fsz_bezug" }, refFaktoren: { "sensor.fr_bezug": fakB },
    staende: { "sensor.fsz_bezug": st2 }, startWerte: { "sensor.fsz_bezug": Math.floor(17993.37) },
  });
  const r2 = p2.zaehler["sensor.fr_bezug"].ref;
  pruefe("mit Startwert: Anfang aus der Referenz statt geschätzt", r2.refKwh, letzterStand - Math.floor(17993.37), 1e-6);
  const p3 = J.vorbereite({
    n: zr.n, zeit, reihen: reihen2, quellen, geraete,
    referenz: { "sensor.fr_bezug": "sensor.fsz_bezug" }, refFaktoren: { "sensor.fr_bezug": fakB },
    staende: { "sensor.fsz_bezug": st2 }, startWerte: { "sensor.fsz_bezug": 99999 },
  });
  pruefe("unpassender Startwert wird ignoriert", p3.zaehler["sensor.fr_bezug"].ref.refKwh, rb.refKwh, 1e-6);
}
// Zeitraum ganz ohne Referenz (z. B. Vorjahr): alles mit globalen Monatsfaktoren, ohne Faktoren unverändert
{
  const leer = new Float64Array(zr.n).fill(NaN);
  const p2 = J.vorbereite({
    n: zr.n, zeit, reihen: reihen2, quellen, geraete,
    referenz: { "sensor.fr_bezug": "sensor.fsz_bezug" }, refFaktoren: { "sensor.fr_bezug": fakB }, staende: { "sensor.fsz_bezug": leer },
  });
  const r2 = p2.zaehler["sensor.fr_bezug"].ref;
  pruefe("ohne Referenz im Zeitraum: Monatsfaktoren", r2.geschaetztKwh, wahrAb.bezug + wahrVor.bezug, (wahrAb.bezug + wahrVor.bezug) * 0.05);
  const p3 = J.vorbereite({
    n: zr.n, zeit, reihen: reihen2, quellen, geraete,
    referenz: { "sensor.fr_bezug": "sensor.fsz_bezug" }, refFaktoren: {}, staende: { "sensor.fsz_bezug": leer },
  });
  const r3 = p3.zaehler["sensor.fr_bezug"].ref;
  pruefe("ohne Referenz und ohne Faktoren: unverändert", r3.nachher, r3.vorher, 1e-6);
}
// Zählertausch: neuer Stand bestätigt sich → neu ansetzen
{
  const st3 = Float64Array.from(stand.bezug);
  const ab = Math.round((tz.utc(2026, 9, 1) - zr.start) / H);
  for (let i = ab; i < zr.n; i++) if (st3[i] > 0) st3[i] = st3[i] - 20000 + 37;
  const p4 = J.vorbereite({
    n: zr.n, zeit, reihen: reihen2, quellen, geraete,
    referenz: { "sensor.fr_bezug": "sensor.fsz_bezug" }, refFaktoren: { "sensor.fr_bezug": fakB }, staende: { "sensor.fsz_bezug": st3 },
  });
  const r4 = p4.zaehler["sensor.fr_bezug"].ref;
  pruefe("Zählertausch erkannt", r4.neuAngesetzt, 1, 0);
  pruefe("nach Zählertausch: Summe plausibel", r4.nachher, rb.nachher, rb.nachher * 0.02);
}
console.log(fehler ? `\n${fehler} FEHLER` : "\nalles OK");
process.exit(fehler ? 1 : 0);
