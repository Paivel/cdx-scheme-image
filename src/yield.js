'use strict';
// Yield and molecular weight of the single product as ChemDraw's reagent table shows them, and the
// yield:: / MW:: fields of the note.

const X = require('../shared/cdx/cdx-reader.js');
const { readStoichiometry } = require('../shared/cdx/stoichiometry-grid.js');
const { entriesOf } = require('../shared/cdx/reactio-record.js');

/** Reagent-table column of the product `productId` (a single product column otherwise), or null */
function productColumn(doc, productId) {
  const cols = readStoichiometry(doc).flatMap((g) => g.columns).filter((c) => !c.reactant);
  // ChemDraw keeps the low 16 bits of the structure id
  const col = cols.find((c) => c.structureId === productId || (c.ref != null && (c.ref & 0xffff) === (productId & 0xffff)));
  return col || (cols.length === 1 ? cols[0] : null);
}

const numberIn = (cell) => {
  const m = cell.text.replace(/\s/g, '').match(/^(\d+(?:[.,]\d+)?)%?$/);
  return m ? m[1].replace(',', '.') : null;
};

/**
 * Yield for the note: whole percent from 0.95 % ("56.70%" -> "57%"), one decimal from 0.1 % ("0.4%"), two decimals
 * below ("0.04%"); a yield that would still read 0.00 keeps one significant digit ("0.003%"), so it never looks like 0.
 */
function formatYield(percent) {
  if (!(percent > 0)) return '0%';
  if (percent >= 0.95) return `${Math.round(percent)}%`;
  if (percent >= 0.095) return `${(Math.round(percent * 10) / 10).toFixed(1)}%`;
  const two = (Math.round(percent * 100) / 100).toFixed(2);
  return Number(two) > 0 ? `${two}%` : `${Number(percent.toPrecision(1))}%`;
}

/** Product mass for the note, as the reagent table shows it but without trailing zeros: below 1 g in mg ("716.00 mg"
 * -> "716 mg", "25.70 mg" -> "25.7 mg", "312.19 mg"), from 1 g on in g ("2.06 g", "1.20 g" -> "1.2 g"); two decimals
 * at most, and below 0.005 mg one significant digit ("0.003 mg"), so a small mass never reads as 0 */
function formatMass(grams) {
  const mg = grams * 1000;
  if (!(mg > 0)) return '0 mg';
  const r2 = (x) => Math.round(x * 100 + 1e-9 * Math.max(1, x * 100)) / 100;
  const plain = (x) => x.toFixed(2).replace(/\.?0+$/, '');
  if (r2(mg) >= 1000) return `${plain(r2(grams))} g`;
  if (r2(mg) > 0) return `${plain(r2(mg))} mg`;
  return `${Number(mg.toPrecision(1))} mg`;
}

/**
 * Values of the product for the note: { yield, mw, mass }. Each is the text to write, '' when the file has the
 * product column but no such value (an empty, hidden or removed cell: a number in the note is cleared), or null when
 * the file has no product column (the note is not touched).
 * yield: see formatYield; 0 % is written as "0%" when the product mass was entered as 0 (a failed reaction; in a
 * Reactio Draw file the record says so); 0 % or an empty yield with no mass clears the field. A yield of 0 % (below
 * 0.0001 %) or an empty yield next to a weighed mass above 0 is a contradiction (often a wrong MW or scale in the
 * table): yield '' with conflict { key: 'yield', reason, mass } — the field is cleared under the provenance rule and the
 * plugin always tells the user. mass: the measured product mass, below 1 g in mg, from 1 g on in g, without trailing
 * zeros (see formatMass).
 * mw: as ChemDraw shows it.
 */
function productValues(buf, productId) {
  const col = productColumn(X.parse(buf), productId);
  const out = { yield: null, mw: null, mass: null };
  if (!col) return out;
  const m = col.cells.measuredMass;
  const massShown = Boolean(m && m.shown && typeof m.raw === 'number' && m.raw >= 0);
  let massEntered = massShown && (m.raw > 0 || m.edited);
  let massZero = massEntered && m.raw === 0;
  // Reactio Draw writes a product mass of 0 like an empty one (a hidden 0.00 g cell); its record tells them apart
  if (!massEntered && buf.rd) {
    const f = col.cells.formula && col.cells.formula.text;
    const [e] = entriesOf(buf.rd, [{ product: true, formula: f, name: '' }]);
    const a = e ? e.actual : undefined;
    if (a === 0 || (typeof a === 'string' && /^\s*0+(?:[.,]0*)?\s*$/.test(a))) { massEntered = true; massZero = true; }
  }
  out.mass = massEntered ? formatMass(massZero ? 0 : m.raw) : '';
  out.yield = '';
  const weighed = massEntered && !massZero;
  const y = col.cells.yield;
  let percent = NaN; let rawPercent = NaN;
  if (y && y.shown) {
    const t = numberIn(y);
    percent = t != null ? Number(t) : typeof y.raw === 'number' ? y.raw * 100 : NaN;
    rawPercent = typeof y.raw === 'number' ? y.raw * 100 : percent;
  }
  if (Number.isFinite(rawPercent) && rawPercent >= 1e-4) out.yield = formatYield(percent > 0 ? percent : rawPercent);
  else if (weighed) out.conflict = { key: 'yield', reason: Number.isFinite(rawPercent) ? '0%' : 'empty', mass: out.mass };
  else if (Number.isFinite(rawPercent) && massZero) out.yield = '0%'; // a failed reaction: mass 0
  // otherwise: 0 % or no yield and no mass yet -> '' (cleared)
  const mw = col.cells.mw;
  if (mw && mw.shown) {
    const t = numberIn(mw);
    if (t != null && Number(t) > 0) out.mw = t;
    else if (typeof mw.raw === 'number' && mw.raw > 0) out.mw = mw.raw.toFixed(2);
  }
  return out;
}

/** Yield only (kept for callers and tests) */
const productYield = (buf, productId) => productValues(buf, productId).yield;

// a value the plugin may replace: a number, with % or a mass unit ("82%", "71 mg", "71.0 mg", "1.2 g")
const NUMBER = /^\d+(?:[.,]\d+)?\s*(?:%|mg|g|µg|μg|ug)?$/i;
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Sets an existing "<key>::" field (also **key**::) to `value` when it is empty or holds a number
 * ("82%", "82", "432.3", "71 mg"). Text written by hand ("n.r.", "traces", "n.d.", "not isolated") is kept.
 * value '' clears a number. A missing field is not added. Returns the new text, or null if nothing changes.
 */
function placeField(text, key, value) {
  const field = new RegExp(`^(\\s*(?:\\*\\*|__)?${escape(key)}(?:\\*\\*|__)?::)[ \\t]*(.*)$`);
  const lines = text.split('\n');
  const i = lines.findIndex((l) => field.test(l));
  if (i < 0) return null;
  const [, head, current] = lines[i].match(field);
  const now = current.trim();
  if (now && !NUMBER.test(now)) return null;
  if (now.replace(/\s/g, '') === value.replace(/\s/g, '')) return null;
  lines[i] = head + value;
  return lines.join('\n');
}

const placeYield = (text, value) => placeField(text, 'yield', value);

/** Formula of the product as the reagent table shows it ("C7H6O3"), or null */
function productFormula(buf, productId) {
  const col = productColumn(X.parse(buf), productId);
  const f = col && col.cells.formula;
  return f && f.shown && f.text ? f.text : null;
}

/**
 * yield:: and mass:: of a note from the file's values (productValues): a new value replaces an empty field or a
 * number; '' (the value is gone from the file) clears a number only if the plugin wrote it (last[key]) or nothing was
 * recorded for this note yet, so a number typed by hand while the file had none is kept; text is never changed.
 * Returns { text, wrote: { key: value now in the field } }.
 */
function applyProductFields(text, values, last = {}, on = { yield: true, mass: true }) {
  let out = text; const wrote = {}; const conflicts = []; const duplicates = []; const kept = [];
  const hist = last || {};
  for (const key of ['yield', 'mass']) {
    const value = values[key];
    if (!on[key] || value == null) continue;
    const n = fieldCount(out, key);
    if (n > 1) { duplicates.push({ key, count: n }); continue; } // never resolved silently: the user deletes the extra line
    const before = fieldValue(out, key);
    const conflict = values.conflict && values.conflict.key === key ? values.conflict : null;
    // '' (the value is gone from the table, or contradicts the mass) clears a number only when the history shows that
    // the plugin wrote exactly this value; a number of unknown origin (typed by hand, or no history on this computer)
    // is kept and the user is told
    const isNumber = before != null && before !== '' && NUMBER.test(before);
    if (value === '' && isNumber && hist[key] !== before) {
      kept.push({ key, value: before, gives: conflict ? (conflict.reason === 'empty' ? `no ${key}` : '0%') : `no ${key}`, conflict });
    } else {
      const next = placeField(out, key, value);
      if (next != null) out = next;
    }
    const after = fieldValue(out, key);
    if (after === value) wrote[key] = value;
    if (conflict) conflicts.push(Object.assign({}, conflict, { action: !before ? 'empty' : after === '' ? 'cleared' : 'kept', value: before }));
  }
  return { text: out, wrote, conflicts, duplicates, kept };
}

/** The notices for applyProductFields' result (file: the reaction file's name, note: the note's name) */
function productFieldNotices(r, file, note) {
  const out = [];
  const keptMsg = (k) => `${k.key}:: ${k.value} kept: its origin is unknown (the table gives ${k.gives}). Delete it by hand if it is wrong.`;
  for (const c of r.conflicts) {
    const head = `Yield in ${file} is ${c.reason === 'empty' ? 'empty' : '0%'} although the product mass is ${c.mass}. Check MW and scale in the reagent table.`;
    const k = r.kept.find((x) => x.key === c.key);
    out.push(`${head} ${k ? keptMsg(k) : c.action === 'cleared' ? `${c.key}:: was cleared.` : `${c.key}:: is empty.`}`);
  }
  for (const k of r.kept) if (!k.conflict) out.push(keptMsg(k));
  for (const d of r.duplicates) out.push(`${d.key}:: appears ${d.count} times in ${note}. Delete the extra line.`);
  return out;
}

/** How many lines of the note hold the field "<key>::" (also **key**::, any case) */
function fieldCount(text, key) {
  const re = new RegExp(`^\\s*(?:\\*\\*|__)?${escape(key)}(?:\\*\\*|__)?::`, 'i');
  return String(text).split('\n').filter((l) => re.test(l)).length;
}

function fieldValue(text, key) {
  const m = String(text).match(new RegExp(`^\\s*(?:\\*\\*|__)?${escape(key)}(?:\\*\\*|__)?::[ \\t]*(.*)$`, 'm'));
  return m ? m[1].trim() : null;
}

module.exports = { productFormula, productValues, productYield, placeField, placeYield, formatYield, formatMass, applyProductFields, productFieldNotices, fieldCount };
