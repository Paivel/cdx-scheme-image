'use strict';
// Reagent table of CDXML files saved by the web reaction editor that adds an "rd" record (<!--rd:base64 JSON-->):
// drawn like that editor shows it - separate Reactants / Products tables with a role header row, values with
// their unit, "—" for rows that do not apply to a solvent, and a Conditions table. ChemDraw's own files keep
// the old drawing (render.js renderGrid).

const X = require('../shared/cdx/cdx-reader.js');
const { OBJ, P, PROPERTY_TYPES, cellText } = require('../shared/cdx/stoichiometry-grid.js');
const { plainText, conditionsOf, conditionsFromRd } = require('../shared/cdx/reaction-conditions.js');

/** The rd record of a CDXML text, or null */
function readRd(cdxmlText) {
  const m = String(cdxmlText || '').match(/<!--rd:([A-Za-z0-9+/=\s]+)-->/);
  if (!m) return null;
  try { return JSON.parse(Buffer.from(m[1].replace(/\s+/g, ''), 'base64').toString('utf8')); } catch { return null; }
}

// The same record in a binary CDX written by Reactio Draw: an ObjectTag named "ReactioDraw" whose value is the base64
// document (ChemDraw keeps such tags when it saves the file again)
function readRdCdx(buf) {
  try {
    const X = require('../shared/cdx/cdx-reader.js');
    let rd = null;
    (function find(o) {
      for (const c of o.children) {
        if (rd) return;
        if (c.type === 0x8011 && c.props[0x0008] && (X.cdxString(c.props[0x0008]) || {}).text === 'ReactioDraw' && c.props[0x0d05]) {
          rd = readRd(`<!--rd:${c.props[0x0d05].toString('latin1')}-->`);
        } else find(c);
      }
    })(X.parse(buf));
    return rd;
  } catch { return null; }
}

const REACTANT_ROWS = [
  ['Formula', 'formula'], ['MW', 'mw'], ['Limiting?', 'limiting'], ['Equivalents', 'equivalents'], ['Sample Mass', 'sampleMass'],
  ['% Weight', 'weightPercent'], ['Molarity', 'molarity'], ['Solvent', 'solvent'], ['Density', 'density'], ['Volume', 'volume'],
  ['Reactant Moles', 'reactantMoles'], ['Reactant Mass', 'reactantMass'],
];
const PRODUCT_ROWS = [
  ['Formula', 'formula'], ['MW', 'mw'], ['Equivalents', 'equivalents'], ['Expected Mass', 'expectedMass'], ['Expected Moles', 'expectedMoles'],
  ['Measured Mass', 'measuredMass'], ['Purity', 'purity'], ['Product Mass', 'productMass'], ['Product Moles', 'productMoles'], ['% Yield', 'yield'],
];
const NOT_FOR_SOLVENT = new Set(['limiting', 'equivalents', 'weightPercent', 'solvent', 'reactantMass']);
const CONDITION_ROWS = ['Temperature', 'Time', 'Atmosphere', 'Other'];

/** Data columns of the grid: [{ reactant, cells: { key: { text, shown, raw, color, face } } }] */
function gridColumns(g) {
  return g.children.filter((c) => c.type === OBJ.GridColumn && c.props[P.Header] === undefined).map((col) => {
    const cells = {};
    for (const cell of col.children.filter((c) => c.type === OBJ.GridCell)) {
      const tb = cell.props[P.PropertyType];
      const key = tb && tb.length >= 2 ? PROPERTY_TYPES[tb.readUInt16LE(0)] : null;
      if (!key) continue;
      const t = cellText(cell);
      const dt = cell.props[P.DataType]; const dataType = dt && dt.length >= 2 ? dt.readUInt16LE(0) : null;
      const vb = cell.props[P.Value];
      let raw = null;
      if (vb) { if (dataType === 4) raw = vb.toString('latin1'); else if (vb.length >= 8) raw = vb.readDoubleLE(0); if (dataType === 1 && typeof raw === 'number') raw = raw !== 0; }
      const text = t && t.str ? t.str.text.replace(/\r/g, ' ').trim() : '';
      const run = t && t.str && t.str.runs[0] ? t.str.runs[0] : {};
      cells[key] = { text, raw, shown: Boolean(t && t.visible && cell.props[P.Hidden] === undefined && text), color: run.color, face: run.face || 0 };
    }
    return { reactant: col.props[P.Reactant] !== undefined, cells };
  });
}

/** Memo sets of the rd record: the current step (state.memo) and the other steps (state.stepData[…].memo) */
function memoSets(rd) {
  const st = (rd && rd.state) || {};
  const sets = [];
  if (st.memo) sets.push({ memo: st.memo, cond: st.cond });
  for (const v of Object.values(st.stepData || {})) if (v && v.memo) sets.push({ memo: v.memo, cond: v.cond });
  return sets;
}

const title = (e, product) => {
  if (product) return 'Product';
  const k = String(e.kind || 'reactant').toLowerCase();
  return k.charAt(0).toUpperCase() + k.slice(1);
};
const sameFormula = (a, b) => String(a || '').replace(/\s+/g, '') === String(b || '').replace(/\s+/g, '');

/**
 * Roles of the columns of one grid: the step (memo set) whose formulas match the most columns, then each column
 * gets the entry with its formula and side (reactant / product). Returns { roles: [role per column], cond }.
 */
function rolesForGrid(rd, cols) {
  const sets = memoSets(rd);
  let best = null; let bestScore = -1;
  for (const set of sets) {
    const entries = Object.values(set.memo);
    const score = cols.filter((c) => entries.some((e) => sameFormula(e.formula, c.cells.formula && c.cells.formula.text) && (e.role === 'p') === !c.reactant)).length;
    if (score > bestScore) { best = set; bestScore = score; }
  }
  const left = best ? Object.values(best.memo) : [];
  const roles = cols.map((c) => {
    const f = c.cells.formula && c.cells.formula.text;
    const i = left.findIndex((e) => sameFormula(e.formula, f) && (e.role === 'p') === !c.reactant);
    if (i < 0) return { title: c.reactant ? 'Reactant' : 'Product', solvent: false };
    const [e] = left.splice(i, 1);
    return { title: title(e, e.role === 'p'), solvent: String(e.kind).toLowerCase() === 'solvent' };
  });
  return { roles, cond: best ? best.cond : null };
}

/** Roles of the columns from the rd record: reactant columns in order, then product columns */
function rolesFrom(rd) {
  const memo = (rd && rd.state && rd.state.memo) || {};
  const order = ((rd && rd.state && rd.state.fmap) || []).map((f) => f.id);
  const entries = (order.length ? order : Object.keys(memo)).map((id) => memo[id]).filter(Boolean);
  const name = (e, product) => {
    if (product) return 'Product';
    const k = String(e.kind || 'reactant').toLowerCase();
    return k.charAt(0).toUpperCase() + k.slice(1);
  };
  return {
    reactants: entries.filter((e) => e.role !== 'p').map((e) => ({ title: name(e, false), solvent: String(e.kind).toLowerCase() === 'solvent' })),
    products: entries.filter((e) => e.role === 'p').map((e) => ({ title: name(e, true), solvent: false })),
  };
}

/** "315.00mg" -> "315.00 mg"; equivalents without ".00"; density with the precision of the stored value */
function valueText(key, cell) {
  if (key === 'limiting') return cell.raw === true ? 'Yes' : cell.raw === false ? 'No' : cell.text;
  if (key === 'equivalents' && typeof cell.raw === 'number') return String(Math.round(cell.raw * 1000) / 1000);
  if (key === 'density' && typeof cell.raw === 'number') return `${Math.round(cell.raw * 1000) / 1000} g/mL`;
  const m = cell.text.match(/^([-+]?\d[\d.,]*)\s*([A-Za-zµμ%]\S*)$/);
  if (!m) return cell.text;
  return m[2] === '%' ? `${m[1]}%` : `${m[1]} ${m[2]}`;
}




// ------------------------------------------------------------- drawing ---
const width = (text, fs, bold) => String(text).length * fs * (bold ? 0.6 : 0.56);

/**
 * Draws the tables. ctx = { esc, f2, FONT, colorOf(index) -> css, lineWidth }. Returns nothing; pushes SVG into
 * out.grid and boxes into bounds.
 */
function renderRdGrid(ctx, g, out, bounds, rd, conditions) {
  const { esc, f2, FONT } = ctx;
  const fs = 10; const rowH = 15; const pad = 6; const lw = 0.6; const gap = 22; const titleGap = 14;
  const origin = X.point(g.props[P.Position]) || { x: 0, y: 0 };
  const top = origin.y + titleGap;
  const cols = gridColumns(g);
  const { roles, cond: stepCond } = rolesForGrid(rd, cols);
  cols.forEach((c, i) => { c.role = roles[i]; });
  const text = (x, y, s, { bold, italic, anchor = 'start', fill = '#000', formula } = {}) => {
    let body;
    if (formula) {
      // digits are subscripts, except the mass number of a labelled atom in brackets ([15N], [13C]): a superscript
      const parts = String(s).split(/(\d+)/);
      body = parts.map((p, i) => {
        if (!(i % 2)) return esc(p);
        const isotope = /\[$/.test(parts[i - 1]) && /^[A-Z][a-z]?\]/.test(parts[i + 1] || '');
        return `<tspan font-size="${f2(fs * 0.7)}" baseline-shift="${f2(isotope ? fs * 0.35 : -fs * 0.25)}">${p}</tspan>`;
      }).join('');
    } else {
      // Unicode subscript / superscript characters (N₂, from the conditions caption) drawn as shifted digits
      body = String(s).split(/([₀-₉₊₋]+|[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+)/).map((p) => {
        if (/^[₀-₉₊₋]+$/.test(p)) return `<tspan font-size="${f2(fs * 0.7)}" baseline-shift="${f2(-fs * 0.25)}">${[...p].map((c) => '0123456789+-'['₀₁₂₃₄₅₆₇₈₉₊₋'.indexOf(c)]).join('')}</tspan>`;
        if (/^[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+$/.test(p)) return `<tspan font-size="${f2(fs * 0.7)}" baseline-shift="${f2(fs * 0.35)}">${[...p].map((c) => '0123456789+-'['⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻'.indexOf(c)]).join('')}</tspan>`;
        return esc(p);
      }).join('');
    }
    return `<text x="${f2(x)}" y="${f2(y)}" text-anchor="${anchor}" font-family="${FONT}" font-size="${fs}"${bold ? ' font-weight="bold"' : ''}${italic ? ' font-style="italic"' : ''} fill="${fill}">${body}</text>`;
  };
  const title = (x, s) => out.grid.push(`<text x="${f2(x + 2)}" y="${f2(top - 5)}" font-family="${FONT}" font-size="${fs}" font-style="italic" letter-spacing="${f2(fs * 0.31)}" fill="#000">${s}</text>`);

  let x = origin.x;
  const table = (name, rows, columns) => {
    if (!columns.length) return;
    // cells: [row][col] = { s, bold, italic, fill, formula }
    const head = columns.map((c) => c.role.title);
    const body = rows.map(([label, key]) => columns.map((c) => {
      const cell = c.cells[key];
      if (c.role.solvent && NOT_FOR_SOLVENT.has(key)) return { s: '—' };
      if (!cell || !cell.shown) return { s: '' };
      const coloured = cell.color != null && cell.color > 1 && ctx.colorOf(cell.color) !== '#000';
      if (key === 'formula') return { s: cell.text, bold: true, formula: true };
      if (key === 'limiting') return { s: valueText(key, cell), bold: cell.raw === true, italic: cell.raw === true };
      return { s: valueText(key, cell), bold: coloured, fill: coloured ? ctx.colorOf(cell.color) : '#000' };
    }));
    const labelW = Math.max(...rows.map(([l]) => width(l, fs))) + 2 * pad;
    const colW = columns.map((c, j) => Math.max(width(head[j], fs, true), ...body.map((r) => width(r[j].s.replace(/\d(?=\d*$)/g, ''), fs, r[j].bold) + (r[j].formula ? 0 : 0))) + 2 * pad);
    // formula subscripts are narrower: a rough width is good enough for the box
    const left = x; const right = left + labelW + colW.reduce((a, b) => a + b, 0);
    const bottom = top + rowH * (rows.length + 1) + 4;
    title(left, name);
    out.grid.push(`<rect x="${f2(left)}" y="${f2(top)}" width="${f2(right - left)}" height="${f2(bottom - top)}" fill="none" stroke="#000" stroke-width="${f2(lw)}"/>`);
    out.grid.push(`<line x1="${f2(left)}" y1="${f2(top + rowH + 2)}" x2="${f2(right)}" y2="${f2(top + rowH + 2)}" stroke="#000" stroke-width="${f2(lw)}"/>`);
    let cx = left + labelW;
    columns.forEach((c, j) => {
      out.grid.push(`<line x1="${f2(cx)}" y1="${f2(top)}" x2="${f2(cx)}" y2="${f2(bottom)}" stroke="#000" stroke-width="${f2(lw)}"/>`);
      out.grid.push(text(cx + colW[j] / 2, top + rowH - 2, head[j], { bold: true, anchor: 'middle' }));
      body.forEach((r, i) => { if (r[j].s) out.grid.push(text(cx + pad, top + rowH * (i + 2), r[j].s, r[j])); });
      cx += colW[j];
    });
    rows.forEach(([l], i) => out.grid.push(text(left + pad, top + rowH * (i + 2), l)));
    bounds.push({ left, right, top: top - 5 - fs, bottom });
    x = right + gap;
  };
  table('Reactants', REACTANT_ROWS, cols.filter((c) => c.reactant));
  table('Products', PRODUCT_ROWS, cols.filter((c) => !c.reactant));
  // Conditions: always the four rows, values when given
  const cond = conditions || conditionsFromRd(stepCond) || {};
  const labelW = Math.max(...CONDITION_ROWS.map((l) => width(l, fs))) + 2 * pad;
  const valW = Math.max(40, ...CONDITION_ROWS.map((l) => width(cond[l] || '', fs))) + 2 * pad;
  const left = x; const right = left + labelW + valW; const bottom = top + rowH * CONDITION_ROWS.length + 6;
  title(left, 'Conditions');
  out.grid.push(`<rect x="${f2(left)}" y="${f2(top)}" width="${f2(right - left)}" height="${f2(bottom - top)}" fill="none" stroke="#000" stroke-width="${f2(lw)}"/>`);
  out.grid.push(`<line x1="${f2(left + labelW)}" y1="${f2(top)}" x2="${f2(left + labelW)}" y2="${f2(bottom)}" stroke="#000" stroke-width="${f2(lw)}"/>`);
  CONDITION_ROWS.forEach((l, i) => {
    out.grid.push(text(left + pad, top + rowH * (i + 1), l));
    if (cond[l]) out.grid.push(text(left + labelW + pad, top + rowH * (i + 1), cond[l]));
  });
  bounds.push({ left, right, top: top - 5 - fs, bottom });
}

module.exports = { readRd, readRdCdx, renderRdGrid, conditionsOf, conditionsFromRd, plainText, gridColumns, rolesFrom, rolesForGrid, valueText };
