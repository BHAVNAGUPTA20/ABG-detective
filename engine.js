/* ABG Detective: deterministic calculation engine.
 * Pure functions. No DOM, no network, no language model. Same input, same output.
 * Internal units: mmHg, mmol/L, albumin g/dL, haemoglobin g/dL, FiO2 as a fraction, glucose mmol/L.
 * null or undefined always means "not available". The engine never fills in a missing value.
 */
(function (root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make();
  else root.ABGEngine = make();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* Every threshold the engine uses, in one place. "source" says what kind of rule it is. */
  const RULES = {
    adult: { ph: [7.35, 7.45], pco2: [35, 45], hco3: [22, 26] },
    pregnancy: { ph: [7.40, 7.47], pco2: [28, 32], hco3: [18, 22] },
    hh: { ok: 0.04, minor: 0.08 },            // pH units between printed and Henderson-Hasselbalch pH (app tolerance)
    winterTol: 2,                              // mmHg
    metAlkTol: 2,                              // mmHg
    hco3Tol: 2,                                // mmol/L around respiratory compensation (app tolerance)
    borderline: { pco2: 3, hco3: 1.5 },        // this far outside a band is "possible", further is "likely"
    metAlkBorderline: 3,
    ag: { assumedNormal: 12, notRaisedTo: 12, raisedAbove: 16, lowBelow: 3 }, // used only without a local range
    delta: { nagma: 0.4, mixed: 0.8, alk: 2.0, minHco3Fall: 3 },
    r: 0.8, waterVapour: 47
  };

  /* Plausibility: outside "hard" is treated as an entry error; outside "soft" is shown for a second look. */
  const LIMITS = {
    ph: { name: 'pH', hard: [6.5, 8.0], soft: [6.8, 7.8], unit: '' },
    pco2: { name: 'PaCO₂', hard: [5, 250], soft: [10, 130], unit: 'mmHg' },
    hco3: { name: 'HCO₃⁻', hard: [1, 80], soft: [3, 55], unit: 'mmol/L' },
    po2: { name: 'PaO₂', hard: [10, 750], soft: [30, 600], unit: 'mmHg' },
    so2: { name: 'SaO₂', hard: [5, 100], soft: [50, 100], unit: '%' },
    be: { name: 'Base excess', hard: [-40, 40], soft: [-30, 30], unit: 'mmol/L' },
    lactate: { name: 'Lactate', hard: [0, 40], soft: [0.2, 25], unit: 'mmol/L' },
    na: { name: 'Sodium', hard: [80, 210], soft: [105, 175], unit: 'mmol/L' },
    k: { name: 'Potassium', hard: [1, 12], soft: [1.8, 8.5], unit: 'mmol/L' },
    cl: { name: 'Chloride', hard: [50, 170], soft: [70, 135], unit: 'mmol/L' },
    ica: { name: 'Ionised calcium', hard: [0.2, 4], soft: [0.6, 2], unit: 'mmol/L' },
    glucose: { name: 'Glucose', hard: [0.3, 110], soft: [1.5, 55], unit: 'mmol/L' },
    albumin: { name: 'Albumin', hard: [0.5, 7], soft: [1, 5.6], unit: 'g/dL' },
    hb: { name: 'Haemoglobin', hard: [1.5, 27], soft: [4, 22], unit: 'g/dL' },
    fio2: { name: 'FiO₂', hard: [0.15, 1], soft: [0.21, 1], unit: 'fraction' },
    temp: { name: 'Temperature', hard: [15, 45], soft: [30, 41.5], unit: '°C' },
    ag: { name: 'Anion gap (reported)', hard: [-20, 70], soft: [0, 45], unit: 'mmol/L' }
  };

  const has = v => typeof v === 'number' && Number.isFinite(v);
  const log10 = Math.log10;
  const rd = (v, n = 1) => { const f = 10 ** n; return Math.round((v + Number.EPSILON) * f) / f; };

  /* ---------- Single formulas ---------- */
  const phFrom = (hco3, pco2) => 6.1 + log10(hco3 / (0.03 * pco2));
  const hco3From = (ph, pco2) => 0.03 * pco2 * 10 ** (ph - 6.1);
  const winters = h => ({ mid: 1.5 * h + 8, low: 1.5 * h + 8 - RULES.winterTol, high: 1.5 * h + 8 + RULES.winterTol });
  const metAlkPco2 = h => { const m = 0.7 * (h - 24) + 40; return { mid: m, low: m - RULES.metAlkTol, high: m + RULES.metAlkTol }; };
  function respBands(pco2) {
    const d = pco2 - 40, t = RULES.hco3Tol;
    if (d >= 0) {
      const a = 24 + 0.1 * d, c1 = 24 + 0.35 * d, c2 = 24 + 0.4 * d;
      return { dir: 'up', acute: { mid: a, low: a - t, high: a + t }, chronic: { mid: (c1 + c2) / 2, low: c1 - t, high: c2 + t } };
    }
    const a = 24 + 0.2 * d, c1 = 24 + 0.5 * d, c2 = 24 + 0.4 * d;
    return { dir: 'down', acute: { mid: a, low: a - t, high: a + t }, chronic: { mid: (c1 + c2) / 2, low: c1 - t, high: c2 + t } };
  }
  const anionGap = (na, cl, h) => na - (cl + h);
  const correctAG = (ag, alb) => ag + 2.5 * (4 - alb);
  const standardBE = (ph, h) => 0.93 * (h - 24.4 + 14.8 * (ph - 7.4));
  const pressureAtAltitude = m => 760 * (1 - 2.25577e-5 * m) ** 5.25588;
  const alveolarPO2 = (fio2, pb, pco2) => fio2 * (pb - RULES.waterVapour) - pco2 / RULES.r;
  /* Severinghaus 1979, with the PO2 shifted to pH 7.4 by a fixed Bohr coefficient of 0.48 */
  function satFromPO2(po2, ph) {
    const p = po2 * 10 ** (0.48 * ((has(ph) ? ph : 7.4) - 7.4));
    return 100 / (23400 / (p ** 3 + 150 * p) + 1);
  }
  /* Stable PaCO2 that would leave this bicarbonate if an acute rise sits on a chronic one. Teaching estimate only. */
  const baselinePco2 = (h, p) => (h - 24 + 15 - 0.1 * p) / 0.275;

  /* ---------- Units ---------- */
  const TO = {
    pressure: { mmHg: v => v, kPa: v => v * 7.50062 },
    glucose: { 'mmol/L': v => v, 'mg/dL': v => v / 18.016 },
    lactate: { 'mmol/L': v => v, 'mg/dL': v => v / 9.008 },
    albumin: { 'g/dL': v => v, 'g/L': v => v / 10 },
    hb: { 'g/dL': v => v, 'g/L': v => v / 10, 'mmol/L': v => v * 1.6114 },
    ica: { 'mmol/L': v => v, 'mg/dL': v => v * 0.2495 },
    fio2: { '%': v => v / 100, fraction: v => v }
  };
  const UNIT_OF = { pco2: 'pressure', po2: 'pressure', glucose: 'glucose', lactate: 'lactate', albumin: 'albumin', hb: 'hb', ica: 'ica', fio2: 'fio2' };
  const DEFAULT_UNITS = { pressure: 'mmHg', glucose: 'mg/dL', lactate: 'mmol/L', albumin: 'g/dL', hb: 'g/dL', ica: 'mmol/L', fio2: '%' };
  function toInternal(raw, units) {
    const u = Object.assign({}, DEFAULT_UNITS, units), out = {};
    for (const k in raw) out[k] = !has(raw[k]) ? null : UNIT_OF[k] ? TO[UNIT_OF[k]][u[UNIT_OF[k]]](raw[k]) : raw[k];
    return out;
  }

  /* ---------- Step 1: validation ---------- */
  function validate(v, opt = {}) {
    const issues = []; // {level:'block'|'warn'|'info', code, field, text, suggest?}
    const add = (level, code, field, text, suggest) => issues.push({ level, code, field, text, suggest });
    for (const k in LIMITS) {
      if (!has(v[k])) continue;
      const L = LIMITS[k];
      if (v[k] < L.hard[0] || v[k] > L.hard[1]) {
        let s = null;
        if (k === 'ph' && v[k] >= 65 && v[k] <= 80) s = { field: 'ph', value: rd(v[k] / 10, 2), why: 'a lost decimal point' };
        if (k === 'ph' && v[k] >= 650 && v[k] <= 800) s = { field: 'ph', value: rd(v[k] / 100, 2), why: 'a lost decimal point' };
        if (k === 'ph' && v[k] >= 6500 && v[k] <= 8000) s = { field: 'ph', value: rd(v[k] / 1000, 3), why: 'a lost decimal point' };
        if (k === 'fio2' && v.fio2 >= 0.0019 && v.fio2 <= 0.0101) s = { field: 'fio2', value: rd(v.fio2 * 1e4, 1), why: 'a fraction entered as a percentage' };
        add('block', 'implausible', k, `${L.name} is outside the range compatible with a real sample. Check the entry and its unit.`, s);
      } else if (v[k] < L.soft[0] || v[k] > L.soft[1]) add('warn', 'unusual', k, `${L.name} is extreme. It may be real; confirm it against the printout.`);
    }
    let hh = null;
    if (has(v.ph) && has(v.pco2) && has(v.hco3) && v.pco2 > 0 && v.hco3 > 0) {
      const expectedPh = phFrom(v.hco3, v.pco2), diff = v.ph - expectedPh, a = Math.abs(diff);
      hh = { expectedPh, expectedHco3: hco3From(v.ph, v.pco2), diff, status: a <= RULES.hh.ok ? 'consistent' : a <= RULES.hh.minor ? 'minor' : 'discordant' };
      if (hh.status !== 'consistent') {
        const asKpa = Math.abs(v.ph - phFrom(v.hco3, v.pco2 * 7.50062)) <= RULES.hh.ok;
        const asMm = Math.abs(v.ph - phFrom(v.hco3, v.pco2 / 7.50062)) <= RULES.hh.ok;
        if (asKpa) add('block', 'unit', 'pco2', 'PaCO₂ fits this pH and HCO₃⁻ only if it was printed in kPa. Check the pressure unit.', { unit: 'pressure', value: 'kPa' });
        else if (asMm) add('block', 'unit', 'pco2', 'PaCO₂ fits this pH and HCO₃⁻ only if it was printed in mmHg. Check the pressure unit.', { unit: 'pressure', value: 'mmHg' });
        else if (hh.status === 'discordant') add('block', 'discordant', 'ph', `pH ${v.ph.toFixed(2)}, PaCO₂ ${rd(v.pco2)} and HCO₃⁻ ${rd(v.hco3)} cannot all be right: this PaCO₂ and HCO₃⁻ give pH ${expectedPh.toFixed(2)}. Suspect a transcription error, values from different samples, or an analyser fault.`);
        else add('warn', 'hh-minor', 'hco3', `The three values do not fit exactly: calculated pH is ${expectedPh.toFixed(2)}, printed pH is ${v.ph.toFixed(2)}. ${opt.hco3Source === 'measured' ? 'A laboratory total CO₂ taken at another time often explains this.' : 'Check for a rounding or transcription error, or a bicarbonate from another sample.'}`);
      }
    }
    const art = opt.sample === 'arterial';
    if (has(v.po2) && has(v.so2)) {
      const s = satFromPO2(v.po2, v.ph);
      if (Math.abs(s - v.so2) > 8) add('warn', 'sat', 'so2', `SaO₂ ${rd(v.so2, 0)}% does not match PaO₂ ${rd(v.po2, 0)} mmHg (about ${rd(s, 0)}% expected on a standard curve). Consider carboxyhaemoglobin or methaemoglobin, a shifted curve, an entry error, or a pulse-oximeter reading entered as SaO₂.`);
    }
    if (art && has(v.po2) && v.po2 < 48 && (!has(v.so2) || v.so2 < 80)) add('warn', 'venous', 'po2', 'PaO₂ is in the venous range. Exclude a venous or mixed sample: compare with SpO₂ and repeat if they disagree.');
    if (art && has(v.po2) && has(v.fio2) && has(v.pco2)) {
      const pb = has(opt.pb) ? opt.pb : 780; // the highest realistic sea-level pressure, used only to detect the impossible
      if (v.po2 > alveolarPO2(v.fio2, pb, v.pco2) + 8) add('warn', 'po2-high', 'po2', 'PaO₂ is higher than alveolar gas allows at this FiO₂. Check FiO₂, or suspect an air bubble in the syringe.');
    }
    if (has(v.be) && has(v.ph) && has(v.hco3)) {
      const b = standardBE(v.ph, v.hco3);
      if (Math.abs(b - v.be) > 5) add('warn', 'be', 'be', `Base excess ${rd(v.be)} does not fit this pH and HCO₃⁻ (about ${rd(b)} expected). Check the sign and the value.`);
    }
    if (has(v.ag) && has(v.na) && has(v.cl) && has(v.hco3)) {
      const g = anionGap(v.na, v.cl, v.hco3), withK = has(v.k) ? g + v.k : null;
      if (withK !== null && Math.abs(withK - v.ag) <= 1.5 && Math.abs(g - v.ag) > 1.5) add('info', 'ag-k', 'ag', 'The reported anion gap includes potassium. This app calculates it without potassium.');
      else if (Math.abs(g - v.ag) > 3) add('warn', 'ag', 'ag', `Reported anion gap ${rd(v.ag)} differs from Na⁺ − (Cl⁻ + HCO₃⁻) = ${rd(g)}. The calculated value is used.`);
    }
    if (has(v.temp) && (v.temp < 35 || v.temp > 39)) add('info', 'temp', 'temp', 'Values are interpreted as measured at 37 °C (alpha-stat). If the printout is temperature-corrected, use the 37 °C column.');
    if (has(v.na) && has(v.cl) && v.cl >= v.na) add('block', 'cl', 'cl', 'Chloride is not lower than sodium. The two may be swapped or misread.');
    return { issues, hh, blocked: issues.some(i => i.level === 'block') };
  }

  /* ---------- Steps 2 to 4: acid-base ---------- */
  const NAMES = {
    MAc: 'Metabolic acidosis', MAl: 'Metabolic alkalosis', RAc: 'Respiratory acidosis', RAl: 'Respiratory alkalosis',
    HAGMA: 'High anion gap metabolic acidosis', NAGMA: 'Normal anion gap metabolic acidosis'
  };
  const vs = (x, r) => x < r[0] ? 'low' : x > r[1] ? 'high' : 'normal';

  function compMetabolic(kind, v) {
    const band = kind === 'MAc' ? winters(v.hco3) : metAlkPco2(v.hco3), lim = kind === 'MAc' ? RULES.borderline.pco2 : RULES.metAlkBorderline;
    const over = v.pco2 > band.high ? v.pco2 - band.high : v.pco2 < band.low ? v.pco2 - band.low : 0;
    const out = {
      rule: kind === 'MAc' ? "Winter's formula: expected PaCO₂ = 1.5 × HCO₃⁻ + 8 ± 2" : 'Expected PaCO₂ = 0.7 × (HCO₃⁻ − 24) + 40 ± 2',
      ref: kind === 'MAc' ? 'albert1967' : 'javaheri1982', variable: 'PaCO₂', unit: 'mmHg', actual: v.pco2,
      expected: [{ label: 'Expected', low: band.low, high: band.high, mid: band.mid }],
      difference: v.pco2 - band.mid, appropriate: over === 0, second: null
    };
    if (over) out.second = { code: over > 0 ? 'RAc' : 'RAl', certainty: Math.abs(over) <= lim ? 'possible' : 'likely', basis: `PaCO₂ ${rd(v.pco2)} is ${over > 0 ? 'above' : 'below'} the expected ${rd(band.low)}–${rd(band.high)} mmHg` };
    out.verdict = over === 0 ? 'Appropriate respiratory compensation' : over > 0 ? 'PaCO₂ is higher than expected' : 'PaCO₂ is lower than expected';
    return out;
  }

  function compRespiratory(v, chronicity) {
    const b = respBands(v.pco2), up = b.dir === 'up', h = v.hco3;
    const inA = h >= b.acute.low && h <= b.acute.high, inC = h >= b.chronic.low && h <= b.chronic.high;
    const outer = up ? { lo: b.acute.low, hi: b.chronic.high } : { lo: b.chronic.low, hi: b.acute.high };
    const out = {
      rule: up ? 'HCO₃⁻ rises 1 (acute) or 3.5–4 (chronic) mmol/L per 10 mmHg rise in PaCO₂' : 'HCO₃⁻ falls 2 (acute) or 4–5 (chronic) mmol/L per 10 mmHg fall in PaCO₂',
      ref: 'adrogue2010', variable: 'HCO₃⁻', unit: 'mmol/L', actual: h,
      expected: [{ label: 'If acute', ...b.acute }, { label: 'If chronic', ...b.chronic }],
      difference: h - (chronicity === 'chronic' ? b.chronic.mid : b.acute.mid), appropriate: true, second: null, phase: null
    };
    const second = (code, edge) => ({ code, certainty: Math.abs(h - edge) <= RULES.borderline.hco3 ? 'possible' : 'likely', basis: `HCO₃⁻ ${rd(h)} is ${h < edge ? 'below' : 'above'} the ${h < edge ? 'lowest' : 'highest'} expected value of ${rd(edge)} mmol/L` });
    if (h < outer.lo) { out.appropriate = false; out.second = second('MAc', outer.lo); out.phase = 'below'; out.verdict = 'HCO₃⁻ is lower than any expected response'; }
    else if (h > outer.hi) { out.appropriate = false; out.second = second('MAl', outer.hi); out.phase = 'above'; out.verdict = 'HCO₃⁻ is higher than any expected response'; }
    else if (inA && inC) { out.phase = 'either'; out.verdict = 'Fits an acute or a chronic response; the change is too small to separate them'; }
    else if (inA) {
      out.phase = 'acute'; out.verdict = 'Fits an acute response';
      if (chronicity === 'chronic') out.note = up ? 'The patient is reported to retain CO₂ long term, yet HCO₃⁻ is only at the acute level. Either there was no baseline retention, or a metabolic acidosis is lowering HCO₃⁻.' : 'A chronic process was reported, but HCO₃⁻ is at the acute level.';
    } else if (inC) {
      out.phase = 'chronic'; out.verdict = 'Fits a chronic (renal-compensated) response';
      if (chronicity === 'acute') { out.appropriate = false; out.second = { code: up ? 'MAl' : 'MAc', certainty: 'possible', basis: `The onset is reported as acute, but HCO₃⁻ ${rd(h)} is at the chronic level` }; out.verdict = 'Fits a chronic response, which does not match the reported acute onset'; }
    } else {
      out.phase = 'intermediate'; out.verdict = 'Between the acute and chronic responses';
      out.alternatives = up
        ? ['Acute-on-chronic respiratory acidosis', 'Acute respiratory acidosis with renal compensation still developing (roughly the first 3–5 days)', 'Acute respiratory acidosis with a separate metabolic alkalosis']
        : ['Respiratory alkalosis with renal compensation still developing (roughly 2–3 days)', 'Acute respiratory alkalosis with a separate metabolic acidosis'];
      if (up && chronicity !== 'acute') { const p = baselinePco2(h, v.pco2); if (p > 45 && p < v.pco2) out.baseline = p; }
      if (chronicity === 'acute') { out.appropriate = false; out.second = { code: up ? 'MAl' : 'MAc', certainty: 'possible', basis: `The onset is reported as acute, but HCO₃⁻ ${rd(h)} is beyond the acute range` }; }
    }
    return out;
  }

  function acidBase(v, opt = {}) {
    if (!has(v.ph) || !has(v.pco2) || !has(v.hco3)) return null;
    /* Pregnancy: its own ranges decide what is expected; the compensation rules (baseline 40 and 24) need adult limits. */
    const inside = R => ['ph', 'pco2', 'hco3'].every(k => vs(v[k], R[k]) === 'normal');
    const ref = opt.pregnant && inside(RULES.pregnancy) ? RULES.pregnancy : RULES.adult;
    const st = { ph: vs(v.ph, ref.ph), pco2: vs(v.pco2, ref.pco2), hco3: vs(v.hco3, ref.hco3) };
    const status = v.ph < ref.ph[0] ? 'acidaemia' : v.ph > ref.ph[1] ? 'alkalaemia' : 'normal';
    const res = { ref, states: st, status, primary: null, borderline: false, coPrimary: null, comp: null, why: '', disorders: [], alternatives: [] };
    const add = (code, certainty, basis) => { const e = res.disorders.find(d => d.code === code); if (!e) res.disorders.push({ code, name: NAMES[code], certainty, basis }); else if (certainty === 'likely') e.certainty = 'likely'; };
    const run = code => { res.primary = code; res.comp = code[0] === 'M' ? compMetabolic(code, v) : compRespiratory(v, opt.chronicity); add(code, 'likely', 'Primary process'); if (res.comp.second) add(res.comp.second.code, res.comp.second.certainty, res.comp.second.basis); };
    const { pco2: p, hco3: h } = st;

    if (ref === RULES.pregnancy && status === 'normal' && p === 'normal' && h === 'normal') { res.why = 'pH, PaCO₂ and HCO₃⁻ all lie in the range expected in pregnancy, where chronic hyperventilation lowers PaCO₂ and the kidney lowers HCO₃⁻.'; return res; }
    if (status === 'normal' && p === 'normal' && h === 'normal') { res.pregShift = !!opt.pregnant; res.why = opt.pregnant ? `These values would be normal outside pregnancy. In pregnancy PaCO₂ is usually about 28–32 mmHg and HCO₃⁻ 18–22 mmol/L, so ${v.pco2 > 34 ? 'this PaCO₂ is higher than expected and may mean relative hypoventilation.' : 'compare them with the stage of pregnancy.'}` : 'pH, PaCO₂ and HCO₃⁻ are all within the reference range.'; return res; }

    if (status === 'acidaemia') {
      if (p === 'high' && h === 'low') { run('MAc'); res.coPrimary = 'RAc'; add('RAc', 'likely', 'PaCO₂ is high while HCO₃⁻ is low: both push pH down'); res.why = 'pH is low, PaCO₂ is high and HCO₃⁻ is low. Each change alone lowers pH, so neither is compensation for the other: both are primary.'; }
      else if (p === 'high') { run('RAc'); res.why = 'pH is low and PaCO₂ is high. HCO₃⁻ is not low, so the CO₂ rise explains the acidaemia.'; }
      else if (h === 'low') { run('MAc'); res.why = 'pH is low and HCO₃⁻ is low. PaCO₂ is not high, so it cannot be the cause.'; }
      else { res.borderline = true; run(v.hco3 < 24 && (24 - v.hco3) / 24 >= (v.pco2 - 40) / 40 ? 'MAc' : 'RAc'); res.why = 'pH is just below range while PaCO₂ and HCO₃⁻ are each within range. The larger proportional shift is shown as the leading process, with low confidence.'; }
    } else if (status === 'alkalaemia') {
      if (p === 'low' && h === 'high') { run('MAl'); res.coPrimary = 'RAl'; add('RAl', 'likely', 'PaCO₂ is low while HCO₃⁻ is high: both push pH up'); res.why = 'pH is high, PaCO₂ is low and HCO₃⁻ is high. Each change alone raises pH, so both are primary.'; }
      else if (p === 'low') { run('RAl'); res.why = 'pH is high and PaCO₂ is low. HCO₃⁻ is not high, so the CO₂ fall explains the alkalaemia.'; }
      else if (h === 'high') { run('MAl'); res.why = 'pH is high and HCO₃⁻ is high. PaCO₂ is not low, so it cannot be the cause.'; }
      else { res.borderline = true; run((v.hco3 - 24) / 24 >= (40 - v.pco2) / 40 ? 'MAl' : 'RAl'); res.why = 'pH is just above range while PaCO₂ and HCO₃⁻ are each within range. The larger proportional shift is shown as the leading process, with low confidence.'; }
    } else {
      const acidSide = v.ph < 7.4;
      if (p === 'high' && h === 'high') {
        run(acidSide ? 'RAc' : 'MAl');
        res.why = `pH is within range but PaCO₂ and HCO₃⁻ are both high. pH sits on the ${acidSide ? 'acid' : 'alkaline'} side of 7.40, which points to the ${acidSide ? 'respiratory acidosis' : 'metabolic alkalosis'} as the leading process, because compensation does not overcorrect.`;
        const other = acidSide ? compMetabolic('MAl', v) : compRespiratory(v, opt.chronicity);
        if (other.appropriate && other.phase !== 'intermediate') res.alternatives.push(`${acidSide ? 'Metabolic alkalosis with respiratory compensation' : 'Compensated chronic respiratory acidosis'} also fits these numbers. The history decides.`);
        else if (acidSide && res.comp.appropriate) res.alternatives.push('A respiratory acidosis with a separate metabolic alkalosis can look identical. Diuretics, vomiting, steroids or a previous gas help to separate them.');
      } else if (p === 'low' && h === 'low') {
        const agHigh = opt.agRaised === true;
        run(acidSide || agHigh ? 'MAc' : 'RAl');
        res.why = `pH is within range but PaCO₂ and HCO₃⁻ are both low. ${agHigh ? 'The raised anion gap shows that a metabolic acidosis is present.' : `pH sits on the ${acidSide ? 'acid' : 'alkaline'} side of 7.40, which points to the ${acidSide ? 'metabolic acidosis' : 'respiratory alkalosis'} as the leading process.`}`;
        if (!acidSide && !agHigh) res.alternatives.push('A metabolic acidosis with a separate respiratory alkalosis can look identical. The anion gap helps to separate them.');
        if (acidSide && res.comp.second) res.alternatives.push('Compensated chronic respiratory alkalosis can give a similar pattern if the anion gap is normal.');
      } else {
        res.borderline = true;
        const c = p === 'high' && h !== 'high' ? 'RAc' : p === 'low' && h !== 'low' ? 'RAl' : h === 'low' ? 'MAc' : h === 'high' ? 'MAl' : null;
        if (p === 'high' && h === 'low') { run('MAc'); } else if (p === 'low' && h === 'high') { run('MAl'); } else run(c);
        res.why = 'pH is within range and only one of PaCO₂ and HCO₃⁻ is outside it. This is a minor or early change, and the label carries low confidence.';
      }
    }
    return res;
  }

  /* ---------- Steps 5 and 6: anion gap and delta ---------- */
  function anion(v, opt = {}) {
    if (!has(v.na) || !has(v.cl) || !has(v.hco3)) return null;
    const local = has(opt.agLow) && has(opt.agHigh) && opt.agHigh > opt.agLow;
    const measured = anionGap(v.na, v.cl, v.hco3), corrected = has(v.albumin) ? correctAG(measured, v.albumin) : null;
    const used = corrected === null ? measured : corrected, normal = local ? (opt.agLow + opt.agHigh) / 2 : RULES.ag.assumedNormal;
    let state;
    if (local) state = used > opt.agHigh ? 'raised' : used < opt.agLow ? 'low' : 'normal';
    else state = used > RULES.ag.raisedAbove ? 'raised' : used > RULES.ag.notRaisedTo ? 'indeterminate' : used < RULES.ag.lowBelow ? 'low' : 'normal';
    const out = { measured, corrected, used, normal, local, range: local ? [opt.agLow, opt.agHigh] : null, state, hypoalbuminaemia: has(v.albumin) && v.albumin < 3.5, delta: null };
    if (state === 'raised') {
      const dAG = used - normal, dH = 24 - v.hco3;
      out.delta = { dAG, dH, gap: dAG - dH, starting: v.hco3 + dAG, ratio: dH >= RULES.delta.minHco3Fall ? dAG / dH : null };
      const r = out.delta.ratio;
      out.delta.reading = r === null ? 'hidden' : r < RULES.delta.nagma ? 'nagma' : r < RULES.delta.mixed ? 'mixed' : r <= RULES.delta.alk ? 'pure' : 'alk';
    }
    return out;
  }

  /* Combine anion-gap findings with the pH/PaCO2/HCO3 classification */
  function combine(ab, ag, v) {
    if (!ab) return ab;
    const d = ab.disorders, find = c => d.find(x => x.code === c), respPrimary = ab.primary && ab.primary[0] === 'R';
    const drop = c => { const i = d.findIndex(x => x.code === c); if (i >= 0) return d.splice(i, 1)[0]; return null; };
    ab.notes = [];
    if (ag && ag.state === 'raised') {
      const old = drop('MAc'), basis = `Anion gap ${rd(ag.used)} is raised${ag.corrected !== null ? ' after albumin correction' : ''}`;
      const entry = { code: 'HAGMA', name: NAMES.HAGMA, certainty: 'likely', basis: old && old.basis === 'Primary process' ? 'Primary process' : basis };
      if (old && ab.primary === 'MAc') d.unshift(entry); else d.push(entry);
      const t = ag.delta;
      if (t.reading === 'nagma' || t.reading === 'mixed') {
        if (respPrimary && ab.primary === 'RAl') ab.notes.push('The delta ratio is low, but respiratory alkalosis also lowers HCO₃⁻, so a separate normal anion gap acidosis cannot be inferred from it.');
        else d.push({ code: 'NAGMA', name: NAMES.NAGMA, certainty: t.ratio < 0.7 ? 'likely' : 'possible', basis: `Delta ratio ${rd(t.ratio, 2)}: HCO₃⁻ has fallen more than the anion gap has risen` });
      } else if (t.reading === 'alk' || (t.reading === 'hidden' && t.gap > 6)) {
        const b = t.ratio ? `Delta ratio ${rd(t.ratio, 2)}: HCO₃⁻ is higher than the anion gap predicts` : `Anion gap is up by ${rd(t.dAG)} but HCO₃⁻ has hardly fallen`;
        if (ab.primary === 'RAc') ab.notes.push(`${b}. In respiratory acidosis this can be renal compensation or a metabolic alkalosis; the ratio cannot tell them apart.`);
        else if (!find('MAl')) d.push({ code: 'MAl', name: NAMES.MAl, certainty: 'likely', basis: `${b}, so a metabolic alkalosis or a high baseline HCO₃⁻ is present` });
      }
      if (!ab.primary) { ab.hidden = true; ab.why += ' However, the anion gap is raised: a metabolic acidosis is present and an opposing process is hiding it.'; }
    } else if (ag && find('MAc')) {
      const m = find('MAc');
      if (ag.state === 'normal' || ag.state === 'low') { m.code = 'NAGMA'; m.name = NAMES.NAGMA; }
      else { m.name = 'Metabolic acidosis, anion gap indeterminate'; ab.notes.push('The anion gap falls between the older (8–16) and newer (about 3–12) reference ranges. Enter your laboratory range to classify it.'); }
    }
    const kinds = new Set(d.map(x => ({ HAGMA: 'MAc', NAGMA: 'MAc' })[x.code] || x.code));
    const firm = new Set(d.filter(x => x.certainty === 'likely').map(x => ({ HAGMA: 'MAc', NAGMA: 'MAc' })[x.code] || x.code));
    ab.processes = kinds.size; ab.firmProcesses = firm.size;
    ab.mixed = d.length > 1; ab.triple = firm.size >= 3;
    const w = [...kinds];
    ab.mixedLabel = d.length < 2 ? 'No second disorder detected' : ab.triple ? 'Triple acid–base disorder' :
      kinds.size === 1 ? 'Mixed high and normal anion gap metabolic acidosis' :
      w.includes('MAc') && w.includes('RAc') ? 'Mixed metabolic and respiratory acidosis' :
      w.includes('MAl') && w.includes('RAl') && kinds.size === 2 ? 'Mixed metabolic and respiratory alkalosis' :
      w.includes('MAc') && w.includes('MAl') && kinds.size === 2 ? 'Metabolic acidosis with metabolic alkalosis' :
      kinds.size === 3 ? 'Possible triple acid–base disorder' : 'Mixed disorder with opposing effects on pH';
    if (d.length > 1 && !d.slice(1).some(x => x.certainty === 'likely') && !/^Possible/.test(ab.mixedLabel)) ab.mixedLabel = 'Possible: ' + ab.mixedLabel.charAt(0).toLowerCase() + ab.mixedLabel.slice(1);
    return ab;
  }

  /* ---------- Step 7: oxygenation ---------- */
  function oxygen(v, opt = {}) {
    if (!has(v.po2)) return { available: false, reason: 'PaO₂ was not entered.' };
    if (opt.sample !== 'arterial') return { available: false, reason: opt.sample === 'venous' ? 'This is a venous sample. Arterial oxygenation cannot be assessed from it.' : opt.sample === 'capillary' ? 'This is a capillary sample. Its PO₂ is not a reliable measure of arterial oxygenation.' : 'The sample type is unknown, so PO₂ cannot be treated as arterial.' };
    const out = { available: true, po2: v.po2, level: v.po2 < 40 ? 'severe' : v.po2 < 60 ? 'significant' : v.po2 < 80 ? 'mild' : v.po2 > 120 && has(v.fio2) && v.fio2 > 0.21 ? 'high' : 'adequate', pf: null, pfBand: null, pao2A: null, aa: null, aaExpected: null, aaReason: null };
    if (has(v.fio2)) { out.pf = v.po2 / v.fio2; out.pfBand = out.pf <= 100 ? '≤100' : out.pf <= 200 ? '101–200' : out.pf <= 300 ? '201–300' : '>300'; out.estimated = !!opt.fio2Estimated; }
    if (!has(v.fio2)) out.aaReason = 'FiO₂ is not available.';
    else if (!has(v.pco2)) out.aaReason = 'PaCO₂ is not available.';
    else if (!has(opt.pb)) out.aaReason = 'Barometric pressure or altitude is needed.';
    else if (opt.ecmo) out.aaReason = 'Not valid on ECMO: gas exchange does not take place only in the lung.';
    else {
      out.pb = opt.pb; out.pao2A = alveolarPO2(v.fio2, opt.pb, v.pco2); out.aa = out.pao2A - v.po2;
      if (v.fio2 <= 0.22 && has(opt.age)) { out.aaExpected = opt.age / 4 + 4; out.aaState = out.aa < -8 ? 'impossible' : out.aa > out.aaExpected + 10 ? 'widened' : out.aa > out.aaExpected ? 'borderline' : 'normal'; }
      else out.aaState = out.aa < -8 ? 'impossible' : 'uninterpreted';
    }
    return out;
  }

  /* ---------- Step 8: ventilation ---------- */
  function ventilation(v, ab, opt = {}) {
    if (!has(v.pco2)) return null;
    const ref = opt.pregnant ? RULES.pregnancy.pco2 : RULES.adult.pco2, s = vs(v.pco2, ref);
    const out = { pco2: v.pco2, state: s === 'high' ? 'hypercapnia' : s === 'low' ? 'hypocapnia' : 'normal', marked: v.pco2 >= 60, mv: null };
    if (has(opt.tv) && has(opt.rr)) out.mv = opt.tv * opt.rr / 1000;
    if (ab && ab.primary === 'RAc' && ab.comp) out.aoc = ab.comp.phase === 'intermediate' && opt.chronicity !== 'acute';
    if (has(v.hco3) && v.hco3 < 22) { const w = winters(v.hco3); out.relative = v.pco2 > w.high && s !== 'high'; }
    return out;
  }

  /* ---------- Serial comparison ---------- */
  function compare(prev, now) {
    const rows = [];
    for (const [k, n] of [['ph', 2], ['pco2', 1], ['hco3', 1], ['po2', 0], ['lactate', 1]]) if (has(prev[k]) && has(now[k])) rows.push({ key: k, name: LIMITS[k].name, unit: LIMITS[k].unit, prev: prev[k], now: now[k], delta: rd(now[k] - prev[k], n), dp: n });
    if (has(prev.po2) && has(prev.fio2) && has(now.po2) && has(now.fio2)) rows.push({ key: 'pf', name: 'P/F ratio', unit: 'mmHg', prev: prev.po2 / prev.fio2, now: now.po2 / now.fio2, delta: rd(now.po2 / now.fio2 - prev.po2 / prev.fio2, 0), dp: 0 });
    return rows;
  }

  /* ---------- One call for everything ---------- */
  function analyse(v, opt = {}) {
    const validation = validate(v, opt);
    const missingCore = ['ph', 'pco2', 'hco3'].filter(k => !has(v[k]));
    const out = { values: v, options: opt, validation, missingCore, status: missingCore.length ? 'incomplete' : validation.blocked ? 'blocked' : 'ok' };
    out.ag = validation.blocked ? null : anion(v, opt);
    const ab = validation.blocked || missingCore.length ? null : acidBase(v, { ...opt, agRaised: !!out.ag && out.ag.state === 'raised' });
    out.ab = combine(ab, out.ag, v);
    if (out.ab && opt.sample !== 'arterial') { // PCO2 is not arterial: respiratory conclusions are never firm
      out.ab.provisional = true;
      out.ab.disorders.forEach(d => { if (d.code[0] === 'R') d.certainty = 'possible'; });
    }
    out.oxygen = validation.blocked ? { available: false, reason: 'Withheld until the flagged values are resolved.' } : oxygen(v, opt);
    out.ventilation = validation.blocked || opt.sample === 'venous' ? null : ventilation(v, out.ab, opt);
    return out;
  }

  return { VERSION: '1.0.0', RULES, LIMITS, NAMES, UNIT_OF, DEFAULT_UNITS, TO, has, rd, phFrom, hco3From, winters, metAlkPco2, respBands, anionGap, correctAG, standardBE, pressureAtAltitude, alveolarPO2, satFromPO2, baselinePco2, toInternal, validate, acidBase, anion, combine, oxygen, ventilation, compare, analyse };
});
