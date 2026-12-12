'use strict';
// CDX Scheme Image — draws the reaction scheme and reagent table of a
// ChemDraw .cdx or .cdxml file as an image and puts it under "Table" in the matching note.

const { Plugin, Notice, TFile, PluginSettingTab, Setting, normalizePath } = require('obsidian');
const { Buffer } = require('buffer');
const { render, singleProductId, productIds, partLabels } = require('./render.js');
const { productValues, placeField, productFormula, applyProductFields, productFieldNotices, fieldCount } = require('./yield.js');
const { reactionConditions, placeCondition, fieldValue } = require('./conditions.js');
const { massCaption, cationFormula } = require('./mass.js');
const { readRd, readRdCdx } = require('./rd-table.js');
const { cdxmlToCdx } = require('../shared/cdx/cdxml-to-cdx.js');
const { noteMatchesFile, CHEMDRAW_EXTENSIONS } = require('../shared/cdx/note-match.js');

const DEFAULT_SETTINGS = {
  cdxFolder: 'Files',          // where .cdx files are watched ('' = whole vault)
  journalFolder: 'Journal',    // where reaction notes are searched ('' = whole vault)
  excludedFiles: 'Open CDX Editor.cdx, open chem draw.cdx', // never drawn (comma-separated file names)
  imageSuffix: ' scheme',      // A_141.cdx -> "A_141 scheme.svg"
  format: 'svg',               // 'svg' (sharp at any zoom) or 'png'
  scale: 4,                    // PNG pixels per point
  whiteBackground: true,
  replaceExistingImage: true,  // replace an image that already follows "Table"
  productPic: true,            // one product -> "A_141 product.png" into the pic:: field
  productPicWidth: 300,        // display width in the note: ![[A_141 product.png|300]] (0 = natural size)
  productYield: true,          // one product -> its yield from the reagent table into the yield:: field
  productMass: true,           // one product -> its measured mass from the reagent table into the mass:: field
  productMW: true,             // one product -> its MW from the reagent table into the MW:: field
  conditions: true,            // Temperature / Time / Atmosphere / Other caption (or Reactio record) -> temperature:: time:: atmosphere:: other::
  massPic: true,               // one product -> "A_141 mass.png" (structure, formula, exact mass, m/z) into Mass_pic::
  massPicWidth: 200,           // display width of the Mass_pic image in the note
  updateOnStartup: true,       // redraw .cdx files changed while Obsidian was closed
};

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg|tiff?)$/i;
const DEBOUNCE_MS = 1500;

module.exports = class CdxSchemeImagePlugin extends Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    // Startup redraw only touches files saved after the plugin was first enabled, so
    // existing journals keep their images until each .cdx is saved again (or the
    // "Update scheme image in current note" command is run for that note).
    // The time the plugin was first enabled on this computer is kept in local storage, not in data.json,
    // so a shared or published vault does not carry it (a fresh copy starts without redrawing old files).
    this.since = this.loadSince();
    if (this.settings.since !== undefined) { delete this.settings.since; await this.saveSettings(); }
    this.timers = new Map();
    this.warned = new Map(); // duplicate .cdx/.cdxml warnings, path -> time
    this.addSettingTab(new CdxSchemeImageSettingTab(this.app, this));

    this.addCommand({
      id: 'update-current-note',
      name: 'Update scheme image in current note',
      callback: () => this.updateCurrentNote(),
    });

    this.app.workspace.onLayoutReady(() => {
      // register after the vault is indexed, so startup does not fire "create" for every file
      this.registerEvent(this.app.vault.on('create', (f) => this.schedule(f)));
      this.registerEvent(this.app.vault.on('modify', (f) => this.schedule(f)));
      this.registerEvent(this.app.vault.on('rename', (f) => this.schedule(f)));
      if (this.settings.updateOnStartup) this.updateChangedOnStartup();
    });
  }

  onunload() {
    for (const t of this.timers.values()) window.clearTimeout(t);
  }

  async saveSettings() { await this.saveData(this.settings); }

  // ------------------------------------------------------------------ helpers
  inFolder(path, folder) {
    const f = normalizePath(folder || '').replace(/^\/+|\/+$/g, '');
    return !f || f === '/' || path.startsWith(f + '/');
  }

  isExcluded(file) {
    return String(this.settings.excludedFiles || '').split(',')
      .map((n) => n.trim().toLowerCase()).filter(Boolean)
      .includes(file.name.toLowerCase());
  }

  isWatchedCdx(file) {
    return file instanceof TFile && CHEMDRAW_EXTENSIONS.includes(file.extension.toLowerCase())
      && this.inFolder(file.path, this.settings.cdxFolder) && !this.isExcluded(file);
  }

  // A_141.cdx and A_141.cdxml in the same folder: the other one of the pair, if any
  twinOf(file) {
    const ext = file.extension.toLowerCase() === 'cdx' ? 'cdxml' : 'cdx';
    const twin = this.app.vault.getFiles().find((f) => f !== file && f.extension.toLowerCase() === ext
      && (f.parent ? f.parent.path : '/') === (file.parent ? file.parent.path : '/')
      && f.basename.toLowerCase() === file.basename.toLowerCase());
    return twin && this.isWatchedCdx(twin) ? twin : null;
  }

  // Both files of a pair would draw the same image: the newer one is used, with a warning.
  // Returns true if this file should be drawn.
  resolveDuplicate(file) {
    const twin = this.twinOf(file);
    if (!twin) return true;
    const newer = twin.stat.mtime > file.stat.mtime ? twin : file;
    const key = [file.path, twin.path].sort().join('|');
    const last = this.warned.get(key) || 0;
    if (Date.now() - last > 60000) {
      this.warned.set(key, Date.now());
      new Notice(`Both ${file.basename}.cdx and ${file.basename}.cdxml exist. The newer one (${newer.name}) is used; keep only one of them.`, 12000);
    }
    return newer === file;
  }

  // ChemDraw writes a file in several steps; wait until it is quiet
  schedule(file) {
    if (!this.isWatchedCdx(file)) return;
    window.clearTimeout(this.timers.get(file.path));
    this.timers.set(file.path, window.setTimeout(() => {
      this.timers.delete(file.path);
      this.processCdx(file, { quiet: false, retry: true });
    }, DEBOUNCE_MS));
  }

  // The conditions last written into each note (temperature:: …), kept on this computer: such a value is replaced when
  // the file changes, a value typed by hand is not
  loadLastConditions() {
    try { return JSON.parse(window.localStorage.getItem(`cdx-scheme-image-conditions:${this.app.vault.getName()}`) || '{}') || {}; } catch { return {}; }
  }

  saveLastConditions(all) {
    try { window.localStorage.setItem(`cdx-scheme-image-conditions:${this.app.vault.getName()}`, JSON.stringify(all)); } catch { /* storage unavailable */ }
  }

  loadSince() {
    const key = `cdx-scheme-image-since:${this.app.vault.getName()}`;
    let since = null;
    try { since = Number(window.localStorage.getItem(key)) || null; } catch { since = null; }
    if (!since) {
      since = Number(this.settings.since) || Date.now(); // data.json of 1.5.1 and earlier
      try { window.localStorage.setItem(key, String(since)); } catch { /* private storage unavailable */ }
    }
    return since;
  }

  massPathFor(cdx) {
    const dir = cdx.parent && cdx.parent.path !== '/' ? cdx.parent.path + '/' : '';
    return normalizePath(`${dir}${cdx.basename} mass.png`);
  }

  // Sets an existing "Mass_pic::" field when it is empty or already shows this plugin's picture
  // ("A_141 mass.png"); a picture put there by hand is kept. A missing field is not added.
  placeMassPic(text, picName) {
    const field = /^(\s*(?:\*\*|__)?Mass_pic(?:\*\*|__)?::)[ \t]*(.*)$/;
    const lines = text.split('\n');
    const i = lines.findIndex((l) => field.test(l));
    if (i < 0) return null;
    const [, head, current] = lines[i].match(field);
    const now = current.trim();
    const embedded = now.match(/^!\[\[([^|\]]+)(?:\|[^\]]*)?\]\]$/);
    if (now && !(embedded && embedded[1] === picName)) return null;
    const w = Number(this.settings.massPicWidth) || 0;
    const value = w > 0 ? `![[${picName}|${w}]]` : `![[${picName}]]`;
    if (now === value) return null;
    lines[i] = head + value;
    return lines.join('\n');
  }

  productPathFor(cdx) {
    const dir = cdx.parent && cdx.parent.path !== '/' ? cdx.parent.path + '/' : '';
    return normalizePath(`${dir}${cdx.basename} product.png`);
  }

  // Sets the value of an existing "pic::" field (also **pic**::). Returns null if unchanged.
  // A missing field is not added.
  placePic(text, picName) {
    const lines = text.split('\n');
    const i = lines.findIndex((l) => /^\s*(?:\*\*|__)?pic(?:\*\*|__)?::/.test(l));
    if (i < 0) return null;
    const m = lines[i].match(/^(\s*(?:\*\*|__)?pic(?:\*\*|__)?::)\s*(.*)$/);
    const w = Number(this.settings.productPicWidth) || 0;
    const value = w > 0 ? `![[${picName}|${w}]]` : `![[${picName}]]`;
    if (m[2].trim() === value) return null;
    lines[i] = m[1] + value;
    return lines.join('\n');
  }

  imagePathFor(cdx) {
    const dir = cdx.parent && cdx.parent.path !== '/' ? cdx.parent.path + '/' : '';
    const ext = this.settings.format === 'png' ? 'png' : 'svg';
    return normalizePath(`${dir}${cdx.basename}${this.settings.imageSuffix}.${ext}`);
  }

  // Notes named "A_141" or "A_141 something" (not "A_1410"). Only if there is no such
  // note: the single journal note that links to A_141.cdx. A file linked from several
  // notes (e.g. a shared blank drawing) is never used to replace their images.
  findNotes(cdx) {
    const byName = this.app.vault.getMarkdownFiles().filter((f) => this.inFolder(f.path, this.settings.journalFolder)
      && noteMatchesFile(f.basename, cdx.basename));
    if (byName.length) return byName;
    const links = this.app.metadataCache.resolvedLinks || {};
    const byLink = [];
    for (const [src, targets] of Object.entries(links)) {
      if (!targets[cdx.path]) continue;
      const f = this.app.vault.getAbstractFileByPath(src);
      if (f instanceof TFile && f.extension === 'md' && this.inFolder(f.path, this.settings.journalFolder)) byLink.push(f);
    }
    return byLink.length === 1 ? byLink : [];
  }

  // ------------------------------------------------------------------ drawing
  // SVG is drawn by Obsidian as vectors at the size shown in the note, so thin
  // bond lines stay even; a large PNG shrunk to note width loses lines unevenly.
  async drawImage(cdx, buf) {
    if (this.settings.format !== 'png') {
      // 1.5 px per point: about the size of a ChemDraw screenshot
      return '<?xml version="1.0" encoding="UTF-8"?>\n' + render(buf, { scale: 1.5, background: this.settings.whiteBackground, rd: buf.rd });
    }
    return this.toPng(render(buf, { scale: 1, background: this.settings.whiteBackground, rd: buf.rd }));
  }

  // The product image is always PNG: Chemistry Word Report inserts raster images only.
  async drawProduct(buf, id) {
    return this.toPng(render(buf, { only: id, scale: 1, background: true }));
  }

  async toPng(svg) {
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    try {
      const img = new Image();
      await new Promise((ok, fail) => { img.onload = ok; img.onerror = () => fail(new Error('SVG could not be loaded')); img.src = url; });
      const k = Math.max(1, Number(this.settings.scale) || 4);
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(img.width * k); canvas.height = Math.ceil(img.height * k);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((ok) => canvas.toBlob(ok, 'image/png'));
      return await blob.arrayBuffer();
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async writeImage(path, data) {
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (typeof data === 'string') {
      if (existing instanceof TFile) await this.app.vault.modify(existing, data);
      else await this.app.vault.create(path, data);
    } else if (existing instanceof TFile) await this.app.vault.modifyBinary(existing, data);
    else await this.app.vault.createBinary(path, data);
  }

  // Obsidian keeps showing the cached picture when an image file is overwritten;
  // point already displayed copies of it to the new version.
  refreshOpenImages(imagePath) {
    const file = this.app.vault.getAbstractFileByPath(imagePath);
    if (!(file instanceof TFile)) return;
    const fresh = this.app.vault.getResourcePath(file);
    const base = fresh.split('?')[0];
    const url = `${base}?${Date.now()}`;
    this.app.workspace.iterateAllLeaves((leaf) => {
      const el = leaf.view && leaf.view.containerEl;
      if (!el) return;
      el.querySelectorAll('img').forEach((img) => {
        const src = img.getAttribute('src') || '';
        if (src.split('?')[0] === base) img.setAttribute('src', url);
      });
    });
  }

  // ------------------------------------------------------------------ note
  // Returns the new text, or null if nothing has to change
  placeEmbed(text, imageName) {
    const lines = text.split('\n');
    const plain = (l) => l.replace(/<[^>]*>/g, '').replace(/^#+\s*/, '').replace(/[*_]/g, '').trim().toLowerCase();
    const t = lines.findIndex((l) => plain(l) === 'table');
    if (t < 0) return { error: 'no "Table" line' };

    let i = t + 1;
    while (i < lines.length && lines[i].trim() === '') i++;
    const next = i < lines.length ? lines[i] : '';
    const m = next.trim().match(/^!\[\[([^\]|]+)(\|[^\]]*)?\]\]$/) || next.trim().match(/^!\[[^\]]*\]\(([^)]+)\)$/);
    const isImage = m && IMAGE_EXT.test(m[1].trim());

    if (isImage) {
      const current = decodeURIComponent(m[1].trim()).split('/').pop();
      if (current === imageName) return null;                         // already ours
      if (!this.settings.replaceExistingImage) return { error: 'another image is already under "Table" (replacing is off)' };
      lines[i] = `![[${imageName}${m[2] || ''}]]`;                    // keep |size if there was one
    } else {
      lines.splice(t + 1, 0, `![[${imageName}]]`);
    }
    return { text: lines.join('\n') };
  }

  // Binary CDX buffer for a .cdx or .cdxml file
  async readChemDraw(file) {
    if (file.extension.toLowerCase() === 'cdxml') {
      const text = await this.app.vault.read(file);
      const buf = cdxmlToCdx(text);
      // CDXML of the web reaction editor carries its own record (<!--rd:…-->): its table layout is drawn
      buf.rd = readRd(text);
      return buf;
    }
    const buf = Buffer.from(await this.app.vault.readBinary(file));
    buf.rd = readRdCdx(buf);   // a CDX saved by Reactio Draw carries its record as an object tag
    return buf;
  }

  async processCdx(cdx, { quiet, retry }) {
    if (!this.resolveDuplicate(cdx)) return false;
    const notes = this.findNotes(cdx);
    if (!notes.length) {
      if (!quiet) console.log(`[cdx-scheme-image] no note for ${cdx.path}`);
      return false;
    }
    let png; let buf;
    try {
      buf = await this.readChemDraw(cdx);
      png = await this.drawImage(cdx, buf);
    } catch (e) {
      if (e && e.code === 'EMPTY') return false;   // nothing drawn: keep the current image
      if (retry) { // the file may still be being written
        window.setTimeout(() => this.processCdx(cdx, { quiet, retry: false }), 3000);
        return false;
      }
      console.error(e);
      new Notice(`Could not draw ${cdx.name}: ${e.message}`);
      return false;
    }
    const imagePath = this.imagePathFor(cdx);
    await this.writeImage(imagePath, png);
    this.refreshOpenImages(imagePath);
    const imageName = imagePath.split('/').pop();

    // a single product: its own picture for the pic:: field
    let picName = null;
    let values = { yield: null, mw: null, mass: null };
    if (this.settings.productYield || this.settings.productMW || this.settings.productMass) {
      try {
        const id = singleProductId(buf);
        if (id != null) values = productValues(buf, id);
      } catch (e) {
        console.error('[cdx-scheme-image] product yield / MW', e);
      }
    }
    let massName = null;
    if (this.settings.massPic) {
      try {
        const ids = productIds(buf);
        const salt = ids ? productFormula(buf, ids[0]) : null;
        // a salt saved as cation + counter-ion: the mass picture is for HRMS, which sees the cation — its structure and
        // formula; with a counter-ion that is not known, the whole salt as the table gives it
        const cation = salt && ids.length > 1 ? cationFormula(salt, partLabels(buf, ids.slice(1))) : null;
        const formula = cation || salt;
        const caption = formula ? massCaption(formula) : null;
        if (caption) {
          const massPath = this.massPathFor(cdx);
          await this.writeImage(massPath, await this.toPng(render(buf, { only: cation ? ids[0] : ids, scale: 1, background: true, caption })));
          this.refreshOpenImages(massPath);
          massName = massPath.split('/').pop();
        }
      } catch (e) {
        console.error('[cdx-scheme-image] mass picture', e);
      }
    }
    if (this.settings.productPic) {
      try {
        const ids = productIds(buf);
        if (ids) {
          const picPath = this.productPathFor(cdx);
          await this.writeImage(picPath, await this.drawProduct(buf, ids));
          this.refreshOpenImages(picPath);
          picName = picPath.split('/').pop();
        }
      } catch (e) {
        console.error('[cdx-scheme-image] product image', e);
      }
    }

    let conds = null;
    if (this.settings.conditions) {
      try { conds = reactionConditions(buf); } catch (e) { console.error('[cdx-scheme-image] conditions', e); }
    }
    const lastAll = this.loadLastConditions();

    for (const note of notes) {
      let problem = null; let changed = false;
      const last = lastAll[note.path] || {};
      const wrote = {};
      let messages = [];
      await this.app.vault.process(note, (text) => {
        let out = text;
        messages = []; // process() may call this function again: collect afresh
        const dups = [];
        const r = this.placeEmbed(out, imageName);
        if (r && r.error) problem = r.error;
        else if (r) { out = r.text; changed = true; }
        if (picName) {
          const p = this.placePic(out, picName);
          if (p != null) out = p;
        }
        // yield:: and mass:: follow the file: a new value replaces a number, a value gone from the file clears the
        // number the plugin wrote before (a number typed by hand while the file had none is kept); text is kept
        const pf = applyProductFields(out, values, last, { yield: this.settings.productYield, mass: this.settings.productMass !== false });
        out = pf.text; Object.assign(wrote, pf.wrote);
        messages.push(...productFieldNotices(pf, cdx.name, note.basename));
        if (massName) {
          const q = this.placeMassPic(out, massName);
          if (q != null) out = q;
        }
        // a field written twice in the note is never resolved silently: nothing is written, the user is told
        if (this.settings.productMW && values.mw) {
          const n = fieldCount(out, 'MW');
          if (n > 1) dups.push({ key: 'MW', count: n });
          else {
            const m = placeField(out, 'MW', values.mw);
            if (m != null) out = m;
          }
        }
        if (conds) {
          for (const [key, value] of Object.entries(conds)) {
            const n = fieldCount(out, key);
            if (n > 1) { dups.push({ key, count: n }); continue; }
            const c = placeCondition(out, key, value, last[key]);
            if (c != null) out = c;
            if (fieldValue(out, key) === value) wrote[key] = value;   // the field now shows the file's value
          }
        }
        for (const d of dups) messages.push(`${d.key}:: appears ${d.count} times in ${note.basename}. Delete the extra line.`);
        return out;
      });
      for (const m of messages) new Notice(m, 15000);
      if (Object.keys(wrote).length) { lastAll[note.path] = { ...last, ...wrote }; this.saveLastConditions(lastAll); }
      if (problem) new Notice(`${note.basename}: ${problem}`);
      else if (!quiet) new Notice(changed ? `Scheme image added to ${note.basename}` : `Scheme image updated: ${note.basename}`);
    }
    return true;
  }

  // Only ChemDraw files saved after the plugin was first enabled and newer than their image
  async updateChangedOnStartup() {
    const files = this.app.vault.getFiles().filter((f) => this.isWatchedCdx(f));
    let n = 0;
    for (const cdx of files) {
      if (cdx.stat.mtime < this.since) continue;
      const img = this.app.vault.getAbstractFileByPath(this.imagePathFor(cdx));
      if (img instanceof TFile && img.stat.mtime >= cdx.stat.mtime) continue;
      if (await this.processCdx(cdx, { quiet: true, retry: false })) n++;
    }
    if (n) new Notice(`Scheme images updated: ${n}`);
  }

  async updateCurrentNote() {
    const note = this.app.workspace.getActiveFile();
    if (!note || note.extension !== 'md') { new Notice('Open a reaction note first'); return; }
    const cdxFiles = this.app.vault.getFiles().filter((f) => this.isWatchedCdx(f));
    // the .cdx named after the note first (A_141 for "A_141 …"), then a linked one
    const cdx = cdxFiles.filter((f) => noteMatchesFile(note.basename, f.basename))
      .sort((a, b) => (b.basename.length - a.basename.length) || (b.stat.mtime - a.stat.mtime))[0]
      || cdxFiles.find((f) => this.findNotes(f).some((n) => n.path === note.path));
    if (!cdx) { new Notice('No ChemDraw file found for this note'); return; }
    await this.processCdx(cdx, { quiet: false, retry: false });
  }
};

class CdxSchemeImageSettingTab extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }

  display() {
    const { containerEl } = this; const s = this.plugin.settings;
    containerEl.empty();
    const text = (name, desc, key, placeholder) => new Setting(containerEl).setName(name).setDesc(desc)
      .addText((t) => t.setPlaceholder(placeholder).setValue(s[key]).onChange(async (v) => { s[key] = v.trim(); await this.plugin.saveSettings(); }));
    const toggle = (name, desc, key) => new Setting(containerEl).setName(name).setDesc(desc)
      .addToggle((t) => t.setValue(s[key]).onChange(async (v) => { s[key] = v; await this.plugin.saveSettings(); }));

    text('ChemDraw folder', 'Folder watched for ChemDraw files, .cdx and .cdxml (empty = whole vault). If A_141.cdx and A_141.cdxml both exist, the newer one is used and a warning is shown.', 'cdxFolder', 'Files');
    text('Journal folder', 'Folder with reaction notes (empty = whole vault).', 'journalFolder', 'Journal');
    text('Excluded files', 'CDX/CDXML files that are never drawn, comma-separated (for example the blank file Open CDX Editor.cdx linked from the templates).', 'excludedFiles', 'Open CDX Editor.cdx');
    new Setting(containerEl).setName('Image name suffix')
      .setDesc('A_141.cdx (or .cdxml) is drawn as "A_141<suffix>.svg" (or .png) next to the .cdx file.')
      .addText((t) => t.setValue(s.imageSuffix).onChange(async (v) => { s.imageSuffix = v; await this.plugin.saveSettings(); }));
    new Setting(containerEl).setName('Image format')
      .setDesc('SVG stays sharp at any size and in PDF export. PNG is a bitmap for programs that cannot show SVG.')
      .addDropdown((d) => d.addOption('svg', 'SVG').addOption('png', 'PNG').setValue(s.format)
        .onChange(async (v) => { s.format = v; await this.plugin.saveSettings(); }));
    new Setting(containerEl).setName('PNG resolution').setDesc('Pixels per point (4 ≈ 300 dpi).')
      .addSlider((sl) => sl.setLimits(2, 8, 1).setValue(s.scale).setDynamicTooltip()
        .onChange(async (v) => { s.scale = v; await this.plugin.saveSettings(); }));
    toggle('White background', 'Off = transparent background.', 'whiteBackground');
    toggle('Product mass in mass::', 'If the reaction has exactly one product and the reagent table shows its measured mass, write it into the existing mass:: field of the note (below 1 g in mg, e.g. 71 mg or 25.7 mg; from 1 g on in g, e.g. 2.06 g). When the mass is removed from the table, a number written there before is cleared. A mass:: written as text (not isolated) is not changed.', 'productMass');
    toggle('Yield in yield::', 'If the reaction has exactly one product and the reagent table shows its yield, write it into the existing yield:: field of the note (e.g. 82%; below 1 % with one decimal, 0.4%). A product mass corrected to 0 gives 0%; when the yield disappears from the table (mass removed), a number written there before is cleared. A yield:: written as text (n.r., traces, n.d.) is not changed.', 'productYield');
    toggle('MW in MW::', 'If the reaction has exactly one product, write its molecular weight from the reagent table into the existing MW:: field of the note (as ChemDraw shows it, e.g. 432.35). A value written as text is not changed.', 'productMW');
    toggle('Conditions in temperature::, time::, atmosphere::, other::', 'Take the reaction conditions from the file — a caption with the lines "Temperature: …", "Time: …", "Atmosphere: …", "Other: …" (Reactio Draw writes it; a caption typed like this in ChemDraw works too), or the conditions of a Reactio Draw document — and write them into the existing fields of the note. An empty field is filled; a value typed by hand is kept; a value written from the file before is updated. Schemes with several such captions (several steps) are left out.', 'conditions');
    toggle('Mass picture in Mass_pic::', 'If the reaction has exactly one product, draw it with its formula, exact mass and m/z (isotope peaks of at least 1 %) as "A_141 mass.png" and put it into the Mass_pic:: field when that is empty or already holds this picture. The formula is taken from the reagent table.', 'massPic');
    toggle('Product image in pic::', 'If the reaction has exactly one product, also draw it alone as "A_141 product.png" (PNG, for Chemistry Word Report) and put it into the existing pic:: field of the note.', 'productPic');
    new Setting(containerEl).setName('Product image width')
      .setDesc('Width of the product image in the note, in pixels (0 = natural size).')
      .addText((t) => t.setPlaceholder('300').setValue(String(s.productPicWidth ?? 300))
        .onChange(async (v) => { const n = parseInt(v, 10); s.productPicWidth = Number.isFinite(n) && n >= 0 ? n : 300; await this.plugin.saveSettings(); }));
    toggle('Replace existing image', 'Replace an image that already follows the "Table" line.', 'replaceExistingImage');
    toggle('Update on startup', 'Redraw ChemDraw files that changed while Obsidian was closed (only files saved after the plugin was first enabled).', 'updateOnStartup');
  }
}
