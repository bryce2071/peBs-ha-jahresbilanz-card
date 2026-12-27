// Künstliches Jahr mit den bekannten Datenproblemen des echten Systems
require("../peBs-jahresbilanz-card.js");
const J = globalThis.PebsJahresbilanz;
const H = 3600000;

function erzeuge(tz, start, n, seed = 1) {
  let s = seed;
  const rnd = () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
  const ids = {
    bezug: "sensor.bezug", einsp: "sensor.einsp", gen24: "sensor.gen24_ac", primo: "sensor.primo",
    entl: "sensor.akku_entl", lad: "sensor.akku_lad",
    kuehl: "sensor.kuehl", nas: "sensor.nas", ha: "sensor.ha", aqua: "sensor.aqua", wph: "sensor.wp_heizen",
    wpw: "sensor.wp_ww", wall: "sensor.wallbox", spuel: "sensor.spuel", wasch: "sensor.wasch", trock: "sensor.trock",
    pool: "sensor.pool", xmas: "sensor.xmas",
  };
  const r = {};
  for (const k of Object.keys(ids)) r[ids[k]] = new Float64Array(n).fill(NaN);
  const wahr = { grund: 0, unbekannt: 0, haus: 0, geraete: {}, netz: 0, pv: 0, akku: 0, wallMaiJuni: { n: 0, p: 0, a: 0, kwh: 0 } };
  for (const k of Object.keys(ids)) wahr.geraete[ids[k]] = 0;
  let soc = 5, wpAkk = 0, wpwAkk = 0, wpUeber = 0, wallStau = 0;
  wahr.wphMix = { n: 0, p: 0, a: 0, kwh: 0 };
  const aquaAb = tz.utc(2026, 11, 13);
  const haAus = [tz.utc(2026, 3, 15, 2), tz.utc(2026, 3, 15, 6)]; // 4 Stunden HA aus
  const wallLuecke = [tz.utc(2026, 5, 1), tz.utc(2026, 7, 1)];
  const nasLuecke = [tz.utc(2025, 12, 24, 22), tz.utc(2025, 12, 25, 14)];
  const nachhol = {}; // id -> angestaute kWh
  for (let i = 0; i < n; i++) {
    const t = start + i * H;
    const p = tz.teile(t);
    const m = p.m, h = p.h;
    // PV
    const peak = [1.5, 2.5, 4.5, 6.5, 8, 9, 9, 8, 6, 4, 2, 1.2][m - 1];
    const auf = [8, 7.5, 7, 6.5, 6, 5.5, 5.5, 6, 7, 7.5, 8, 8.5][m - 1];
    const unter = 24 - auf + 1;
    let pv = 0;
    if (h >= auf && h < unter) pv = peak * Math.sin(Math.PI * (h - auf + 0.5) / (unter - auf)) * (0.5 + 0.5 * rnd());
    const pvG = pv * 0.75, pvP = pv * 0.25;
    // Verbraucher (wahre Werte)
    const kuehl = 0.09 + 0.02 * rnd();
    const nas = 0.016, ha = 0.0025, aqua = 0.06;
    const tAussen = [1, 2, 6, 10, 15, 18, 20, 20, 16, 11, 6, 2][m - 1] + 4 * Math.sin((h - 9) / 24 * 2 * Math.PI);
    const wph = Math.max(0, (15 - tAussen) / 12) * (0.8 + 0.4 * rnd());
    const wpw = h === 13 ? 1.2 : 0;
    const tagNr = Math.floor((t - start) / 86400000);
    let wall = 0;
    if (tagNr % 3 === 0 && h >= (pv > 3 ? 11 : 19) && h < (pv > 3 ? 14 : 22)) wall = pv > 3 ? Math.min(7, pv * 0.8) : 11;
    const spuel = h === 20 ? 1.0 : 0;
    const wasch = tagNr % 2 === 0 && h === 10 ? 0.8 : 0;
    const trock = tagNr % 3 === 1 && h === 11 ? 1.2 : 0;
    const poolAn = m >= 5 && m <= 9;
    const pool = poolAn && h >= 9 && h < 17 ? 0.15 : 0;
    const xmasAn = m === 12 || m === 1;
    const xmas = xmasAn && h >= 17 && h < 23 ? 0.03 : 0;
    const grund = 0.12;
    const unb = (h >= 18 && h < 22 ? 0.3 : 0) + (h === 12 ? 0.8 : 0) + 0.05 * rnd();
    const L = kuehl + nas + ha + aqua + wph + wpw + wall + spuel + wasch + trock + pool + xmas + grund + unb;
    // Akku und Netz
    let netzBezug = 0, einsp = 0, c = 0, d = 0;
    const net = L - pv;
    if (net < 0) {
      const S = -net;
      c = Math.min(S, 5, (10 - soc) / 0.93, pvG);
      soc += c * 0.93;
      einsp = S - c;
    } else {
      d = Math.min(net, 5, soc);
      soc -= d;
      netzBezug = net - d;
    }
    const gen24 = pvG - c + d;
    // Wahrheit
    wahr.haus += L; wahr.grund += grund; wahr.unbekannt += unb;
    const fN = netzBezug / L, fA = d / L, fP = 1 - fN - fA;
    wahr.netz += netzBezug; wahr.akku += d; wahr.pv += L - netzBezug - d;
    const g = wahr.geraete;
    g[ids.kuehl] += kuehl; g[ids.nas] += nas; g[ids.ha] += ha; g[ids.aqua] += aqua; g[ids.wph] += wph; g[ids.wpw] += wpw;
    g[ids.wall] += wall; g[ids.spuel] += spuel; g[ids.wasch] += wasch; g[ids.trock] += trock; g[ids.pool] += pool; g[ids.xmas] += xmas;
    if (t >= wallLuecke[0] && t < wallLuecke[1]) {
      wahr.wallMaiJuni.kwh += wall; wahr.wallMaiJuni.n += wall * fN; wahr.wallMaiJuni.p += wall * fP; wahr.wallMaiJuni.a += wall * fA;
    }
    // Zähler schreiben (mit den Problemen)
    const istHaAus = t >= haAus[0] && t < haAus[1];
    const setze = (id, v) => {
      if (istHaAus) { nachhol[id] = (nachhol[id] || 0) + v; return; }
      r[id][i] = v + (nachhol[id] || 0);
      nachhol[id] = 0;
    };
    setze(ids.bezug, netzBezug); setze(ids.einsp, einsp); setze(ids.gen24, gen24);
    if (pvP > 0.001) setze(ids.primo, pvP); // Primo schläft nachts: keine Zeile
    setze(ids.entl, d); setze(ids.lad, c);
    setze(ids.kuehl, kuehl); setze(ids.ha, ha);
    if (t >= nasLuecke[0] && t < nasLuecke[1]) { /* NAS aus, keine Zeile */ }
    else if (t === nasLuecke[1]) setze(ids.nas, 1280.9);
    else setze(ids.nas, nas);
    if (t >= aquaAb) setze(ids.aqua, aqua);
    // WP wie in echt: nachts kein Fortschritt, 23 Uhr Sprung zu viel, 10 Uhr Korrektur
    wpAkk += wph;
    wahr.wphMix.kwh += wph; wahr.wphMix.n += wph * fN; wahr.wphMix.p += wph * fP; wahr.wphMix.a += wph * fA;
    let wpRep = 0;
    if (h >= 10 || h === 23 || h > 10) { wpRep = Math.floor(wpAkk); wpAkk -= wpRep; }
    if (h < 10 && h !== 23) wpRep = 0;
    if (h === 23) { wpRep += 8; wpUeber = 8; }
    if (h === 10) { wpRep -= wpUeber; wpUeber = 0; }
    setze(ids.wph, wpRep);
    wpwAkk += wpw; const wpwInt = Math.floor(wpwAkk); wpwAkk -= wpwInt; setze(ids.wpw, wpwInt);
    const wallStill = t >= tz.utc(2026, 1, 19) && t < tz.utc(2026, 1, 28, 14);
    if (t >= wallLuecke[0] && t < wallLuecke[1]) nachhol[ids.wall] = (nachhol[ids.wall] || 0) + wall;
    else if (wallStill) { wallStau += wall; setze(ids.wall, 0); }
    else {
      let w = wall + wallStau; wallStau = 0;
      if (t === tz.utc(2026, 2, 18, 16)) w -= 6224.1;
      if (t === tz.utc(2026, 2, 18, 17)) w += 6224.1;
      setze(ids.wall, w);
    }
    setze(ids.spuel, spuel); setze(ids.wasch, wasch); setze(ids.trock, trock);
    // Pool: Zeilen bis Ende September, dann Gerät weg; zwei Sprünge
    if (t < tz.utc(2026, 10, 1)) {
      let v = pool;
      if (t === tz.utc(2026, 1, 10, 3)) v += 1324.9;
      if (t === tz.utc(2026, 2, 5, 3)) v -= 1325.0;
      setze(ids.pool, v);
    }
    if (xmasAn || (m === 11 && p.d >= 25)) setze(ids.xmas, xmas);
  }
  return { ids, reihen: r, wahr };
}

module.exports = { erzeuge };
