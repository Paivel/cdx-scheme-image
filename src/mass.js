'use strict';
// Exact mass and isotope pattern of a molecular formula ("C7H6O3"), as ChemDraw's Analysis window shows them:
// Exact Mass = most abundant isotope of each element; m/z = isotopologue peaks relative to the highest one.
// Isotope masses and abundances: IUPAC/CIAAW (representative isotopic composition).

const ISOTOPES = {
  H: [[1.00782503207, 0.999885], [2.0141017778, 0.000115]],
  D: [[2.0141017778, 1]],
  T: [[3.0160492777, 1]],
  Li: [[6.015122795, 0.0759], [7.01600455, 0.9241]],
  B: [[10.0129370, 0.199], [11.0093054, 0.801]],
  C: [[12, 0.9893], [13.0033548378, 0.0107]],
  N: [[14.0030740048, 0.99636], [15.0001088982, 0.00364]],
  O: [[15.99491461956, 0.99757], [16.99913170, 0.00038], [17.9991610, 0.00205]],
  F: [[18.99840322, 1]],
  Na: [[22.9897692809, 1]],
  Mg: [[23.985041700, 0.7899], [24.98583692, 0.1], [25.982592929, 0.1101]],
  Al: [[26.98153863, 1]],
  Si: [[27.9769265325, 0.92223], [28.976494700, 0.04685], [29.97377017, 0.03092]],
  P: [[30.97376163, 1]],
  S: [[31.97207100, 0.9499], [32.97145876, 0.0075], [33.96786690, 0.0425], [35.96708076, 0.0001]],
  Cl: [[34.96885268, 0.7576], [36.96590259, 0.2424]],
  K: [[38.96370668, 0.932581], [39.96399848, 0.000117], [40.96182576, 0.067302]],
  Ca: [[39.96259098, 0.96941], [41.95861801, 0.00647], [42.9587666, 0.00135], [43.9554818, 0.02086], [45.9536926, 0.00004], [47.952534, 0.00187]],
  Ti: [[45.9526316, 0.0825], [46.9517631, 0.0744], [47.9479463, 0.7372], [48.9478700, 0.0541], [49.9447912, 0.0518]],
  Cr: [[49.9460442, 0.04345], [51.9405075, 0.83789], [52.9406494, 0.09501], [53.9388804, 0.02365]],
  Mn: [[54.9380451, 1]],
  Fe: [[53.9396105, 0.05845], [55.9349375, 0.91754], [56.9353940, 0.02119], [57.9332756, 0.00282]],
  Co: [[58.9331950, 1]],
  Ni: [[57.9353429, 0.680769], [59.9307864, 0.262231], [60.9310560, 0.011399], [61.9283451, 0.036345], [63.9279660, 0.009256]],
  Cu: [[62.9295975, 0.6915], [64.9277895, 0.3085]],
  Zn: [[63.9291422, 0.4863], [65.9260334, 0.2790], [66.9271273, 0.0410], [67.9248442, 0.1875], [69.9253193, 0.0062]],
  Ge: [[69.9242474, 0.2038], [71.9220758, 0.2731], [72.9234589, 0.0776], [73.9211778, 0.3672], [75.9214026, 0.0783]],
  As: [[74.9215965, 1]],
  Se: [[73.9224764, 0.0089], [75.9192136, 0.0937], [76.9199140, 0.0763], [77.9173091, 0.2377], [79.9165213, 0.4961], [81.9166994, 0.0873]],
  Br: [[78.9183371, 0.5069], [80.9162906, 0.4931]],
  Rb: [[84.911789738, 0.7217], [86.909180527, 0.2783]],
  Ru: [[95.907598, 0.0554], [97.905287, 0.0187], [98.9059393, 0.1276], [99.9042195, 0.1260], [100.9055821, 0.1706], [101.9043493, 0.3155], [103.905433, 0.1862]],
  Rh: [[102.905504, 1]],
  Pd: [[101.905609, 0.0102], [103.904036, 0.1114], [104.905085, 0.2233], [105.903486, 0.2733], [107.903892, 0.2646], [109.905153, 0.1172]],
  Ag: [[106.905097, 0.51839], [108.904752, 0.48161]],
  Sn: [[111.904818, 0.0097], [113.902779, 0.0066], [114.903342, 0.0034], [115.901741, 0.1454], [116.902952, 0.0768], [117.901603, 0.2422], [118.903308, 0.0859], [119.9021947, 0.3258], [121.9034390, 0.0463], [123.9052739, 0.0579]],
  Te: [[119.904020, 0.0009], [121.9030439, 0.0255], [122.9042700, 0.0089], [123.9028179, 0.0474], [124.9044307, 0.0707], [125.9033117, 0.1884], [127.9044631, 0.3174], [129.9062244, 0.3408]],
  I: [[126.904473, 1]],
  Cs: [[132.905451933, 1]],
  Ir: [[190.960594, 0.373], [192.962926, 0.627]],
  Pt: [[189.959932, 0.00014], [191.9610380, 0.00782], [193.9626803, 0.32967], [194.9647911, 0.33832], [195.9649515, 0.25242], [197.967893, 0.07163]],
  Au: [[196.9665687, 1]],
  Hg: [[195.965833, 0.0015], [197.9667690, 0.0997], [198.9682799, 0.1687], [199.9683260, 0.2310], [200.9703023, 0.1318], [201.9706430, 0.2986], [203.9734939, 0.0687]],
};
const ELECTRON = 0.00054857990946;

/**
 * "C7H6O3" -> { counts: { C: 7, H: 6, O: 3 }, charge: 0 }. Accepts parts separated by "." or "·" (salts,
 * hydrates, with an optional leading multiplier) and a charge "+", "2-" at the end of a part.
 * Returns null for anything else (unknown element, brackets).
 */
// Isotopes used as labels that are not in the natural composition above (radiolabels); masses: AME2020.
const LABEL_MASSES = {
  '3H': 3.0160492779, '11C': 11.0114336, '14C': 14.0032419884, '13N': 13.0057386, '15O': 15.0030656, '18F': 18.0009373,
  '32P': 31.9739076, '33P': 32.9717257, '35S': 34.9690323, '125I': 124.9046302, '131I': 130.9061246,
};
/** A labelled atom ("15N", "13C", "2H"): every such atom is that isotope ([[mass, 1]]); null if the mass is not known */
function labelIsotope(key) {
  const m = /^(\d+)([A-Z][a-z]?)$/.exec(key); if (!m) return null;
  const a = Number(m[1]); const el = m[2] === 'D' ? 'H' : m[2];
  const nat = (ISOTOPES[el] || []).find(([mass]) => Math.round(mass) === a);
  const mass = nat ? nat[0] : LABEL_MASSES[`${a}${el}`];
  return mass ? [[mass, 1]] : null;
}
/** Isotopes of an element ("N") or of a labelled atom ("15N") */
const isotopesOf = (key) => ISOTOPES[key] || labelIsotope(key);

function parseFormula(text) {
  const counts = {}; let charge = 0;
  const parts = String(text || '').replace(/[−–]/g, '-').split(/[.·•]/).map((x) => x.trim()).filter(Boolean);
  if (!parts.length) return null;
  for (const raw of parts) {
    let part = raw; let mult = 1;
    const lead = part.match(/^(\d+)\s*(?=[A-Z([])/);
    if (lead) { mult = Number(lead[1]); part = part.slice(lead[0].length); }
    // the charge at the end. Digits right before the sign are the count of the element before them, as ChemDraw writes
    // ions in its reagent table (C7H5O3-, C10H16N-, C5H9+) and as the formula line of the picture shows them (O₃⁻);
    // a size of charge is read only after the sign (+2, -2) or set apart by ^, a space or a bracket (^2-, " 2-", ]2-)
    const apart = part.match(/(?:\^|\s+|(?<=[)\]]))(\d*)([+-])\s*$/);
    const after = !apart && part.match(/([+-])(\d*)\s*$/);
    if (apart) { charge += Number(apart[1] || 1) * (apart[2] === '-' ? -1 : 1) * mult; part = part.slice(0, apart.index); }
    else if (after) { charge += Number(after[2] || 1) * (after[1] === '-' ? -1 : 1) * mult; part = part.slice(0, after.index); }
    part = part.replace(/\s+/g, '').replace(/^\[([^\[\]]*)\]$/, '$1');
    // a labelled atom is written with its mass number in brackets, as ChemDraw and Reactio Draw write it: C16H11N2[15N]
    if (!/^([A-Z][a-z]?\d*|\[\d+[A-Z][a-z]?\]\d*)+$/.test(part)) return null;
    for (const [, label, ln, el, n] of part.matchAll(/\[(\d+[A-Z][a-z]?)\](\d*)|([A-Z][a-z]?)(\d*)/g)) {
      const key = label || el; const digits = label ? ln : n; const count = digits === '' ? 1 : Number(digits);
      if (!isotopesOf(key)) return null;
      counts[key] = (counts[key] || 0) + count * mult;
    }
  }
  return { counts, charge };
}

/** Isotope distribution of n atoms of one element: [[mass, probability]], tiny terms pruned */
function elementPattern(isotopes, n, prune) {
  let dist = new Map([['', [0, 1]]]); // key: isotope counts, value: [mass, p]
  for (let a = 0; a < n; a++) {
    const next = new Map();
    for (const [key, [m, p]] of dist) {
      const counts = key ? key.split(',').map(Number) : new Array(isotopes.length).fill(0);
      isotopes.forEach(([im, ip], i) => {
        const q = p * ip;
        if (q < prune) return;
        const c = counts.slice(); c[i]++;
        const k = c.join(',');
        const prev = next.get(k);
        if (prev) prev[1] += q; else next.set(k, [m + im, q]);
      });
    }
    dist = next;
  }
  return [...dist.values()];
}

/**
 * { exactMass, peaks: [[m/z, percent]] } for a parsed formula; peaks at least `minPercent` of the
 * highest one, most intense first (as ChemDraw lists them). Ions: electron mass taken into account, m/z = mass / |charge|.
 */
function massSpectrum({ counts, charge }, { minPercent = 1 } = {}) {
  const z = Math.abs(charge) || 1;
  const fix = (m) => (m - charge * ELECTRON) / z;
  let exact = 0;
  for (const [el, n] of Object.entries(counts)) {
    const top = isotopesOf(el).reduce((a, b) => (b[1] > a[1] ? b : a));
    exact += top[0] * n;
  }
  let dist = [[0, 1]];
  for (const [el, n] of Object.entries(counts)) {
    const pattern = elementPattern(isotopesOf(el), n, 1e-10);
    const next = [];
    for (const [m1, p1] of dist) for (const [m2, p2] of pattern) { const p = p1 * p2; if (p >= 1e-10) next.push([m1 + m2, p]); }
    dist = next;
  }
  // the same composition reached in different ways has the same mass: merged by mass to 1e-6 Da, keeping the mass
  // itself (not the rounded key), so a peak of the monoisotopic composition prints exactly like the exact mass
  const merged = new Map();
  for (const [m, p] of dist) { const k = Math.round(m * 1e6); const e = merged.get(k); if (e) e[1] += p; else merged.set(k, [m, p]); }
  const all = [...merged.values()];
  const max = Math.max(...all.map(([, p]) => p));
  const peaks = all.map(([m, p]) => [fix(m), (100 * p) / max]).filter(([, r]) => Math.round(r * 10) / 10 >= minPercent).sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  return { exactMass: fix(exact), peaks };
}

/** Text lines like ChemDraw's: formula, "Exact Mass: 138.0317", "m/z: 138.0317 (100.0%), 139.0350 (7.6%)" */
function massLines(formulaText, opts) {
  const parsed = parseFormula(formulaText);
  if (!parsed) return null;
  const { exactMass, peaks } = massSpectrum(parsed, opts);
  return {
    formula: formulaText.replace(/\s+/g, ''),
    exactMass: exactMass.toFixed(4),
    mz: peaks.map(([m, r]) => `${m.toFixed(4)} (${r.toFixed(1)}%)`),
  };
}

// ------------------------------------------------------------ salts ---
// A salt saved as a cation and a counter-ion label (Reactio Draw: the triazenium cation and "PF6" as two structures, one
// column in the table). HRMS sees the cation, so the mass picture is made for it: the table's formula of the whole salt
// minus the counter-ions, with the charge they leave. A label is a counter-ion when the label table (BChemLookup and its
// supplement, as Reactio Draw reads labels) gives it a charge — PF6, BF4, SbF6 … — or when it is one of the anions below.
const SYMBOLS = ('H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr '
  + 'Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl '
  + 'Pb Bi Po At Rn').split(' ');
const ANIONS = {
  OTf: 'CF3O3S', TfO: 'CF3O3S', OTs: 'C7H7O3S', TsO: 'C7H7O3S', NTf2: 'C2F6NO4S2', Tf2N: 'C2F6NO4S2', BArF: 'C32H12BF24',
  BArF4: 'C32H12BF24', ClO4: 'ClO4', NO3: 'NO3', HSO4: 'HO4S', OAc: 'C2H3O2', AcO: 'C2H3O2', TFA: 'C2F3O2', Cl: 'Cl', Br: 'Br', I: 'I', I3: 'I3',
};
/** { counts, charge } of a counter-ion label ("PF6", "BF4-", "OTf"), or null */
function counterIon(label) {
  const key = String(label || '').replace(/\s+/g, '').replace(/[−–⁻]/g, '-').replace(/-$/, '')
    .replace(/[₀-₉]/g, (d) => String('₀₁₂₃₄₅₆₇₈₉'.indexOf(d)));
  if (!key) return null;
  try {
    const { resolveLabel } = require('../shared/cdx/abbreviations.js');
    const r = resolveLabel(key);
    const atoms = r && r.group && r.group.atoms;
    const charge = atoms ? atoms.reduce((t, a) => t + (a.charge || 0), 0) : 0;
    if (atoms && charge) {
      const counts = {};
      for (const a of atoms) { const el = SYMBOLS[a.z - 1]; if (!el) return null; counts[el] = (counts[el] || 0) + 1; }
      return { counts, charge };
    }
  } catch { /* no label table: the list below */ }
  return ANIONS[key] ? { counts: parseFormula(ANIONS[key]).counts, charge: -1 } : null;
}
/**
 * The cation of a salt: its formula (from the reagent table) minus the counter-ions given by their labels, with the
 * charge they leave ("C22H16F6N2[15N]P" and ["PF6"] -> "C22H16N2[15N]+"); null when a label is not a counter-ion or
 * its atoms are not in the formula.
 */
function cationFormula(saltFormula, labels) {
  const salt = parseFormula(saltFormula);
  if (!salt || !labels.length) return null;
  const counts = { ...salt.counts }; let charge = salt.charge;
  for (const label of labels) {
    const ion = counterIon(label); if (!ion) return null;
    for (const [el, n] of Object.entries(ion.counts)) {
      if (!(counts[el] >= n)) return null;
      counts[el] -= n; if (!counts[el]) delete counts[el];
    }
    charge -= ion.charge;
  }
  const body = Object.entries(counts).map(([el, n]) => (/^\d/.test(el) ? `[${el}]` : el) + (n > 1 ? n : '')).join('');
  return charge ? `${body}${Math.abs(charge) > 1 ? Math.abs(charge) : ''}${charge > 0 ? '+' : '-'}` : body;
}

module.exports = { ISOTOPES, parseFormula, massSpectrum, massLines, cationFormula, counterIon };

/**
 * Caption lines for the picture under the structure, as ChemDraw writes them:
 * "Chemical Formula: C7H6O3" (digits subscript, charge superscript), "Exact Mass: …", "m/z: …" (wrapped).
 */
function massCaption(formulaText, { maxChars = 60, minPercent = 1 } = {}) {
  const v = massLines(formulaText, { minPercent });
  if (!v) return null;
  const formula = [{ t: 'Chemical Formula: ' }];
  for (const piece of v.formula.split(/([.·•])/)) {
    let last = 0;
    for (const m of piece.matchAll(/(?<=\[)(\d+)(?=[A-Z][a-z]?\])|(\d+)(?=[+-]?$)|(?<=[A-Za-z)\]])(\d+)|([+-]\d*|\d+[+-])$/g)) {
      if (m.index > last) formula.push({ t: piece.slice(last, m.index) });
      if (m[1] !== undefined || m[4] !== undefined) formula.push({ t: m[1] || m[4], sup: true }); else formula.push({ t: m[2] || m[3], sub: true });
      last = m.index + m[0].length;
    }
    if (last < piece.length) formula.push({ t: piece.slice(last) });
  }
  const lines = [formula, [{ t: `Exact Mass: ${v.exactMass}` }]];
  let line = 'm/z: ';
  v.mz.forEach((peak, i) => {
    const add = `${peak}${i < v.mz.length - 1 ? ',' : ''}`;
    if (line.length + add.length > maxChars && line.trim() !== 'm/z:') { lines.push([{ t: line.trimEnd() }]); line = ''; }
    line += `${add} `;
  });
  lines.push([{ t: line.trimEnd() }]);
  return lines;
}

module.exports.massCaption = massCaption;
