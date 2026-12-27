require("../peBs-jahresbilanz-card.js");
const J = globalThis.PebsJahresbilanz;
const { erzeuge } = require("./synth.js");
const tz = J.zeitzone("Europe/Berlin");
let fehler = 0;
const ok = (name, bed) => { if (!bed) fehler++; console.log(`${bed ? "OK  " : "FEHL"} ${name}`); };
// Zeiträume
const jetzt = tz.utc(2026, 12, 4, 23) + 18 * 60000;
for (const art of ["12m", "jahr", "vorjahr"]) {
  const zr = J.berechneZeitraum(art, tz, jetzt);
  const m = J.monatsListe(zr, tz);
  console.log(art, tz.datum(zr.start), tz.teile(zr.start).h, "→", tz.datum(zr.ende), tz.teile(zr.ende).h, "Stunden", zr.n, "Monate", m.length);
}
ok("12m = 8760 h", J.berechneZeitraum("12m", tz, jetzt).n === 8760);
ok("Vorjahr 2025 = 8760 h", J.berechneZeitraum("vorjahr", tz, jetzt).n === 8760);
ok("Jahr bis 23 Uhr (letzte volle Stunde 22–23)", tz.teile(J.berechneZeitraum("jahr", tz, jetzt).ende).h === 23);
// Unter-Geräte: WP gesamt aus zwei Statistiken, darunter Heizen und Warmwasser
const zr = J.berechneZeitraum("12m", tz, tz.utc(2026, 12, 4, 22));
const { ids, reihen } = erzeuge(tz, zr.start, zr.n);
const zeit = J.zeitachse(zr.start, zr.n, tz);
const geraete = [
  { id: "wp", name: "WP gesamt", stats: [ids.wph, ids.wpw], teilVon: null, reihenfolge: 0 },
  { id: ids.wph, name: "Heizen", stats: [ids.wph], teilVon: "wp", reihenfolge: 1 },
  { id: ids.wpw, name: "Warmwasser", stats: [ids.wpw], teilVon: "wp", reihenfolge: 2 },
  { id: ids.wall, name: "Wallbox", stats: [ids.wall], teilVon: null, reihenfolge: 3 },
];
const quellen = { plus: [ids.bezug, ids.gen24, ids.primo], minus: [ids.einsp], netz: [ids.bezug], akku: [ids.entl], akkuLaden: [ids.lad], einspeisung: [ids.einsp] };
const prep = J.vorbereite({ n: zr.n, zeit, reihen, quellen, geraete });
const p = (x) => new Float64Array(zr.n).fill(x);
const e = J.auswerte(prep, { hochrechnen: {}, preisNetz: p(0.35), preisPv: p(0.08), preisAkku: p(0.08), akkuFaktor: 1, nacht: [1, 5], grundlast: true });
const wp = e.geraete.find((g) => g.id === "wp"), h = e.geraete.find((g) => g.name === "Heizen"), w = e.geraete.find((g) => g.name === "Warmwasser");
ok(`WP gesamt (${wp.z.kwh.toFixed(1)}) = Heizen + Warmwasser (${(h.z.kwh + w.z.kwh).toFixed(1)})`, Math.abs(wp.z.kwh - h.z.kwh - w.z.kwh) < 0.01);
let s = 0;
for (const g of e.geraete) if (!g.teilVon) s += g.z.kwh;
s += e.grund.z.kwh + e.unbekannt.z.kwh;
ok(`Kinder nicht doppelt: Zeilen ${s.toFixed(2)} = Gesamt ${e.gesamt.z.kwh.toFixed(2)}`, Math.abs(s - e.gesamt.z.kwh) < 1e-6);
// Preise mit Datum
const pr = J.preisReihe([{ ab: "2026-01-01", preis: 0.40 }, { ab: "2025-01-01", preis: 0.30 }], zeit, {}, 0);
ok("Preisliste: Dez 2025 = 0,30", pr[0] === 0.30);
ok("Preisliste: Ende 2026 = 0,40", pr[zr.n - 1] === 0.40);
ok("Preis aus Entität in ct", J.preisReihe("input_number.x", zeit, { "input_number.x": { state: "35", attributes: { unit_of_measurement: "ct/kWh" } } }, 0)[5] === 0.35);
console.log(fehler ? `${fehler} fehlgeschlagen` : "Alle bestanden");
process.exit(fehler ? 1 : 0);
