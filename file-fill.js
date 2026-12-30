// פמי הנדסה - מילוי קובץ: הקלדה, סימונים וחתימה על PDF או תמונה, ושמירה כקובץ חדש.
// The file is shown page by page, and what is added lies over it. Saving writes the additions into the PDF itself
// (pdf-lib), so the original pages stay sharp and their text stays text. A PDF that can't be written into (protected,
// or an unusual form) is saved as pictures of its pages. The original file is never changed.
// Used by index.html (openMailFill, openDriveFill). window.FemyFill = { open, signs }.
(function () {
  'use strict';
  const COLORS = ['#111111', '#1a3fb0', '#d32f2f'];
  const TOOLS = [['text', '⌨', 'טקסט', 'לחצו במקום שבו רוצים לכתוב, והקלידו'], ['check', '✓', 'סימון', 'לחצו במקום שבו צריך ✓'], ['cross', '✗', 'איקס', 'לחצו במקום שבו צריך ✗'],
    ['date', '📅', 'תאריך', 'לחצו במקום שבו צריך את התאריך של היום'], ['pen', '✏️', 'ציור', 'ציירו על הקובץ עם העכבר או האצבע'], ['sign', '✍️', 'חתימה', 'לחצו במקום שבו צריך לחתום']];
  const FONT = 'Arial, "Liberation Sans", sans-serif', LH = 1.25;
  const PHONE = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const css = `
.ff, .ffs-bg { font-family: inherit; direction: rtl; }
.ff { position: fixed; inset: 0; z-index: 3500; background: #e9ecf1; display: flex; flex-direction: column; color: #1c2430; }
.ff-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 8px 10px; background: #fff; border-bottom: 1px solid #d8dde5; }
.ff-top { padding-top: calc(8px + env(safe-area-inset-top)); }
.ff-bot { border: 0; border-top: 1px solid #d8dde5; padding-bottom: calc(8px + env(safe-area-inset-bottom)); }
.ff-name { flex: 1; min-width: 0; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ff button, .ffs button { border: 1px solid #cfd6e0; border-radius: 8px; background: #fff; color: inherit; font: inherit; font-size: 14px; min-height: 36px; padding: 0 11px; cursor: pointer; }
.ff button:hover, .ffs button:hover { background: #f1f4f8; }
.ff button:disabled, .ffs button:disabled { opacity: .5; cursor: default; }
.ff button.on { background: #1f5fae; border-color: #1f5fae; color: #fff; }
.ff button.ff-pri, .ffs button.ff-pri { background: #1f5fae; border-color: #1f5fae; color: #fff; font-weight: 700; }
.ff .ff-c { width: 28px; min-height: 28px; height: 28px; padding: 0; border-radius: 50%; border: 2px solid #fff; box-shadow: 0 0 0 1px #b8c0cc; }
.ff .ff-c.on { box-shadow: 0 0 0 3px #1f5fae; }
.ff-sep { width: 1px; align-self: stretch; background: #d8dde5; margin: 0 3px; }
.ff-hint { font-size: 13px; color: #5b6675; flex: 1; min-width: 120px; }
.ff-stage { flex: 1; min-height: 0; overflow: auto; direction: ltr; overscroll-behavior: contain; }
.ff-in { box-sizing: border-box; width: max-content; min-width: 100%; padding: 12px; display: flex; flex-direction: column; align-items: center; gap: 12px; }
.ff-pg { position: relative; background: #fff; box-shadow: 0 1px 5px rgba(0,0,0,.25); width: calc(var(--s) * var(--w) * 1px); height: calc(var(--s) * var(--h) * 1px); flex-shrink: 0; cursor: crosshair; overflow: hidden; touch-action: pan-x pan-y pinch-zoom; }
.ff[data-tool=text] .ff-pg { cursor: text; }
.ff[data-tool=pen] .ff-pg { touch-action: none; }
.ff[data-tool=pen] .ff-it, .ff[data-tool=pen] .ff-fld { pointer-events: none; }
.ff-pg > canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
.ff-fld { position: absolute; background: rgba(31,95,174,.12); outline: 1px dashed rgba(31,95,174,.55); }
.ff-it { position: absolute; touch-action: none; }
.ff-it canvas { display: block; width: 100%; height: 100%; }
.ff-it:not(.ff-t) { cursor: move; }
.ff-it.sel { outline: 1.5px dashed #1f5fae; outline-offset: 2px; z-index: 3; }
.ff-it textarea { display: block; box-sizing: border-box; width: 100%; height: 100%; margin: 0; padding: 0; border: 0; outline: 0; background: none; resize: none; overflow: hidden; white-space: pre; line-height: ${LH}; font-family: ${FONT}; border-radius: 0; box-shadow: none; }
.ff-h { display: none; position: absolute; }
.ff-it.sel .ff-h { display: flex; align-items: center; justify-content: center; }
.ff .ff-h { min-height: 0; width: 26px; height: 26px; padding: 0; border-radius: 50%; font-size: 13px; line-height: 1; background: #fff; box-shadow: 0 1px 4px rgba(0,0,0,.3); z-index: 4; touch-action: none; }
.ff-mv { left: 50%; margin-left: -28px; top: -34px; cursor: move !important; } .ff-rm { left: 50%; margin-left: 2px; top: -34px; color: #d32f2f !important; }
.ff-it.low .ff-mv, .ff-it.low .ff-rm { top: auto; bottom: -34px; }
.ff .ff-rs { right: -13px; bottom: -13px; width: 20px; height: 20px; cursor: nwse-resize; background: #1f5fae; border-color: #fff; }
.ff-wait { padding: 60px 20px; text-align: center; }
.ffs-bg { position: fixed; inset: 0; z-index: 3600; background: rgba(15,22,33,.5); display: flex; align-items: center; justify-content: center; padding: 12px; color: #1c2430; }
.ffs { background: #fff; border-radius: 14px; width: min(620px, 100%); max-height: 100%; overflow: auto; padding: 16px; box-shadow: 0 10px 40px rgba(0,0,0,.3); }
.ffs h3 { margin: 0; flex: 1; font-size: 18px; } .ffs p { margin: 6px 0 12px; font-size: 13px; color: #5b6675; }
.ffs-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.ffs-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 10px; margin: 12px 0; }
.ffs-one { border: 1px solid #d8dde5; border-radius: 10px; padding: 8px; display: flex; flex-direction: column; gap: 6px; }
.ffs .ffs-img { height: 84px; padding: 6px; background: #fff; border: 0; display: flex; align-items: center; justify-content: center; width: 100%; }
.ffs-img img { max-width: 100%; max-height: 72px; } .ffs-one b { font-size: 14px; overflow-wrap: anywhere; } .ffs-one small { color: #5b6675; }
.ffs-pre { border: 1px dashed #b8c0cc; border-radius: 10px; min-height: 120px; display: flex; align-items: center; justify-content: center; padding: 8px; margin: 10px 0; }
.ffs-pre img { max-width: 100%; max-height: 160px; } .ffs-pre canvas { width: 100%; touch-action: none; cursor: crosshair; }
.ffs input[type=text] { font: inherit; padding: 8px 10px; border: 1px solid #cfd6e0; border-radius: 8px; width: 100%; box-sizing: border-box; background: #fff; color: inherit; }
.ffs label { font-size: 14px; } .ffs-err { color: #d32f2f; font-size: 14px; }
@media (max-width: 700px) { .ff-bar { gap: 5px; padding-inline: 6px; } .ff button { padding: 0 9px; } .ff-l, .ff-sep { display: none; } .ff-bot .ff-hint { flex-basis: 100%; } .ff-in { padding: 8px; } }
`;
  let styled = false;
  const style = () => { if (styled) return; styled = true; const s = document.createElement('style'); s.textContent = css; document.head.appendChild(s); };

  let libLoading = null;
  function pdfLib() {
    if (window.PDFLib) return Promise.resolve(window.PDFLib);
    if (!libLoading) libLoading = new Promise((res, rej) => {
      const sc = document.createElement('script'); sc.src = 'vendor/pdf-lib/pdf-lib.min.js';
      sc.onload = () => res(window.PDFLib); sc.onerror = () => { libLoading = null; rej(new Error('הרכיב ששומר את הקובץ לא נטען. בדקו את החיבור לאינטרנט')); };
      document.head.appendChild(sc);
    });
    return libLoading;
  }
  const toBlob = (c, type, q) => new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('הדפדפן לא הצליח לשמור את העמוד'))), type || 'image/png', q));
  const loadImg = (src) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('לא ניתן לפתוח את התמונה')); i.src = src; });
  const canvasOf = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
  const today = () => { const d = new Date(), p = (n) => String(n).padStart(2, '0'); return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}`; };

  // ---------- What is added to a page. All sizes are in the page's own units (points) ----------
  const ruler = document.createElement('canvas').getContext('2d');
  const HEB = /[\u0590-\u08ff]/, LAT = /[A-Za-z\u00c0-\u024f\u0370-\u052f]/;
  // The direction of a text goes by its first letter. x is where it begins: its right side in Hebrew, its left side in English.
  const firstLetter = (t) => (t.match(/[\u0590-\u08ffA-Za-z\u00c0-\u024f\u0370-\u052f]/) || [''])[0];
  const isRtl = (t) => HEB.test(firstLetter(t)), isLeft = (it) => !it.fit && LAT.test(firstLetter(it.text)); // fit: in a box of a form, always from its right side
  function boxOf(it) {
    if (it.t !== 'text') return { x: it.x, y: it.y, w: it.w, h: it.h };
    ruler.font = `100px ${FONT}`;
    const lines = it.text.split('\n'), w = Math.max(it.size * 0.6, ...lines.map((l) => ruler.measureText(l).width * it.size / 100)) + it.size * 0.15;
    return { x: isLeft(it) ? it.x : it.x - w, y: it.y, w, h: lines.length * it.size * LH };
  }
  // Draws an item at the canvas' origin, k pixels to a unit.
  function paint(g, it, k) {
    g.save(); g.scale(k, k);
    if (it.t === 'text') {
      const b = boxOf(it), rtl = isRtl(it.text), left = isLeft(it);
      g.font = `${it.size}px ${FONT}`; g.fillStyle = it.color; g.direction = rtl ? 'rtl' : 'ltr'; g.textAlign = left ? 'left' : 'right'; g.textBaseline = 'alphabetic';
      const m = g.measureText('א'), a = m.fontBoundingBoxAscent || it.size * 0.9, d = m.fontBoundingBoxDescent || it.size * 0.21;
      it.text.split('\n').forEach((l, i) => g.fillText(l, left ? 0 : b.w, it.size * LH * i + (it.size * LH - a - d) / 2 + a));
    } else if (it.t === 'sign') g.drawImage(it.img, 0, 0, it.w, it.h);
    else {
      g.strokeStyle = it.color; g.lineCap = 'round'; g.lineJoin = 'round'; g.beginPath();
      const X = (n) => n * it.w, Y = (n) => n * it.h;
      if (it.t === 'pen') { g.lineWidth = it.lw * it.w / it.w0; it.pts.forEach(([x, y], i) => (i ? g.lineTo(X(x), Y(y)) : g.moveTo(X(x), Y(y)))); if (it.pts.length === 1) g.lineTo(X(it.pts[0][0]) + 0.01, Y(it.pts[0][1])); }
      else {
        g.lineWidth = it.w * 0.13;
        if (it.t === 'check') { g.moveTo(X(0.12), Y(0.55)); g.lineTo(X(0.4), Y(0.85)); g.lineTo(X(0.88), Y(0.15)); }
        else { g.moveTo(X(0.15), Y(0.15)); g.lineTo(X(0.85), Y(0.85)); g.moveTo(X(0.85), Y(0.15)); g.lineTo(X(0.15), Y(0.85)); }
      }
      g.stroke();
    }
    g.restore();
  }

  // ---------- Saving ----------
  // The page as a picture with the additions in it.
  async function flatPage(p, k) {
    const c = canvasOf(p.w * k, p.h * k), g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    if (p.img) g.drawImage(p.img, 0, 0, c.width, c.height);
    else await p.page.render({ canvasContext: g, viewport: p.page.getViewport({ scale: k }) }).promise;
    p.items.forEach((it) => { const b = boxOf(it); g.save(); g.translate(b.x * k, b.y * k); paint(g, it, k); g.restore(); });
    return c;
  }
  async function savePdf(blob, pages) {
    const L = await pdfLib();
    try {
      const doc = await L.PDFDocument.load(await blob.arrayBuffer(), { updateMetadata: false });
      const form = doc.getForm(), fields = form.getFields();
      if (fields.length) {
        // The form's own boxes lie over the page and would cover what was written, so they become part of the page.
        // Hidden ones would show up by that: such a file is saved as pictures.
        const F = L.PDFName.of('F');
        if (fields.some((f) => f.acroField.getWidgets().some((w) => { const n = w.dict.lookup(F); return n && n.asNumber && (n.asNumber() & 34); }))) throw new Error('hidden fields');
        form.flatten({ updateFieldAppearances: false });
      }
      const out = doc.getPages();
      for (let i = 0; i < pages.length; i++) {
        const p = pages[i];
        for (const it of p.items) {
          const b = boxOf(it), k = Math.min(5, Math.sqrt(8e6 / (b.w * b.h)));
          // A margin, so a line at the edge of its box is not cut.
          const m = it.t === 'pen' ? it.lw : it.t === 'text' ? it.size * 0.2 : 0;
          const c = canvasOf((b.w + 2 * m) * k, (b.h + 2 * m) * k), g = c.getContext('2d');
          g.translate(m * k, m * k); paint(g, it, k);
          const png = await doc.embedPng(await (await toBlob(c)).arrayBuffer());
          // From the page as it is seen to the PDF's own coordinates: the page may be turned, or cut.
          const o = p.vp.convertToPdfPoint(b.x - m, b.y + b.h + m), r = p.vp.convertToPdfPoint(b.x + b.w + m, b.y + b.h + m), u = p.vp.convertToPdfPoint(b.x - m, b.y - m);
          out[i].drawImage(png, { x: o[0], y: o[1], width: Math.hypot(r[0] - o[0], r[1] - o[1]), height: Math.hypot(u[0] - o[0], u[1] - o[1]), rotate: L.radians(Math.atan2(r[1] - o[1], r[0] - o[0])) });
        }
      }
      return new Blob([await doc.save()], { type: 'application/pdf' });
    } catch (e) {
      console.warn('fill: saved as pictures', e);
      const doc = await L.PDFDocument.create();
      for (const p of pages) {
        const c = await flatPage(p, Math.min(200 / 72, Math.sqrt((PHONE ? 8e6 : 16e6) / (p.w * p.h))));
        const jpg = await doc.embedJpg(await (await toBlob(c, 'image/jpeg', 0.88)).arrayBuffer());
        doc.addPage([p.w, p.h]).drawImage(jpg, { x: 0, y: 0, width: p.w, height: p.h });
        c.width = c.height = 1;
      }
      return new Blob([await doc.save()], { type: 'application/pdf' });
    }
  }

  // ---------- The window ----------
  // o: { blob, name, pdf (else a picture), pdfjs() -> the library, store (the signatures, see signs), send(file) -> false
  // when it was not taken (or a promise), download(name, blob), err(e) -> text, and the words of the window when it is not
  // for a mail: sendLabel, sending, closeAsk, closeTip }. One window at a time.
  async function open(o) {
    style();
    if (document.querySelector('.ff')) return;
    const el = document.createElement('div'); el.className = 'ff'; el.dataset.tool = 'text';
    el.innerHTML = `<div class="ff-bar ff-top"><span class="ff-name">✍️ מילוי: ${esc(o.name)}</span><button type="button" data-z="0.8" title="הקטנה" aria-label="הקטנה">−</button><button type="button" data-z="1.25" title="הגדלה" aria-label="הגדלה">+</button><button type="button" data-ffclose title="${esc(o.closeTip || 'סגירה בלי לשלוח')}">✕</button></div>
      <div class="ff-bar">${TOOLS.map(([t, i, l, h]) => `<button type="button" data-t="${t}" title="${h}">${i}<span class="ff-l"> ${l}</span></button>`).join('')}
        <span class="ff-sep"></span><button type="button" data-sz="-1" title="הקטנת הכתב או הסימון" aria-label="הקטנת הכתב">א−</button><button type="button" data-sz="1" title="הגדלת הכתב או הסימון" aria-label="הגדלת הכתב">א+</button>
        <span class="ff-sep"></span>${COLORS.map((c, i) => `<button type="button" class="ff-c" data-c="${c}" style="background:${c}" title="${['שחור', 'כחול', 'אדום'][i]}" aria-label="${['שחור', 'כחול', 'אדום'][i]}"></button>`).join('')}
        <span class="ff-sep"></span><button type="button" data-undo title="מחיקת מה שנוסף אחרון">↶ בטל</button></div>
      <div class="ff-stage"><div class="ff-wait">טוען את הקובץ...</div></div>
      <div class="ff-bar ff-bot"><button type="button" class="ff-pri" data-send disabled>${esc(o.sendLabel || '✉ שליחה חזרה')}</button><button type="button" data-dl disabled>⬇ הורדה</button><span class="ff-hint"></span></div>`;
    document.body.appendChild(el);
    const $ = (s) => el.querySelector(s), $$ = (s) => Array.from(el.querySelectorAll(s));
    const stage = $('.ff-stage');
    const pages = [], order = []; // order: the items as they were added
    let doc = null, tool = 'text', color = COLORS[0], sel = null, sign = null, S = 1, unit = 1, size = 12, dead = false, busy = false, picking = false, io = null, drawT = 0;
    const hint = (t, bad) => { const h = $('.ff-hint'); h.textContent = t; h.style.color = bad ? '#d32f2f' : ''; };
    const real = () => order.filter((it) => it.t !== 'text' || it.text.trim());
    const state = () => JSON.stringify(real().map((it) => [it.t, it.x, it.y, it.w, it.size, it.color, it.text]));
    let clean = state();
    const close = (sure) => {
      if (busy || dead) return;
      if (!sure && state() !== clean && !confirm((o.closeAsk || 'לסגור בלי לשלוח?') + ' מה שמילאתם על הקובץ לא יישמר.')) return;
      dead = true; clearTimeout(drawT); window.removeEventListener('keydown', key, true); window.removeEventListener('resize', onSize);
      if (io) io.disconnect(); if (doc) doc.destroy();
      document.querySelectorAll('.ffs-bg').forEach((x) => x.remove()); el.remove();
    };
    // The keys stay in this window: the mail page under it has shortcuts of its own.
    const key = (e) => {
      if (document.querySelector('.ffs-bg')) return;
      e.stopPropagation();
      const typing = e.target.tagName === 'TEXTAREA' && el.contains(e.target);
      if (e.key === 'Escape') { e.preventDefault(); if (typing) e.target.blur(); if (sel) select(null); else if (!typing) close(); }
      else if (!typing && (e.key === 'Delete' || e.key === 'Backspace') && sel) { e.preventDefault(); remove(sel); }
      else if (!typing && (e.ctrlKey || e.metaKey) && e.code === 'KeyZ') { e.preventDefault(); undo(); }
    };
    const onSize = () => { if (pages.length) { clearTimeout(drawT); drawT = setTimeout(drawAll, 150); } };
    window.addEventListener('keydown', key, true); window.addEventListener('resize', onSize);

    // Draws a page that is near the screen, sharp at the present size; the far ones are let go.
    async function draw(p) {
      if (dead || !p.near || p.img) return;
      if (p.busy) { p.again = true; return; }
      const k = Math.min(S * Math.min(2, window.devicePixelRatio || 1), Math.sqrt((PHONE ? 8e6 : 24e6) / (p.w * p.h)));
      if (p.k === k) return;
      p.busy = true;
      try {
        const c = canvasOf(p.w * k, p.h * k);
        await p.page.render({ canvasContext: c.getContext('2d'), viewport: p.page.getViewport({ scale: k }) }).promise;
        if (dead) return;
        const old = p.el.querySelector(':scope > canvas'); if (old) old.remove();
        p.el.prepend(c); p.k = k;
      } catch (e) { console.warn('fill: page', e); p.k = k; }
      finally { p.busy = false; if (p.again) { p.again = false; draw(p); } }
    }
    const drawAll = () => { pages.forEach(draw); pages.forEach((p) => p.items.forEach(place)); };
    const zoom = (nz) => {
      const cx = (stage.scrollLeft + stage.clientWidth / 2) / stage.scrollWidth, cy = (stage.scrollTop + stage.clientHeight / 2) / stage.scrollHeight;
      S = Math.min(8, Math.max(0.1, nz)); stage.style.setProperty('--s', S);
      stage.scrollLeft = cx * stage.scrollWidth - stage.clientWidth / 2; stage.scrollTop = cy * stage.scrollHeight - stage.clientHeight / 2;
      pages.forEach((p) => p.items.forEach(place)); clearTimeout(drawT); drawT = setTimeout(drawAll, 120);
    };

    // ---- the items on the screen ----
    const u = (n) => `calc(var(--s) * ${n}px)`;
    function place(it) {
      const b = boxOf(it), st = it.el.style;
      st.left = u(b.x); st.top = u(b.y); st.width = u(b.w); st.height = u(b.h);
      it.el.classList.toggle('low', b.y * S < 40);
      if (it.t === 'text') {
        const t = it.ta; t.style.fontSize = u(it.size); t.style.color = it.color; t.dir = isRtl(it.text) ? 'rtl' : 'ltr'; t.style.textAlign = isLeft(it) ? 'left' : 'right';
      } else {
        const c = it.el.querySelector('canvas'), k = Math.min(S * 2, 2000 / Math.max(b.w, b.h));
        c.width = Math.max(1, Math.round(b.w * k)); c.height = Math.max(1, Math.round(b.h * k)); paint(c.getContext('2d'), it, k);
      }
    }
    function select(it) {
      if (sel === it) return;
      const old = sel; sel = it;
      if (old) { old.el.classList.remove('sel'); if (old.t === 'text' && !old.text.trim()) remove(old); }
      if (it) it.el.classList.add('sel');
      sync();
    }
    function remove(it) {
      it.p.items.splice(it.p.items.indexOf(it), 1); order.splice(order.indexOf(it), 1); it.el.remove();
      if (sel === it) { sel = null; sync(); }
    }
    const undo = () => { if (order.length) remove(order[order.length - 1]); };
    // Keeps an item inside its page, so it can always be reached.
    function inside(it) {
      const b = boxOf(it), p = it.p;
      it.x += Math.max(0, -b.x) || Math.min(0, p.w - b.x - b.w); if (boxOf(it).x < 0) it.x -= boxOf(it).x;
      it.y = Math.max(0, Math.min(p.h - b.h, it.y));
    }
    function drag(it, e, resize) {
      e.preventDefault(); e.stopPropagation(); select(it);
      const x0 = e.clientX, y0 = e.clientY, a = { x: it.x, y: it.y, w: it.w, h: it.h }, t = e.currentTarget;
      t.setPointerCapture(e.pointerId);
      const move = (q) => {
        const dx = (q.clientX - x0) / S, dy = (q.clientY - y0) / S;
        if (resize) { const f = Math.max(0.15, Math.min((a.w + dx) / a.w, (it.p.w - a.x) / a.w, (it.p.h - a.y) / a.h)); it.w = a.w * f; it.h = a.h * f; }
        else { it.x = a.x + dx; it.y = a.y + dy; inside(it); }
        place(it);
      };
      const end = () => { ['pointermove', 'pointerup', 'pointercancel'].forEach((n, i) => t.removeEventListener(n, i ? end : move)); };
      t.addEventListener('pointermove', move); t.addEventListener('pointerup', end); t.addEventListener('pointercancel', end);
    }
    function add(p, it) {
      it.p = p; it.el = document.createElement('div'); it.el.className = 'ff-it' + (it.t === 'text' ? ' ff-t' : '');
      it.el.innerHTML = `${it.t === 'text' ? '<textarea rows="1" wrap="off" spellcheck="false" aria-label="טקסט על הקובץ"></textarea>' : '<canvas></canvas>'}<button type="button" class="ff-h ff-mv" title="גרירה למקום אחר" aria-label="הזזה">✥</button><button type="button" class="ff-h ff-rm" title="מחיקה" aria-label="מחיקה">✕</button>${it.t === 'text' ? '' : '<button type="button" class="ff-h ff-rs" title="שינוי הגודל" aria-label="שינוי הגודל"></button>'}`;
      const q = (s) => it.el.querySelector(s);
      if (it.t === 'text') {
        it.ta = q('textarea'); it.ta.value = it.text;
        it.ta.addEventListener('input', () => { it.text = it.ta.value.replace(/\r/g, ''); place(it); });
        it.ta.addEventListener('focus', () => select(it));
      } else it.el.addEventListener('pointerdown', (e) => { if (!e.target.closest('.ff-h')) drag(it, e); });
      it.el.addEventListener('click', (e) => e.stopPropagation());
      q('.ff-mv').addEventListener('pointerdown', (e) => drag(it, e));
      q('.ff-rm').addEventListener('click', () => remove(it));
      if (q('.ff-rs')) q('.ff-rs').addEventListener('pointerdown', (e) => drag(it, e, true));
      p.items.push(it); order.push(it); p.el.appendChild(it.el); inside(it); place(it);
      return it;
    }
    const at = (p, e) => { const r = p.el.getBoundingClientRect(); return [(e.clientX - r.left) / S, (e.clientY - r.top) / S]; };
    function click(p, e) {
      if (tool === 'pen') return;
      let [x, y] = at(p, e);
      const f = p.fields.find((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
      const mark = (t) => {
        const n = f && f.box ? Math.min(f.w, f.h) : size * 1.1;
        if (f && f.box) { x = f.x + f.w / 2; y = f.y + f.h / 2; }
        select(add(p, { t, x: x - n / 2, y: y - n / 2, w: n, h: n, color }));
      };
      if (tool === 'check' || tool === 'cross') { mark(tool); return; }
      if (tool === 'sign') {
        if (!sign) { pickSign(); return; }
        const w = Math.min(130 * unit, p.w * 0.8), h = w * sign.img.naturalHeight / sign.img.naturalWidth;
        const it = add(p, { t: 'sign', x: x - w / 2, y: y - h / 2, w, h, img: sign.img }); setTool('text'); select(it);
        hint('אפשר לגרור את החתימה, ולשנות את הגודל שלה בפינה'); return;
      }
      if (tool === 'text' && f && f.box) { mark('check'); return; }
      // In a box of the form: at its right side, in a size that fits it.
      let sz = size, X = x, Y = y - size * LH / 2;
      if (f) { sz = Math.min(size, f.h / LH); X = f.x + f.w - 2 * unit; Y = f.multi ? f.y + 2 * unit : f.y + (f.h - sz * LH) / 2; }
      const it = { t: 'text', x: X, y: Y, size: sz, color, fit: !!f, text: tool === 'date' ? today() : '' };
      if (tool === 'date' && !f) it.x += boxOf(it).w / 2;
      select(add(p, it)); if (tool === 'text') it.ta.focus({ preventScroll: true });
    }
    function penDown(p, e) {
      if (tool !== 'pen' || (e.pointerType === 'mouse' && e.button)) return;
      e.preventDefault(); select(null); p.el.setPointerCapture(e.pointerId);
      const pts = [at(p, e)], lw = size * 0.13, c = canvasOf(p.w * S, p.h * S), g = c.getContext('2d');
      c.style.zIndex = 2; p.el.appendChild(c); g.scale(c.width / p.w, c.height / p.h); g.strokeStyle = color; g.lineWidth = lw; g.lineCap = g.lineJoin = 'round';
      const move = (q) => { const a = pts[pts.length - 1], b = at(p, q); pts.push(b); g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.stroke(); };
      const end = () => {
        ['pointermove', 'pointerup', 'pointercancel'].forEach((n, i) => p.el.removeEventListener(n, i ? end : move)); c.remove();
        const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]), m = lw / 2 + 0.5;
        const x = Math.min(...xs) - m, y = Math.min(...ys) - m, w = Math.max(...xs) + m - x, h = Math.max(...ys) + m - y;
        add(p, { t: 'pen', x, y, w, h, w0: w, lw, color, pts: pts.map((q) => [(q[0] - x) / w, (q[1] - y) / h]) });
      };
      p.el.addEventListener('pointermove', move); p.el.addEventListener('pointerup', end); p.el.addEventListener('pointercancel', end);
    }

    // ---- the buttons ----
    function sync() {
      $$('[data-t]').forEach((b) => b.classList.toggle('on', b.dataset.t === tool));
      const c = sel && sel.color ? sel.color : color; $$('[data-c]').forEach((b) => b.classList.toggle('on', b.dataset.c === c));
    }
    function setTool(t) { tool = t; el.dataset.tool = t; select(null); sync(); hint(TOOLS.find((x) => x[0] === t)[3]); }
    async function pickSign() {
      if (picking) return;
      picking = true; sign = null; setTool('sign');
      try {
        const s = await signs(o.store, { pick: true, err: o.err }), img = s && await loadImg(s.data);
        if (dead) return;
        if (img) sign = { img }; else setTool('text');
      } catch (e) { setTool('text'); hint(o.err(e), true); }
      picking = false;
    }
    $$('[data-t]').forEach((b) => b.addEventListener('click', () => { if (b.dataset.t === 'sign') pickSign(); else setTool(b.dataset.t); }));
    // A press on a button does not take the typing out of its text.
    $$('[data-c],[data-sz]').forEach((b) => b.addEventListener('pointerdown', (e) => e.preventDefault()));
    $$('[data-c]').forEach((b) => b.addEventListener('click', () => { color = b.dataset.c; if (sel && sel.color) { sel.color = color; place(sel); } sync(); }));
    $$('[data-sz]').forEach((b) => b.addEventListener('click', () => {
      const f = b.dataset.sz > 0 ? 1.12 : 1 / 1.12;
      if (sel && sel.t !== 'text') { const p = sel.p, k = Math.min(f, (p.w - sel.x) / sel.w, (p.h - sel.y) / sel.h); sel.w *= k; sel.h *= k; place(sel); return; }
      size = Math.min(80 * unit, Math.max(5 * unit, (sel ? sel.size : size) * f));
      if (sel) { const h = sel.size; sel.size = size; sel.y -= (size - h) * LH / 2; inside(sel); place(sel); }
    }));
    $$('[data-z]').forEach((b) => b.addEventListener('click', () => zoom(S * Number(b.dataset.z))));
    $('[data-undo]').addEventListener('click', undo);
    $('[data-ffclose]').addEventListener('click', () => close());
    const base = String(o.name || 'קובץ').replace(/\.[a-z0-9]{1,5}$/i, '');
    async function result() {
      select(null);
      if (o.pdf) return { name: base + ' - מלא.pdf', blob: await savePdf(o.blob, pages) };
      const p = pages[0], png = /png/i.test(o.blob.type), k = Math.min(Math.max(p.img.naturalWidth, 1200) / p.w, Math.sqrt((PHONE ? 12e6 : 30e6) / (p.w * p.h)));
      return { name: base + (png ? ' - מלא.png' : ' - מלא.jpg'), blob: await toBlob(await flatPage(p, k), png ? 'image/png' : 'image/jpeg', 0.92) };
    }
    async function finish(send) {
      if (busy) return;
      if (!real().length) { hint('עוד לא מילאתם כלום על הקובץ', true); return; }
      busy = true; $('[data-send]').disabled = $('[data-dl]').disabled = true; hint('מכין את הקובץ...');
      let ok = false;
      try {
        const r = await result(), now = state();
        if (send) { if (o.sending) hint(o.sending); ok = (await o.send(r)) !== false; } else { o.download(r.name, r.blob); clean = now; }
        hint(send ? '' : 'הקובץ המלא ירד');
      } catch (e) { console.warn('fill', e); hint('הקובץ לא נשמר: ' + o.err(e), true); }
      busy = false; $('[data-send]').disabled = $('[data-dl]').disabled = false;
      if (ok) close(true);
    }
    $('[data-send]').addEventListener('click', () => finish(true));
    $('[data-dl]').addEventListener('click', () => finish(false));

    // ---- the file ----
    try {
      if (o.pdf) {
        const lib = await o.pdfjs();
        doc = await lib.getDocument({ data: new Uint8Array(await o.blob.arrayBuffer()), isEvalSupported: false }).promise;
        for (let i = 1; i <= doc.numPages && !dead; i++) {
          const page = await doc.getPage(i), vp = page.getViewport({ scale: 1 });
          pages.push({ page, vp, w: vp.width, h: vp.height, items: [], fields: [] });
        }
      } else {
        const url = URL.createObjectURL(o.blob);
        try {
          const img = await loadImg(url), w = 595;
          pages.push({ img, w, h: w * img.naturalHeight / img.naturalWidth, items: [], fields: [] });
        } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
      }
      if (dead) { if (doc) doc.destroy(); return; }
      // A drawing on a large sheet gets larger letters, so they look the same on the screen.
      const wide = Math.max(...pages.map((p) => p.w));
      unit = Math.max(0.5, Math.min(...pages.map((p) => Math.min(p.w, p.h))) / 595); size = 12 * unit;
      const inn = document.createElement('div'); inn.className = 'ff-in';
      pages.forEach((p) => {
        p.el = document.createElement('div'); p.el.className = 'ff-pg'; p.el.style.setProperty('--w', p.w); p.el.style.setProperty('--h', p.h);
        if (p.img) { const c = canvasOf(p.img.naturalWidth, p.img.naturalHeight), k = Math.min(1, 3000 / Math.max(c.width, c.height)); c.width *= k; c.height *= k; c.getContext('2d').drawImage(p.img, 0, 0, c.width, c.height); p.el.appendChild(c); }
        p.el.addEventListener('click', (e) => click(p, e)); p.el.addEventListener('pointerdown', (e) => penDown(p, e));
        inn.appendChild(p.el);
      });
      S = Math.min(1.6 / unit, (stage.clientWidth - 40) / wide); if (stage.clientWidth < 700) S = (stage.clientWidth - 18) / wide;
      stage.style.setProperty('--s', S); stage.replaceChildren(inn);
      io = new IntersectionObserver((l) => l.forEach((x) => {
        const p = pages.find((q) => q.el === x.target); p.near = x.isIntersecting;
        if (p.near) draw(p); else if (!p.img) { const c = p.el.querySelector(':scope > canvas'); if (c && !p.busy) { c.remove(); p.k = 0; } }
      }), { root: stage, rootMargin: '100% 0px' });
      pages.forEach((p) => io.observe(p.el));
      $('[data-send]').disabled = $('[data-dl]').disabled = false; setTool('text');
      // The empty boxes of a PDF form are marked, and a click in one writes inside it.
      pages.forEach((p) => { if (p.page) p.page.getAnnotations().then((l) => l.forEach((a) => {
        if (dead || a.subtype !== 'Widget' || a.hidden || a.readOnly) return;
        const box = !!(a.checkBox || a.radioButton), text = a.fieldType === 'Tx';
        if (!box && !(text && !String(a.fieldValue || '').trim())) return;
        const [x1, y1] = p.vp.convertToViewportPoint(a.rect[0], a.rect[1]), [x2, y2] = p.vp.convertToViewportPoint(a.rect[2], a.rect[3]);
        const f = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1), box, multi: !!a.multiLine }; p.fields.push(f);
        const d = document.createElement('div'); d.className = 'ff-fld'; d.style.cssText = `left:${u(f.x)};top:${u(f.y)};width:${u(f.w)};height:${u(f.h)}`; p.el.appendChild(d);
      })).catch(() => {}); });
    } catch (e) {
      if (dead) return;
      const w = document.createElement('div'); w.className = 'ff-wait';
      w.textContent = e && e.name === 'PasswordException' ? 'הקובץ מוגן בסיסמה, ולכן אי אפשר למלא אותו כאן.' : 'לא ניתן לפתוח את הקובץ למילוי (' + o.err(e) + ')';
      stage.replaceChildren(w);
    }
  }

  // ---------- The signatures ----------
  // A photo or a scan of a signature: the paper becomes transparent and the empty margins are cut. A picture that is
  // already transparent is only cut.
  async function cleanSign(src) {
    const img = await loadImg(src), k = Math.min(1, 1000 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = canvasOf((img.naturalWidth || 600) * k, (img.naturalHeight || 300) * k), g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, c.width, c.height);
    const W = c.width, H = c.height, id = g.getImageData(0, 0, W, H), d = id.data, lum = (i) => (d[i] * 3 + d[i + 1] * 6 + d[i + 2]) / 10;
    let clear = 0; for (let i = 3; i < d.length; i += 4) if (d[i] < 128) clear++;
    if (clear < W * H * 0.05) {
      // The paper's own shade, in each part of the picture (a photo is darker on one side).
      const n = 16, bw = W / n, bh = H / n, bg = [];
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        const v = [];
        for (let yy = Math.floor(y * bh); yy < (y + 1) * bh && yy < H; yy += 2) for (let xx = Math.floor(x * bw); xx < (x + 1) * bw && xx < W; xx += 2) v.push(lum((yy * W + xx) * 4));
        v.sort((a, b) => a - b); bg.push(v[Math.floor(v.length * 0.8)] || 255);
      }
      const top = Math.max(...bg);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4, p = Math.max(top * 0.6, bg[Math.min(n - 1, Math.floor(y / bh)) * n + Math.min(n - 1, Math.floor(x / bw))]);
        // How far the pixel is from the paper, by its darkest channel, so blue ink counts as ink too.
        const a = Math.min(1, Math.max(0, (1 - Math.min(d[i], d[i + 1], d[i + 2]) / p - 0.14) / 0.3));
        d[i + 3] = Math.round(a * 255);
      }
    }
    let x1 = W, y1 = H, x2 = -1, y2 = -1;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (d[(y * W + x) * 4 + 3] > 40) { if (x < x1) x1 = x; if (x > x2) x2 = x; if (y < y1) y1 = y; if (y > y2) y2 = y; }
    if (x2 < x1) throw new Error('לא נמצאה חתימה בתמונה');
    g.putImageData(id, 0, 0);
    const o = canvasOf(x2 - x1 + 9, y2 - y1 + 9); o.getContext('2d').drawImage(c, 4 - x1, 4 - y1);
    return o.toDataURL('image/png');
  }

  // The window of the saved signatures: adding, renaming, deleting, and (opts.pick) choosing one -> { name, data } or null.
  // store: { list() -> [{ id, name, data, shared }], add({ name, data, shared }), rename(s, name), remove(s) }, all promises.
  function signs(store, opts) {
    style(); opts = opts || {};
    const err = opts.err || ((e) => e.message || String(e));
    return new Promise((resolve) => {
      const bg = document.createElement('div'); bg.className = 'ffs-bg';
      const box = document.createElement('div'); box.className = 'ffs'; box.setAttribute('role', 'dialog'); bg.appendChild(box); document.body.appendChild(bg);
      const $ = (s) => box.querySelector(s), $$ = (s) => Array.from(box.querySelectorAll(s));
      const done = (v) => { window.removeEventListener('keydown', key, true); bg.remove(); resolve(v || null); };
      const key = (e) => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); done(); } };
      window.addEventListener('keydown', key, true);
      bg.addEventListener('pointerdown', (e) => { if (e.target === bg && !$('[data-keep]')) done(); });
      const head = (t) => `<div class="ffs-row"><h3>${t}</h3><button type="button" data-ffsx title="סגירה" aria-label="סגירה">✕</button></div>`;
      const wire = () => $('[data-ffsx]').addEventListener('click', () => done());
      async function list() {
        const title = opts.pick ? 'בחירת חתימה' : 'ניהול חתימות';
        box.innerHTML = head(title) + '<p>טוען את החתימות השמורות...</p>'; wire();
        let l = [], bad = '';
        try { l = await store.list(); } catch (e) { bad = err(e); }
        if (!bg.isConnected) return;
        box.innerHTML = `${head(title)}<p>${opts.pick ? 'לחצו על חתימה כדי להניח אותה על הקובץ.' : 'החתימות נשמרות ב-Drive, ואפשר לבחור מהן בכל פעם שממלאים קובץ.'}</p>
          ${bad ? `<div class="ffs-err">החתימות השמורות לא נטענו: ${esc(bad)}</div>` : ''}
          <div class="ffs-list">${l.map((s, i) => `<div class="ffs-one"><${opts.pick ? 'button type="button"' : 'div'} class="ffs-img" data-pick="${i}" title="${esc(s.name)}"><img src="${esc(s.data)}" alt="${esc(s.name)}"></${opts.pick ? 'button' : 'div'}><b>${esc(s.name)}</b><small>${s.shared ? 'לכל המשתמשים' : 'רק שלי'}</small>
            <div class="ffs-row"><button type="button" data-ren="${i}">שינוי שם</button><button type="button" data-del="${i}">מחיקה</button></div></div>`).join('')}</div>
          ${l.length || bad ? '' : '<p>עוד אין חתימות שמורות. העלו תמונה של חתימה, או ציירו אחת.</p>'}
          <div class="ffs-row"><button type="button" class="ff-pri" data-up>⬆ העלאת תמונת חתימה</button><button type="button" data-draw>✏️ ציור חתימה</button><input type="file" accept="image/*" data-nomark hidden></div>`;
        wire();
        if (opts.pick) $$('[data-pick]').forEach((b) => b.addEventListener('click', () => done(l[Number(b.dataset.pick)])));
        const act = (b, f) => { b.disabled = true; f().then(list, (e) => { b.disabled = false; alert('הפעולה לא נשמרה: ' + err(e)); }); };
        $$('[data-ren]').forEach((b) => b.addEventListener('click', () => { const s = l[Number(b.dataset.ren)], n = (prompt('שם החתימה:', s.name) || '').trim(); if (n && n !== s.name) act(b, () => store.rename(s, n)); }));
        $$('[data-del]').forEach((b) => b.addEventListener('click', () => { const s = l[Number(b.dataset.del)]; if (confirm(`למחוק את החתימה "${s.name}"${s.shared ? ' אצל כל המשתמשים' : ''}?`)) act(b, () => store.remove(s)); }));
        const inp = $('input[type=file]');
        $('[data-up]').addEventListener('click', () => inp.click());
        inp.addEventListener('change', async () => {
          const f = inp.files[0]; if (!f) return;
          const url = URL.createObjectURL(f);
          try { edit(await cleanSign(url), f.name.replace(/\.[^.]+$/, '')); } catch (e) { alert(err(e)); } finally { URL.revokeObjectURL(url); inp.value = ''; }
        });
        $('[data-draw]').addEventListener('click', () => edit('', ''));
      }
      // A new signature, before it is saved. data: the picture, or '' to draw one.
      function edit(data, name) {
        box.innerHTML = `${head(data ? 'חתימה חדשה' : 'ציור חתימה')}<div class="ffs-pre" data-keep>${data ? `<img src="${data}" alt="החתימה">` : '<canvas width="1100" height="380"></canvas>'}</div>
          ${data ? '<p>הרקע של התמונה הוסר, כדי שהחתימה תשב על הקובץ בלי ריבוע לבן.</p>' : '<p>ציירו את החתימה עם העכבר או האצבע. <button type="button" data-clr>ניקוי</button></p>'}
          <label>שם החתימה<input type="text" data-n maxlength="60" value="${esc(name)}" placeholder="למשל: מוטי, או חותמת החברה"></label>
          <div class="ffs-row" style="margin:12px 0"><label><input type="radio" name="ffsw" value="1" checked> לכל המשתמשים באתר</label><label><input type="radio" name="ffsw" value="0"> רק שלי</label></div>
          <div class="ffs-err"></div><div class="ffs-row"><button type="button" class="ff-pri" data-ok>שמירת החתימה</button><button type="button" data-back>חזרה</button></div>`;
        wire();
        const cv = $('canvas'); let ink = false;
        if (cv) {
          const g = cv.getContext('2d'); let on = null; g.strokeStyle = '#12308f'; g.lineWidth = 7; g.lineCap = g.lineJoin = 'round';
          const pt = (e) => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height]; };
          cv.addEventListener('pointerdown', (e) => { e.preventDefault(); cv.setPointerCapture(e.pointerId); on = pt(e); });
          cv.addEventListener('pointermove', (e) => { if (!on) return; const q = pt(e); g.beginPath(); g.moveTo(...on); g.lineTo(...q); g.stroke(); on = q; ink = true; });
          ['pointerup', 'pointercancel'].forEach((n) => cv.addEventListener(n, () => { on = null; }));
          $('[data-clr]').addEventListener('click', () => { g.clearRect(0, 0, cv.width, cv.height); ink = false; });
        }
        $('[data-back]').addEventListener('click', list);
        const ok = $('[data-ok]');
        ok.addEventListener('click', async () => {
          const say = (t) => { $('.ffs-err').textContent = t; };
          if (cv && !ink) { say('עוד לא ציירתם חתימה'); return; }
          const n = $('[data-n]').value.trim(); if (!n) { say('כתבו שם לחתימה, כדי למצוא אותה בפעם הבאה'); $('[data-n]').focus(); return; }
          ok.disabled = true; ok.textContent = 'שומר...'; say('');
          try {
            const s = { name: n, data: data || await cleanSign(cv.toDataURL('image/png')), shared: $('[name=ffsw]:checked').value === '1' };
            await store.add(s);
            if (!bg.isConnected) return;
            if (opts.pick) done(s); else list();
          } catch (e) { ok.disabled = false; ok.textContent = 'שמירת החתימה'; say('החתימה לא נשמרה: ' + err(e)); }
        });
      }
      list();
    });
  }

  window.FemyFill = { open, signs };
})();
