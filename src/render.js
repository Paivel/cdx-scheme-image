'use strict';
// Render a ChemDraw CDX document (reaction scheme + stoichiometry grid) to SVG.
// Drawing parameters follow the document settings; defaults are the
// ACS Document 1996 style (bond length 14.4 pt, line 0.6 pt, bold 2 pt,
// hash spacing 2.5 pt, margin 1.6 pt, bond spacing 18 %, Arial 10 pt).
const X = require('../shared/cdx/cdx-reader.js');
const { gridLayout } = require('../shared/cdx/stoichiometry-grid.js');
const { singleProductId: productIdOf, reactionSteps, objectIndex } = require('../shared/cdx/reaction-step.js');
const { readStoichiometry } = require('../shared/cdx/stoichiometry-grid.js');
const { renderRdGrid, conditionsOf, plainText } = require('./rd-table.js');

const OBJ = {
  Document: 0x8000, Page: 0x8001, Group: 0x8002, Fragment: 0x8003, Node: 0x8004, Bond: 0x8005, Text: 0x8006,
  Graphic: 0x8007, ReactionStep: 0x800e, Arrow: 0x8021, ColoredArea: 0x8032, Grid: 0x8022, GridColumn: 0x8023, GridCell: 0x8024, ObjectTag: 0x8011,
};
const P = {
  Position: 0x200, BBox: 0x204, Head: 0x207, Tail: 0x208, Visible: 0x11,
  NodeType: 0x400, Element: 0x402, Charge: 0x421, Isotope: 0x420, NumHydrogens: 0x42b,
  Order: 0x600, Display: 0x601, DoublePos: 0x603, Begin: 0x604, End: 0x605,
  Text: 0x700, Justification: 0x701, LabelJustification: 0x823, LabelAlignment: 0x705,
  ColorTable: 0x300, FontTable: 0x100, Foreground: 0x301, Background: 0x302, Highlight: 0x308, BasisObjects: 0xb82,
  BondSpacing: 0x804, BondLength: 0x805, BoldWidth: 0x806, LineWidth: 0x807, MarginWidth: 0x808, HashSpacing: 0x809,
  ArrowHeadSize: 0xa20, ArrowHeadCenter: 0xa30, ArrowHeadWidth: 0xa31,
  ColumnWidth: 0x812, GraphicType: 0xa00, SymbolType: 0xa07, StepProducts: 0xc02,
};

const ACS = { bondLength: 14.4, lineWidth: 0.6, boldWidth: 2, hashSpacing: 2.5, marginWidth: 1.6, bondSpacing: 0.18, fontSize: 10 };
const FONT = "Arial, Helvetica, 'Liberation Sans', sans-serif";

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const f2 = (n) => (Math.round(n * 100) / 100).toString();
const isVisible = (o) => { const v = o.props[P.Visible]; return !(v && v.length && v[0] === 0); };

function settings(doc, opts) {
  const g = (t, conv, d) => (doc.props[t] ? conv(doc.props[t]) : d);
  const s = opts.forceACS ? { ...ACS } : {
    bondLength: g(P.BondLength, X.coord, ACS.bondLength),
    lineWidth: g(P.LineWidth, X.coord, ACS.lineWidth),
    boldWidth: g(P.BoldWidth, X.coord, ACS.boldWidth),
    hashSpacing: g(P.HashSpacing, X.coord, ACS.hashSpacing),
    marginWidth: g(P.MarginWidth, X.coord, ACS.marginWidth),
    bondSpacing: g(P.BondSpacing, (b) => X.int(b) / 1000, ACS.bondSpacing),
    fontSize: ACS.fontSize,
  };
  s.colors = X.colorTable(doc.props[P.ColorTable]) || [];
  return s;
}

function colorOf(s, idx) {
  if (idx == null || idx === 0) return '#000';
  if (idx === 1) return '#fff';
  const c = s.colors[idx - 2];
  return c ? `rgb(${c[0]},${c[1]},${c[2]})` : '#000';
}

// ---------------------------------------------------------------- text ----
// Split a label/caption into styled pieces. Face bits: 1 bold, 2 italic,
// 4 underline, 32 subscript, 64 superscript, 96 = "formula" (auto sub/superscripts).
function pieces(str) {
  const out = [];
  const { text, runs } = str;
  const rs = runs.length ? runs : [{ start: 0, face: 0, size: 10, color: 0 }];
  for (let i = 0; i < rs.length; i++) {
    const r = rs[i]; const end = i + 1 < rs.length ? rs[i + 1].start : text.length;
    const seg = text.slice(r.start, end);
    if (!seg) continue;
    const formula = (r.face & 0x60) === 0x60;
    if (formula) {
      // the mass number of a labelled atom in brackets ([15N], [13C]) is a superscript; other digits that follow a
      // letter or closing bracket are subscripts; a trailing +/- (optionally with digits) is a superscript charge
      const re = /\[(\d+)(?=[A-Z][a-z]?\])|([A-Za-z)\]])(\d+)|([+\-−]\d*|\d+[+\-−])$/g;
      let last = 0; let m;
      while ((m = re.exec(seg))) {
        if (m[1] !== undefined) {
          const cut = m.index + 1;
          if (cut > last) out.push({ t: seg.slice(last, cut), r });
          out.push({ t: m[1], r, sup: true });
          last = m.index + m[0].length;
        } else if (m[2] !== undefined) {
          const cut = m.index + 1;
          if (cut > last) out.push({ t: seg.slice(last, cut), r });
          out.push({ t: m[3], r, sub: true });
          last = m.index + m[0].length;
        } else {
          if (m.index > last) out.push({ t: seg.slice(last, m.index), r });
          out.push({ t: m[4], r, sup: true });
          last = m.index + m[0].length;
        }
      }
      if (last < seg.length) out.push({ t: seg.slice(last), r });
    } else if ((r.face & 0x60) === 0 && /\[\d{1,3}[A-Z][a-z]?\]/.test(seg)) {
      // plain text with a labelled atom (Na[15N]O2 typed next to the arrow): the mass number as a superscript
      let last = 0;
      for (const m of seg.matchAll(/\[(\d{1,3})(?=[A-Z][a-z]?\])/g)) {
        const cut = m.index + 1;
        out.push({ t: seg.slice(last, cut), r });
        out.push({ t: m[1], r, sup: true });
        last = cut + m[1].length;
      }
      if (last < seg.length) out.push({ t: seg.slice(last), r });
    } else {
      out.push({ t: seg, r, sub: (r.face & 0x60) === 0x20, sup: (r.face & 0x60) === 0x40 });
    }
  }
  return out;
}

// For right-justified atom labels ChemDraw shows the element groups in reverse
// order, e.g. "CO2H" attached on its right side is displayed as "HO2C".
// A group keeps its letters together: "tBu", "iPr", "t-Bu" (a prefix goes with the group after it), "TBS",
// "PMB" (abbreviations in capitals), "Boc", "Mes", "Bpin" (lower-case letters after a symbol stay with it), so
// "OtBu" → "tBuO", "NHBoc" → "BocHN", "OTBS" → "TBSO"; brackets are turned round inside: "C(CH3)3" → "(H3C)3C".
const CAPITAL_GROUPS = ['TBDMS', 'TBDPS', 'TIPS', 'TBS', 'TMS', 'TES', 'TPS', 'PMB', 'PMP', 'DMB', 'MOM', 'MEM', 'SEM', 'BOM', 'THP', 'DMT', 'MMT'];
// prefixes of alkyl names (t-Bu, iPr, nHex, cPr, sec-Bu) and o-/m-/p- — only before these names, so that SiMe3,
// LiCl or AcNH keep their element symbol
const PREFIX = /^(?:(?:tert-|sec-|iso-|neo-|cyclo-|t-?|i-?|n-?|s-?|c-?)(?=(?:Bu|Pr|Am|Pent|Hex|Hept|Oct|Non|Dec|Cy)(?![a-z]))|[omp]-(?=[A-Z]))/;
// Sn, Zn, In, Mn before a name with an n- prefix: the metal (SnBu3 = tributyltin)
const N_METALS = new Set(['Sn', 'Zn', 'In', 'Mn']);
function labelTokens(text) {
  const out = []; let i = 0; let carry = '';               // text before the first group goes with it ("4-MeO…")
  const tail = (k) => { while (k < text.length && /[\d+\-•*'′]/.test(text[k]) && !(text[k] === '-' && /[A-Z]/.test(text[k + 1] || ''))) k++; return k; };
  while (i < text.length) {
    const rest = text.slice(i);
    if (text[i] === '(' || text[i] === '[') {
      let depth = 0; let j = i;
      for (; j < text.length; j++) { if ('(['.includes(text[j])) depth++; if (')]'.includes(text[j]) && --depth === 0) break; }
      if (j >= text.length) { out.push(rest); break; }        // unbalanced: leave the rest as it is
      const inner = labelTokens(text.slice(i + 1, j));
      const k = tail(j + 1);
      out.push(carry + text[i] + inner.reverse().join('') + text.slice(j, k)); carry = '';
      i = k; continue;
    }
    const pre = (rest.match(PREFIX) || [''])[0];
    const at = i + pre.length;
    const cap = CAPITAL_GROUPS.find((g) => text.startsWith(g, at) && !/[a-z]/.test(text[at + g.length] || ''));
    let k;
    if (cap) k = at + cap.length;
    else if (/[A-Z]/.test(text[at] || '')) {
      k = at + 1;
      while (k < text.length && /[a-z]/.test(text[k]) && !PREFIX.test(text.slice(k))) k++;   // Bu, Boc, Mes, Bpin
      if (k === at + 1 && text[k] === 'n' && N_METALS.has(text.slice(at, at + 2))) k++;
    } else {                                                    // anything else: up to the next capital or bracket
      k = i + 1; while (k < text.length && !/[A-Z([]/.test(text[k]) && !PREFIX.test(text.slice(k))) k++;
      if (out.length) out[out.length - 1] += text.slice(i, k); else carry += text.slice(i, k);
      i = k; continue;
    }
    k = tail(k);
    out.push(carry + text.slice(i, k)); carry = '';
    i = k;
  }
  if (carry) out.push(carry);
  return out;
}
function reverseLabel(str) {
  const tokens = labelTokens(str.text);
  if (tokens.length < 2) return str;
  const text = tokens.reverse().join('');
  return { text, runs: str.runs.length ? [{ ...str.runs[0], start: 0 }] : [] };
}

function textSVG(s, str, x, y, anchor, extraStyle = '') {
  const ps = pieces(str);
  let spans = '';
  let shift = 0; // current baseline shift in em-relative pts
  for (const p of ps) {
    const size = p.r.size || s.fontSize;
    const sub = p.sub || p.sup;
    const fs = sub ? size * 0.75 : size;
    const target = p.sub ? size * 0.3 : p.sup ? -size * 0.4 : 0;
    const dy = target - shift; shift = target;
    const w = (p.r.face & 1) ? 'bold' : 'normal';
    const it = (p.r.face & 2) ? 'italic' : 'normal';
    const fill = colorOf(s, p.r.color);
    spans += `<tspan${dy ? ` dy="${f2(dy)}"` : ''} font-size="${f2(fs)}" font-weight="${w}" font-style="${it}" fill="${fill}">${esc(p.t)}</tspan>`;
  }
  return `<text x="${f2(x)}" y="${f2(y)}" text-anchor="${anchor}" font-family="${FONT}"${extraStyle}>${spans}</text>`;
}

// ------------------------------------------------------------- geometry ---
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
const mul = (a, k) => ({ x: a.x * k, y: a.y * k });
const len = (a) => Math.hypot(a.x, a.y);
const norm = (a) => { const l = len(a) || 1; return { x: a.x / l, y: a.y / l }; };

// Label clip shape: a superellipse around the label (ChemDraw cuts bonds close to
// the glyphs, so diagonal bonds keep more length than with a plain rectangle).
const CLIP_POWER = 4;
function insideLabel(pt, b) {
  const dx = Math.abs(pt.x - b.cx) / b.ax; const dy = Math.abs(pt.y - b.cy) / b.ay;
  return dx ** CLIP_POWER + dy ** CLIP_POWER <= 1;
}
// Move point p (start of segment p->q) to where the segment leaves the label shape.
function clipStart(p, q, box) {
  if (!box) return p;
  const d = sub(q, p); const at = (t) => add(p, mul(d, t));
  const N = 64; let last = -1;
  for (let k = 0; k <= N; k++) if (insideLabel(at(k / N), box)) last = k; else if (last >= 0) break;
  if (last < 0) return p;
  let lo = last / N, hi = Math.min(1, (last + 1) / N);
  for (let k = 0; k < 30; k++) { const m = (lo + hi) / 2; if (insideLabel(at(m), box)) lo = m; else hi = m; }
  return at(hi);
}

// ChemDraw "Above"/"Below" atom labels (Text → Alignment, saved as LabelAlignment, or LabelJustification Above/Below):
// the first element stays on the atom and the rest (the H of NH, NH2, OH…) is written on the line above or below it,
// both lines starting at the label's x (left-justified) or ending there (right-justified). The atom's letter sits on the
// atom as in a one-line label (baseline 0.358 em below it); lines are 0.835 em apart (ChemDraw 22, NH, Arial 10 pt).
function sliceString(str, a, b) {
  const runs = (str.runs || []).filter((r, i, all) => (i + 1 < all.length ? all[i + 1].start : Infinity) > a && r.start < b)
    .map((r) => ({ ...r, start: Math.max(0, r.start - a) }));
  return { text: str.text.slice(a, b), runs };
}
function stackedLabel(s, label, pos, isotope = 0) {
  const align = X.int(label.props[P.LabelAlignment]); const lj = X.int(label.props[P.LabelJustification]);
  const where = align === 4 || lj === 3 ? -1 : align === 5 || lj === 4 ? 1 : 0;
  if (!where) return null;
  const tp = X.point(label.props[P.Position]); const str = X.cdxString(label.props[P.Text]);
  if (!tp || !str || !str.text) return null;
  const m = str.text.match(/^[A-Z][a-z]?/);
  if (!m || m[0].length >= str.text.length) return null;          // nothing to stack (a single symbol)
  const k = m[0].length;
  const size = (str.runs && str.runs[0] && str.runs[0].size) || s.fontSize;
  const right = X.int(label.props[P.Justification]) === -1 || lj === -1;
  const anchor = right ? 'end' : 'start';
  const base = pos.y + 0.358 * size;
  const other = base + where * 0.835 * size;
  const svg = [textSVG(s, sliceString(str, 0, k), tp.x, base, anchor), textSVG(s, sliceString(str, k, str.text.length), tp.x, other, anchor)];
  const half = 0.36 * size * k;
  const box = { cx: pos.x, cy: base - 0.36 * size, ax: half + s.marginWidth, ay: 0.36 * size + s.marginWidth };
  // a labelled atom (Reactio Draw writes 15NH without the number): the mass number left of the atom's letter
  const named = /^[DT]$/.test(m[0]);
  if (isotope > 0 && !named) {
    const run = { ...((str.runs && str.runs[0]) || { size, color: 0 }), start: 0, face: 0x40 };
    svg.push(textSVG(s, { text: String(isotope), runs: [run] }, right ? tp.x - 0.72 * size * k : tp.x, base, 'end'));
  }
  return { svg, box };
}

// ------------------------------------------------------------- isotopes ---
// A labelled atom (Isotope on the atom: 15N, 13C) is drawn with its mass number as a superscript before the element, as
// ChemDraw and Reactio Draw show it. ChemDraw writes the number into the label ("15N", "13CH3"); Reactio Draw writes the
// label without it ("N") and a labelled carbon without any label, so the plugin adds the number, and for a carbon the
// label with its hydrogens (¹³CH₃, H₃¹³C). D and T labels of hydrogen already say which isotope they are.
const SUP_DIGIT_EM = 0.556 * 0.75;            // width of a superscript digit (Arial), in em of the label size
/** The label string with the run of `[a, b)` turned into a superscript (other runs kept) */
function superscriptRange(str, a, b) {
  const runs = str.runs && str.runs.length ? str.runs : [{ start: 0, face: 0, size: ACS.fontSize, color: 0 }];
  const at = (i) => { let r = runs[0]; for (const q of runs) if (q.start <= i) r = q; return r; };
  const out = [];
  for (const r of runs) if (r.start < a) out.push({ ...r });
  const ra = at(a); out.push({ ...ra, start: a, face: (ra.face & ~0x60) | 0x40 });
  const rb = at(b); if (b < str.text.length) out.push({ ...rb, start: b });
  for (const r of runs) if (r.start > b) out.push({ ...r });
  return { text: str.text, runs: out };
}
/** The label string with `digits` inserted as a superscript at index i */
function insertSuperscript(str, i, digits) {
  const text = str.text.slice(0, i) + digits + str.text.slice(i);
  const runs = (str.runs && str.runs.length ? str.runs : [{ start: 0, face: 0, size: ACS.fontSize, color: 0 }])
    .map((r) => ({ ...r, start: r.start >= i && r.start > 0 ? r.start + digits.length : r.start }));
  return superscriptRange({ text, runs }, i, i + digits.length);
}
/** Single, double, triple, aromatic (1.5) bond orders of the bonds at each atom: Map(atom id -> [{ other, order }]) */
function bondsByAtom(frag) {
  const by = new Map(); const add = (id, other, order) => { if (!by.has(id)) by.set(id, []); by.get(id).push({ other, order }); };
  for (const b of frag.children) {
    if (b.type !== OBJ.Bond) continue;
    const o = X.int(b.props[P.Order]); const order = o == null || o === 1 ? 1 : o === 2 ? 2 : o === 4 ? 3 : o === 0x100 ? 1.5 : o === 0x80 ? 1.5 : 0;
    const a = X.uint(b.props[P.Begin]); const e = X.uint(b.props[P.End]);
    add(a, e, order); add(e, a, order);
  }
  return by;
}

// ------------------------------------------------------------ structure ---
function renderFragment(s, frag, out, bounds) {
  const nodes = new Map();
  const bondsAt = bondsByAtom(frag);
  const posOf = new Map(frag.children.filter((c) => c.type === OBJ.Node).map((c) => [c.id, X.point(c.props[P.Position])]));
  for (const c of frag.children) {
    if (c.type !== OBJ.Node) continue;
    const pos = X.point(c.props[P.Position]);
    if (!pos) continue;
    const label = c.children.find((k) => k.type === OBJ.Text && isVisible(k));
    let box = null;
    const isotope = X.int(c.props[P.Isotope]) || 0;
    const z = X.int(c.props[P.Element]); const element = z == null ? 6 : z;
    const stacked = label && stackedLabel(s, label, pos, isotope);
    if (!label && isotope > 0 && element === 6 && X.int(c.props[P.NodeType]) == null) {
      // a labelled carbon written without a label (Reactio Draw): ¹³C with its hydrogens, on the side away from the bonds
      const at = bondsAt.get(c.id) || [];
      const valence = at.reduce((t, q) => t + q.order, 0); const charge = X.int(c.props[P.Charge]) || 0;
      const given = X.int(c.props[P.NumHydrogens]);
      const nh = given != null ? given : Math.max(0, 4 - Math.round(valence) - Math.abs(charge));
      const hs = nh ? (nh > 1 ? `H${nh}` : 'H') : '';
      const dx = at.reduce((t, q) => { const p = posOf.get(q.other); return t + (p ? p.x - pos.x : 0); }, 0);
      const size = s.fontSize; const half = 0.361 * size; const base = pos.y + 0.358 * size; const digits = String(isotope);
      const w = digits.length * SUP_DIGIT_EM * size;
      const run = { start: 0, face: 96, size, color: X.uint(c.props[P.Foreground]) || 0 };
      if (hs && dx > 0.01) {
        // bonds to the right: H₃¹³C, written leftwards from the carbon
        out.labels.push(textSVG(s, insertSuperscript({ text: `${hs}C`, runs: [run] }, hs.length, digits), pos.x + half, base, 'end'));
        box = { cx: pos.x, cy: pos.y, ax: half + s.marginWidth, ay: 0.36 * size + s.marginWidth };
        bounds.push({ left: pos.x - half - w - hs.length * 0.6 * size, right: pos.x + half, top: pos.y - 0.72 * size, bottom: pos.y + 0.5 * size });
      } else {
        out.labels.push(textSVG(s, { text: digits, runs: [{ ...run, face: 0x40 }] }, pos.x - half, base, 'end'));
        out.labels.push(textSVG(s, { text: `C${hs}`, runs: [run] }, pos.x - half, base, 'start'));
        box = { cx: pos.x, cy: pos.y, ax: half + s.marginWidth, ay: 0.36 * size + s.marginWidth };
        bounds.push({ left: pos.x - half - w, right: pos.x + half + hs.length * 0.6 * size, top: pos.y - 0.72 * size, bottom: pos.y + 0.5 * size });
      }
    } else if (stacked) {
      out.labels.push(...stacked.svg);
      box = stacked.box;
      const bb = X.rect(label.props[P.BBox]); if (bb) bounds.push(bb);
    } else if (label) {
      const tp = X.point(label.props[P.Position]);
      const right = X.int(label.props[P.LabelJustification]) === -1 || X.int(label.props[P.Justification]) === -1;
      const m = s.marginWidth;
      const bb = X.rect(label.props[P.BBox]);
      const l = bb ? bb.left : pos.x - 3.6; const r = bb ? bb.right : pos.x + 3.6;
      // centre on the capital letters (cap height ≈ 0.72 em); margin = document MarginWidth
      box = { cx: (l + r) / 2, cy: tp.y - 3.6, ax: (r - l) / 2 + m, ay: 3.6 + m };
      let str = X.cdxString(label.props[P.Text]);
      // Justification 1 = centred on the atom (ChemDraw uses it for e.g. "Si" after a re-layout)
      const centred = !right && (X.int(label.props[P.Justification]) === 1 || X.int(label.props[P.LabelJustification]) === 1);
      const digits = isotope > 0 ? String(isotope) : '';
      const named = element === 1 && /^\s*[DT]/.test(str.text) && ((isotope === 2 && /^\s*D/.test(str.text)) || (isotope === 3 && /^\s*T/.test(str.text)));
      const written = digits && str.text.startsWith(digits) && /^[A-Z]/.test(str.text.slice(digits.length));
      const size = (str.runs && str.runs[0] && str.runs[0].size) || s.fontSize;
      let prefix = null; let added = 0;                       // a mass number drawn left of the label; width added
      if (digits && !named && written && !right) {
        str = superscriptRange(str, 0, digits.length);       // ChemDraw "15N", "13CH3": the number already in place
      } else if (digits && !named) {
        if (written) str = { text: str.text.slice(digits.length), runs: (str.runs || []).map((r) => ({ ...r, start: Math.max(0, r.start - digits.length) })) };
        if (right) {
          str = reverseLabel(str);
          const lastEl = [...str.text.matchAll(/[A-Z][a-z]?/g)].pop();
          str = insertSuperscript(str, lastEl ? lastEl.index : 0, digits); added = written ? 0 : digits.length * SUP_DIGIT_EM * size;
        } else if (centred) {
          str = insertSuperscript(str, 0, digits); added = digits.length * SUP_DIGIT_EM * size;
        } else {
          prefix = textSVG(s, { text: digits, runs: [{ ...((str.runs && str.runs[0]) || { size, color: 0 }), start: 0, face: 0x40 }] }, tp.x, tp.y, 'end');
          added = digits.length * SUP_DIGIT_EM * size;
        }
      } else if (right) str = reverseLabel(str);
      out.labels.push(textSVG(s, str, tp.x, tp.y, right ? 'end' : centred ? 'middle' : 'start'));
      if (prefix) out.labels.push(prefix);
      // the number sits high, above bonds that come from the side: the bonds are cut at the letters only
      if (bb) bounds.push(added ? { ...bb, left: bb.left - added } : bb);
    }
    nodes.set(c.id, { pos, box });
    bounds.push({ left: pos.x, right: pos.x, top: pos.y, bottom: pos.y });
  }
  // ring fills (ChemDraw "Coloured molecular area"): polygon through the atoms of the listed bonds
  for (const a of frag.children) {
    if (a.type !== OBJ.ColoredArea || !a.props[P.BasisObjects]) continue;
    const buf = a.props[P.BasisObjects]; const pts = [];
    // the area is given by its bonds (ChemDraw 22) or atoms
    const bondById = new Map(frag.children.filter((c) => c.type === OBJ.Bond).map((c) => [c.id, c]));
    const atomIds = new Set();
    for (let i = 0; i + 4 <= buf.length; i += 4) {
      const id = buf.readUInt32LE(i); const bd = bondById.get(id);
      if (bd) { atomIds.add(X.uint(bd.props[P.Begin])); atomIds.add(X.uint(bd.props[P.End])); } else atomIds.add(id);
    }
    for (const id of atomIds) { const n = nodes.get(id); if (n) pts.push(n.pos); }
    if (pts.length < 3) continue;
    const cx = pts.reduce((t, q) => t + q.x, 0) / pts.length; const cy = pts.reduce((t, q) => t + q.y, 0) / pts.length;
    pts.sort((u, v) => Math.atan2(u.y - cy, u.x - cx) - Math.atan2(v.y - cy, v.x - cx));
    out.under.push(`<polygon points="${pts.map((q) => `${f2(q.x)},${f2(q.y)}`).join(' ')}" fill="${colorOf(s, X.uint(a.props[P.Background]))}"/>`);
  }
  // highlighting: a broad band under bonds and a disc under atoms, drawn below everything
  const hw = s.bondLength * 0.3;
  for (const c of frag.children) {
    const h = X.uint(c.props[P.Highlight]);
    if (!h) continue;
    if (c.type === OBJ.Node && nodes.has(c.id)) {
      const q = nodes.get(c.id).pos;
      out.highlight.push(`<circle cx="${f2(q.x)}" cy="${f2(q.y)}" r="${f2(hw / 2)}" fill="${colorOf(s, h)}"/>`);
    } else if (c.type === OBJ.Bond) {
      const A = nodes.get(X.uint(c.props[P.Begin])); const B = nodes.get(X.uint(c.props[P.End]));
      if (A && B) out.highlight.push(line(A.pos, B.pos, hw).replace('stroke="#000"', `stroke="${colorOf(s, h)}"`));
    }
  }
  for (const b of frag.children) {
    if (b.type !== OBJ.Bond) continue;
    const A = nodes.get(X.uint(b.props[P.Begin])); const B = nodes.get(X.uint(b.props[P.End]));
    if (!A || !B) continue;
    const start = out.bonds.length;
    drawBond(s, b, A, B, out);
    // bond colour (index into the colour table; 0 = black)
    const col = X.uint(b.props[P.Foreground]);
    if (col) {
      const c = colorOf(s, col);
      for (let i = start; i < out.bonds.length; i++) out.bonds[i] = out.bonds[i].replace(/(stroke|fill)="#000"/g, `$1="${c}"`);
    }
  }
  // charge / radical symbols are stored inside the fragment
  for (const g of frag.children) if (g.type === OBJ.Graphic) renderSymbol(s, g, out, bounds);
}

function line(a, b, w, extra = '') {
  const cap = /stroke-linecap=/.test(extra) ? '' : ' stroke-linecap="round"';
  return `<line x1="${f2(a.x)}" y1="${f2(a.y)}" x2="${f2(b.x)}" y2="${f2(b.y)}" stroke="#000" stroke-width="${f2(w)}"${cap}${extra}/>`;
}

function drawBond(s, b, A, B, out) {
  const order = X.int(b.props[P.Order]) || 1;
  const disp = X.int(b.props[P.Display]) || 0;
  const dposRaw = X.int(b.props[P.DoublePos]);
  const dpos = dposRaw == null ? null : (dposRaw & 0xff);   // 0x101/0x102 = position set by the user
  let p = clipStart(A.pos, B.pos, A.box);
  let q = clipStart(B.pos, A.pos, B.box);
  const dir = norm(sub(q, p));
  const nrm = { x: -dir.y, y: dir.x }; // "right" side in y-down coordinates
  const lw = s.lineWidth;
  const sp = s.bondSpacing * s.bondLength;

  if (order === 1 && disp) {
    const W = s.boldWidth * 1.5; // wide end of wedges
    if (disp === 6 || disp === 7) { // solid wedge (narrow at begin / end)
      const [n, w] = disp === 6 ? [p, q] : [q, p];
      const h = mul(nrm, W / 2);
      out.bonds.push(`<polygon points="${f2(n.x)},${f2(n.y)} ${f2(w.x + h.x)},${f2(w.y + h.y)} ${f2(w.x - h.x)},${f2(w.y - h.y)}" fill="#000"/>`);
      return;
    }
    if (disp === 3 || disp === 4 || disp === 2) { // hashed wedge / hash
      const [n, w] = disp === 4 ? [q, p] : [p, q];
      const L = len(sub(w, n)); const d = norm(sub(w, n)); const nn = { x: -d.y, y: d.x };
      const count = Math.max(2, Math.floor(L / s.hashSpacing));
      for (let i = 0; i <= count; i++) {
        const t = i / count; const c = add(n, mul(d, t * L));
        const half = disp === 2 ? W / 2 : Math.max(0.3, (W / 2) * t);
        out.bonds.push(line(add(c, mul(nn, half)), sub(c, mul(nn, half)), lw, ' stroke-linecap="butt"'));
      }
      return;
    }
    if (disp === 5) { out.bonds.push(line(p, q, s.boldWidth, ' stroke-linecap="butt"')); return; }
    if (disp === 1) { out.bonds.push(line(p, q, lw, ` stroke-dasharray="${f2(s.hashSpacing)},${f2(s.hashSpacing)}"`)); return; }
  }

  if (order === 2) {
    if (dpos === 1 || dpos === 2) { // main line on the bond, second line on one side, shortened
      const side = dpos === 1 ? -1 : 1;
      out.bonds.push(line(p, q, lw));
      const o = mul(nrm, sp * side);
      const L = len(sub(q, p)); const trimA = A.box ? 0 : sp; const trimB = B.box ? 0 : sp;
      const p2 = add(add(p, o), mul(dir, Math.min(trimA, L / 3)));
      const q2 = add(sub(q, mul(dir, Math.min(trimB, L / 3))), o);
      out.bonds.push(line(p2, q2, lw));
    } else { // centered
      const o = mul(nrm, sp / 2);
      const pa = clipStart(add(A.pos, o), add(B.pos, o), A.box); const qa = clipStart(add(B.pos, o), add(A.pos, o), B.box);
      const pb = clipStart(sub(A.pos, o), sub(B.pos, o), A.box); const qb = clipStart(sub(B.pos, o), sub(A.pos, o), B.box);
      out.bonds.push(line(pa, qa, lw), line(pb, qb, lw));
    }
    return;
  }
  if (order === 4) { // triple
    const o = mul(nrm, sp);
    out.bonds.push(line(p, q, lw), line(add(p, o), add(q, o), lw), line(sub(p, o), sub(q, o), lw));
    return;
  }
  out.bonds.push(line(p, q, lw));
}

// -------------------------------------------------------------- arrows ----
function renderArrow(s, a, out, bounds) {
  const head = X.point3(a.props[P.Head]); const tail = X.point3(a.props[P.Tail]);
  if (!head || !tail) return;
  drawArrow(s, a, head, tail, out, bounds);
}

// An arrow stored only as a Graphic line (GraphicType 1 with an ArrowType), as programs other than ChemDraw write
// it (ChemDraw writes an Arrow object as well, which is drawn instead). Its BoundingBox holds the two ends:
// the head first (top, left), then the tail (bottom, right).
function renderGraphicArrow(s, g, out, bounds) {
  if (X.int(g.props[P.GraphicType]) !== 1 || !(X.int(g.props[0x0a02]) > 0)) return;
  const bb = X.rect(g.props[P.BBox]);
  if (!bb) return;
  drawArrow(s, g, { x: bb.left, y: bb.top }, { x: bb.right, y: bb.bottom }, out, bounds);
}

function drawArrow(s, a, head, tail, out, bounds) {
  const lw = s.lineWidth;
  // HeadSize, ArrowheadCenterSize and ArrowheadWidth are all in hundredths of the line width (ChemDraw:
  // HeadSize 1500 -> CenterSize 1313, Width 375); a missing one keeps ChemDraw's proportions to the head size
  const size = (X.int(a.props[P.ArrowHeadSize]) || 1000) / 100;      // head length, in line widths
  const width = (X.int(a.props[P.ArrowHeadWidth]) || size * 25) / 100;
  const centerLen = (X.int(a.props[P.ArrowHeadCenter]) || size * 87.5) / 100;
  const L = size * lw; const W = width * lw;   // head length / half-width in line widths (checked against ChemDraw)
  const d = norm(sub(head, tail)); const n = { x: -d.y, y: d.x };
  const base = sub(head, mul(d, L)); const notch = sub(head, mul(d, centerLen * lw));
  const hl = mul(n, W);
  out.bonds.push(line(tail, notch, lw, ' stroke-linecap="butt"'));
  out.bonds.push(`<polygon points="${f2(head.x)},${f2(head.y)} ${f2(base.x + hl.x)},${f2(base.y + hl.y)} ${f2(notch.x)},${f2(notch.y)} ${f2(base.x - hl.x)},${f2(base.y - hl.y)}" fill="#000"/>`);
  bounds.push({ left: Math.min(head.x, tail.x), right: Math.max(head.x, tail.x), top: Math.min(head.y, tail.y) - Math.max(4, W), bottom: Math.max(head.y, tail.y) + Math.max(4, W) });
}

// ---------------------------------------------------------------- grid ----
function renderGrid(s, g, out, bounds) {
  // columns, cells and the grouping into tables come from the shared stoichiometry-grid module
  const tables = gridLayout(g);
  const rowH = 15; const lw = s.lineWidth;
  tables.forEach((tbl, ti) => {
    const nRows = Math.max(...tbl.map((e) => e.cells.length));
    const top = Math.min(...tbl.map((e) => e.cells[0].t.pos.y)) - 11.25;
    const left = tbl[0].x0;
    const right = Math.max(...tbl.map((e) => e.x0 + e.width));
    const bottom = top + nRows * rowH;
    out.grid.push(`<rect x="${f2(left)}" y="${f2(top)}" width="${f2(right - left)}" height="${f2(bottom - top)}" fill="none" stroke="#000" stroke-width="${f2(lw)}"/>`);
    for (const e of tbl.slice(1)) out.grid.push(line({ x: e.x0, y: top }, { x: e.x0, y: bottom }, lw, ' stroke-linecap="butt"'));
    const title = tbl[0].reactant ? 'Reactants' : 'Products';
    const fs = (tbl[0].cells[0].t.str.runs[0] || {}).size || 10;
    out.grid.push(`<text x="${f2(left + 8)}" y="${f2(top - 4)}" font-family="${FONT}" font-size="${fs}" font-style="italic" letter-spacing="${f2(fs * 0.31)}" fill="#000">${title}</text>`);
    for (const e of tbl) for (const { t, hidden } of e.cells) if (!hidden) out.grid.push(textSVG(s, t.str, t.pos.x, t.pos.y, 'start'));
    bounds.push({ left, right, top: top - 4 - fs, bottom });
  });
}

// -------------------------------------------------------------- symbols ---
// Charge and electron symbols attached to atoms (Graphic objects of type 7).
// BoundingBox holds two points: the symbol centre (top, left) and a second
// point that sets its size.
function renderSymbol(s, g, out, bounds) {
  if (X.int(g.props[P.GraphicType]) !== 7) return;
  const type = X.int(g.props[P.SymbolType]);
  const bb = X.rect(g.props[P.BBox]);
  if (!bb || type == null) return;
  const c = { x: bb.left, y: bb.top };
  const size = Math.hypot(bb.right - bb.left, bb.bottom - bb.top) || 7.5;
  const r = Math.min(3.2, Math.max(1.8, size * 0.32));
  const lw = s.lineWidth;
  const arm = r * 0.6;
  const plus = () => out.labels.push(line({ x: c.x - arm, y: c.y }, { x: c.x + arm, y: c.y }, lw, ' stroke-linecap="butt"')
    + line({ x: c.x, y: c.y - arm }, { x: c.x, y: c.y + arm }, lw, ' stroke-linecap="butt"'));
  const minus = () => out.labels.push(line({ x: c.x - arm, y: c.y }, { x: c.x + arm, y: c.y }, lw, ' stroke-linecap="butt"'));
  const circle = () => out.labels.push(`<circle cx="${f2(c.x)}" cy="${f2(c.y)}" r="${f2(r)}" fill="#fff" stroke="#000" stroke-width="${f2(lw)}"/>`);
  const dot = (dx) => out.labels.push(`<circle cx="${f2(c.x + dx)}" cy="${f2(c.y)}" r="${f2(lw * 1.4)}" fill="#000"/>`);
  switch (type) {
    case 0: dot(-1.4); dot(1.4); break;              // lone pair
    case 1: dot(0); break;                           // radical
    case 2: dot(-r - 1.5); plus(); break;            // radical cation
    case 3: dot(-r - 1.5); minus(); break;           // radical anion
    case 4: circle(); plus(); break;                 // circled plus
    case 5: circle(); minus(); break;                // circled minus
    case 8: plus(); break;                           // plus
    case 9: minus(); break;                          // minus
    default: return;
  }
  bounds.push({ left: c.x - r - 2, right: c.x + r, top: c.y - r, bottom: c.y + r });
}

// ------------------------------------------------------------- captions ---
function renderCaption(s, t, out, bounds) {
  if (!isVisible(t)) return;
  const pos = X.point(t.props[P.Position]); const str = X.cdxString(t.props[P.Text]);
  if (!pos || !str) return;
  const just = X.int(t.props[P.Justification]);
  const anchor = just === -1 ? 'end' : just === 1 ? 'middle' : 'start';
  const lines = str.text.split('\r');
  if (lines.length === 1) out.labels.push(textSVG(s, str, pos.x, pos.y, anchor));
  else {
    let start = 0;
    lines.forEach((ln, i) => {
      const runs = str.runs.filter((r) => r.start < start + ln.length).map((r) => ({ ...r, start: Math.max(0, r.start - start) }));
      out.labels.push(textSVG(s, { text: ln, runs }, pos.x, pos.y + i * s.fontSize * 1.15, anchor));
      start += ln.length + 1;
    });
  }
  const bb = X.rect(t.props[P.BBox]); if (bb) bounds.push(bb);
}

// ---------------------------------------------------------------- main ----
function render(buf, opts = {}) {
  const doc = X.parse(buf);
  const s = settings(doc, opts);
  const out = { under: [], highlight: [], bonds: [], labels: [], grid: [] };
  const bounds = [];
  // files of the web reaction editor (opts.rd): its table layout, and its "Temperature: …" caption becomes a Conditions table
  // one "Temperature: …" caption per reagent table (multi-step files have several): each grid takes the nearest
  const conditionCaptions = [];
  if (opts.rd) {
    const fonts = X.fontTable(doc.props[0x100]);
    for (const t of X.walk(doc)) {
      if (t.type !== OBJ.Text) continue;
      const c = conditionsOf(plainText(X.cdxString(t.props[P.Text]), fonts));
      if (c) conditionCaptions.push({ t, c, pos: X.point(t.props[P.Position]) || { x: 0, y: 0 }, used: false });
    }
  }
  const skipCaptions = new Set(conditionCaptions.map((e) => e.t));
  const conditionsFor = (grid) => {
    const at = X.point(grid.props[P.Position]) || { x: 0, y: 0 };
    let best = null;
    for (const e of conditionCaptions) if (!e.used && (!best || Math.abs(e.pos.y - at.y) < Math.abs(best.pos.y - at.y))) best = e;
    if (!best) return null;
    best.used = true; return best.c;
  };
  let hasArrowObjects = false;
  (function find(o) { for (const c of o.children) { if (c.type === OBJ.Arrow) hasArrowObjects = true; else find(c); } })(doc);
  const visit = (o, inNickname) => {
    for (const c of o.children) {
      if (c.type === OBJ.Fragment) {
        if (!inNickname) renderFragment(s, c, out, bounds);
        // nodes of type 4/5 (nickname / fragment) carry an expanded fragment
        // in their own coordinate space: do not draw it
        for (const n of c.children) if (n.type === OBJ.Node) visit(n, true);
      } else if (c.type === OBJ.Group || c.type === OBJ.Page) visit(c, inNickname);
      else if (c.type === OBJ.Arrow && !inNickname) renderArrow(s, c, out, bounds);
      else if (c.type === OBJ.Graphic && !inNickname) { renderSymbol(s, c, out, bounds); if (!hasArrowObjects) renderGraphicArrow(s, c, out, bounds); }
      else if (c.type === OBJ.Grid && !inNickname && opts.table !== false) {
        if (opts.rd) renderRdGrid({ esc, f2, FONT, colorOf: (i) => colorOf(s, i) }, c, out, bounds, opts.rd, conditionsFor(c));
        else renderGrid(s, c, out, bounds);
      } else if (c.type === OBJ.Text && !inNickname && (o.type === OBJ.Page || o.type === OBJ.Group) && !skipCaptions.has(c)) renderCaption(s, c, out, bounds);
    }
  };
  if (opts.only != null) {
    // draw just the product: one structure (a fragment or a group of them) or its parts (a salt: cation and anion)
    const wanted = new Set([].concat(opts.only));
    for (const target of [...X.walk(doc)].filter((o) => wanted.has(o.id))) {
      if (target.type === OBJ.Fragment) renderFragment(s, target, out, bounds);
      else if (target.type === OBJ.Group) visit({ children: target.children, type: OBJ.Group }, false);
    }
  } else {
    visit(doc, false);
  }
  const m = 6;
  if (!bounds.length || !(out.bonds.length + out.grid.length + out.labels.length)) {
    const e = new Error('The ChemDraw file contains nothing to draw'); e.code = 'EMPTY'; throw e;
  }
  let L = Math.min(...bounds.map((b) => b.left)) - m, R = Math.max(...bounds.map((b) => b.right)) + m;
  const T = Math.min(...bounds.map((b) => b.top)) - m; let B = Math.max(...bounds.map((b) => b.bottom)) + m;
  if (opts.caption && opts.caption.length) {
    // lines of text centred under the drawing (e.g. formula and masses); a line = [{ t, sub, sup }]
    const fs = s.fontSize; const lh = fs * 1.3; const cx = (L + R) / 2;
    let y = B + fs * 0.6;
    for (const line of opts.caption) {
      y += lh;
      // Arial: digits are 0.556 em; letters about the same on average
      const w = line.reduce((acc, p) => acc + p.t.length * 0.56 * fs * (p.sub || p.sup ? 0.7 : 1), 0);
      L = Math.min(L, cx - w / 2 - m); R = Math.max(R, cx + w / 2 + m);
      const spans = line.map((p) => (p.sub ? `<tspan font-size="${f2(fs * 0.7)}" baseline-shift="${f2(-fs * 0.25)}">${esc(p.t)}</tspan>`
        : p.sup ? `<tspan font-size="${f2(fs * 0.7)}" baseline-shift="${f2(fs * 0.35)}">${esc(p.t)}</tspan>`
          : `<tspan>${esc(p.t)}</tspan>`)).join('');
      out.labels.push(`<text x="${f2(cx)}" y="${f2(y)}" text-anchor="middle" font-family="${FONT}" font-size="${f2(fs)}" fill="#000">${spans}</text>`);
    }
    B = y + fs * 0.4 + m;
  }
  const scale = opts.scale || 1;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${f2((R - L) * scale)}" height="${f2((B - T) * scale)}" viewBox="${f2(L)} ${f2(T)} ${f2(R - L)} ${f2(B - T)}">`
    + (opts.background === false ? '' : `<rect x="${f2(L)}" y="${f2(T)}" width="${f2(R - L)}" height="${f2(B - T)}" fill="#fff"/>`)
    + out.under.join('') + out.highlight.join('') + out.bonds.join('') + out.grid.join('') + out.labels.join('') + '</svg>';
}

/**
 * The product of the document, as ids of its structures, or null: the only product the reaction steps list (a fragment
 * or a group), or, when they list several structures but the reagent table has one product column, all of them as one
 * product — a salt saved as cation and anion (Reactio Draw saves Ar-N+ … PF6- so, with one column for the salt).
 * The largest structure (most atoms) comes first and stands for the product.
 */
function productIds(buf) {
  const doc = X.parse(buf);
  const one = productIdOf(doc);
  if (one != null) return [one];
  const index = objectIndex(doc);
  const ids = [...new Set(reactionSteps(doc).flatMap((step) => step.products))];
  if (ids.length < 2 || !ids.every((id) => { const o = index.get(id); return o && (o.type === OBJ.Fragment || o.type === OBJ.Group); })) return null;
  const columns = readStoichiometry(doc).flatMap((g) => g.columns).filter((c) => !c.reactant);
  if (columns.length !== 1) return null;
  const atoms = (id) => [...X.walk(index.get(id))].filter((o) => o.type === OBJ.Node).length;
  return ids.slice().sort((a, b) => atoms(b) - atoms(a));
}

// The id that stands for the product (see productIds), or null
function singleProductId(buf) {
  const ids = productIds(buf);
  return ids ? ids[0] : null;
}

/** Text of each structure that is a single labelled atom ("PF6"), null for others (for the counter-ions of a salt) */
function partLabels(buf, ids) {
  const index = objectIndex(X.parse(buf));
  return ids.map((id) => {
    const o = index.get(id); const nodes = o ? [...X.walk(o)].filter((n) => n.type === OBJ.Node) : [];
    if (nodes.length !== 1) return null;
    const t = nodes[0].children.find((k) => k.type === OBJ.Text);
    const str = t && X.cdxString(t.props[P.Text]);
    return str ? str.text : null;
  });
}

module.exports = { render, singleProductId, productIds, partLabels, reverseLabel };

