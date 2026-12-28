// פמי הנדסה - דוח הסטטוס ללקוח: עריכה באתר של קובץ Google Docs קיים, במקום, בלי לשבור את העיצוב שלו.
// כל לקוח מעצב את הדוח שלו אחרת (נתיבות: כותרות וטבלאות לכל פרויקט, בני ברק: טבלה אחת גדולה), ולכן האתר
// לא כופה מבנה: הוא קורא את הקובץ דרך Google Docs API, שומר את הטקסט של כל פסקה ושל כל תא בטבלה, ומחזיר
// לקובץ רק את הטקסט ששונה, ושורות טבלה שנוספו או נמחקו. העיצוב, התמונות, הצבעים והכותרות נשארים כמו שהם.
// הסנכרון דו-כיווני ברמת התא: מה ששונה באתר נכתב לקובץ, ומה ששונה ישירות בקובץ (ולא באתר) נטען לאתר.
//
// The site's model of a document (stored per client):
//   blocks: [ { t: 'p', h, x, b, ro } | { t: 'tbl', rows: [{ id, c: [{ x, b, ro, sp, rs, hid, bg, bold }], up, hz }], base: [rowId] } | { t: 'x' } ]
//   x: the text as edited on the site, b: the text as it was in the document at the last sync.
//   Red text is written {{...}} inside x and b (line by line), as in the site's other reports and summaries; it is
//   red in the document. Bold text is **...** and underlined text ^^...^^, in the same way. A row with up: [columns] is a split row ("פיצול שורה"): those cells are merged with the
//   row above it in the document (the same topic over two rows).
//   hz on a row or a paragraph: hidden ("הסתר סעיף"), faded on the site and left out of the PDF.
//   Lines are separated by '\n' (inside a top-level paragraph they are soft line breaks, inside a cell they are paragraphs).
(function (root) {
  'use strict';

  const rid = () => Math.random().toString(36).slice(2, 10);
  // Bold text is written **...** (only in a text that is not bold as a whole, such as a heading).
  // Underlined text is written ^^...^^ (not a link's own underline).
  // Per character of the plain text: red / bold / underlined or not (from the marks), and the plain text itself.
  function flags(t) {
    const red = [], bold = [], und = []; let r = false, b = false, u = false, txt = ''; const v = String(t == null ? '' : t);
    for (let i = 0; i < v.length; ) {
      if (!r && v.startsWith('{{', i) && v.indexOf('}}', i + 2) >= 0) { r = true; i += 2; continue; }
      if (r && v.startsWith('}}', i)) { r = false; i += 2; continue; }
      if (v.startsWith('**', i) && (b || v.indexOf('**', i + 2) >= 0)) { b = !b; i += 2; continue; }
      if (v.startsWith('^^', i) && (u || v.indexOf('^^', i + 2) >= 0)) { u = !u; i += 2; continue; }
      red.push(r && v[i] !== '\n'); bold.push(b && v[i] !== '\n'); und.push(u && v[i] !== '\n'); txt += v[i]; i++;
    }
    return { red, bold, und, txt };
  }
  const plain = (t) => flags(t).txt;
  // The text with {{ }} around its red parts, ** ** around its bold parts and ^^ ^^ around its underlined parts
  // (flags: one per character). The underline is inside the bold, and the bold inside the red.
  function marked(text, reds, bolds, unds) {
    let out = '', r = false, b = false, u = false;
    const to = (nr, nb, nu) => {
      const cr = r !== nr, cb = cr || b !== nb;
      if (u && (cb || !nu)) { out += '^^'; u = false; }
      if (b && (cr || !nb)) { out += '**'; b = false; }
      if (r && !nr) { out += '}}'; r = false; }
      if (!r && nr) { out += '{{'; r = true; }
      if (!b && nb) { out += '**'; b = true; }
      if (!u && nu) { out += '^^'; u = true; }
    };
    for (let i = 0; i < text.length; i++) {
      const c = text[i] !== '\n' && text[i] !== '\u000b';
      to(c && !!reds[i], c && !!(bolds && bolds[i]), c && !!(unds && unds[i]));
      out += text[i];
    }
    to(false, false, false);
    return out;
  }
  // A unit (paragraph or cell) that is bold as a whole shows no ** marks.
  const allBold = (lines) => lines.some((l) => l.text.length) && lines.every((l) => l.bolds.every(Boolean));
  const markUnit = (lines) => { const ab = allBold(lines); return lines.map((l) => marked(l.text, l.reds, ab ? null : l.bolds, l.unds)).join('\n'); };
  const isRed = (st) => { const v = st && st.foregroundColor && st.foregroundColor.color && st.foregroundColor.color.rgbColor; return !!v && (v.red || 0) >= 0.6 && (v.green || 0) <= 0.35 && (v.blue || 0) <= 0.35; };
  const STYLE_KEYS = ['bold', 'italic', 'underline', 'strikethrough', 'fontSize', 'foregroundColor', 'backgroundColor', 'weightedFontFamily', 'baselineOffset'];

  // ---------- Reading a document (Docs API JSON) into a "live" view with the index of every line ----------
  // A paragraph -> { ro, lines: [{ s, e, text, style }] }. A paragraph with anything but plain text runs
  // (an image, a chip, a footnote...) is read-only: its indexes can't be mapped to its text.
  function readParagraph(par) {
    const all = par.elements || [];
    // Pictures before all of the text, or after all of it: the text beside them is still edited (it is a range of its own).
    let els = all, only = false;
    if (all.some((e) => !e.textRun) && all.every((e) => e.textRun || e.inlineObjectElement)) {
      const has = all.map((e) => !!(e.textRun && (e.textRun.content || '').trim())), pic = all.map((e) => !e.textRun);
      if (!has.some(Boolean)) { els = []; only = true; }
      else if (has.lastIndexOf(true) < pic.indexOf(true)) els = all.slice(0, pic.indexOf(true));
      else if (has.indexOf(true) > pic.lastIndexOf(true)) els = all.slice(pic.lastIndexOf(true) + 1);
    }
    const ro = only || els.some((e) => !e.textRun);
    let text = ''; const runs = [];
    els.forEach((e) => {
      if (!e.textRun) return;
      runs.push({ s: e.startIndex, e: e.endIndex, style: e.textRun.textStyle || {}, red: isRed(e.textRun.textStyle), bold: !!(e.textRun.textStyle || {}).bold, und: !!(e.textRun.textStyle || {}).underline && !(e.textRun.textStyle || {}).link });
      text += e.textRun.content || '';
    });
    const s0 = els.length ? els[0].startIndex : all.length ? all[0].startIndex : 0;
    if (text.endsWith('\n')) text = text.slice(0, -1);
    if (els !== all && !only) text = text.replace(/\u000b+$/, ''); // the line break before the picture stays with it
    const styleAt = (i) => { const r = runs.find((x) => i >= x.s && i < x.e) || runs[runs.length - 1]; return r ? r.style : {}; };
    const lines = []; let off = 0;
    const runAt = (i) => runs.find((x) => i >= x.s && i < x.e) || {};
    text.split('\u000b').forEach((t) => {
      const reds = Array.from(t, (ch, k) => !!runAt(s0 + off + k).red), bolds = Array.from(t, (ch, k) => !!runAt(s0 + off + k).bold), unds = Array.from(t, (ch, k) => !!runAt(s0 + off + k).und);
      lines.push({ s: s0 + off, e: s0 + off + t.length, text: t, reds, bolds, unds, style: styleAt(s0 + off),
        inks: runs.filter((x) => x.s < s0 + off + t.length && x.e > s0 + off && !x.style.link).map((x) => ({ s: Math.max(x.s, s0 + off), e: Math.min(x.e, s0 + off + t.length), c: rgb(x.style.foregroundColor) })) }); off += t.length + 1;
    });
    const named = (par.paragraphStyle && par.paragraphStyle.namedStyleType) || '';
    const m = named.match(/^HEADING_(\d)$/);
    // Pictures: the paragraph's inline images (their object ids), and where new content goes at its end.
    const imgs = all.filter((e) => e.inlineObjectElement).map((e) => e.inlineObjectElement.inlineObjectId);
    all.forEach((e) => { if (e.inlineObjectElement && readParagraph.at) readParagraph.at[e.inlineObjectElement.inlineObjectId] = e.startIndex; });
    const last = all[all.length - 1];
    // Floating pictures (text wraps around them): held by the paragraph, not in its text, so it can still be edited.
    const fl = par.positionedObjectIds || [];
    const ps = par.paragraphStyle || {}, al = ps.alignment || 'START';
    // Where the pictures stand on the line, as it is seen (START is the right side in a right-to-left paragraph).
    const side = al === 'CENTER' ? 'center' : (al === 'END') === (ps.direction === 'RIGHT_TO_LEFT') ? 'left' : 'right';
    // The text as it is written (its parts with their styles), to write it again when the cell is laid out anew.
    const parts = []; let left = text.length;
    els.forEach((e) => { if (!e.textRun || left <= 0) return; const t = (e.textRun.content || '').slice(0, left); left -= t.length; if (t) parts.push({ t, st: e.textRun.textStyle || {} }); });
    const src = { t: text, parts, ps, bul: par.bullet ? { ord: !!(readParagraph.ord && readParagraph.ord(par.bullet)) } : null };
    return { ro, only, fl, src, lines, s: all.length ? all[0].startIndex : 0, side, bullet: !!par.bullet, h: m ? Number(m[1]) : named === 'TITLE' ? 1 : named === 'SUBTITLE' ? 2 : 0, bold: !!(runs[0] && runs[0].style.bold),
      imgs, end: last ? last.endIndex - 1 : 0, filled: !!text || imgs.length > 0 };
  }
  const rgb = (c) => {
    const v = c && c.color && c.color.rgbColor; if (!v) return '';
    const h = (n) => Math.round((n || 0) * 255).toString(16).padStart(2, '0');
    return '#' + h(v.red) + h(v.green) + h(v.blue);
  };
  // Pictures beside the text: Google Docs has no request that puts a floating picture, so the site lays them out in a table
  // of its own inside the cell, without borders: the pictures on the left, the text on the right. It is read as one cell.
  function besideOf(content) {
    const tb = content.filter((x) => x.table);
    if (tb.length !== 1 || content.some((x) => !x.table && !x.paragraph)) return null;
    const rows = tb[0].table.tableRows || [], cs = rows.length === 1 ? rows[0].tableCells || [] : [];
    if (cs.length !== 2 || cs.some((c) => (c.content || []).some((x) => !x.paragraph))) return null;
    const empty = (x) => (x.paragraph.elements || []).every((e) => e.inlineObjectElement || (e.textRun && !(e.textRun.content || '').trim()));
    const pic = (x) => (x.paragraph.elements || []).some((e) => e.inlineObjectElement);
    const only = (c) => c.content.every(empty) && c.content.some(pic), i = only(cs[1] || {}) ? 1 : only(cs[0]) ? 0 : -1;
    if (i < 0 || !content.every((x) => x.table || empty(x))) return null;
    return { pics: cs[i].content, text: cs[1 - i].content, out: content.filter((x) => x.paragraph) };
  }
  function readTable(el) {
    const colW = (((el.table || {}).tableStyle || {}).tableColumnProperties || []).map((x) => (x.width && x.width.magnitude) || 0), pad = (d) => (d ? d.magnitude || 0 : 5);
    const t = el.table; const cover = {}; // "r,c" -> true for cells hidden under a merged cell
    const rows = (t.tableRows || []).map((row, r) => ({
      st: row.tableRowStyle || {},
      cells: (row.tableCells || []).map((cell, c) => {
        const st = cell.tableCellStyle || {};
        const sp = st.columnSpan || 1, rs = st.rowSpan || 1;
        for (let i = 0; i < rs; i++) for (let j = 0; j < sp; j++) if (i || j) cover[(r + i) + ',' + (c + j)] = true;
        const all = cell.content || [], bs = besideOf(all), content = bs ? bs.text : all;
        const near = bs ? bs.pics.map((x) => readParagraph(x.paragraph)) : [], under = bs ? bs.out.map((x) => readParagraph(x.paragraph)) : [];
        const W = (colW.slice(c, c + sp).reduce((n, w) => n + w, 0) || 0) - pad(st.paddingLeft) - pad(st.paddingRight);
        const pars = content.filter((x) => x.paragraph).map((x) => readParagraph(x.paragraph));
        // A cell's text: its paragraphs without those that hold only pictures, when these are before or after all of the text.
        const isTxt = (p) => !p.only && p.lines.some((l) => l.text.trim());
        let tp = pars;
        if (pars.some((p) => p.only)) {
          const a = pars.findIndex(isTxt), z = pars.length - 1 - pars.slice().reverse().findIndex(isTxt);
          if (a < 0) { const f = pars.find((p) => !p.only) || pars[0]; tp = [Object.assign({}, f, { ro: false, lines: f.lines.slice(0, 1) })]; }
          else {
            const pre = pars.slice(0, a).map((p) => p.only).lastIndexOf(true), post = pars.findIndex((p, k) => k > z && p.only);
            tp = pars.slice(pre + 1, post < 0 ? pars.length : post);
          }
        }
        const ro = content.some((x) => !x.paragraph) || tp.some((p) => p.ro);
        // A cell's lines: its paragraphs, each split at its soft line breaks.
        const lines = [].concat(...tp.map((p) => p.lines));
        const lp = pars[pars.length - 1];
        return { ro, lines, st, text: markUnit(lines), sp, rs, hid: !!cover[r + ',' + c], bg: rgb(st.backgroundColor), bold: !!(pars[0] && pars[0].bold),
          s: pars[0] ? pars[0].s : 0, bullets: [!!(pars[0] && pars[0].bullet), !!(lp && lp.bullet)],
          // Every inline picture's paragraph: its range, whether the picture is alone in it, and its place in the cell.
          par: Object.assign({}, ...pars.map((p, k) => Object.assign({}, ...p.imgs.map((id) => ({ [id]: { s: p.s, e: p.end + 1, side: p.side, only: p.only, alone: p.only && p.imgs.length === 1 && content.length === pars.length,
            first: !k, last: k === pars.length - 1, top: pars.findIndex(isTxt) > k } }))))),
          // Its whole range, its width (pt), its text to write again, and the pictures beside it.
          s0: all.length ? all[0].startIndex : 0, e0: all.length ? all[all.length - 1].endIndex : 0, W: W > 0 ? W : 0, src: tp.map((p) => p.src), beside: [].concat(...near.map((p) => p.imgs)),
          imgs: [].concat(...near.concat(pars, under).map((p) => p.imgs)), fl: [].concat(...near.concat(pars, under).map((p) => p.fl)), end: under.length ? under[under.length - 1].end : lp ? lp.end : 0, filled: under.length ? under[under.length - 1].filled : !!(lp && lp.filled) };
      }),
    }));
    const sum = colW.reduce((a, b) => a + b, 0);
    return { t: 'tbl', start: el.startIndex, stop: el.endIndex, w: sum && colW.every(Boolean) ? colW.map((w) => Math.round(w / sum * 1000) / 10) : null, rows, cols: rows.reduce((n, r) => Math.max(n, r.cells.length), 0) };
  }
  // The document's body (its first tab) -> { rev, title, blocks }.
  function fromDoc(doc) {
    // Where each inline picture is in the document (object id -> index), filled while the paragraphs are read.
    const at = {}; readParagraph.at = at;
    readParagraph.ord = (b) => { const l = (doc.lists || {})[b.listId], n = l && l.listProperties && (l.listProperties.nestingLevels || [])[b.nestingLevel || 0]; return !!(n && n.glyphType && n.glyphType !== 'GLYPH_TYPE_UNSPECIFIED' && n.glyphType !== 'NONE'); };
    const body = doc.body || (doc.tabs && doc.tabs[0] && doc.tabs[0].documentTab && doc.tabs[0].documentTab.body) || { content: [] };
    const blocks = [];
    (body.content || []).forEach((el) => {
      if (el.sectionBreak) return;
      if (el.paragraph) {
        const p = readParagraph(el.paragraph);
        blocks.push({ t: 'p', h: p.h, ro: p.ro, lines: p.lines, text: markUnit(p.lines), bold: p.bold, bullet: p.bullet, imgs: p.imgs, fl: p.fl, s: p.s, par: Object.assign({}, ...p.imgs.map((id) => ({ [id]: { s: p.s, e: p.end + 1, side: p.side, only: p.only, alone: false } }))), end: p.end, stop: el.endIndex, filled: p.filled });
      } else if (el.table) blocks.push(readTable(el));
      else blocks.push({ t: 'x' });
    });
    // The document's inline images: object id -> { uri (a short-lived link to the picture), w (its width, pt) }.
    const pics = {};
    const cropOf = (e) => { const c = (e.imageProperties || {}).cropProperties || {}; const o = ['offsetLeft', 'offsetTop', 'offsetRight', 'offsetBottom'].map((x) => c[x] || 0); return o.some((x) => x > 0.001) && !c.angle ? o : null; };
    Object.keys(doc.inlineObjects || {}).forEach((k) => {
      const e = doc.inlineObjects[k].inlineObjectProperties && doc.inlineObjects[k].inlineObjectProperties.embeddedObject;
      if (!e || !e.imageProperties) return;
      const w = e.size && e.size.width && e.size.width.magnitude, h = e.size && e.size.height && e.size.height.magnitude;
      pics[k] = { crop: cropOf(e), uri: e.imageProperties.contentUri || e.imageProperties.sourceUri || '', w: w ? (e.size.width.unit === 'EMU' ? w / 12700 : w) : 0, h: h ? (e.size.height.unit === 'EMU' ? h / 12700 : h) : 0 };
    });
    // The floating pictures: a program can replace or delete one, but not move, resize or add one.
    const floats = {};
    Object.keys(doc.positionedObjects || {}).forEach((k) => {
      const e = (doc.positionedObjects[k].positionedObjectProperties || {}).embeddedObject;
      const uri = e && e.imageProperties && (e.imageProperties.contentUri || e.imageProperties.sourceUri);
      const pt = (d) => (d && d.magnitude ? (d.unit === 'EMU' ? d.magnitude / 12700 : d.magnitude) : 0);
      // A drawing made in Google Docs has no picture to load (uri ''): it is shown as a box, so it is not missed.
      const ly = ((doc.positionedObjects[k].positionedObjectProperties || {}).positioning || {}).layout;
      // bg: behind or in front of the text (a letterhead, a watermark): not one of the report's pictures, and never touched.
      if (e) floats[k] = { bg: /^(BEHIND_TEXT|IN_FRONT_OF_TEXT)$/.test(ly || ''), crop: cropOf(e), uri: uri || '', w: pt(e.size && e.size.width), h: pt(e.size && e.size.height) };
    });
    readParagraph.at = readParagraph.ord = null;
    const noBg = (x) => { if (x.fl.some((id) => floats[id] && floats[id].bg)) { x.bg = true; x.fl = x.fl.filter((id) => !(floats[id] && floats[id].bg)); } };
    blocks.forEach((b) => { if (b.t === 'p') noBg(b); else if (b.t === 'tbl') b.rows.forEach((row) => row.cells.forEach((c) => { const col = c.bg; c.bg = false; noBg(c); c.held = c.bg; c.bg = col; })); });
    Object.keys(pics).forEach((k) => { if (at[k] != null) pics[k].at = at[k]; });
    return { rev: doc.revisionId || '', title: doc.title || '', blocks, pics, floats };
  }
  // A unit of the document by its key: 'i' (a paragraph) or 'i.row.col' (a table cell) -> the live paragraph / cell.
  function unitAt(live, key) {
    const [i, ri, ci] = String(key).split('.').map(Number);
    const b = live && live.blocks[i]; if (!b) return null;
    if (ri == null || isNaN(ri)) return b.t === 'p' ? b : null;
    return (b.t === 'tbl' && b.rows[ri] && b.rows[ri].cells[ci]) || null;
  }
  // The side of the line that pictures stand on, as it is seen.
  const sideReq = (a, b, side) => ({ updateParagraphStyle: { range: { startIndex: a, endIndex: b }, paragraphStyle: { direction: 'RIGHT_TO_LEFT', alignment: side === 'center' ? 'CENTER' : side === 'left' ? 'END' : 'START' }, fields: 'direction,alignment' } });
  // Requests that put pictures (public links, in order) at the end of a unit, on a line of their own (in a cell: on the left).
  // width: in pt (the height follows the picture's proportions).
  function imageInsertRequests(live, key, uris, width) {
    const u = unitAt(live, key); if (!u || u.hid) return null;
    const cell = String(key).indexOf('.') > 0;
    const out = []; let at = u.end;
    // A new line first (a paragraph in a cell, a soft break in a paragraph of the body, so the layout stays the same).
    if (u.filled) { out.push({ insertText: { location: { index: at }, text: cell ? '\n' : '\u000b' } }); at += 1; }
    uris.slice().reverse().forEach((uri) => out.push({ insertInlineImage: { location: { index: at }, uri, objectSize: { width: { magnitude: width, unit: 'PT' } } } }));
    if (cell && uris.length) out.push(sideReq(at, at + uris.length, 'left'));
    return out;
  }

  // ---------- Pictures ----------
  const insPic = (at, uri, w) => ({ insertInlineImage: { location: { index: at }, uri, objectSize: { width: { magnitude: Math.round(w), unit: 'PT' } } } });
  const cut = (a, b) => ({ deleteContentRange: { range: { startIndex: a, endIndex: b } } });
  // Takes an inline picture out: with its line, when it is alone on it.
  function picCut(live, key, id) {
    const p = live.pics[id], u = key && unitAt(live, key), q = u && u.par && u.par[id];
    if (!p || p.at == null) return null;
    if (q && q.alone && !q.last) return cut(q.s, q.e);
    if (q && q.alone && !q.first) return cut(q.s - 1, q.e - 1);
    return cut(p.at, p.at + 1);
  }
  // ---------- A cell's pictures and text, laid out as in the site's inspection reports ----------
  const TEXT_KEYS = STYLE_KEYS.concat(['link', 'smallCaps']);
  const PAR_KEYS = ['alignment', 'direction', 'lineSpacing', 'spacingMode', 'spaceAbove', 'spaceBelow', 'indentStart', 'indentEnd', 'indentFirstLine'];
  const pick = (o, keys) => { const x = {}; keys.forEach((k) => { if (o && o[k] != null) x[k] = o[k]; }); return x; };
  // Writes paragraphs (src, as read) into an empty paragraph at an index.
  function writeText(at, pars) {
    const text = pars.map((p) => p.t).join('\n'), out = [], bul = []; if (text) out.push({ insertText: { location: { index: at }, text } });
    let a = at;
    pars.forEach((p) => {
      const range = { startIndex: a, endIndex: a + p.t.length + 1 };
      out.push({ updateParagraphStyle: { range, paragraphStyle: Object.assign({ namedStyleType: p.ps.namedStyleType || 'NORMAL_TEXT' }, p.bul ? pick(p.ps, PAR_KEYS.slice(0, 6)) : pick(p.ps, PAR_KEYS)), fields: ['namedStyleType'].concat(p.bul ? PAR_KEYS.slice(0, 6) : PAR_KEYS).join(',') } });
      let i = a; p.parts.forEach((r) => { out.push({ updateTextStyle: { range: { startIndex: i, endIndex: i + r.t.length }, textStyle: pick(r.st, TEXT_KEYS), fields: TEXT_KEYS.join(',') } }); i += r.t.length; });
      if (!p.t && p.st) out.push({ updateTextStyle: { range, textStyle: pick(p.st, TEXT_KEYS), fields: TEXT_KEYS.join(',') } }); // an empty line keeps the look of the text to come
      const last = bul[bul.length - 1];
      if (p.bul) { if (last && last.e === a && last.ord === p.bul.ord) last.e = range.endIndex; else bul.push({ s: a, e: range.endIndex, ord: p.bul.ord }); }
      a = range.endIndex;
    });
    bul.forEach((b) => out.push({ createParagraphBullets: { range: { startIndex: b.s, endIndex: b.e }, bulletPreset: b.ord ? 'NUMBERED_DECIMAL_ALPHA_ROMAN' : 'BULLET_DISC_CIRCLE_SQUARE' } }));
    return out;
  }
  // Can the cell be laid out anew: all of its text is known, and nothing else is tied to it.
  const canLay = (u) => !!u && !u.hid && !u.ro && !u.held && Array.isArray(u.src);
  // The widest that a picture can be in a cell, and the usual width (100%), as in the inspection reports.
  const picBase = (u) => Math.round(0.42 * (u.W || 400));
  // left, under: the pictures [{ uri, w }] beside the text (at its left) and under it, in order. All in one update of the file.
  // from: another cell, whose text is written here (a section that is moved).
  function layRequests(live, key, left, under, from) {
    const u = unitAt(live, key); if (!canLay(u) || (from && !canLay(from))) return null;
    const s = u.s0, out = [], small = (a, b) => [{ updateParagraphStyle: { range: { startIndex: a, endIndex: b }, paragraphStyle: { namedStyleType: 'NORMAL_TEXT', lineSpacing: 100, spaceAbove: { magnitude: 0, unit: 'PT' }, spaceBelow: { magnitude: 0, unit: 'PT' } }, fields: 'namedStyleType,lineSpacing,spaceAbove,spaceBelow,indentStart,indentEnd,indentFirstLine' } },
      { updateTextStyle: { range: { startIndex: a, endIndex: b }, textStyle: { fontSize: { magnitude: 1, unit: 'PT' } }, fields: 'fontSize' } }];
    // The text is always at the top of the cell.
    const [bi, ri, ci] = String(key).split('.').map(Number);
    out.push({ updateTableCellStyle: { tableRange: { tableCellLocation: { tableStartLocation: { index: live.blocks[bi].start }, rowIndex: ri, columnIndex: ci }, rowSpan: 1, columnSpan: 1 }, tableCellStyle: { contentAlignment: 'TOP' }, fields: 'contentAlignment' } });
    const txt = (from || u).src.slice();
    // The empty lines under a text were room for a picture beside it.
    if (left.length) while (txt.length > 1 && !txt[txt.length - 1].t.trim()) txt.pop();
    u.fl.forEach((id) => out.push({ deletePositionedObject: { objectId: id } }));
    if (u.e0 - 1 > s) out.push(cut(s, u.e0 - 1));
    out.push({ deleteParagraphBullets: { range: { startIndex: s, endIndex: s + 1 } } });
    const W = u.W || 400, fit = (w, max) => Math.max(20, Math.min(max, w));
    const row = (at, list, max) => list.slice().reverse().forEach((x) => out.push(insPic(at, x.uri, fit(x.w, max))));
    if (!left.length) {
      const n = txt.reduce((k, p) => k + p.t.length + 1, 0) - 1, has = txt.some((p) => p.t);
      if (under.length && has) out.push({ insertText: { location: { index: s }, text: '\n' } });
      if (under.length) { const at = has ? s + 1 : s; row(at, under, W); out.push(sideReq(at, at + under.length, 'left')); }
      if (has || !under.length) out.push(...writeText(s, txt));
      return n >= 0 ? out : null;
    }
    // In a right-to-left line the table's first column is on the right: the text there, the pictures in the second one.
    // [an empty line][the table: s + 1, its text's cell: s + 4, its pictures' cell: s + 6][the last line: s + 8]
    out.push({ updateParagraphStyle: { range: { startIndex: s, endIndex: s + 1 }, paragraphStyle: { direction: 'RIGHT_TO_LEFT', alignment: 'START' }, fields: 'direction,alignment' } }, ...small(s, s + 1), { insertTable: { location: { index: s }, rows: 1, columns: 2 } });
    if (under.length) { row(s + 8, under, W); out.push(sideReq(s + 8, s + 8 + under.length, 'left')); }
    const pw = Math.max(...left.map((x) => fit(x.w, W * 0.7))) + 8, tab = { index: s + 1 }, pt = (n) => ({ magnitude: n, unit: 'PT' });
    const none = { width: pt(0), dashStyle: 'SOLID', color: { color: { rgbColor: { red: 1, green: 1, blue: 1 } } } };
    out.push({ updateTableCellStyle: { tableStartLocation: tab, tableCellStyle: { borderTop: none, borderBottom: none, borderLeft: none, borderRight: none, paddingTop: pt(0), paddingBottom: pt(0), paddingLeft: pt(0), paddingRight: pt(0), contentAlignment: 'TOP' }, fields: 'borderTop,borderBottom,borderLeft,borderRight,paddingTop,paddingBottom,paddingLeft,paddingRight,contentAlignment' } });
    [[1, pw], [0, W - pw]].forEach(([c, w]) => out.push({ updateTableColumnProperties: { tableStartLocation: tab, columnIndices: [c], tableColumnProperties: { widthType: 'FIXED_WIDTH', width: pt(Math.round(w * 10) / 10) }, fields: 'widthType,width' } }));
    if (left.length > 1) out.push({ insertText: { location: { index: s + 6 }, text: '\n'.repeat(left.length - 1) } });
    for (let i = left.length - 1; i >= 0; i--) out.push(insPic(s + 6 + i, left[i].uri, fit(left[i].w, W * 0.7)));
    out.push(sideReq(s + 6, s + 6 + left.length * 2, 'left'));
    out.push(...writeText(s + 4, txt));
    return out;
  }

  // ---------- Moving a section (its rows, texts, design and pictures) ----------
  // Google Docs has no request that moves a row: new rows are made where the section goes, they get everything the old
  // ones have, and the old ones are deleted.
  // The sections of a table (the site's rows): a heading row over the whole width and the rows under it, or, with no such
  // headings, a topic's row and the rows split from it. fixed: the table's own heading, which stays first.
  function groups(rows) {
    const vis = (r) => r.c.filter((c) => !c.hid), txt = (c) => plain(c.x || '').trim();
    const head = (r) => r.c.length > 1 && vis(r).length === 1 && !!txt(vis(r)[0]) && !(r.c[0] || {}).hid, sub = (r) => !!(r.c[0] && r.c[0].hid);
    const any = rows.some(head), out = [];
    rows.forEach((r, i) => {
      const g = out[out.length - 1];
      if (g && (sub(r) || (any && g.head && !head(r)))) { g.n++; return; }
      out.push({ at: i, n: 1, head: head(r), name: (vis(r).map(txt).find((t) => t && !/^\d+[.)]?$/.test(t)) || '').replace(/\s+/g, ' ') });
    });
    const f = out[0];
    if (f && f.n === 1) { const v = vis(rows[0]); f.fixed = f.head ? !!(out[1] && out[1].head) : v.length > 1 && v.every((c) => c.bold && txt(c)) && !v.some((c) => /\n/.test(c.x)); }
    // A merged cell is not torn apart.
    out.forEach((g) => { g.whole = rows.slice(g.at, g.at + g.n).every((r, k) => r.c.every((c) => c.hid || k + (c.rs || 1) <= g.n)); });
    return out;
  }
  const CELL_KEYS = ['backgroundColor', 'borderLeft', 'borderRight', 'borderTop', 'borderBottom', 'paddingLeft', 'paddingRight', 'paddingTop', 'paddingBottom', 'contentAlignment'];
  // Why rows can't be moved here ('' when they can).
  function moveStop(live, bi, at, n) {
    const rows = live.blocks[bi].rows.slice(at, at + n);
    for (const r of rows) for (const c of r.cells) {
      if (c.hid) continue;
      if (c.held) return 'יש בסעיף תמונת רקע';
      if (c.ro) return 'יש בסעיף תמונה באמצע הטקסט או טבלה פנימית';
    }
    return '';
  }
  // First update: empty rows before row "to" (in the rows as they are now), merged as the section's rows are.
  function moveRows(live, bi, at, n, to) {
    const tb = live.blocks[bi], start = { index: tb.start }, cell = (r, c) => ({ tableStartLocation: start, rowIndex: r, columnIndex: c }), out = [], below = to >= tb.rows.length;
    const ref = below ? tb.rows.length - 1 : to, col = Math.max(0, tb.rows[ref].cells.findIndex((c) => !c.hid));
    for (let k = 0; k < n; k++) out.push({ insertTableRow: { tableCellLocation: cell(ref + (below ? k : 0), below ? 0 : col), insertBelow: below } });
    out.push({ unmergeTableCells: { tableRange: { tableCellLocation: cell(to, 0), rowSpan: n, columnSpan: tb.cols } } });
    tb.rows.slice(at, at + n).forEach((r, k) => r.cells.forEach((c, ci) => { if (!c.hid && (c.sp > 1 || c.rs > 1)) out.push({ mergeTableCells: { tableRange: { tableCellLocation: cell(to + k, ci), rowSpan: c.rs, columnSpan: c.sp } } }); }));
    return out;
  }
  // A cell of a new section: the name in its heading, the label of a row ("סטטוס פרויקט"), else empty.
  function blankCell(c, name, label, text) {
    const p = c.src.find((x) => x.t.trim()) || c.src[0], q = p.parts.find((x) => x.t.trim()) || p.parts[0] || { st: {} };
    const t = name ? text : label ? p.t.trim() : '', st = t ? q.st : Object.assign({}, q.st, { bold: false, underline: false });
    delete st.link;
    return Object.assign({}, c, { src: [Object.assign({}, p, { t, st, parts: t ? [{ t, st }] : [] })] });
  }
  // Second update, on the document as it is after the first: what the section holds, and its old rows deleted.
  // pics(unit): the cell's pictures as { left: [{ uri, w }], under: [...] }.
  // blank: a new section in the same design instead (its heading and its rows' labels, without the text), and nothing is deleted.
  function moveFill(live, bi, at, n, to, pics, blank) {
    const tb = live.blocks[bi], start = { index: tb.start }, old = to <= at ? at + n : at, out = [];
    for (let k = n - 1; k >= 0; k--) for (let ci = tb.rows[old + k].cells.length - 1; ci >= 0; ci--) {
      const c = tb.rows[old + k].cells[ci]; if (c.hid) continue;
      const p = blank ? { left: [], under: [] } : pics(c), rq = layRequests(live, [bi, to + k, ci].join('.'), p.left, p.under, blank ? blankCell(c, n > 1 ? !k : !ci, !ci, blank) : c); if (!rq) return null;
      out.push(...rq);
      const st = pick(c.st, CELL_KEYS), f = Object.keys(st).concat(st.backgroundColor ? [] : ['backgroundColor']);
      out.push({ updateTableCellStyle: { tableRange: { tableCellLocation: { tableStartLocation: start, rowIndex: to + k, columnIndex: ci }, rowSpan: c.rs, columnSpan: c.sp }, tableCellStyle: st, fields: f.join(',') } });
    }
    for (let k = 0; k < n; k++) { const h = tb.rows[old + k].st.minRowHeight; if (h) out.push({ updateTableRowStyle: { tableStartLocation: start, rowIndices: [to + k], tableRowStyle: { minRowHeight: h }, fields: 'minRowHeight' } }); }
    return blank ? out : out.concat(dropRows(live, bi, old, n));
  }
  // Deleting by a cell that is merged over several rows deletes all of them: a cell of this row alone is named instead.
  const ownCol = (row) => Math.max(0, row ? row.cells.findIndex((c) => !c.hid && c.rs === 1) : 0);
  const dropRows = (live, bi, at, n) => Array.from({ length: n }, (x, k) => ({ deleteTableRow: { tableCellLocation: { tableStartLocation: { index: live.blocks[bi].start }, rowIndex: at + n - 1 - k, columnIndex: ownCol(live.blocks[bi].rows[at + n - 1 - k]) } } }));

  const dropTable = (live, bi) => [{ deleteContentRange: { range: { startIndex: live.blocks[bi].start, endIndex: live.blocks[bi].stop } } }];

  // ---------- The site's model ----------
  // A short name for the document as it was loaded: the same at every user who loaded the same content.
  function shape(live) {
    const s = JSON.stringify(live.blocks.map((b) => (b.t === 'tbl' ? b.rows.map((r) => r.cells.map((c) => c.text)) : [b.t, b.text])));
    let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return h.toString(36) + s.length.toString(36);
  }
  // The rows' ids come from the content too, so two users who load the file and edit it together have the same rows.
  function toModel(live) {
    const g = shape(live);
    return live.blocks.map((b, i) => {
      if (b.t === 'p') return { t: 'p', h: b.h, x: b.text, b: b.text, ro: b.ro || undefined, bold: b.bold || undefined };
      if (b.t === 'tbl') {
        const rows = b.rows.map((r, ri) => ({ id: g + '-' + i + '-' + ri, c: r.cells.map(cellModel) }));
        return { t: 'tbl', rows, base: rows.map((r) => r.id) };
      }
      return { t: 'x' };
    });
  }
  function cellModel(c) {
    const o = { x: c.text, b: c.text };
    if (c.ro) o.ro = true; if (c.sp > 1) o.sp = c.sp; if (c.rs > 1) o.rs = c.rs; if (c.hid) o.hid = true; if (c.bg) o.bg = c.bg; if (c.bold) o.bold = true;
    return o;
  }
  // The model's layout still matches the document's (same blocks, and each table has the rows the model last saw there).
  function sameStruct(blocks, live) {
    if (!blocks || blocks.length !== live.blocks.length) return false;
    return blocks.every((m, i) => {
      const l = live.blocks[i];
      if (m.t !== l.t) return false;
      if (m.t !== 'tbl') return true;
      const cols = m.rows[0] ? m.rows[0].c.length : l.cols;
      return l.rows.length === m.base.length && (!l.rows.length || l.cols === cols);
    });
  }
  // Nothing was changed on the site since the last sync.
  function isClean(blocks) {
    return (blocks || []).every((m) => m.t === 'p' ? m.ro || m.x === m.b : m.t !== 'tbl' ||
      (m.rows.length === m.base.length && m.rows.every((r, i) => r.id === m.base[i] && !(r.up && r.up.length) && r.c.every((c) => !c.f && (c.ro || c.x === c.b)))));
  }

  // ---------- Writing: rows first, then text ----------
  // Rows added or removed on the site -> insertTableRow / deleteTableRow requests (later tables first, so the
  // start of every table still to be handled stays where it was). Updates each table's base.
  function structRequests(blocks, live) {
    const out = [];
    const tables = blocks.map((m, i) => ({ m, l: live.blocks[i] })).filter((x) => x.m.t === 'tbl').reverse();
    tables.forEach(({ m, l }) => {
      const keep = new Set(m.rows.map((r) => r.id));
      const loc = (row) => ({ tableStartLocation: { index: l.start }, rowIndex: row, columnIndex: 0 });
      let cur = m.base.slice();
      // Removed rows, the last first. A table keeps at least one row.
      for (let i = cur.length - 1; i >= 0; i--) {
        if (keep.has(cur[i])) continue;
        if (cur.length === 1) break;
        out.push({ deleteTableRow: { tableCellLocation: Object.assign(loc(i), { columnIndex: ownCol(l.rows[i]) }) } });
        cur.splice(i, 1);
      }
      // Added rows, in order, below the row before them (or above the first row).
      m.rows.forEach((r, i) => {
        if (cur.includes(r.id)) return;
        out.push({ insertTableRow: { tableCellLocation: loc(i ? i - 1 : 0), insertBelow: i > 0 } });
        cur.splice(i, 0, r.id);
        r.c.forEach((c, ci) => { c.b = ''; delete c.ro; delete c.sp; delete c.rs; if (!(r.up || []).includes(ci)) delete c.hid; });
      });
      m.base = cur;
    });
    return out;
  }

  // Text: every line the site changed is replaced in place (only the part that differs), so the text keeps its
  // style; text changed directly in the document (and not on the site) is taken into the site.
  function unitOps(lines, next, sep) {
    const ops = [];
    const n = Math.min(lines.length, next.length);
    if (next.length > lines.length) {
      const last = lines[lines.length - 1];
      ops.push({ at: last.e, k: 2, reqs: [{ insertText: { location: { index: last.e }, text: sep + next.slice(n).join(sep) } }] });
    } else if (next.length < lines.length) {
      const from = lines[n - 1].e, to = lines[lines.length - 1].e;
      if (to > from) ops.push({ at: from, k: 1, reqs: [{ deleteContentRange: { range: { startIndex: from, endIndex: to } } }] });
    }
    for (let i = n - 1; i >= 0; i--) {
      const o = lines[i], t = next[i];
      if (o.text === t) continue;
      let p = 0; while (p < o.text.length && p < t.length && o.text[p] === t[p]) p++;
      let q = 0; while (q < o.text.length - p && q < t.length - p && o.text[o.text.length - 1 - q] === t[t.length - 1 - q]) q++;
      const reqs = [];
      const ds = o.s + p, de = o.e - q, ins = t.slice(p, t.length - q);
      if (de > ds) reqs.push({ deleteContentRange: { range: { startIndex: ds, endIndex: de } } });
      if (ins) {
        reqs.push({ insertText: { location: { index: ds }, text: ins } });
        // At the start of a line the new text could take the style of what is before it (the line above):
        // give it the line's own style back.
        if (p === 0 && o.style && Object.keys(o.style).length) {
          const style = {}; STYLE_KEYS.forEach((k) => { if (o.style && o.style[k] != null) style[k] = o.style[k]; });
          reqs.push({ updateTextStyle: { range: { startIndex: ds, endIndex: ds + ins.length }, textStyle: style, fields: STYLE_KEYS.join(',') } });
        }
      }
      if (reqs.length) ops.push({ at: ds, k: 0, reqs });
    }
    return ops;
  }
  const norm = (s) => String(s == null ? '' : s).replace(/\r\n?/g, '\n');
  // Merges one text unit. Returns the ops to write, and updates m.x / m.b.
  function mergeUnit(m, l, sep) {
    const d = l.text;
    if (m.ro || l.ro) { m.x = m.b = d; return { ops: [], pulled: false }; }
    const x = norm(m.x);
    if (x === m.b) { if (d !== m.b) { m.x = m.b = d; return { ops: [], pulled: true }; } return { ops: [], pulled: false }; }
    // An underline in the document that the site did not know about (it was read before underlines were, or it was
    // added there meanwhile) stays as it is.
    if (!/\^\^/.test(m.b + x) && l.lines.some((ln) => ln.unds.some(Boolean))) m.keepU = true;
    m.b = x; m.x = x;
    return { ops: plain(x) === plain(d) ? [] : unitOps(l.lines, plain(x).split('\n'), sep), pulled: false };
  }
  // -> { requests, pulled }. The model's tables must have as many rows as the document's.
  function textRequests(blocks, live) {
    let ops = []; let pulled = false;
    blocks.forEach((m, i) => {
      const l = live.blocks[i];
      if (m.t === 'p') {
        const r = mergeUnit(m, l, '\u000b'); ops = ops.concat(r.ops);
        // A heading that was deleted leaves no bullet or number on its empty line.
        if (m.del && !m.x && l.bullet && r.ops.length) ops.push({ at: l.s, k: -1, reqs: [{ deleteParagraphBullets: { range: { startIndex: l.s, endIndex: l.s + 1 } } }] }); pulled = pulled || r.pulled;
        m.h = l.h; ['ro', 'bold'].forEach((k) => { if (l[k]) m[k] = true; else delete m[k]; });
      } else if (m.t === 'tbl') {
        m.rows.forEach((row, ri) => row.c.forEach((c, ci) => {
          const lc = l.rows[ri] && l.rows[ri].cells[ci]; if (!lc) return;
          const r = mergeUnit(c, lc, '\n'); ops = ops.concat(r.ops); pulled = pulled || r.pulled;
          ['ro', 'hid', 'bold'].forEach((k) => { if (lc[k]) c[k] = true; else delete c[k]; });
          if (lc.sp > 1) c.sp = lc.sp; else delete c.sp;
          if (lc.rs > 1) c.rs = lc.rs; else delete c.rs;
          if (lc.bg) c.bg = lc.bg; else delete c.bg;
        }));
      }
    });
    ops.sort((a, b) => b.at - a.at || b.k - a.k);
    return { requests: [].concat(...ops.map((o) => o.reqs)), pulled };
  }

  // After a sync that ran on a copy (snap -> work): takes its result into the current model, keeping what was
  // typed on the site while the sync was running (it is written in the next sync).
  function adopt(cur, snap, work) {
    if (!cur || cur.length !== work.length) return work;
    cur.forEach((c, i) => {
      const s = snap[i], w = work[i];
      if (!s || !w || c.t !== w.t) return;
      if (c.t === 'p') { take(c, s, w); c.h = w.h; ['ro', 'bold'].forEach((k) => { if (w[k]) c[k] = true; else delete c[k]; }); return; }
      if (c.t !== 'tbl') return;
      const sRows = new Map(s.rows.map((r) => [r.id, r])), wRows = new Map(w.rows.map((r) => [r.id, r]));
      c.rows.forEach((r) => {
        const sr = sRows.get(r.id), wr = wRows.get(r.id); if (!wr) return;
        r.c.forEach((cell, ci) => {
          const wc = wr.c[ci]; if (!wc) return;
          take(cell, sr ? sr.c[ci] : null, wc);
          if (cell.f && sr && sr.c[ci] && cell.f === sr.c[ci].f && !wc.f) delete cell.f;
          ['ro', 'hid', 'bold', 'sp', 'rs', 'bg'].forEach((k) => { if (wc[k] != null) cell[k] = wc[k]; else delete cell[k]; });
        });
      });
      c.base = w.base.slice();
    });
    return cur;
  }
  function take(c, s, w) {
    if (s && c.x === s.x) c.x = w.x;
    c.b = w.b;
  }

  // Colors: where the site's red ({{ }}) differs from the document's, on text that is the same in both, the text is
  // made red, or black. Run after the text was written (on the document as it is then).
  const RED = { color: { rgbColor: { red: 1, green: 0, blue: 0 } } };
  const BLACK = { color: { rgbColor: { red: 0, green: 0, blue: 0 } } };
  function unitColorReqs(m, l, out) {
    if (!m) return;
    const keepU = m.keepU; delete m.keepU;
    if (!l || m.ro || l.ro) return;
    const x = norm(m.x);
    if (plain(x) !== l.lines.map((ln) => ln.text).join('\n') || x === l.text) return;
    const f = flags(x);
    // A text bold as a whole in the file, with no ** on the site, stays as it is.
    const doBold = !(allBold(l.lines) && !/\*\*/.test(x));
    const diff = (want, key, style) => {
      let k = 0;
      l.lines.forEach((ln, li) => {
        if (li) k++; // the '\n' between lines
        let i = 0;
        while (i < ln.text.length) {
          const w = !!want[k + i];
          if (w === !!ln[key][i]) { i++; continue; }
          let j = i; while (j < ln.text.length && !!want[k + j] === w && w !== !!ln[key][j]) j++;
          out.push({ updateTextStyle: { range: { startIndex: ln.s + i, endIndex: ln.s + j }, textStyle: style(w), fields: key === 'reds' ? 'foregroundColor' : key === 'unds' ? 'underline' : 'bold' } });
          i = j;
        }
        k += ln.text.length;
      });
    };
    diff(f.red, 'reds', (w) => ({ foregroundColor: w ? RED : BLACK }));
    if (doBold) diff(f.bold, 'bolds', (w) => ({ bold: w }));
    if (!keepU) diff(f.und, 'unds', (w) => ({ underline: w }));
  }
  function colorRequests(blocks, live) {
    const out = [];
    (blocks || []).forEach((m, i) => {
      const l = live.blocks[i]; if (!l || m.t !== l.t) return;
      if (m.t === 'p') unitColorReqs(m, l, out);
      else if (m.t === 'tbl') m.rows.forEach((row, ri) => row.c.forEach((c, ci) => unitColorReqs(c, l.rows[ri] && l.rows[ri].cells[ci], out)));
    });
    return out;
  }

  // ---------- The color of a cell ----------
  // The colors of the status cells in the reports, each with the color of its text. c.f: a color chosen on the site
  // that was not written to the file yet (c.bg: the one in the file).
  const FILLS = [
    { key: 'white', name: 'לבן', bg: '#ffffff', ink: '#1f2a24' }, { key: 'orange', name: 'כתום', bg: '#fff0d1', ink: '#8a5a00' },
    { key: 'green', name: 'ירוק', bg: '#dff3e6', ink: '#1e6b3a' }, { key: 'red', name: 'אדום', bg: '#fbe0e0', ink: '#a32020' },
  ];
  const fillOf = (c) => c.f || c.bg || '';
  // Text in an ordinary color, or in the color of another fill, takes the color of the new one. Text that was colored
  // on its own (red, a gray label) stays as it is.
  const PLAIN_INKS = ['', '#000000', '#333333', '#ffffff'].concat(FILLS.map((x) => x.ink));
  const toRgb = (hex) => { const n = parseInt(hex.slice(1), 16); return { color: { rgbColor: { red: (n >> 16) / 255, green: ((n >> 8) & 255) / 255, blue: (n & 255) / 255 } } }; };
  // Run after the text was written. The chosen colors are then the file's colors. None of the requests moves any index.
  function fillRequests(blocks, live) {
    const out = [];
    (blocks || []).forEach((m, i) => {
      const l = live.blocks[i]; if (m.t !== 'tbl' || !l || l.t !== 'tbl') return;
      m.rows.forEach((row, ri) => row.c.forEach((c, ci) => {
        if (!c.f) return;
        const lc = l.rows[ri] && l.rows[ri].cells[ci], f = c.f; delete c.f; if (!lc || lc.hid || lc.bg === f) return;
        c.bg = f;
        out.push({ updateTableCellStyle: { tableRange: { tableCellLocation: { tableStartLocation: { index: l.start }, rowIndex: ri, columnIndex: ci }, rowSpan: lc.rs || 1, columnSpan: lc.sp || 1 }, tableCellStyle: { backgroundColor: toRgb(f) }, fields: 'backgroundColor' } });
        // Another color comes only from an undo (a title row, the table's head): white text on a dark one.
        const n = toRgb(f).color.rgbColor, to = FILLS.find((x) => x.bg === f) || { ink: 0.299 * n.red + 0.587 * n.green + 0.114 * n.blue < 0.55 ? '#ffffff' : '#1f2a24' };
        lc.lines.forEach((ln) => (ln.inks || []).forEach((r) => {
          if (r.e > r.s && r.c !== to.ink && PLAIN_INKS.includes(r.c)) out.push({ updateTextStyle: { range: { startIndex: r.s, endIndex: r.e }, textStyle: { foregroundColor: toRgb(to.ink) }, fields: 'foregroundColor' } });
        }));
      }));
    });
    return out;
  }

  // Split rows: the cells in row.up are merged with the rows above them, up to the topic's first row (the row
  // whose cell is not hidden). Run after the rows were added. -> { requests, done: [[table, row]] }
  function mergeRequests(blocks, live) {
    const out = [], done = [];
    blocks.forEach((m, i) => {
      const l = live.blocks[i]; if (m.t !== 'tbl' || !l || l.t !== 'tbl') return;
      m.rows.forEach((row, ri) => {
        if (!row.up || !row.up.length || ri === 0) return;
        row.up.forEach((ci) => {
          let a = ri - 1; while (a > 0 && l.rows[a].cells[ci] && l.rows[a].cells[ci].hid) a--;
          const head = l.rows[a] && l.rows[a].cells[ci]; if (!head || head.ro) return;
          // Already merged over rows above: taken apart first, then merged again with the new row.
          if (head.rs > 1) out.push({ unmergeTableCells: { tableRange: { tableCellLocation: { tableStartLocation: { index: l.start }, rowIndex: a, columnIndex: ci }, rowSpan: head.rs, columnSpan: 1 } } });
          out.push({ mergeTableCells: { tableRange: { tableCellLocation: { tableStartLocation: { index: l.start }, rowIndex: a, columnIndex: ci }, rowSpan: ri - a + 1, columnSpan: 1 } } });
        });
        done.push([i, ri, row.up.map((ci) => { let a = ri - 1; while (a > 0 && l.rows[a].cells[ci] && l.rows[a].cells[ci].hid) a--; return [a, ci, l.rows[a].cells[ci].lines.length]; })]);
      });
    });
    return { requests: out, done };
  }
  // After a merge Google Docs may add the empty line of the merged cell to the topic's cell: it is taken off.
  function mergeCleanup(done, live) {
    const out = [];
    done.forEach(([i, , heads]) => heads.forEach(([a, ci, n]) => {
      const l = live.blocks[i]; const c = l && l.rows[a] && l.rows[a].cells[ci]; if (!c || c.ro) return;
      const extra = c.lines.slice(n);
      if (!extra.length || extra.some((x) => x.text) || !c.lines[n - 1]) return;
      out.push({ at: c.lines[n - 1].e, req: { deleteContentRange: { range: { startIndex: c.lines[n - 1].e, endIndex: extra[extra.length - 1].e } } } });
    }));
    return out.sort((x, y) => y.at - x.at).map((x) => x.req);
  }

  // ---------- Hidden parts: shown (faded) while editing on the site, left out of the PDF ----------
  // hz: true on a row or a paragraph of the site's model. The file itself keeps them, as it is where they are edited.
  const hasHidden = (blocks) => (blocks || []).some((b) => b.hz || (b.t === 'tbl' && b.rows.some((r) => r.hz)));
  // The parts that can be hidden, each with what it is known by when the file is read anew: its text, the section it is in,
  // its place in the section (k) and in the document (i, r).
  function hideUnits(blocks) {
    const out = [], sq = (t) => plain(t || '').replace(/\s+/g, ' ').trim();
    (blocks || []).forEach((b, i) => {
      if (b.t === 'p') out.push({ u: b, i, t: sq(b.x) });
      else if (b.t === 'tbl') groups(b.rows).forEach((g, q) => { for (let k = 0; k < g.n; k++) { const row = b.rows[g.at + k]; out.push({ u: row, i, r: g.at + k, k, q, s: sq(g.name), t: row.c.map((c) => (c.hid ? '' : sq(c.x))).join('|') }); } });
    });
    return out;
  }
  const hideList = (blocks) => hideUnits(blocks).filter((x) => x.u.hz).map((x) => (x.r == null ? { i: x.i, t: x.t } : { i: x.i, r: x.r, k: x.k, s: x.s, t: x.t }));
  // Finds the parts of a list in a model -> { hit: [unit], lost: [names] }.
  function findHidden(blocks, list) {
    const all = hideUnits(blocks), used = new Set(), hit = [], lost = [], sect = new Map();
    all.forEach((x) => { if (x.r != null && x.s) sect.set(x.s, (sect.get(x.s) || new Set()).add(x.i + '.' + x.q)); });
    const far = (e, x) => Math.abs(x.i - e.i) * 1000 + Math.abs((x.r || 0) - (e.r || 0)), bare = (t) => !/[^|\s]/.test(t);
    const same = [
      (e, x) => x.t === e.t && (x.s || '') === (e.s || '') && (!bare(e.t) || !far(e, x) || (!!e.s && x.k === e.k && sect.get(e.s).size === 1)),
      (e, x) => !bare(e.t) && x.t === e.t && all.filter((y) => y.t === e.t && (y.r == null) === (e.r == null)).length === 1,
      (e, x) => e.r != null && !!e.s && x.s === e.s && x.k === e.k && sect.get(e.s).size === 1,
    ];
    let left = list || [];
    same.forEach((ok) => {
      left = left.filter((e) => {
        const c = all.filter((x) => !used.has(x) && (x.r == null) === (e.r == null) && ok(e, x)).sort((a, b) => far(e, a) - far(e, b))[0];
        if (c) { used.add(c); hit.push(c); } return !c;
      });
    });
    // An empty line that is no longer there has nothing to hide.
    left.forEach((e) => { if (e.r != null || !bare(e.t)) lost.push((e.s || e.t.replace(/\|/g, ' ')).trim().slice(0, 60)); });
    return { hit, lost: Array.from(new Set(lost)) };
  }
  // Marks the parts of a list as hidden in a model that was just read from the file. -> the names of those not found
  function putHidden(blocks, list) { const f = findHidden(blocks, list); f.hit.forEach((x) => { x.u.hz = true; }); return f.lost; }
  // Where the hidden parts are in a document: by the site's model of it (blocks), or by a list kept from it. -> { at: [{ i, r }], lost }
  function hiddenAt(live, blocks, list) {
    if (blocks && sameStruct(blocks, live)) {
      const at = [];
      blocks.forEach((b, i) => { if (b.t === 'p') { if (b.hz) at.push({ i }); } else if (b.t === 'tbl') b.rows.forEach((row) => { const r = row.hz ? b.base.indexOf(row.id) : -1; if (r >= 0) at.push({ i, r }); }); });
      return { at, lost: [] };
    }
    const f = findHidden(toModel(live), blocks ? hideList(blocks) : list);
    return { at: f.hit.map((x) => (x.r == null ? { i: x.i } : { i: x.i, r: x.r })), lost: f.lost };
  }
  // One row can be hidden alone when no cell of its own goes on into the rows below it.
  const canHideRow = (row) => row.c.some((c) => !c.hid && !(c.rs > 1)) && !row.c.some((c) => !c.hid && c.rs > 1);
  // The requests that take the hidden parts out of a document (a temporary copy, for the PDF). null: a merged cell
  // is partly hidden, so it can't be done.
  function hideRequests(live, at) {
    const out = [], by = new Map(); at.forEach((x) => by.set(x.i, (by.get(x.i) || new Set()).add(x.r == null ? -1 : x.r)));
    const gone = (i) => { const b = live.blocks[i]; return !!b && b.t === 'tbl' && by.has(i) && by.get(i).size >= b.rows.length; };
    // The last parts first, so that the places of the others stay as they were read.
    for (const i of Array.from(by.keys()).sort((a, b) => b - a)) {
      const b = live.blocks[i], set = by.get(i); if (!b) continue;
      if (b.t === 'p') {
        (b.fl || []).forEach((id) => out.push({ deletePositionedObject: { objectId: id } }));
        // The line itself goes too, but not the one before a table or a section break: Google Docs does not allow it.
        let e = b.stop, n = i + 1; while (gone(n) && live.blocks[n].start === e) { e = live.blocks[n].stop; n++; }
        const nx = live.blocks[n];
        if (!b.bg && nx && nx.t === 'p' && nx.s === e) { out.push(cut(b.s, b.stop)); continue; }
        if (b.stop - 1 > b.s) out.push(cut(b.s, b.stop - 1));
        if (b.bullet) out.push({ deleteParagraphBullets: { range: { startIndex: b.s, endIndex: b.s + 1 } } });
        continue;
      }
      if (b.t !== 'tbl') continue;
      if (gone(i)) { out.push(...dropTable(live, i)); continue; }
      const start = { index: b.start }, free = new Set();
      for (const r of set) for (let c = 0; c < b.rows[r].cells.length; c++) {
        const x = b.rows[r].cells[c]; if (x.hid || !(x.rs > 1)) continue;
        for (let k = 0; k < x.rs; k++) { if (!set.has(r + k)) return null; for (let q = 0; q < x.sp; q++) free.add((r + k) + ',' + (c + q)); }
        out.push({ unmergeTableCells: { tableRange: { tableCellLocation: { tableStartLocation: start, rowIndex: r, columnIndex: c }, rowSpan: x.rs, columnSpan: x.sp } } });
      }
      for (const r of Array.from(set).sort((x, y) => y - x)) {
        const c = b.rows[r].cells.findIndex((x, k) => free.has(r + ',' + k) || (!x.hid && x.rs === 1)); if (c < 0) return null;
        out.push({ deleteTableRow: { tableCellLocation: { tableStartLocation: start, rowIndex: r, columnIndex: c } } });
      }
    }
    return out;
  }
  // The document as read, without its hidden rows (their texts are not taken into another document).
  const withoutHidden = (live, at) => Object.assign({}, live, { blocks: live.blocks.map((b, i) => (b.t === 'tbl' ? Object.assign({}, b, { rows: b.rows.filter((x, r) => !at.some((y) => y.i === i && y.r === r)) }) : b)) });

  // A new row for a table: as many empty cells as the row it is added after.
  const newRow = (like) => ({ id: rid(), c: (like ? like.c : [{}]).map(() => ({ x: '', b: '' })) });

  // ---------- The texts of one document's sections put into another's ----------
  // A meeting summary filled from the latest status report: both list the same projects, each in its own design and
  // under a slightly different name ("בית ספר – נורוק" / "בי\"ס נורוק"). Only texts move: the summary's rows, headings,
  // colors, pictures and "באחריות" column stay.
  const FILL_SKIP = /^(רחוב|רח|שדרת|שדרות|שד|שלב|מתחם|פרויקט|פרוייקט|סטטוס)$/;
  function nameKey(t) {
    const all = String(t || '').replace(/["'״׳`]/g, '').replace(/(^|[^א-ת])(בית|בתי)\s+ספר(?![א-ת])/g, '$1ביס').split(/[^א-תa-zA-Z0-9]+/).filter(Boolean);
    // Written with or without its vowel letters it is the same name (רבינו / רבנו).
    const w = all.filter((x) => x.length > 1 && !FILL_SKIP.test(x) && !/^ו.$/.test(x)).map((x) => { const y = x.replace(/[יו]/g, ''); return y.length > 1 ? y : x; });
    return { w: new Set(w), one: new Set(all.filter((x) => x.length === 1 || /^ו.$/.test(x)).map((x) => x.slice(-1))) };
  }
  function nameScore(a, b) {
    if (!a.w.size || !b.w.size) return 0;
    const n = [...a.w].filter((x) => b.w.has(x)).length;
    return n ? 2 * n / (a.w.size + b.w.size) + ([...a.one].some((x) => b.one.has(x)) ? 0.05 : 0) : 0;
  }
  const isStatusLabel = (t) => /^סטטוס/.test(t);
  // The sections of a document's tables: a row with a name alone, and the rows below it up to the next name.
  // cells(row): its cells as { t (plain text), hid }.
  function sections(tables, cells) {
    const out = [];
    tables.forEach(({ i, rows }) => {
      let cur = null;
      rows.forEach((row, ri) => {
        const cs = cells(row), full = cs.map((c, k) => (!c.hid && c.t.trim() ? k : -1)).filter((k) => k >= 0);
        if (!full.length && !cur) return;
        const t = cs[0] ? cs[0].t.trim() : '';
        if (full.length === 1 && full[0] === 0 && !cs[0].hid && !isStatusLabel(t) && !t.includes('\n') && t.length <= 90) { cur = { i, ri, name: t, rows: [] }; out.push(cur); }
        else if (cur) cur.rows.push(ri);
      });
    });
    return out.filter((s) => s.rows.length);
  }
  // Each section of dst with the one of src that is the same project, best names first: src.to / dst.by.
  function pairUp(dst, src) {
    const pairs = [];
    src.forEach((s) => dst.forEach((d) => { const n = nameScore(nameKey(s.name), nameKey(d.name)); if (n >= 0.5) pairs.push({ s, d, n }); }));
    pairs.sort((a, b) => b.n - a.n).forEach((p) => { if (!p.s.to && !p.d.by) { p.s.to = p.d; p.d.by = p.s; } });
    return pairs.length;
  }
  const docTables = (bl, rows) => bl.map((b, i) => ({ i, rows: b.t === 'tbl' ? rows(b) : [] })).filter((x) => x.rows.length);
  const siteCells = (r) => r.c.map((c) => ({ t: plain(c.x || ''), hid: c.hid }));
  // The sections of a summary (the site's model), each with the cell its text is in: { i, ri, name, rows, key }.
  // A project that was added from the status is one row, its name in the first cell (row: true).
  function textCells(blocks) {
    const tabs = docTables(blocks, (b) => b.rows), out = sections(tabs, siteCells);
    const cell = (i, rows) => { for (const ri of rows) { const c = blocks[i].rows[ri].c, k = c.findIndex((x, q) => q && !x.hid); if (k > 0 && !c[k].ro) return [i, ri, k].join('.'); } return ''; };
    out.slice().forEach((s) => s.rows.slice().forEach((ri) => {
      const c = blocks[s.i].rows[ri].c, t = c[0].hid ? '' : plain(c[0].x || '').replace(/\s+/g, ' ').trim();
      if (t && !isStatusLabel(t)) out.push({ i: s.i, ri, name: t, rows: [ri], row: true });
    }));
    out.forEach((s) => { s.key = cell(s.i, s.rows); });
    return out.filter((s) => s.key);
  }
  // The pictures of a status report by its sections, and the summary's section of each: [{ name, ids, i, rows }], where
  // i, rows are the summary's (none: the summary has no such section). Pictures outside every section come last, without a name.
  function statusPics(blocks, from) {
    const src = sections(docTables(from.blocks, (b) => b.rows), (r) => r.cells.map((c) => ({ t: plain(c.text), hid: c.hid })));
    pairUp(textCells(blocks), src);
    const seen = new Set(), take = (ids) => ids.filter((id) => { const x = from.pics[id] || from.floats[id]; if (!x || x.bg || seen.has(id)) return false; seen.add(id); return true; });
    const cellPics = (c) => (c.fl || []).concat(c.imgs || []);
    let last = null;
    const out = src.map((s) => {
      const rows = from.blocks[s.i].rows, c0 = rows[s.rows[0]].cells[0], lb = c0 && !c0.hid ? plain(c0.text).trim() : '';
      // "לדיון: ..." under a project, with no status of its own, belongs to that project (as its text does).
      const to = s.to || (last && lb && !isStatusLabel(lb) ? last : null); if (s.to) last = s.to; else if (!to) last = null;
      return { name: s.name, i: to ? to.i : -1, rows: to ? [to.ri].concat(to.rows) : [], ids: take([].concat(...[s.ri].concat(s.rows).map((ri) => [].concat(...rows[ri].cells.map(cellPics))))) };
    });
    const rest = take([].concat(...from.blocks.map((b) => (b.t === 'tbl' ? [].concat(...b.rows.map((r) => [].concat(...r.cells.map(cellPics)))) : b.t === 'p' ? cellPics(b) : []))));
    return out.concat({ name: '', i: -1, rows: [], ids: rest }).filter((x) => x.ids.length);
  }
  // blocks: the summary's model (changed in place), live: its document, from: the status report's document.
  // -> { rows: ids of the rows whose text was replaced or added, kept: names left as they were, added: names of new rows }
  function fillFrom(blocks, live, from) {
    const dst = sections(docTables(blocks, (b) => b.rows), siteCells);
    const src = sections(docTables(from.blocks, (b) => b.rows), (r) => r.cells.map((c) => ({ t: plain(c.text), hid: c.hid })));
    // A source cell as lines: { t: marked text, bul: a bulleted line }, without the empty lines (in the status they make room for the pictures).
    const linesOf = (c) => {
      const ls = c.text.split('\n'), bul = c.src.length === ls.length ? c.src.map((p) => !!(p && p.bul)) : ls.map(() => c.bullets[0]);
      const out = ls.map((t, k) => ({ t: c.bold && c.text && !/\*\*/.test(c.text) && allBold(c.lines) && t.trim() ? '**' + t + '**' : t, bul: bul[k] }));
      return out.filter((l) => plain(l.t).trim());
    };
    src.forEach((s) => {
      s.lines = [];
      s.rows.forEach((ri, n) => {
        const cs = from.blocks[s.i].rows[ri].cells, lb = cs[0] && !cs[0].hid ? plain(cs[0].text).replace(/\s+/g, ' ').trim() : '';
        const full = cs.slice(1).filter((x) => !x.hid && plain(x.text).trim()); let ls = full.length ? linesOf(full[0]) : [];
        // A split row (its first cell is merged with the row above): a point of its own, its name and its text.
        if (n && cs[0] && cs[0].hid && full.length) {
          const nm = plain(full[0].text).replace(/\s+/g, ' ').trim(), more = full[1] ? linesOf(full[1]) : [];
          ls = [{ t: '**' + nm + (more.length ? ':** ' + more[0].t : '**'), bul: true }].concat(more.slice(1));
        }
        if (!ls.length && (isStatusLabel(lb) || !lb)) return;
        if (lb && !isStatusLabel(lb)) s.lines.push({ t: '**' + lb.replace(/:$/, '') + ':**' });
        s.lines = s.lines.concat(ls);
        if (!n) s.own = !lb || isStatusLabel(lb);
      });
    });
    // bul(k): whether line k of the summary's cell is bulleted by itself (then it needs no dash of its own).
    const write = (lines, bul) => lines.map((l, k) => { const t0 = l.t.replace(/\^\^/g, ''), t = t0.replace(/^(\s*(?:\{\{|\*\*|\^\^)*)\s*[-–•]\s+/, '$1'); const had = t !== t0 || l.bul; return (had && !bul(k) ? '- ' : '') + t.trim(); }).join('\n');
    const res = { rows: [], kept: [], added: [] };
    if (!pairUp(dst, src.filter((s) => s.lines.length))) { res.kept = dst.map((d) => d.name); return res; }
    // What the status adds under a project ("לדיון: ..."), with no status of its own, goes into that project's text.
    let last = null; const news = [];
    src.forEach((s) => {
      if (s.to) { last = s; return; }
      if (!s.lines.length) return;
      if (last && !s.own) last.lines = last.lines.concat([{ t: '**' + s.name + '**' }], s.lines);
      else { s.after = last; news.push(s); }
    });
    dst.forEach((d) => {
      const tb = blocks[d.i], cellAt = (ri) => { const c = tb.rows[ri].c; for (let k = 1; k < c.length; k++) if (!c[k].hid) return c[k].ro ? null : [c[k], k]; return null; };
      const at = d.rows.find((ri) => cellAt(ri)); const hit = at == null ? null : cellAt(at);
      if (!d.by || !hit) { res.kept.push(d.name); return; }
      const lc = live && live.blocks[d.i] && live.blocks[d.i].rows[at] && live.blocks[d.i].rows[at].cells[hit[1]];
      d.id = tb.rows[at].id; const lb = lc && lc.src.length ? lc.src.map((p) => !!(p && p.bul)) : [false]; d.bul = (k) => lb[Math.min(k, lb.length - 1)];
      hit[0].x = write(d.by.lines, d.bul);
      res.rows.push('r' + tb.rows[d.ri].id, 'r' + d.id);
    });
    // A project the summary does not have yet: a row of its own, after the project it follows in the status.
    const ids = new Map(dst.map((d) => [d, blocks[d.i].rows[d.rows[d.rows.length - 1]].id]));
    news.forEach((s) => {
      const d = (s.after && s.after.to) || dst[dst.length - 1], tb = blocks[d.i], ri = tb.rows.findIndex((r) => r.id === ids.get(d));
      const nr = newRow(tb.rows[ri]); if (nr.c.length < 2) return;
      nr.c[0].x = s.name; nr.c[1].x = write(s.lines, () => !!d.bul && d.bul(0));
      tb.rows.splice(ri + 1, 0, nr); ids.set(d, nr.id); res.rows.push('r' + nr.id); res.added.push(s.name);
    });
    return res;
  }


  // Undo of one action on the site: what differs between before and after (copies of the blocks around the action)
  // is put back in the current blocks; everything else stays as it is now. A row that was deleted comes back as a
  // row to add, without its pictures. -> whether anything was put back
  function revert(cur, before, after) {
    let any = false;
    if (!cur || cur.length !== before.length || before.length !== after.length) return any;
    const rehide = (to, was) => { if (was.hz) to.hz = true; else delete to.hz; };
    cur.forEach((c, i) => {
      const b = before[i], a = after[i];
      if (c.t !== b.t || c.t !== a.t) return;
      if (c.t === 'p') { if (!c.ro && b.x !== a.x) { c.x = b.x; any = true; } if (!b.hz !== !a.hz) { rehide(c, b); any = true; } return; }
      if (c.t !== 'tbl') return;
      const bRows = new Map(b.rows.map((x) => [x.id, x])), aRows = new Map(a.rows.map((x) => [x.id, x]));
      const head = (ri, ci) => { let k = ri - 1; while (k > 0 && c.rows[k].c[ci] && c.rows[k].c[ci].hid) k--; return k >= 0 ? c.rows[k].c[ci] : null; };
      // Added by the action: taken out (a split row also leaves the merged topic above it).
      for (let ri = c.rows.length - 1; ri >= 0; ri--) {
        const row = c.rows[ri]; if (bRows.has(row.id) || !aRows.has(row.id) || c.rows.length < 2) continue;
        row.c.forEach((x, ci) => { const h = x.hid && head(ri, ci); if (h && h.rs > 1) h.rs--; });
        c.rows.splice(ri, 1); any = true;
      }
      c.rows.forEach((row) => {
        const x = bRows.get(row.id), y = aRows.get(row.id); if (!x || !y) return;
        if (!x.hz !== !y.hz) { rehide(row, x); any = true; }
        row.c.forEach((cell, ci) => { if (!cell.ro && x.c[ci] && y.c[ci] && x.c[ci].x !== y.c[ci].x) { cell.x = x.c[ci].x; any = true; }
          if (x.c[ci] && y.c[ci] && fillOf(x.c[ci]) !== fillOf(y.c[ci])) { cell.f = fillOf(x.c[ci]) || '#ffffff'; any = true; } });
      });
      // Deleted by the action: back after the row that was before it.
      b.rows.forEach((row, bi) => {
        if (aRows.has(row.id) || c.rows.some((x) => x.id === row.id)) return;
        let at = 0; for (let k = bi - 1; k >= 0; k--) { const j = c.rows.findIndex((x) => x.id === b.rows[k].id); if (j >= 0) { at = j + 1; break; } }
        // Not yet deleted in the file: the row itself. Else a new row there, merged again under its topic. The id
        // stays, so earlier actions on the row can be undone too.
        let nr = JSON.parse(JSON.stringify(row));
        if (!c.base.includes(row.id)) {
          nr = Object.assign(newRow(row), { id: row.id }, row.hz ? { hz: true } : {}); const up = [];
          row.c.forEach((x, ci) => {
            nr.c[ci].x = x.ro ? '' : x.x; if (fillOf(x) && !x.hid) nr.c[ci].f = fillOf(x);
            const side = row.c.some((y, q) => q < ci && !y.hid && q + (y.sp || 1) > ci); // hidden under the cell beside it
            if (x.hid && !side && at > 0) { up.push(ci); nr.c[ci].hid = true; }
          });
          if (up.length) nr.up = up;
        }
        c.rows.splice(at, 0, nr); any = true;
      });
    });
    return any;
  }

  const api = { FILLS, fillOf, fillRequests, dropTable, layRequests, canLay, picBase, picCut, shape, revert, unitAt, imageInsertRequests, fromDoc, toModel, sameStruct, isClean, structRequests, textRequests, colorRequests, mergeRequests, mergeCleanup, adopt, hasHidden, hideList, putHidden, hiddenAt, canHideRow, hideRequests, withoutHidden, newRow, rid, plain, fillFrom, textCells, statusPics, groups, moveStop, moveRows, moveFill, dropRows };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FemyClientDoc = api;
})(typeof window !== 'undefined' ? window : globalThis);
