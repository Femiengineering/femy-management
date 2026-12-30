// פמי הנדסה - קריאת התוכן של קבצים, בשביל העוזר (Claude): PDF, Word, Excel, PowerPoint, טקסט ותמונות.
// Everything is read in the browser. The result is a list of units (pages of a PDF, sheets, slides, or parts of a long
// text), so a long file can be read a piece at a time and searched. A page with no text in it (a scan, a drawing) can be
// turned into a picture. Used by index.html (aiReadFile).
(function (root) {
  'use strict';

  const PART = 8000; // characters in one part of a long text
  const PDF_PAGES = 400;
  const IMG_SIDE = 1568; // the longest side of a picture sent to Claude
  const ext = (name) => ((String(name || '').match(/\.([a-z0-9]+)$/i) || [])[1] || '').toLowerCase();
  const decode = (s) => s.replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');

  // 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'image' | 'text' | 'html' | '' (cannot be read)
  function kindOf(name, mime) {
    const e = ext(name), m = String(mime || '').toLowerCase();
    if (e === 'pdf' || m === 'application/pdf') return 'pdf';
    if (/^(docx|docm|dotx)$/.test(e) || m.includes('wordprocessingml')) return 'docx';
    if (/^(xlsx|xlsm)$/.test(e) || m.includes('spreadsheetml')) return 'xlsx';
    if (/^(pptx|ppsx)$/.test(e) || m.includes('presentationml')) return 'pptx';
    if (/^(dwg|dxf|rvt|heic|heif|tif|tiff|svg)$/.test(e)) return '';
    if (/^(jpe?g|png|gif|webp|bmp)$/.test(e) || /^image\/(jpe?g|png|gif|webp|bmp)/.test(m)) return 'image';
    if (/^html?$/.test(e) || m === 'text/html') return 'html';
    if (/^(txt|csv|tsv|md|json|xml|log|ics|vcf)$/.test(e) || /^text\//.test(m)) return 'text';
    return '';
  }

  // A long text in parts, cut at the end of a line when there is one near.
  function parts(text) {
    const out = []; let s = text;
    while (s.length > PART) {
      const nl = s.lastIndexOf('\n', PART), at = nl > PART / 2 ? nl + 1 : PART;
      out.push(s.slice(0, at)); s = s.slice(at);
    }
    if (s.trim() || !out.length) out.push(s);
    return out;
  }
  const tidy = (s) => s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

  // Word: the paragraphs, and each table row as one line with | between its cells.
  function docxText(xml) {
    let out = '', cell = 0;
    const x = xml.replace(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, ''); // the same text again, for old versions of Word
    const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\b[^>]*>|<w:tc>|<w:tc\s[^>]*>|<\/w:p>|<\/w:tc>|<\/w:tr>/g; let m;
    while ((m = re.exec(x))) {
      const t = m[0];
      if (m[1] !== undefined) out += decode(m[1]);
      else if (t === '<w:tab/>') out += '\t';
      else if (t.startsWith('<w:br')) out += cell ? ' ' : '\n';
      else if (t.startsWith('<w:tc')) cell++;
      else if (t === '</w:p>') out += cell ? ' ' : '\n';
      else if (t === '</w:tc>') { cell = Math.max(0, cell - 1); out += '| '; }
      else out += cell ? ' ' : '\n';
    }
    return tidy(out);
  }
  const plain = (bytes) => {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch (e) { return new TextDecoder('windows-1255').decode(bytes); }
  };
  const htmlText = (h) => tidy(decode(h.replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, '').replace(/<(br|\/p|\/div|\/tr|\/li|\/h\d)\b[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' ')).replace(/[ \t]+/g, ' '));

  // -> { kind, unit: 'page' | 'sheet' | 'slide' | 'part', units: [{ label, text }], total, picture(n) -> { type, data } or null, free() }
  // tools: { pdfjs(), zip(), xlsx(data, JSZip) }, each loaded only when needed.
  async function read(blob, name, mime, tools) {
    const kind = kindOf(name, mime || blob.type);
    const res = { kind, unit: 'part', units: [], total: 0, picture: null, free() {} };
    if (!kind) throw Object.assign(new Error('unsupported'), { unsupported: true });
    if (kind === 'image') { res.unit = 'page'; res.units = [{ label: '', text: '' }]; res.total = 1; res.picture = () => imagePicture(blob); return res; }
    const buf = await blob.arrayBuffer();
    if (kind === 'pdf') {
      const lib = await tools.pdfjs();
      const task = lib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }), doc = await task.promise;
      res.unit = 'page'; res.total = doc.numPages;
      for (let n = 1; n <= Math.min(doc.numPages, PDF_PAGES); n++) {
        const page = await doc.getPage(n), c = await page.getTextContent();
        let s = '';
        c.items.forEach((i) => { if (i.str === undefined) return; s += i.str; if (i.hasEOL) s += '\n'; });
        res.units.push({ label: String(n), text: tidy(s) });
        page.cleanup();
      }
      res.picture = async (n) => {
        const page = await doc.getPage(n), v = page.getViewport({ scale: 1 });
        const view = page.getViewport({ scale: IMG_SIDE / Math.max(v.width, v.height) });
        const cv = document.createElement('canvas'); cv.width = Math.round(view.width); cv.height = Math.round(view.height);
        const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height);
        await page.render({ canvasContext: cx, viewport: view }).promise;
        page.cleanup();
        return jpeg(cv);
      };
      res.free = () => { try { task.destroy(); } catch (e) { /* closed already */ } };
      return res;
    }
    if (kind === 'text' || kind === 'html') {
      const t = plain(new Uint8Array(buf));
      res.units = parts(kind === 'html' ? htmlText(t) : t).map((x, i) => ({ label: String(i + 1), text: x }));
    } else {
      const JSZip = await tools.zip();
      if (kind === 'xlsx') {
        res.unit = 'sheet';
        (await tools.xlsx(buf, JSZip)).forEach((sh) => {
          const lines = [];
          Array.from(sh.rows).forEach((r, i) => {
            const c = Array.from(r || [], (v) => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim()));
            while (c.length && !c[c.length - 1]) c.pop();
            if (c.length) lines.push((i + 1) + ': ' + c.join(' | '));
          });
          parts(lines.join('\n')).forEach((x, i) => res.units.push({ label: sh.name + (i ? ` (${i + 1})` : ''), text: x }));
        });
      } else {
        const zip = await JSZip.loadAsync(buf);
        if (kind === 'docx') {
          const f = zip.file('word/document.xml'); if (!f) throw new Error('הקובץ פגום');
          res.units = parts(docxText(await f.async('string'))).map((x, i) => ({ label: String(i + 1), text: x }));
        } else {
          res.unit = 'slide';
          const num = (n) => Number(n.match(/(\d+)\.xml$/)[1]);
          const names = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => num(a) - num(b));
          for (const n of names) {
            let s = '';
            (await zip.file(n).async('string')).replace(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<\/a:p>/g, (m, t) => { s += t === undefined ? '\n' : decode(t); return m; });
            res.units.push({ label: String(res.units.length + 1), text: tidy(s) });
          }
        }
      }
    }
    res.total = res.units.length;
    return res;
  }
  function jpeg(cv) {
    const u = cv.toDataURL('image/jpeg', 0.82); cv.width = cv.height = 0;
    return { type: 'image/jpeg', data: u.slice(u.indexOf(',') + 1) };
  }
  async function imagePicture(blob) {
    const bmp = await createImageBitmap(blob), k = Math.min(1, IMG_SIDE / Math.max(bmp.width, bmp.height));
    const cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(bmp.width * k)); cv.height = Math.max(1, Math.round(bmp.height * k));
    const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height);
    cx.drawImage(bmp, 0, 0, cv.width, cv.height); bmp.close();
    return jpeg(cv);
  }

  // The units from number `from` (1 is the first) that fit in `room` characters.
  function slice(res, from, room) {
    const out = []; let size = 0, i = Math.max(1, from || 1) - 1;
    for (; i < res.units.length; i++) {
      const u = res.units[i];
      if (out.length && size + u.text.length > room) break;
      out.push({ n: i + 1, label: u.label, text: u.text.slice(0, room), ...(u.text.length > room ? { cut: true } : {}) });
      size += u.text.length;
    }
    return { units: out, next: i < res.units.length ? i + 1 : 0 };
  }
  // Where the words appear: the units that have all of them, with the text around each place.
  function find(res, query, max) {
    const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean), out = [];
    let total = 0;
    if (!words.length) return { total, places: out };
    res.units.forEach((u, i) => {
      const low = u.text.toLowerCase();
      if (!words.every((w) => low.includes(w))) return;
      total++;
      if (out.length >= max) return;
      const long = words.reduce((a, b) => (b.length > a.length ? b : a)), bits = [];
      for (let at = low.indexOf(long), end = -1; at >= 0 && bits.length < 3; at = low.indexOf(long, at + long.length)) {
        if (at < end) continue;
        bits.push(u.text.slice(Math.max(0, at - 250), at + 350)); end = at + 350;
      }
      out.push({ n: i + 1, label: u.label, around: bits });
    });
    return { total, places: out };
  }

  const api = { kindOf, read, slice, find, docxText, parts };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FemyFileText = api;
})(typeof window !== 'undefined' ? window : globalThis);
