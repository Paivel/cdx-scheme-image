// Minimal bundler for the plugins of this repository (no npm dependencies).
// bundle(entry, { banner, root, ids }) puts every file reached through a relative import or require() into one main.js:
//   <banner>"use strict"; + a tiny module loader + __modules["<path from root>"] = function (module, exports) { <file> };
// Relative imports become __require("<path from root>"); imports of other modules (obsidian, electron, fs…) become
// require() calls, which Obsidian provides. Modules are written in the order they finish loading (a file after the
// files it imports).
// ids (optional) maps a path from root to the module name written in main.js; a plugin's own repository uses it to
// build the same main.js as this repository (its src/ is named <plugin>/src/ here).
//
// A module is written with ES import / export statements (at the start of a line) or in CommonJS. The statements
// become the CommonJS the loader runs:
//   import { a, b as c } from 'x';  ->  const { a, b: c } = require('x');
//   import * as N from 'x';         ->  const N = require('x');
//   import D from 'x';              ->  const D = require('x');     (the default export, or the module itself)
//   export { a, b as c };           ->  module.exports = { a, c: b };
//   export default <expression>     ->  module.exports = <expression>
// A module has either named exports (one export { … } list) or one default export. Other forms (export function …,
// export const …, import 'x', a default and named imports in one statement) are refused with an error.
import { readFileSync } from 'node:fs';
import { dirname, resolve, relative, sep } from 'node:path';

const RUNTIME = `"use strict";
const __modules = {};
const __cache = {};
function __require(id) {
  if (__cache[id]) return __cache[id].exports;
  const module = { exports: {} };
  __cache[id] = module;
  __modules[id](module, module.exports);
  return module.exports;
}
`;
const REL_REQUIRE = /\brequire\((['"])(\.\.?\/[^'"]+)\1\)/g;
const IMPORT = /^import\s+([^;'"]*?)\s+from\s+(['"])([^'"]+)\2(;?)/gm;
const EXPORT_LIST = /^export\s*\{([^}]*)\}(;?)/gm;
const EXPORT_DEFAULT = /^export default /gm;

/** CommonJS text of a module written with ES import / export statements (a CommonJS module is returned as it is) */
export function esmToCommonJs(src, file = 'module') {
  if (!/^(import|export)\s/m.test(src)) return src;
  const fail = (what) => { throw new Error(`${file}: ${what} is not supported by tools/bundle.mjs`); };
  let out = src.replace(IMPORT, (m, clause, q, spec, semi) => {
    let target;
    if (/^\*\s+as\s+[\w$]+$/.test(clause)) target = clause.replace(/^\*\s+as\s+/, '');
    else if (/^[\w$]+$/.test(clause)) target = clause;
    else if (/^\{[^{}]*\}$/.test(clause)) target = clause.replace(/\b([\w$]+)\s+as\s+([\w$]+)\b/g, '$1: $2');
    else fail(`import ${clause}`);
    return `const ${target} = require(${q}${spec}${q})${semi}`;
  });
  let named = 0; let dflt = 0;
  out = out.replace(EXPORT_LIST, (m, list, semi) => {
    named++;
    return `module.exports = {${list.replace(/\b([\w$]+)\s+as\s+([\w$]+)\b/g, '$2: $1')}}${semi}`;
  });
  out = out.replace(EXPORT_DEFAULT, () => { dflt++; return 'module.exports = '; });
  if (named + dflt > 1) fail('more than one export statement');
  const left = out.match(/^(import|export)\b.*$/m);
  if (left) fail(`"${left[0].slice(0, 60)}"`);
  return out;
}

export function bundle(entry, { banner = '', root, ids = (p) => p }) {
  const idOf = (abs) => ids(relative(root, abs).split(sep).join('/'));
  const order = []; const code = new Map(); const seen = new Set();
  const visit = (abs) => {
    const id = idOf(abs);
    if (seen.has(id)) return id;
    seen.add(id);
    const src = esmToCommonJs(readFileSync(abs, 'utf8'), id).replace(REL_REQUIRE, (m, q, p) => {
      const dep = resolve(dirname(abs), /\.(c?js|json)$/.test(p) ? p : `${p}.js`);
      return `__require("${visit(dep)}")`;
    });
    code.set(id, src); order.push(id);
    return id;
  };
  const main = visit(resolve(entry));
  let out = banner + RUNTIME;
  for (const id of order) out += `__modules["${id}"] = function (module, exports) {\n${code.get(id)}\n};\n`;
  return `${out}\nmodule.exports = __require("${main}");\n`;
}
