require("../peBs-jahresbilanz-card.js");
const J = globalThis.PebsJahresbilanz;
const { erzeuge } = require("./synth.js");

const tz = J.zeitzone("Europe/Berlin");
const jetzt = tz.utc(2026, 12, 4, 22);
const zr = J.berechneZeitraum("12m", tz, jetzt);
console.log("Zeitraum", tz.datum(zr.start), "-", tz.datum(zr.ende), "Stunden", zr.n);
const { ids, reihen, wahr } = erzeuge(tz, zr.start, zr.n);
const zeit = J.zeitachse(zr.start, zr.n, tz);
const geraete = [
  ["Kühlschrank", ids.kuehl], ["NAS", ids.nas], ["HomeAssistant", ids.ha], ["Aquarium", ids.aqua],
  ["WP Heizen", ids.wph], ["WP Warmwasser", ids.wpw], ["Wallbox", ids.wall], ["Geschirrspüler", ids.spuel],
  ["Waschmaschine", ids.wasch], ["Trockner", ids.trock], ["Pool", ids.pool], ["Weihnachten", ids.xmas],
].map(([name, id], k) => ({ id, name, stats: [id], teilVon: null, reihenfolge: k }));
const quellen = {
  plus: [ids.bezug, ids.gen24, ids.primo], minus: [ids.einsp], netz: [ids.bezug],
  akku: [ids.entl], akkuLaden: [ids.lad], einspeisung: [ids.einsp],
};
const t0 = Date.now();
const prep = J.vorbereite({ n: zr.n, zeit, reihen, quellen, geraete });
const t1 = Date.now();
const preis = (p) => new Float64Array(zr.n).fill(p);
const opt = (hoch) => ({
  hochrechnen: hoch, preisNetz: preis(0.35), preisPv: preis(0.08), preisAkku: preis(0.08),
  akkuFaktor: prep.akkuVerhaeltnis, nacht: [1, 5], grundlast: true,
});
const e1 = J.auswerte(prep, opt({}));
const e2 = J.auswerte(prep, opt({ [ids.aqua]: "gleich" }));
const t2 = Date.now();
console.log(`vorbereite ${t1 - t0} ms, 2× auswerte ${t2 - t1} ms`);

let fehler = 0;
const pruefe = (name, ist, soll, tol) => {
  const ok = Math.abs(ist - soll) <= tol;
  if (!ok) fehler++;
  console.log(`${ok ? "OK  " : "FEHL"} ${name}: ist ${ist.toFixed(2)} soll ${soll.toFixed(2)} (±${tol})`);
};
for (const [label, e] of [["ohne Hochrechnung", e1], ["Aquarium gleich", e2]]) {
  console.log(`\n== ${label}`);
  const s = { kwh: 0, n: 0, p: 0, a: 0, cn: 0 };
  for (const g of e.geraete) if (!g.teilVon) for (const k in s) s[k] += g.z[k];
  for (const z of [e.grund.z, e.unbekannt.z]) for (const k in s) s[k] += z[k];
  for (const k in s) pruefe(`Zeilensumme ${k} = Gesamt`, s[k], e.gesamt.z[k], 1e-6);
  pruefe("Gesamt = wahrer Hausverbrauch", e.gesamt.z.kwh, wahr.haus, wahr.haus * 0.001);
  pruefe("Kaufstrom = wahr", e.gesamt.z.n, wahr.netz, wahr.netz * 0.01);
  pruefe("Akku = wahr", e.gesamt.z.a, wahr.akku, wahr.akku * 0.01);
  pruefe("Solar = wahr", e.gesamt.z.p, wahr.pv, wahr.pv * 0.01);
  for (const g of e.geraete) {
    const w = wahr.geraete[g.id];
    console.log(`   ${g.name.padEnd(15)} ${g.z.kwh.toFixed(1).padStart(8)} kWh (wahr ${w.toFixed(1).padStart(8)})  Netz ${g.z.n.toFixed(0).padStart(5)} PV ${g.z.p.toFixed(0).padStart(5)} Akku ${g.z.a.toFixed(0).padStart(5)}  gedeckt ${(g.info.gedeckt / g.info.n * 100).toFixed(1)}%  verworfen ${g.info.verworfen.length} nachtr ${g.info.nachtraege.length} est ${g.z.est.toFixed(1)}`);
  }
  console.log(`   Grundlast ${e.grund.z.kwh.toFixed(1)} (wahr ${wahr.grund.toFixed(1)}), Unbekannt ${e.unbekannt.z.kwh.toFixed(1)} (wahr ${wahr.unbekannt.toFixed(1)})`);
  console.log(`   Grundlast Monate W: ${e.grund.monate.map((m) => m.w.toFixed(0)).join(" ")}`);
  console.log(`   Einspeisung ${e.einspeisung.kwh.toFixed(0)} kWh ${e.einspeisung.eur.toFixed(2)} €, Akkufaktor ${e.akkuFaktor.toFixed(3)}`);
}
const nas = e1.geraete.find((g) => g.id === ids.nas);
pruefe("NAS Sprung verworfen", nas.z.kwh, wahr.geraete[ids.nas] - 16 * 0.016, 0.5);
const pool = e1.geraete.find((g) => g.id === ids.pool);
pruefe("Pool Sprünge verworfen", pool.z.kwh, wahr.geraete[ids.pool], 0.5);
const wall = e1.geraete.find((g) => g.id === ids.wall);
pruefe("Wallbox inkl. Nachtrag", wall.z.kwh, wahr.geraete[ids.wall], 1);
const aqua2 = e2.geraete.find((g) => g.id === ids.aqua);
pruefe("Aquarium gleichmäßig hochgerechnet", aqua2.z.kwh, wahr.geraete[ids.aqua], 5);
// Grundlast = Ø nachts ohne Zähler: wahre Grundlast 0,12 + Ø Rauschen 0,025 kWh/h
pruefe("Grundlast mit Aquarium-Hochrechnung", e2.grund.z.kwh, (0.12 + 0.025) * zr.n, 0.35 * 0.145 * zr.n);
pruefe("Grundlast + Unbekannt = wahr", e2.grund.z.kwh + e2.unbekannt.z.kwh, wahr.grund + wahr.unbekannt, 12);
// Wallbox Mai/Juni: Verteilung nach ungeklärtem Verbrauch – Mix sollte nahe am wahren liegen
const wm = wahr.wallMaiJuni;
console.log(`\nWallbox Mai–Juni wahr: ${wm.kwh.toFixed(0)} kWh, Netz ${(wm.n / wm.kwh * 100).toFixed(0)} %, PV ${(wm.p / wm.kwh * 100).toFixed(0)} %, Akku ${(wm.a / wm.kwh * 100).toFixed(0)} %`);
{
  const g = prep.geraete.find((x) => x.id === ids.wall);
  let k = 0, nn = 0, pp = 0, aa = 0;
  const von = tz.utc(2026, 5, 1), bis = tz.utc(2026, 7, 1, 1);
  for (let i = 0; i < zr.n; i++) {
    const t = zr.start + i * 3600000;
    if (t < von || t >= bis) continue;
    const v = g.vals[i];
    if (v === v) { k += v; nn += v * prep.mN[i]; pp += v * prep.mP[i]; aa += v * prep.mA[i]; }
  }
  console.log(`Wallbox Mai–Juni berechnet: ${k.toFixed(0)} kWh, Netz ${(nn / k * 100).toFixed(0)} %, PV ${(pp / k * 100).toFixed(0)} %, Akku ${(aa / k * 100).toFixed(0)} %`);
}
const wph = e1.geraete.find((g) => g.id === ids.wph);
pruefe("WP Heizen trotz Sprung/Korrektur", wph.z.kwh, wahr.geraete[ids.wph], 10);
const wm2 = wahr.wphMix;
console.log(`WP Heizen wahr: Netz ${(wm2.n / wm2.kwh * 100).toFixed(1)} %, PV ${(wm2.p / wm2.kwh * 100).toFixed(1)} %, Akku ${(wm2.a / wm2.kwh * 100).toFixed(1)} %`);
console.log(`WP Heizen ber.: Netz ${(wph.z.n / wph.z.kwh * 100).toFixed(1)} %, PV ${(wph.z.p / wph.z.kwh * 100).toFixed(1)} %, Akku ${(wph.z.a / wph.z.kwh * 100).toFixed(1)} %  verrechnet ${wph.info.verrechnet} verworfen ${wph.info.verworfen.length}`);
pruefe("WP Netzanteil nahe wahr (Prozentpunkte)", wph.z.n / wph.z.kwh * 100, wm2.n / wm2.kwh * 100, 3);
console.log(fehler ? `\n${fehler} Prüfungen fehlgeschlagen` : "\nAlle Prüfungen bestanden");
process.exit(fehler ? 1 : 0);
