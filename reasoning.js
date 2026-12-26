/* Clinical reasoning layer. Reads the engine's result and the interview answers; never recalculates and never guesses.
 * Fixed rules only: the same case always gives the same text. */
(function (root, make) { if (typeof module === 'object' && module.exports) module.exports = make(require('./engine.js')); else root.ABGReason = make(root.ABGEngine); })(typeof self !== 'undefined' ? self : this, function (E) {
  'use strict';
  const { has, rd } = E, n0 = v => rd(v, 0), rng = b => `${rd(b.low)}–${rd(b.high)}`;
  const OPT = {
    setting: { ot: 'Operation theatre / perioperative', icu: 'ICU', ed: 'Emergency department', pacu: 'PACU / recovery', ward: 'Ward', other: 'Other', unknown: 'Unknown / not available' },
    group: { adult: 'Adult', paed: 'Paediatric' },
    conditions: { distress: 'Respiratory distress', shock: 'Shock / haemodynamic instability', sepsis: 'Sepsis', arrest: 'Cardiac arrest / post-ROSC', dka: 'DKA / suspected metabolic crisis', renal: 'Renal failure', copd: 'COPD / chronic respiratory disease', neuro: 'Neurological deterioration', postop: 'Intraoperative or postoperative patient', stable: 'Stable patient', other: 'Other', unknown: 'Unknown / not available' },
    chronic: { copd: 'COPD', ohs: 'Obesity hypoventilation', nmd: 'Neuromuscular disease', ckd: 'Chronic kidney disease', liver: 'Liver disease', diabetes: 'Diabetes', cardiac: 'Heart failure', none: 'None known', unknown: 'Unknown / not available' },
    support: { room: 'Room air', supp: 'Supplemental oxygen (Venturi or other)', nasal: 'Nasal cannula', mask: 'Face mask', nrb: 'Non-rebreathing mask', hfnc: 'HFNC', niv: 'NIV', imv: 'Invasive mechanical ventilation', ecmo: 'ECMO', other: 'Other', unknown: 'Unknown / not available' },
    chronicity: { acute: 'Acute (hours to 2 days)', chronic: 'Known long-term CO₂ retention or chronic change', unknown: 'Unknown / not available' },
    factors: { opioid: 'Opioids or sedatives', nmb: 'Recent neuromuscular blockade', saline: 'Large-volume 0.9% saline', vomiting: 'Vomiting or gastric drainage', diarrhoea: 'Diarrhoea or bowel fistula', diuretic: 'Loop or thiazide diuretic', acetazolamide: 'Acetazolamide', steroid: 'Corticosteroids', transfusion: 'Large transfusion (citrate)', bicarb: 'Bicarbonate given', metformin: 'Metformin', sglt2: 'SGLT2 inhibitor', adrenaline: 'Adrenaline or β-agonist', vasopressor: 'Vasopressor infusion', salicylate: 'Salicylate exposure', toxin: 'Other suspected toxin', alcohol: 'Alcohol excess', starvation: 'Prolonged fasting', laparoscopy: 'CO₂ pneumoperitoneum', seizure: 'Recent seizure', none: 'None of these', unknown: 'Unknown / not available' }
  };

  function options(ctx, v) {
    const pb = ctx.pbMode === 'sea' ? 760 : ctx.pbMode === 'alt' && has(ctx.alt) ? E.pressureAtAltitude(ctx.alt) : ctx.pbMode === 'pb' && has(ctx.pb) ? ctx.pb : null;
    return { sample: ctx.sample, hco3Source: ctx.hco3Source, chronicity: ctx.chronicity || 'unknown', pregnant: ctx.pregnant === 'yes', age: has(ctx.age) ? ctx.age : null, pb, fio2Estimated: !!ctx.fio2Estimated, ecmo: ctx.support === 'ecmo', tv: ctx.tv, rr: ctx.rr, agLow: ctx.agLow, agHigh: ctx.agHigh };
  }

  const CAUSES = {
    HAGMA: [
      ['Lactic acidosis', c => c.v.lactate > 4 || (c.v.lactate > 2 && c.on('shock', 'sepsis', 'arrest')), 'lactate is raised'],
      ['Ketoacidosis (diabetic, alcoholic, starvation, SGLT2 inhibitor)', c => c.on('dka') || c.fx('alcohol', 'starvation', 'sglt2') || (c.ch('diabetes') && c.v.glucose > 14), 'history or glucose fits; measure ketones'],
      ['Uraemia', c => c.on('renal') || c.ch('ckd'), 'renal failure is reported'],
      ['Salicylate poisoning', c => c.fx('salicylate'), 'exposure is reported; measure a level'],
      ['Toxic alcohol or other toxin', c => c.fx('toxin'), 'exposure is suspected; measure an osmolar gap'],
      ['Metformin-associated lactic acidosis', c => c.fx('metformin'), 'metformin use is reported'],
      ['5-oxoproline (paracetamol, malnutrition) or rhabdomyolysis', () => false]],
    NAGMA: [
      ['Chloride load from 0.9% saline', c => c.fx('saline'), 'large-volume saline is reported'],
      ['Gastrointestinal bicarbonate loss', c => c.fx('diarrhoea'), 'diarrhoea or fistula is reported'],
      ['Renal tubular acidosis or early renal failure', c => c.on('renal') || c.ch('ckd'), 'kidney disease is reported'],
      ['Recovery phase of DKA', c => c.on('dka'), 'DKA is reported'],
      ['Acetazolamide', c => c.fx('acetazolamide'), 'use is reported'], ['Ureteric diversion', () => false]],
    MAl: [
      ['Vomiting or gastric drainage', c => c.fx('vomiting'), 'gastric loss is reported'], ['Diuretic therapy', c => c.fx('diuretic'), 'diuretic use is reported'],
      ['Post-hypercapnic state', c => c.vent && (c.on('copd') || c.ch('copd', 'ohs', 'nmd') || c.ctx.chronicity === 'chronic'), 'a chronic CO₂ retainer is on ventilatory support'],
      ['Citrate load', c => c.fx('transfusion'), 'large transfusion is reported'], ['Bicarbonate administration', c => c.fx('bicarb'), 'bicarbonate was given'],
      ['Steroid or mineralocorticoid effect', c => c.fx('steroid'), 'steroid use is reported'], ['Potassium depletion', c => c.v.k < 3.5, 'potassium is low'], ['Contraction alkalosis', () => false]],
    RAc: [
      ['Opioid or sedative hypoventilation', c => c.fx('opioid'), 'exposure is reported'], ['Residual neuromuscular blockade or weakness', c => c.fx('nmb') || c.ch('nmd'), 'the history fits'],
      ['Chronic lung disease, with or without an exacerbation', c => c.on('copd') || c.ch('copd'), 'chronic lung disease is reported'], ['Ventilator settings below current need', c => c.vent, 'the patient is on ventilatory support'],
      ['CO₂ absorption from pneumoperitoneum', c => c.fx('laparoscopy'), 'laparoscopy is reported'], ['Obesity hypoventilation', c => c.ch('ohs'), 'reported'],
      ['Reduced consciousness', c => c.on('neuro', 'arrest'), 'reported'], ['Respiratory muscle fatigue', c => c.on('distress', 'sepsis') && !c.vent, 'respiratory distress or high demand is reported'],
      ['Airway obstruction, pneumothorax or a circuit fault', () => false], ['Increased CO₂ production (fever, malignant hyperthermia)', () => false]],
    RAl: [
      ['Hypoxaemia-driven hyperventilation', c => c.art && c.v.po2 < 65, 'PaO₂ is low'], ['Sepsis', c => c.on('sepsis'), 'sepsis is reported'], ['Salicylate effect', c => c.fx('salicylate'), 'exposure is reported'],
      ['Ventilator set above current need', c => c.vent, 'the patient is on ventilatory support'], ['Liver disease', c => c.ch('liver'), 'liver disease is reported'], ['Pregnancy', c => c.ctx.pregnant === 'yes', 'pregnancy is reported'],
      ['Brainstem or other central cause', c => c.on('neuro'), 'neurological change is reported'], ['Pulmonary embolism, asthma or pneumonia', c => c.on('distress'), 'respiratory distress is reported'], ['Pain or anxiety, after excluding the above', () => false]]
  };

  const TEACH = {
    HAGMA: { q: ['What makes an anion gap look normal when unmeasured acids are present?', 'Low albumin is the commonest reason: each 1 g/dL fall lowers the gap by about 2.5 mmol/L. Bromide, lithium, paraproteins and laboratory error can also lower it.'], mistakes: ['Stopping at “lactic acidosis” without checking ketones, renal function and toxins.', 'Reading the anion gap without the albumin.', 'Calling the low PaCO₂ a second disorder when it matches Winter’s prediction.'], memory: ['GOLD MARK for high-gap causes: Glycols, Oxoproline, L-lactate, D-lactate, Methanol, Aspirin, Renal failure, Ketoacidosis.', 'A memory aid, not a complete list.'], pearl: 'If the lactate explains only part of the gap, something else is making acid.', home: 'Correct the gap for albumin, then ask whether lactate, ketones and renal failure account for all of it.', refs: ['figge1998', 'kraut2007', 'krautlactate2014'] },
    NAGMA: { q: ['How does 0.9% saline cause acidosis when it contains no acid?', 'It has a strong ion difference of zero. A large volume raises chloride more than sodium, lowers the plasma strong ion difference and dilutes bicarbonate, so pH falls.'], mistakes: ['Chasing hypoperfusion when chloride explains the acidosis.', 'Forgetting that a low albumin can hide a raised gap.', 'Giving more saline for an acidosis that saline caused.'], memory: ['Look at chloride first, then gut, then kidney.', 'Chloride given, bicarbonate lost from the bowel, or acid not excreted by the kidney.'], pearl: 'The urine anion gap or osmolar gap separates bowel loss from renal tubular acidosis.', home: 'When the gap is normal, follow the chloride.', refs: ['berend2014', 'kraut2007'] },
    MAc: { q: ['Why must PaCO₂ be compared with a predicted value and not with 40 mmHg?', 'In metabolic acidosis the healthy response is hyperventilation. A PaCO₂ of 38 with HCO₃⁻ 12 means ventilation is failing, though 38 is inside the reference range.'], mistakes: ['Calling a “normal” PaCO₂ reassuring.', 'Naming a cause before calculating the anion gap.', 'Labelling compensation as respiratory alkalosis.'], memory: ['1.5 times the bicarb, plus 8, give or take 2.', 'As a quick check, expected PaCO₂ is close to the last two digits of the pH (7.25 → about 25), in the mid range.'], pearl: 'Compensation never brings pH fully back to normal. If pH is normal, look for a second process.', home: 'Predict PaCO₂ first, then look at the measured one.', refs: ['albert1967', 'berend2014'] },
    MAl: { q: ['Why does metabolic alkalosis persist after vomiting stops?', 'Volume, chloride and potassium depletion make the kidney hold on to bicarbonate. The alkalosis is generated in the stomach but maintained by the kidney.'], mistakes: ['Treating a compensatory PaCO₂ of 50 as respiratory failure.', 'Ignoring chloride and potassium.', 'Ventilating a chronic CO₂ retainer to a normal PaCO₂.'], memory: ['PaCO₂ rises 0.7 for every 1 of bicarbonate.', 'Compensation seldom takes PaCO₂ above about 55 mmHg.'], pearl: 'Urine chloride helps to separate chloride-responsive from chloride-resistant alkalosis, unless diuretics were just given.', home: 'Ask what made the alkalosis, and what is keeping it going.', refs: ['javaheri1982', 'seifter2014'] },
    RAc: { q: ['How do you tell acute from chronic CO₂ retention on one gas?', 'Use bicarbonate. It rises about 1 mmol/L per 10 mmHg if acute and 3.5–4 if chronic. A value between the two suggests acute-on-chronic, or compensation still developing.'], mistakes: ['Judging urgency by PaCO₂ and not by pH and the patient’s state.', 'Reading a normal SpO₂ on oxygen as normal ventilation.', 'Aiming for a normal PaCO₂ in a chronic retainer.'], memory: ['1 – 4 – 2 – 5 for each 10 mmHg.', 'Up 1 acute and up 4 chronic for high CO₂; down 2 acute and down 5 chronic for low CO₂.'], pearl: 'The A–a gradient separates pure hypoventilation (normal gradient) from lung disease (wide gradient).', home: 'PaCO₂ shows how much; bicarbonate shows how long; pH shows how urgent.', refs: ['brackett1965', 'schwartz1965', 'adrogue2010'] },
    RAl: { q: ['A breathless patient’s PaCO₂ rises from 28 to 40 mmHg without treatment. Is this good news?', 'Often not. If respiratory effort is still high, a “normal” PaCO₂ suggests fatigue and impending ventilatory failure.'], mistakes: ['Blaming anxiety before excluding hypoxaemia, sepsis, embolism and salicylate.', 'Missing a high anion gap acidosis behind a near-normal pH.', 'Reading the low HCO₃⁻ as metabolic acidosis when it fits compensation.'], memory: ['1 – 4 – 2 – 5 for each 10 mmHg.', 'For low CO₂: bicarbonate falls 2 if acute and 4–5 if chronic.'], pearl: 'Respiratory alkalosis is often the first gas change in sepsis.', home: 'Hyperventilation is a sign. Find what is driving it.', refs: ['arbus1969', 'krapf1991', 'palmer2020'] },
    normal: { q: ['Can a patient with a normal pH, PaCO₂ and HCO₃⁻ have a serious acid–base disorder?', 'Yes. A high anion gap acidosis and a metabolic alkalosis can cancel each other. The anion gap is the clue.'], mistakes: ['Stopping when the three values look normal.', 'Reading PaO₂ without FiO₂.', 'Ignoring the clinical trajectory.'], memory: ['Three normal numbers still need a fourth: the anion gap.', 'And a fifth: FiO₂.'], pearl: 'Compare with the patient’s own baseline, not only with the reference range.', home: 'A normal gas is one observation at one moment.', refs: ['berend2014', 'kraut2007'] }
  };

  const phaseName = (code, comp, ctx) => {
    if (code === 'RAc') return ({ acute: 'Acute respiratory acidosis', chronic: 'Compensated chronic respiratory acidosis', intermediate: ctx.chronicity === 'chronic' ? 'Acute-on-chronic respiratory acidosis' : ctx.chronicity === 'acute' ? 'Acute respiratory acidosis' : 'Respiratory acidosis, partly compensated (possible acute-on-chronic)' })[comp.phase] || 'Respiratory acidosis';
    if (code === 'RAl') return ({ acute: 'Acute respiratory alkalosis', chronic: 'Chronic respiratory alkalosis', intermediate: 'Respiratory alkalosis, partly compensated' })[comp.phase] || 'Respiratory alkalosis';
    return null;
  };

  function reason(r, ctx) {
    const v = r.values, ab = r.ab, ag = r.ag, ox = r.oxygen, ve = r.ventilation;
    const on = (...k) => k.some(x => (ctx.conditions || []).includes(x)), fx = (...k) => k.some(x => (ctx.factors || []).includes(x)), ch = (...k) => k.some(x => (ctx.chronic || []).includes(x));
    const vent = ['imv', 'niv', 'ecmo'].includes(ctx.support), art = ctx.sample === 'arterial';
    const C = { v, ctx, on, fx, ch, vent, art };
    const out = { refs: new Set(['berend2014']) }, cite = (...i) => i.forEach(x => out.refs.add(x));
    const cx = c => !['unknown', undefined].includes(c), hasContext = (ctx.conditions || []).some(cx) || (ctx.factors || []).some(x => cx(x) && x !== 'none');

    /* headline */
    const acid = ab && ab.disorders.some(d => ['HAGMA', 'NAGMA', 'MAc'].includes(d.code)), confounded = ab && ab.primary && ab.primary[0] === 'R' && acid;
    const names = !ab ? [] : ab.disorders.map((d, i) => {
      let nm = i === 0 && ab.primary && ab.primary === d.code && !confounded ? phaseName(d.code, ab.comp, ctx) || d.name : d.name;
      if (i === 0 && ab.borderline) nm = 'Minor or early ' + nm.toLowerCase();
      return d.certainty === 'possible' && i > 0 ? 'possible ' + nm.toLowerCase() : i > 0 ? nm.charAt(0).toLowerCase() + nm.slice(1) : nm;
    });
    out.names = names;
    out.headline = !ab ? 'Acid–base interpretation withheld' : names.length ? (ab.disorders.length === 2 && ab.disorders[0].code === 'HAGMA' && ab.disorders[1].code === 'NAGMA' ? (ab.disorders[1].certainty === 'possible' ? 'High anion gap metabolic acidosis with possible normal anion gap acidosis' : 'Mixed high and normal anion gap metabolic acidosis') : names[0] + (names.length > 1 ? ' with ' + names.slice(1).join(' and ') : '')) : ab.pregShift ? 'Normal outside pregnancy, but not the expected pattern in pregnancy' : ctx.pregnant === 'yes' ? 'Within the expected range for pregnancy' : 'No acid–base disorder detected';
    out.status = !ab ? '' : `${{ acidaemia: 'Acidaemia', alkalaemia: 'Alkalaemia', normal: 'pH within range' }[ab.status]} (pH ${v.ph.toFixed(2)})`;
    out.primary = !ab ? 'pH, PaCO₂ and HCO₃⁻ are all needed.' : ab.why;

    /* compensation */
    out.comp = [];
    if (ab && ab.comp) {
      const c = ab.comp; cite(c.ref); if (ab.primary === 'RAl') cite('arbus1969', 'krapf1991'); if (ab.primary === 'RAc') cite('brackett1965', 'schwartz1965');
      out.comp.push(c.verdict + '.');
      if (ab.primary[0] === 'M' && c.second && c.second.code === 'RAc') out.comp.push(ctx.support === 'imv' ? 'PaCO₂ is set by the ventilator here, so read this as ventilation that does not match the acid load, not as a diagnosis of lung disease.' : v.pco2 <= 45 ? 'PaCO₂ is not above the reference range, but it is too high for this bicarbonate.' : '');
      if (ab.primary[0] === 'M' && c.second && c.second.code === 'RAl' && ctx.support === 'imv') out.comp.push('PaCO₂ is set by the ventilator here, so this may reflect settings and not the patient’s own drive.');
      if (c.appropriate && ab.primary[0] === 'M') out.comp.push('This is compensation, not a second disorder.');
      if (confounded) out.comp.push('A metabolic acidosis is also lowering HCO₃⁻, so this value cannot be used to time the respiratory change.');
      if (c.note) out.comp.push(c.note);
      if (c.alternatives) out.comp.push('Explanations that fit: ' + c.alternatives.join('; ') + '.');
      if (c.baseline) out.comp.push(`If this is acute-on-chronic, the two rules together suggest a usual PaCO₂ near ${n0(c.baseline)} mmHg. Teaching estimate only; look for an old gas.`);
      if (ab.primary === 'MAc') out.comp.push('Respiratory compensation takes about 12–24 hours to develop fully.');
      if (ab.provisional) out.comp.push('The sample is not confirmed as arterial, so this comparison is provisional.');
      out.comp = out.comp.filter(Boolean);
    }
    out.mixed = !ab ? [] : [ab.mixedLabel + '.', ...ab.disorders.slice(1).map(d => `${d.name} (${d.certainty}): ${d.basis}.`), ...ab.notes, ...ab.alternatives];

    /* anion gap */
    out.ag = [];
    if (!ag) { const lack = [['na', 'sodium'], ['cl', 'chloride'], ['hco3', 'HCO₃⁻']].filter(x => !has(v[x[0]])).map(x => x[1]); out.ag.push(lack.length ? `Not calculated: ${lack.join(' and ')} not available.` : 'Withheld until the flagged values are resolved.'); }
    else {
      cite('kraut2007');
      out.ag.push(`AG = ${rd(v.na)} − (${rd(v.cl)} + ${rd(v.hco3)}) = ${rd(ag.measured)} mmol/L.`);
      if (ag.corrected !== null) { cite('figge1998'); out.ag.push(`Albumin-corrected AG = ${rd(ag.measured)} + 2.5 × (4 − ${rd(v.albumin)}) = ${rd(ag.corrected)} mmol/L.`); if (ag.hypoalbuminaemia) out.ag.push('Albumin is low, so the uncorrected gap underestimates unmeasured anions.'); }
      else out.ag.push('Albumin is not available. If it is low, the true gap is higher than this.');
      out.ag.push(`${{ raised: 'Raised', normal: 'Not raised', low: 'Low: check for laboratory error, low albumin, paraprotein, lithium or bromide', indeterminate: 'Indeterminate' }[ag.state]} against ${ag.local ? `your range of ${ag.range[0]}–${ag.range[1]}` : 'an assumed range (no local range entered; ≤12 not raised, >16 raised)'}.`);
      const d = ag.delta;
      if (d) {
        cite('rastegar2007');
        out.ag.push(d.ratio === null ? `Delta: the gap is up by ${rd(d.dAG)} but HCO₃⁻ is down by only ${rd(Math.max(d.dH, 0))}. A ratio is not reliable here.` : `Delta ratio = (${rd(ag.used)} − ${rd(ag.normal)}) / (24 − ${rd(v.hco3)}) = ${rd(d.ratio, 2)}.`);
        out.ag.push({ nagma: 'Mostly a normal anion gap acidosis, with a small rise in unmeasured anions.', mixed: 'Suggests an additional normal anion gap acidosis.', pure: 'Fits an isolated high anion gap acidosis.', alk: 'Suggests an associated metabolic alkalosis, or a bicarbonate that was high beforehand.', hidden: d.gap > 6 ? 'Suggests a metabolic alkalosis hiding the acidosis.' : 'Too small a change to classify.' }[d.reading]);
        out.ag.push(`Assumes a normal gap of ${rd(ag.normal)} and a starting HCO₃⁻ of 24. The ratio varies widely between patients, so treat it as a pointer.`);
      }
    }

    /* oxygenation */
    out.oxy = [];
    if (!ox.available) out.oxy.push(ox.reason);
    else {
      out.oxy.push(`PaO₂ ${n0(v.po2)} mmHg${has(v.fio2) ? ` on FiO₂ ${n0(v.fio2 * 100)}%${ctx.fio2Estimated ? ' (estimated)' : ''}` : ''}: ${{ severe: 'severe hypoxaemia', significant: 'significant hypoxaemia', mild: 'mildly reduced; relate it to age and FiO₂', adequate: 'adequate', high: 'above usual need' }[ox.level]}.`);
      if (!has(v.fio2)) out.oxy.push('FiO₂ is not known, so P/F ratio and A–a gradient cannot be calculated and PaO₂ cannot be judged properly.');
      else {
        out.oxy.push(`P/F ratio = ${n0(v.po2)} / ${rd(v.fio2, 2)} = ${n0(ox.pf)} mmHg${ox.pf <= 300 ? ` (band ${ox.pfBand})` : ''}.${ctx.fio2Estimated ? ' FiO₂ is an estimate, so this is approximate.' : ''}`);
        if (ox.pf <= 300 && ox.aaState === 'normal') out.oxy.push('P/F ratio is lowered here by the high PaCO₂ and not by a gas-transfer problem: the A–a gradient is normal.');
        else if (ox.pf <= 300) { cite('berlin2012', 'ards2024'); out.oxy.push(`This does not diagnose ARDS. That also needs onset within 1 week of an insult, bilateral opacities on imaging, oedema not fully explained by the heart or fluid overload, and suitable support (PEEP or CPAP ≥5 cmH₂O; or HFNC ≥30 L/min in the 2024 definition).${has(ctx.peep) ? ` PEEP here is ${rd(ctx.peep)} cmH₂O.` : ''}`); }
      }
      if (ox.aa !== null) {
        cite('mellemgaard1966');
        out.oxy.push(`Alveolar PO₂ = ${rd(v.fio2, 2)} × (${n0(ox.pb)} − 47) − ${rd(v.pco2)}/0.8 = ${n0(ox.pao2A)} mmHg; A–a gradient = ${n0(ox.aa)} mmHg.`);
        out.oxy.push({ widened: `Widened for age (about ${n0(ox.aaExpected)} expected): V/Q mismatch, shunt or diffusion impairment.`, borderline: `Slightly above the expected ${n0(ox.aaExpected)} for age.`, normal: `Within the expected ${n0(ox.aaExpected)} for age: ${v.pco2 > 45 && v.po2 < 80 ? 'the low PaO₂ is explained by hypoventilation' : 'no major gas-transfer problem is evident'}.`, impossible: 'A clearly negative gradient is not physiological. Check FiO₂, pressure and the sample.', uninterpreted: v.fio2 > 0.22 ? 'The age rule applies only to room air; the gradient widens as FiO₂ rises, so P/F ratio is more useful here.' : 'Age is needed to judge this value.' }[ox.aaState]);
      } else if (has(v.fio2)) out.oxy.push(`A–a gradient not calculated. ${ox.aaReason}`);
      if (on('arrest') && v.po2 > 120) { cite('ercesicm2025'); out.oxy.push('After ROSC, ERC–ESICM 2025 advises titrating oxygen to SpO₂ 94–98%.'); }
      if (ctx.support === 'ecmo') out.oxy.push('On ECMO, PaO₂ depends on the circuit, the sampling site and native cardiac output.');
    }

    /* ventilation */
    out.vent = [];
    if (!ve) out.vent.push(ctx.sample === 'venous' ? 'Venous PCO₂ cannot stand in for PaCO₂. It can help to screen, not to measure.' : 'PaCO₂ is not available.');
    else {
      const u = art ? 'PaCO₂' : 'PCO₂';
      out.vent.push(`${u} ${rd(v.pco2)} mmHg: ${{ hypercapnia: ve.marked ? 'marked hypercapnia' : 'hypercapnia', hypocapnia: 'hypocapnia', normal: 'within range' }[ve.state]}${ve.relative ? ', but higher than this metabolic acidosis requires' : ''}.`);
      if (ve.mv) out.vent.push(`Set or measured minute ventilation is about ${rd(ve.mv)} L/min (${n0(ctx.tv)} mL × ${n0(ctx.rr)}/min), before dead space.`);
      else if (has(ctx.mv)) out.vent.push(`Minute ventilation is reported as ${rd(ctx.mv)} L/min.`);
      if (ve.aoc) out.vent.push('The bicarbonate pattern raises the possibility of acute-on-chronic respiratory failure.');
      if (ve.state === 'hypercapnia' && (on('copd') || ch('copd', 'ohs', 'nmd'))) { cite('bts2017'); out.vent.push('Risk of hypercapnic failure: BTS advises a target SpO₂ of 88–92%.'); }
      if (ab && ab.primary === 'RAc' && v.ph <= 7.35 && (on('copd') || ch('copd')) && !vent && !on('stable')) { cite('ersats2017'); out.vent.push('ERS/ATS 2017 recommends bilevel NIV for acute or acute-on-chronic respiratory acidosis (pH ≤7.35) from a COPD exacerbation. Whether it suits this patient is a bedside decision.'); }
      if (ctx.support === 'imv' && !ve.mv && !has(ctx.mv)) out.vent.push('Ventilator settings are not available, so PaCO₂ cannot be related to them.');
    }

    /* lactate */
    out.lac = [];
    if (!has(v.lactate)) out.lac.push('Lactate is not available.');
    else {
      cite('krautlactate2014');
      out.lac.push(`Lactate ${rd(v.lactate)} mmol/L: ${v.lactate <= 2 ? 'not raised' : v.lactate < 4 ? 'raised' : 'markedly raised'}.`);
      if (v.lactate > 2) {
        const why = [[on('shock', 'arrest', 'sepsis'), 'reduced or uneven perfusion'], [fx('adrenaline'), 'adrenaline or β-agonist effect'], [fx('metformin'), 'metformin'], [ch('liver'), 'reduced hepatic clearance'], [fx('seizure'), 'recent seizure'], [on('dka'), 'DKA'], [fx('alcohol'), 'alcohol'], [fx('salicylate'), 'salicylate']].filter(x => x[0]).map(x => x[1]);
        out.lac.push(why.length ? `Possible contributors from the history: ${why.join(', ')}.` : 'No contributor was identified from the history given. Consider perfusion, drugs, liver function, seizure and thiamine deficiency.');
        out.lac.push('A raised lactate does not by itself prove tissue hypoxia or shock. Read it with capillary refill, blood pressure, urine output and mental state.');
        if (on('sepsis', 'shock')) { cite('ssc2026'); out.lac.push('SSC 2026 suggests serial lactate when it is raised in sepsis, with capillary refill as an adjunct.'); }
      } else if (on('shock', 'sepsis')) out.lac.push('A normal lactate does not exclude hypoperfusion.');
    }
    out.trend = [];
    if (ctx.prev) {
      out.trendRows = E.compare(ctx.prev, v); const g = k => out.trendRows.find(x => x.key === k);
      const L = g('lactate'); if (L && L.prev > 0) out.trend.push(`Lactate has ${L.delta > 0.2 ? 'risen' : L.delta < -0.2 ? 'fallen' : 'not changed much'} from ${rd(L.prev)} to ${rd(L.now)} mmol/L (${L.delta > 0 ? '+' : ''}${n0((L.now - L.prev) / L.prev * 100)}%).`);
      const p = g('pco2'), h = g('ph'); if (p && h && Math.abs(p.delta) >= 5) out.trend.push(`PaCO₂ has ${p.delta > 0 ? 'risen' : 'fallen'} by ${rd(Math.abs(p.delta))} mmHg and pH has ${h.delta > 0 ? 'risen' : h.delta < 0 ? 'fallen' : 'not changed'}${h.delta ? ' by ' + Math.abs(h.delta).toFixed(2) : ''}.`);
      const f = g('pf'); if (f && Math.abs(f.delta) >= 20) out.trend.push(`P/F ratio has ${f.delta > 0 ? 'improved' : 'worsened'} from ${n0(f.prev)} to ${n0(f.now)}.`);
      if (out.trendRows.length && !out.trend.length) out.trend.push('No large change from the previous gas.');
    }

    /* differential */
    out.causes = !ab ? [] : ab.disorders.map(d => {
      const list = CAUSES[d.code] || (d.code === 'MAc' ? CAUSES.HAGMA.concat(CAUSES.NAGMA) : []);
      return { code: d.code, name: d.name, fits: list.filter(x => x[1](C)).map(x => `${x[0]} (${x[2]})`), consider: list.filter(x => !x[1](C)).map(x => x[0]) };
    });

    /* concerns */
    const A = out.alerts = [], al = (level, title, why) => A.push({ level, title, why }), shocky = on('shock', 'sepsis', 'arrest');
    if (ab) {
      if (ctx.pregnant === 'yes' && v.pco2 >= 38 && v.ph <= 7.42) al('important', `PaCO₂ ${rd(v.pco2)} mmHg in pregnancy`, 'Higher than the usual 28–32. Look for hypoventilation, fatigue or sedation.');
      if (v.ph < 7.2) al('immediate', `Severe acidaemia, pH ${v.ph.toFixed(2)}`, 'Below 7.20, circulation and drug response can deteriorate. The cause decides the treatment.');
      else if (v.ph < 7.3) al('important', `Acidaemia, pH ${v.ph.toFixed(2)}`, 'Follow the direction of change with a repeat gas.');
      if (v.ph > 7.6) al('immediate', `Severe alkalaemia, pH ${v.ph.toFixed(2)}`, 'Risk of arrhythmia, seizure, low ionised calcium and hypoventilation.');
      else if (v.ph >= 7.55) al('important', `Alkalaemia, pH ${v.ph.toFixed(2)}`, 'Check potassium and ionised calcium.');
      const rac = ab.disorders.find(d => d.code === 'RAc');
      if (rac && ab.primary === 'RAc' && v.ph < 7.255 && v.pco2 > 50) al('immediate', `Hypercapnia with acidaemia, PaCO₂ ${rd(v.pco2)} mmHg`, 'Ventilation is failing now. Check airway, consciousness and respiratory effort.');
      else if (ab.primary === 'RAc' && v.ph < 7.35) al('important', `Hypercapnia, PaCO₂ ${rd(v.pco2)} mmHg`, 'pH is below range, so part of this rise is recent.');
      else if (v.pco2 >= 60 && ab.primary === 'RAc') al('note', `PaCO₂ ${rd(v.pco2)} mmHg with pH in range`, 'Fits long-standing retention. Not flagged as urgent on this value alone.');
      if (rac && ab.primary === 'MAc') al(v.ph < 7.255 && rac.certainty === 'likely' ? 'immediate' : 'important', 'Ventilation is not matching the acid load', `PaCO₂ ${rd(v.pco2)} against an expected ${rng(ab.comp.expected[0])} mmHg. ${ctx.support === 'imv' ? 'Review ventilation in context.' : 'Look for fatigue, sedation or lung disease.'}`);
      if (ab.mixed && ab.disorders.slice(1).some(d => d.certainty === 'likely')) al('important', ab.mixedLabel, ab.disorders.map(d => d.name).join(' + ') + '.');
      if (ve && ve.aoc) al('important', 'Possible acute-on-chronic respiratory failure', 'HCO₃⁻ lies between the acute and chronic predictions. Look for an old gas.');
      if (ab.disorders.some(d => d.code === 'HAGMA') && !(v.lactate > 4)) al('important', 'Raised anion gap needs a cause', has(v.lactate) ? `Lactate ${rd(v.lactate)} does not account for all of it. Check ketones, renal function and toxins.` : 'Lactate is not available. Check lactate, ketones, renal function and toxins.');
    }
    if (ox.available) {
      if (v.po2 < 50) al('immediate', `Hypoxaemia, PaO₂ ${n0(v.po2)} mmHg`, 'On the steep part of the dissociation curve: a small further fall drops saturation quickly. Confirm the sample is arterial.');
      else if (v.po2 < 60) al(on('copd') || ch('copd') ? 'important' : 'immediate', `Hypoxaemia, PaO₂ ${n0(v.po2)} mmHg`, on('copd') || ch('copd') ? 'Relate it to the patient’s usual level and target saturation.' : 'Below 60 mmHg meets the usual definition of respiratory failure.');
      if (ox.pf !== null && ox.pf <= 100) al('immediate', `P/F ratio ${n0(ox.pf)}`, 'Severe impairment of oxygen transfer at this FiO₂.');
      else if (ox.pf !== null && ox.pf <= 200) al('important', `P/F ratio ${n0(ox.pf)}`, 'Marked impairment of oxygen transfer.');
      if (v.po2 > 150 && v.fio2 > 0.3) al(on('arrest') ? 'important' : 'note', `PaO₂ ${n0(v.po2)} mmHg is above need`, on('arrest') ? 'Avoid prolonged hyperoxaemia after ROSC.' : 'Review whether this FiO₂ is still needed.');
    }
    if (v.lactate >= 4) al(shocky || (has(v.ph) && v.ph < 7.3) ? 'immediate' : 'important', `Lactate ${rd(v.lactate)} mmol/L`, shocky ? 'With the reported instability, assess perfusion now and repeat.' : 'Find the cause and repeat.');
    else if (v.lactate > 2) al('important', `Lactate ${rd(v.lactate)} mmol/L`, 'Raised. Interpret with perfusion and drugs.');
    if (v.k >= 6.5) al('immediate', `Potassium ${rd(v.k)} mmol/L`, 'Risk of arrhythmia. Get an ECG and exclude haemolysis.'); else if (v.k >= 6) al('important', `Potassium ${rd(v.k)} mmol/L`, 'Check the ECG, haemolysis and trend.');
    if (v.k < 2.5) al('immediate', `Potassium ${rd(v.k)} mmol/L`, 'Risk of arrhythmia and muscle weakness.'); else if (v.k < 3.1) al('important', `Potassium ${rd(v.k)} mmol/L`, 'Correcting pH shifts potassium further.');
    if (v.k >= 3.1 && v.k < 6 && on('dka')) al('important', `Potassium ${rd(v.k)} mmol/L in suspected DKA`, 'Body stores are usually depleted and the level falls with insulin.');
    if (v.na < 120 || v.na > 160) al('important', `Sodium ${n0(v.na)} mmol/L`, 'Symptoms and speed of onset decide urgency. Confirm on a laboratory sample.');
    if (v.ica < 0.8) al('immediate', `Ionised calcium ${rd(v.ica, 2)} mmol/L`, 'Can impair contractility and clotting.'); else if (v.ica < 1) al('important', `Ionised calcium ${rd(v.ica, 2)} mmol/L`, 'Low. Alkalaemia and citrate lower it further.');
    if (v.glucose < 3) al('immediate', `Glucose ${rd(v.glucose)} mmol/L (${n0(v.glucose * 18.016)} mg/dL)`, 'Hypoglycaemia. Confirm at the bedside.');
    if (v.hb < 7) al('important', `Haemoglobin ${rd(v.hb)} g/dL`, 'Oxygen content is low even when PaO₂ is good.');
    r.validation.issues.filter(i => i.level === 'warn').forEach(i => al(i.code === 'venous' ? 'important' : 'note', 'Check the data', i.text));
    const ord = { immediate: 0, important: 1, note: 2 }; A.sort((a, b) => ord[a.level] - ord[b.level]);

    /* missing information */
    const M = out.missing = [], ms = (what, why) => M.push({ what, why });
    if (!has(v.na) || !has(v.cl)) ms('Sodium and chloride', 'Without them the anion gap is unknown and a hidden metabolic acidosis cannot be excluded.');
    if (!has(v.albumin)) ms('Albumin', 'Low albumin hides a raised anion gap.');
    if (ag && !ag.local) ms('Your laboratory’s anion gap range', 'An assumed range was used.');
    if (!has(v.lactate)) ms('Lactate', 'Needed to assess perfusion and explain an acidosis.');
    if (art && !has(v.po2)) ms('PaO₂', 'Oxygenation cannot be assessed.');
    if (!has(v.fio2)) ms('FiO₂ or oxygen delivery', 'PaO₂ has no meaning without it.');
    if (art && has(v.po2) && has(v.fio2) && ox.aa === null && ctx.support !== 'ecmo') ms('Altitude or barometric pressure', 'Needed for the A–a gradient.');
    if (!has(ctx.age)) ms('Age', 'Needed to judge PaO₂ and the A–a gradient.');
    if (!hasContext) ms('Clinical condition', 'The cause of the pattern cannot be inferred from numbers alone.');
    if (ab && ab.primary === 'RAc' && (ctx.chronicity || 'unknown') === 'unknown') ms('Baseline PaCO₂ or an old gas', 'Separates acute from acute-on-chronic.');
    if (ctx.support === 'imv' && !(has(ctx.tv) && has(ctx.rr)) && !has(ctx.mv)) ms('Ventilator settings', 'PaCO₂ cannot be related to delivered ventilation.');
    if (ctx.sample === 'unknown') ms('Sample type', 'Arterial rules cannot be applied until this is known.');
    if (ab && ab.disorders.some(d => ['HAGMA', 'MAc'].includes(d.code))) ms('Ketones, creatinine and drug or toxin history', 'Needed to explain the acidosis if not already known.');
    if (ab && ab.disorders.some(d => d.code === 'MAl')) ms('Urine chloride and volume status', 'Separates chloride-responsive from resistant alkalosis.');

    /* cautions */
    out.cautions = [];
    if (ctx.sample === 'venous') { cite('byrne2014'); out.cautions.push('Venous sample: pH is usually about 0.03 lower than arterial. Venous PCO₂ is not interchangeable with PaCO₂, so compensation and mixed-disorder results are provisional.'); }
    if (ctx.sample === 'capillary') out.cautions.push('Capillary sample: reliable only if well arterialised and perfused. PO₂ is not used.');
    if (ctx.sample === 'unknown') out.cautions.push('The sample type is unknown. Oxygenation is withheld and respiratory conclusions are provisional.');
    if (ctx.group === 'paed') out.cautions.push('Adult reference ranges and compensation rules are used. Infants and young children normally have lower HCO₃⁻ and PaCO₂; use paediatric ranges and senior advice.');
    if (ctx.pregnant === 'yes') { cite('templeton1976'); out.cautions.push(`Normal PaCO₂ in pregnancy is about 28–32 mmHg and HCO₃⁻ 18–22. The compensation formulas assume 40 and 24, so use them with care. A mild respiratory alkalosis can be physiological.${v.pco2 >= 38 ? ' A PaCO₂ near 40 in pregnancy can mean ventilatory failure.' : ''}`); }
    if (ctx.support === 'ecmo') out.cautions.push('On ECMO, sweep gas sets PaCO₂. Compensation rules describe the patient’s own lungs and kidneys and may mislead.');
    if (ctx.hco3Source === 'app') out.cautions.push('HCO₃⁻ was calculated here from pH and PaCO₂ at your request. The internal consistency check therefore cannot detect an error in pH or PaCO₂.');
    if (ctx.hco3Source === 'unknown' || !ctx.hco3Source) out.cautions.push('It is not known whether HCO₃⁻ was calculated by the analyser or measured in the laboratory.');
    if (fx('bicarb')) out.cautions.push('Recent bicarbonate changes HCO₃⁻ and PaCO₂; the compensation rules may not apply.');

    /* integrated paragraph */
    const I = out.integrated = [];
    if (!ab) I.push('There is no safe acid–base interpretation until the values are complete and consistent.');
    else {
      I.push(names.length ? `The gas shows ${out.headline.charAt(0).toLowerCase() + out.headline.slice(1)}, with ${ab.status === 'normal' ? 'pH within range' : ab.status} at pH ${v.ph.toFixed(2)}.` : `The gas shows ${ab.pregShift ? 'values that are normal outside pregnancy but unexpected in pregnancy' : ctx.pregnant === 'yes' ? 'values expected in pregnancy' : 'no acid–base disorder'} at pH ${v.ph.toFixed(2)}.`);
      const fits = [...new Set(out.causes.flatMap(c => c.fits))];
      if (names.length) I.push(!hasContext ? 'No clinical condition was given, so the cause cannot be suggested from this gas.' : fits.length ? `From the history given, explanations to consider are: ${fits.join('; ')}.` : 'None of the reported conditions directly explains this pattern. Revisit the history, drugs and fluids.');
      if (ox.available && v.po2 < 80 && ve) I.push(ox.aaState === 'widened' ? 'Hypoxaemia with a widened A–a gradient points to a lung or pulmonary vascular problem.' : ox.aaState === 'normal' && v.pco2 > 45 ? 'Hypoxaemia is explained by hypoventilation, since the A–a gradient is normal.' : ox.pf !== null && ox.pf <= 300 ? 'The low P/F ratio shows impaired gas transfer; examination and imaging are needed to find the cause.' : 'PaO₂ is mildly reduced or cannot be judged without more information.');
      else if (ox.available && ox.pf !== null && ox.pf <= 300) I.push('PaO₂ is acceptable only because of added oxygen; the P/F ratio shows impaired transfer.');
      if (ab.disorders.some(d => ['HAGMA', 'NAGMA', 'MAc'].includes(d.code)) && v.ph <= 7.2 && (on('sepsis', 'shock') || on('renal'))) { cite('ssc2026', 'bicaricu2'); I.push('Bicarbonate is debated here: see the References section on where guidelines and trials differ. This app does not recommend it either way.'); }
      I.push('The gas describes a pattern, not a diagnosis. Confirm it against the patient.');
    }

    /* teaching */
    const key = !ab || !ab.disorders.length ? 'normal' : ab.primary === 'MAc' ? (['HAGMA', 'NAGMA'].includes(ab.disorders[0].code) ? ab.disorders[0].code : 'MAc') : ab.primary || 'HAGMA';
    const t = out.teach = TEACH[key]; cite(...t.refs);
    const c = ab && ab.comp;
    out.clues = [
      ['The first look', 'What should you notice immediately?', !ab ? 'The values do not support interpretation yet.' : [out.status + '.', A.find(x => x.level === 'immediate' && !/pH/.test(x.title)) ? `Act on this first: ${A.find(x => x.level === 'immediate' && !/pH/.test(x.title)).title}.` : A.some(x => x.level === 'immediate') ? 'The pH itself is the urgent finding.' : 'No immediately dangerous value stands out.', ox.available ? out.oxy[0] : ''].filter(Boolean).join(' ')],
      ['The pattern', 'What does the relationship between pH, PaCO₂ and HCO₃⁻ show?', out.primary],
      ['The compensation', 'What would the expected response be?', !c ? 'No primary process was identified, so there is nothing to compensate for.' : `${c.rule}. ${c.expected.map(x => `${x.label}: ${rng(x)} ${c.unit}`).join('; ')}. Measured: ${rd(c.actual)}. ${c.verdict}.`],
      ['The hidden disorder', 'Could there be a mixed disturbance?', ab ? [out.mixed.join(' '), ag ? `Anion gap ${rd(ag.used)}${ag.corrected !== null ? ' (albumin-corrected)' : ''}.` : 'The anion gap is not available, so a hidden metabolic acidosis is not excluded.'].join(' ') : 'Cannot be assessed.'],
      ['Clinical correlation', 'Which conditions in this patient can explain it?', !names.length ? 'No disorder to explain. Relate the gas to the reason it was taken.' : out.causes.map(x => `${x.name}: ${x.fits.length ? x.fits.join('; ') : 'nothing in the history given; consider ' + x.consider.slice(0, 3).join(', ').toLowerCase()}`).join('. ') + '.'],
      ['Examiner’s question', t.q[0], t.q[1]]
    ];
    out.questions = ab ? questions(r, ctx, out) : [];
    out.unlikely = ab ? unlikely(r, out) : [];
    out.refs = [...out.refs];
    return out;
  }

  function unlikely(r) {
    const { ab, values: v, ag } = r, p = ab.primary, u = [];
    if (p === 'MAc' && !ab.coPrimary) u.push(`Primary respiratory acidosis: PaCO₂ would be above 45, and it is ${rd(v.pco2)}.`);
    if (p === 'MAl' && !ab.coPrimary) u.push(`Primary respiratory alkalosis: HCO₃⁻ would be normal or low, and it is ${rd(v.hco3)}.`);
    if (p === 'RAc') u.push(`Primary metabolic acidosis: HCO₃⁻ would be low, and it is ${rd(v.hco3)}.`);
    if (p === 'RAl') u.push(`Primary metabolic alkalosis: HCO₃⁻ would be high, and it is ${rd(v.hco3)}.`);
    if (ab.comp && ab.comp.appropriate && p[0] === 'M') u.push(`A second respiratory disorder: PaCO₂ is within the predicted ${rng(ab.comp.expected[0])} mmHg.`);
    if (ag && ag.state === 'normal') u.push(`A high anion gap acidosis: the gap is ${rd(ag.used)} mmol/L.`);
    if (ag && ag.delta && ag.delta.reading === 'pure') u.push(`An added metabolic alkalosis or normal-gap acidosis: the delta ratio is ${rd(ag.delta.ratio, 2)}, though the ratio is imprecise.`);
    if (!p && !ab.hidden) u.push('Any single disorder: all three values are in range.');
    return u;
  }

  /* Teaching-mode questions. The correct option comes from the engine, never from a language model. */
  function questions(r, ctx, out) {
    const { ab, ag, oxygen: ox, values: v } = r, Q = [], c = ab.comp;
    const q = (ask, opts, a, clues, explain) => Q.push({ ask, opts, a, clues, explain });
    q('Is the patient acidaemic or alkalaemic?', ['Acidaemic', 'Alkalaemic', 'pH is within range'], { acidaemia: 0, alkalaemia: 1, normal: 2 }[ab.status], [`Look only at the pH: ${v.ph.toFixed(2)}.`, `The reference range used is ${ab.ref.ph[0].toFixed(2)}–${ab.ref.ph[1].toFixed(2)}.`, 'A pH within range can still sit on one side of 7.40. That side matters later.'], `${out.status}.${ab.status === 'normal' ? ' That does not exclude a disorder.' : ''}`);
    const lo = ab.states.pco2, hh = ab.states.hco3, acidC = lo === 'high', alkC = lo === 'low', acidH = hh === 'low', alkH = hh === 'high';
    const offset = ab.status === 'normal' && ((acidC && alkH) || (alkC && acidH));
    const a2 = ab.coPrimary ? 2 : offset ? 3 : !ab.primary || ab.borderline ? 4 : ab.primary[0] === 'R' ? 0 : 1;
    q('Which value explains the direction of the pH?', ['PaCO₂', 'HCO₃⁻', 'Both push pH the same way', 'Both are abnormal and offset each other', 'Neither clearly'], a2, ['CO₂ is an acid. HCO₃⁻ is a base.', `PaCO₂ is ${lo} and HCO₃⁻ is ${hh}.`, 'Ask of each value: if this were the only change, which way would pH move?'], ab.why);
    const a3 = ab.coPrimary ? 2 : !ab.primary ? 3 : ab.primary[0] === 'M' ? 0 : 1;
    q('Is the leading problem metabolic or respiratory?', ['Metabolic', 'Respiratory', 'Both are primary', 'No leading problem on these three values'], a3, ['Match the pH direction to the value that can cause it.', 'The other value is then either compensation or a second problem.', ab.status === 'normal' ? 'With pH in range, use the side of 7.40 and the anion gap.' : 'Compensation never overshoots: it cannot drag pH past normal.'], ab.primary ? `${E.NAMES[ab.primary]}${ab.coPrimary ? ' and ' + E.NAMES[ab.coPrimary].toLowerCase() : ''}.` : 'pH, PaCO₂ and HCO₃⁻ do not show one.');
    if (c) {
      const met = ab.primary[0] === 'M', b = c.expected[0], m = Math.round(b.mid), st = met ? 9 : 5;
      const vals = [...new Set([m, m + st, Math.max(m - st, 6), met && Math.abs(40 - m) > 4 ? 40 : m + 2 * st])].sort((x, y) => x - y).slice(0, 4);
      if (!vals.includes(m)) vals[0] = m;
      q(met ? 'What PaCO₂ should this patient have if compensation is normal?' : 'If this change were acute, what HCO₃⁻ would you expect?', vals.map(x => `About ${x} ${c.unit}`), vals.indexOf(m), [met ? 'The lungs respond to a metabolic problem within hours.' : 'In the first hours only buffering changes HCO₃⁻, so the shift is small.', c.rule + '.', met ? `Put HCO₃⁻ ${rd(v.hco3)} into the formula.` : `PaCO₂ differs from 40 by ${rd(Math.abs(v.pco2 - 40))} mmHg.`], c.expected.map(x => `${x.label}: ${rng(x)} ${c.unit}`).join('. ') + '.');
      if (met) q('Is the compensation appropriate?', ['Yes', 'No: PaCO₂ is higher than expected', 'No: PaCO₂ is lower than expected'], c.appropriate ? 0 : c.difference > 0 ? 1 : 2, [`Measured PaCO₂ is ${rd(v.pco2)} mmHg.`, `Compare it with ${rng(b)}, not with 35–45.`, 'A value inside the reference range can still be wrong for this bicarbonate.'], out.comp.join(' '));
      else q('Which response does the measured HCO₃⁻ fit?', ['Acute', 'Chronic', 'Between acute and chronic', 'Outside both: a metabolic disorder is present', 'Acute and chronic overlap here'], { acute: 0, chronic: 1, intermediate: 2, below: 3, above: 3, either: 4 }[c.phase], [`Measured HCO₃⁻ is ${rd(v.hco3)} mmol/L.`, c.expected.map(x => `${x.label}: ${rng(x)}`).join('; ') + '.', 'Between the bands, use the history: old gases, clinic letters, morning headache, polycythaemia.'], out.comp.join(' '));
    }
    const pool = ['No second disorder detected', 'Mixed metabolic and respiratory acidosis', 'Mixed high and normal anion gap metabolic acidosis', 'Metabolic acidosis with metabolic alkalosis', 'Triple acid–base disorder', 'Mixed metabolic and respiratory alkalosis'];
    const ops = [...new Set([pool[0], ab.mixedLabel, ...pool.slice(1)])].slice(0, 4).sort((x, y) => x === pool[0] ? -1 : y === pool[0] ? 1 : x.localeCompare(y));
    q('Is there a second disorder?', ops, ops.indexOf(ab.mixedLabel), ['Use two checks: compensation, and the anion gap.', ag ? `The anion gap is ${rd(ag.measured)}${ag.corrected !== null ? `, or ${rd(ag.corrected)} after albumin correction` : ''}.` : 'The anion gap cannot be calculated from the values given.', ag && ag.delta && ag.delta.ratio ? `The delta ratio is ${rd(ag.delta.ratio, 2)}.` : 'If compensation fits and the gap is not raised, a second disorder is unlikely.'], out.mixed.join(' '));
    const oo = ['Adequate for this FiO₂', 'Low PaO₂ with a lung (gas-transfer) problem', 'Low PaO₂ explained by hypoventilation', 'PaO₂ acceptable only because of added oxygen', 'Cannot be fully assessed'];
    const oa = !ox.available || ox.pf === null ? 4 : v.po2 < 80 ? (ox.aaState === 'normal' && v.pco2 > 45 ? 2 : ox.aaState === 'widened' || ox.pf <= 300 ? 1 : ox.aaState === 'normal' || ox.aaState === 'borderline' ? 0 : 4) : ox.pf <= 300 ? 3 : 0;
    q('What does the oxygenation show?', oo, oa, ['Never read PaO₂ without FiO₂.', ox.pf ? `The P/F ratio is ${n0(ox.pf)}.` : 'The P/F ratio is not available.', ox.aa !== null && ox.aa !== undefined ? `The A–a gradient is ${n0(ox.aa)} mmHg.` : 'Is there enough information to calculate the A–a gradient?'], out.oxy.join(' '));
    q('What is the likely clinical explanation?', null, null, ['Start with the setting and the reported condition.', 'Which drugs, fluids or losses could move the primary value?', 'Does one cause explain everything, or do you need two?'], out.integrated.join(' '));
    return Q;
  }

  /* One report model feeds the screen, the clipboard and the PDF. kind: calc | interp | info */
  function report(r, ctx, R, refs, printed) {
    const v = r.values, L = (o, k) => (k || []).map(x => OPT[o][x] || x).join(', ') || 'Not given', one = (o, k) => OPT[o][k] || 'Not given';
    const S = [], add = (title, kind, lines) => S.push({ title, kind, lines: lines.filter(Boolean) });
    add('Patient and clinical context', 'info', [
      `Setting: ${one('setting', ctx.setting)}`, `Patient: ${one('group', ctx.group)}${has(ctx.age) ? `, ${rd(ctx.age)} years` : ', age not given'}${ctx.sex && ctx.sex !== 'unknown' ? `, ${ctx.sex}` : ''}${ctx.pregnant === 'yes' ? ', pregnant' : ''}`,
      `Condition: ${L('conditions', ctx.conditions)}`, `Chronic conditions: ${L('chronic', ctx.chronic)}`, `Onset: ${one('chronicity', ctx.chronicity)}`,
      `Respiratory support: ${one('support', ctx.support)}${has(ctx.flow) ? `, ${rd(ctx.flow)} L/min` : ''}`,
      ctx.support === 'imv' || ctx.support === 'niv' ? `Ventilator: ${[ctx.mode, has(ctx.tv) && `VT ${n0(ctx.tv)} mL`, has(ctx.rr) && `RR ${n0(ctx.rr)}/min`, has(ctx.peep) && `PEEP ${rd(ctx.peep)} cmH₂O`, has(ctx.ppeak) && `Ppeak ${n0(ctx.ppeak)} cmH₂O`, has(ctx.mv) && `MV ${rd(ctx.mv)} L/min`].filter(Boolean).join(', ') || 'not given'}` : '',
      `Drugs, fluids and losses: ${L('factors', ctx.factors)}`, ...[['symptoms', 'Symptoms and examination'], ['haemo', 'Haemodynamics'], ['fluid', 'Fluid status and urine output'], ['meds', 'Medications and infusions'], ['labs', 'Other results']].map(([k, n]) => ctx[k] ? `${n}: ${ctx[k]}` : '')]);
    add('Verified ABG values', 'info', [`Sample: ${{ arterial: 'arterial', venous: 'venous', capillary: 'capillary' }[ctx.sample] || 'type unknown'}. Values confirmed by the user before interpretation.`, printed, r.validation.hh ? `Consistency: calculated pH ${r.validation.hh.expectedPh.toFixed(2)} against printed ${v.ph.toFixed(2)} (${r.validation.hh.status}).` : 'Consistency: could not be checked.', ...r.validation.issues.map(i => 'Data note: ' + i.text)]);
    add('Acid–base status', 'calc', [R.status || 'Withheld']);
    add('Primary disorder', 'interp', [R.headline + '.', R.primary]);
    add('Compensation analysis', 'calc', r.ab && r.ab.comp ? [r.ab.comp.rule + '.', ...r.ab.comp.expected.map(x => `${x.label}: ${r.ab.comp.variable} ${rng(x)} ${r.ab.comp.unit}`), `Measured: ${rd(r.ab.comp.actual)} ${r.ab.comp.unit}. Difference from ${r.ab.comp.unit === 'mmHg' ? 'the mid-point' : ctx.chronicity === 'chronic' ? 'the chronic mid-point' : 'the acute mid-point'}: ${r.ab.comp.difference > 0 ? '+' : ''}${rd(r.ab.comp.difference)}`, ...R.comp] : ['Not applicable.']);
    add('Mixed disorder assessment', 'interp', R.mixed.length ? R.mixed : ['Withheld.']);
    add('Anion gap and delta analysis', 'calc', R.ag); add('Oxygenation assessment', 'calc', R.oxy); add('Ventilation assessment', 'interp', R.vent);
    add('Lactate and perfusion', 'interp', [...R.lac, ...R.trend]);
    add('Integrated clinical interpretation', 'interp', [R.integrated.join(' '), ...R.cautions.map(x => 'Caution: ' + x)]);
    add('Important clinical concerns', 'interp', R.alerts.length ? R.alerts.map(a => `${{ immediate: 'Immediate concern', important: 'Important finding', note: 'Note' }[a.level]}: ${a.title}. ${a.why}`) : ['No immediate concern was identified from these values. This does not exclude serious illness.']);
    add('Missing information', 'info', R.missing.length ? R.missing.map(m => `${m.what}: ${m.why}`) : ['None identified.']);
    add('Resident teaching clues', 'info', [...R.clues.slice(0, 5).map((c, i) => `Clue ${i + 1}, ${c[0].toLowerCase()}: ${c[2]}`), `Viva question: ${R.teach.q[0]} Answer: ${R.teach.q[1]}`, `Clinical pearl: ${R.teach.pearl}`, `Take-home message: ${R.teach.home}`]);
    add('References', 'info', R.refs.map(id => refs[id]).filter(Boolean).map(x => `${x.by}. ${x.title}. ${x.src}, ${x.year}. doi:${x.doi}`));
    return S;
  }
  return { OPT, options, reason, report };
});
