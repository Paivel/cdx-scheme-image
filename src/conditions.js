'use strict';
// Reaction conditions of a ChemDraw / Reactio Draw file for the note fields temperature::, time::, atmosphere::, other::
// 1. a caption with "Temperature: …", "Time: …", "Atmosphere: …", "Other: …" lines (Reactio Draw writes one; a caption
//    typed this way in ChemDraw works too), 2. otherwise the conditions record of a Reactio Draw document.
// Several such captions (multi-step schemes) give nothing: which step would the note mean?

const X = require('../shared/cdx/cdx-reader.js');
const { fileConditions } = require('../shared/cdx/reaction-conditions.js');

/** { temperature, time, atmosphere, other } (only the ones given), or null */
function reactionConditions(buf) {
  let doc;
  try { doc = X.parse(buf); } catch { return null; }
  const found = fileConditions(doc, buf.rd || null);
  return found ? found.values : null;
}

/**
 * Writes a condition into an existing field (`**temperature**::`). An empty field is filled; a value is replaced only
 * if it is the one written from the file last time (`last`), so a value typed by hand is kept. Returns new text or null.
 */
function placeCondition(text, key, value, last) {
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const field = new RegExp(`^(\\s*(?:\\*\\*|__)?${esc}(?:\\*\\*|__)?::)[ \\t]*(.*)$`, 'i');
  const lines = text.split('\n');
  const i = lines.findIndex((l) => field.test(l));
  if (i < 0) return null;
  const [, head, current] = lines[i].match(field);
  const now = current.trim();
  if (now === value) return null;
  if (now && now !== last) return null;
  lines[i] = head + value;
  return lines.join('\n');
}

/** Current value of a field (`**key**::value`), or null */
function fieldValue(text, key) {
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = String(text).match(new RegExp(`^\\s*(?:\\*\\*|__)?${esc}(?:\\*\\*|__)?::[ \\t]*(.*)$`, 'im'));
  return m ? m[1].trim() : null;
}

module.exports = { reactionConditions, placeCondition, fieldValue };
