// Marking a photo before it is saved: a pen, a circle, a rectangle or an arrow over the photo, or cropping it, then save or download.
// Every image picker of the app (camera or gallery) goes through it: the marked photo replaces the original.
(function () {
  const COLORS = ['#e53935', '#ffd600', '#43a047', '#1e88e5', '#ffffff', '#111111'];
  const TOOLS = [['pen', '✏️', 'עט'], ['circle', '⭕', 'עיגול'], ['rect', '⬜', 'ריבוע'], ['arrow', '➜', 'חץ'], ['crop', '✂️', 'חיתוך']];
  const MAX = 2400;

  const css = `
.pm { position: fixed; inset: 0; z-index: 4000; background: #0b0f15; display: flex; flex-direction: column; color: #fff; direction: rtl; font-family: inherit; }
.pm-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 8px 10px; padding-top: calc(8px + env(safe-area-inset-top)); background: rgba(255,255,255,.06); }
.pm-bar.pm-bot { padding-bottom: calc(8px + env(safe-area-inset-bottom)); padding-top: 8px; justify-content: space-between; }
.pm-cap { font-size: 13px; opacity: .8; margin-inline-start: auto; }
.pm button { border: 0; border-radius: 8px; background: rgba(255,255,255,.12); color: #fff; font: inherit; font-size: 14px; min-height: 38px; padding: 0 12px; cursor: pointer; }
.pm button.on { background: #fff; color: #111; }
.pm button.pm-pri { background: #1e88e5; font-weight: 600; }
.pm .pm-c { width: 30px; min-height: 30px; height: 30px; padding: 0; border-radius: 50%; border: 2px solid rgba(255,255,255,.4); }
.pm .pm-c.on { outline: 3px solid #fff; outline-offset: 2px; }
.pm-sep { width: 1px; align-self: stretch; background: rgba(255,255,255,.2); margin: 0 2px; }
.pm-stage { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; padding: 8px; overflow: hidden; }
.pm-stage canvas { max-width: 100%; max-height: 100%; touch-action: none; cursor: crosshair; background: #fff; border-radius: 4px; }
.pm-grp { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.pm:not(.pm-cropping) .pm-forcrop, .pm.pm-cropping .pm-formark { display: none; }
.pm button:disabled { opacity: .45; cursor: default; }
@media (max-width: 700px) { .pm-bar { gap: 5px; padding-inline: 6px; } .pm button { font-size: 13px; padding: 0 8px; min-height: 36px; } .pm .pm-c { width: 26px; height: 26px; min-height: 26px; } .pm-l, .pm-sep { display: none; } .pm-cap { width: 100%; order: -1; font-size: 12px; } }
`;
  let styled = false;
  const style = () => { if (styled) return; styled = true; const s = document.createElement('style'); s.textContent = css; document.head.appendChild(s); };

  const loadImg = (blob) => new Promise((res, rej) => {
    const u = URL.createObjectURL(blob); const i = new Image();
    i.onload = () => res(i); i.onerror = () => { URL.revokeObjectURL(u); rej(new Error('img')); }; i.src = u;
  });
  const baseName = (n) => String(n || 'photo').replace(/\.[^.]+$/, '');
  const stamp = () => { const d = new Date(); const p = (x) => String(x).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`; };
  function download(blob, name) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  // One photo in the editor. Resolves to { file, cropped } (marked / cropped, or the original when nothing was done), { skip: true }
  // (keep the original), { all: true } (keep this and all the next ones as they are) or { cancel: true }.
  // opts: { caption, many, downloadOnly, saveLabel, noSkip, needMark }
  // saveLabel: the text of the save button ("✓ הוספה לסעיף"); noSkip: no "בלי סימון"; needMark: save only after something was marked or cropped.
  async function editOne(file, opts) {
    opts = opts || {};
    let img;
    try { img = await loadImg(file); } catch (e) { return { file }; }
    style();
    const k = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight));
    const W = Math.max(1, Math.round(img.naturalWidth * k)), H = Math.max(1, Math.round(img.naturalHeight * k));
    const el = document.createElement('div'); el.className = 'pm';
    el.innerHTML = `<div class="pm-bar">
        <div class="pm-grp">${TOOLS.map(([t, i, l]) => `<button type="button" data-t="${t}" title="${l}">${i}<span class="pm-l"> ${l}</span></button>`).join('')}</div>
        <span class="pm-sep"></span>
        <div class="pm-grp pm-formark">${COLORS.map((c) => `<button type="button" class="pm-c" data-c="${c}" style="background:${c}" title="צבע"></button>`).join('')}</div>
        <span class="pm-sep pm-formark"></span>
        <div class="pm-grp pm-formark"><button type="button" data-w="1" title="קו דק">דק</button><button type="button" data-w="2" title="קו בינוני">בינוני</button><button type="button" data-w="3" title="קו עבה">עבה</button></div>
        <div class="pm-grp pm-forcrop"><button type="button" class="pm-pri" data-cropok title="חיתוך התמונה לאזור שנבחר (Enter)">✓ אישור חיתוך</button><button type="button" data-cropno title="יציאה בלי לחתוך (Esc)">ביטול חיתוך</button></div>
        <span class="pm-sep"></span>
        <div class="pm-grp"><button type="button" data-undo title="ביטול הפעולה האחרונה (סימון או חיתוך)">↶ בטל</button><button type="button" data-clear title="חזרה לתמונה המקורית, בלי סימונים ובלי חיתוך">🗑 נקה</button></div>
        <span class="pm-cap"></span>
      </div>
      <div class="pm-stage"><canvas></canvas></div>
      <div class="pm-bar pm-bot">
        <div class="pm-grp">${opts.downloadOnly ? '' : `<button type="button" class="pm-pri" data-save>${opts.saveLabel || '✓ שמירה'}</button>`}<button type="button" data-dl title="הורדת התמונה עם הסימון והחיתוך למחשב או לטלפון">⬇ הורדה</button></div>
        <div class="pm-grp">${opts.downloadOnly ? '<button type="button" data-cancel>סגירה</button>' : `${opts.noSkip ? '' : '<button type="button" data-skip title="שמירת התמונה כמו שהיא">בלי סימון</button>'}${opts.many ? '<button type="button" data-all title="כל התמונות שנותרו יישמרו כמו שהן">בלי סימון לכולן</button>' : ''}<button type="button" data-cancel title="לא לשמור את התמונה">ביטול</button>`}</div>
      </div>`;
    document.body.appendChild(el);
    const cv = el.querySelector('canvas');
    const g = cv.getContext('2d');
    // What was done, in order: the markings, and the crops ({ t: 'crop', r }). All in the coordinates of the whole photo,
    // so undoing a crop brings the rest of the photo back with its markings.
    const items = []; let cur = null;
    let tool = 'circle', color = COLORS[0], wl = 2;
    // The part of the photo that is shown and saved: the last crop, or all of it.
    const view = () => { for (let i = items.length - 1; i >= 0; i--) if (items[i].t === 'crop') return items[i].r; return { x: 0, y: 0, w: W, h: H }; };
    const cropped = () => items.some((it) => it.t === 'crop');
    // While cropping: the chosen area, and the drag that changes it.
    let box = null, drag = null, markTool = tool;
    const boxFull = () => { const v = view(); return !box || (box.x <= v.x && box.y <= v.y && box.w >= v.w && box.h >= v.h); };
    const lw = () => Math.max(2, Math.round(Math.max(view().w, view().h) / [0, 260, 150, 90][wl]));
    const paintItem = (it) => {
      g.save(); g.strokeStyle = it.c; g.fillStyle = it.c; g.lineWidth = it.w; g.lineCap = 'round'; g.lineJoin = 'round';
      // A thin dark edge so the marking stays visible on any background.
      g.shadowColor = 'rgba(0,0,0,.45)'; g.shadowBlur = it.w * 0.8;
      const [a, b] = [it.p[0], it.p[it.p.length - 1]];
      g.beginPath();
      if (it.t === 'pen') { g.moveTo(a[0], a[1]); it.p.forEach((q) => g.lineTo(q[0], q[1])); g.stroke(); }
      else if (it.t === 'rect') { g.strokeRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])); }
      else if (it.t === 'circle') {
        const rx = Math.abs(b[0] - a[0]) / 2, ry = Math.abs(b[1] - a[1]) / 2;
        g.ellipse((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, Math.max(1, rx), Math.max(1, ry), 0, 0, Math.PI * 2); g.stroke();
      } else if (it.t === 'arrow') {
        const ang = Math.atan2(b[1] - a[1], b[0] - a[0]); const hl = Math.max(it.w * 4, 18);
        const ex = b[0] - Math.cos(ang) * hl * 0.6, ey = b[1] - Math.sin(ang) * hl * 0.6;
        g.moveTo(a[0], a[1]); g.lineTo(ex, ey); g.stroke();
        g.beginPath(); g.moveTo(b[0], b[1]);
        g.lineTo(b[0] - hl * Math.cos(ang - 0.45), b[1] - hl * Math.sin(ang - 0.45));
        g.lineTo(b[0] - hl * Math.cos(ang + 0.45), b[1] - hl * Math.sin(ang + 0.45));
        g.closePath(); g.fill();
      }
      g.restore();
    };
    // Screen pixels -> photo pixels.
    const unit = () => { const r = cv.getBoundingClientRect(); return r.width ? view().w / r.width : 1; };
    // The handles of the area: [x, y] on it, 0 = left / top, 0.5 = middle, 1 = right / bottom.
    const HANDLES = [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0], [0.5, 1], [0, 0.5], [1, 0.5]];
    const paintBox = () => {
      const v = view(), u = unit(), b = box;
      g.save(); g.fillStyle = 'rgba(0,0,0,.6)'; g.beginPath(); g.rect(v.x, v.y, v.w, v.h); g.rect(b.x, b.y, b.w, b.h); g.fill('evenodd');
      g.strokeStyle = 'rgba(255,255,255,.45)'; g.lineWidth = u; g.beginPath();
      [1 / 3, 2 / 3].forEach((t) => { g.moveTo(b.x + b.w * t, b.y); g.lineTo(b.x + b.w * t, b.y + b.h); g.moveTo(b.x, b.y + b.h * t); g.lineTo(b.x + b.w, b.y + b.h * t); });
      g.stroke();
      g.strokeStyle = '#fff'; g.lineWidth = 2 * u; g.strokeRect(b.x + u, b.y + u, Math.max(1, b.w - 2 * u), Math.max(1, b.h - 2 * u));
      g.fillStyle = '#fff'; g.strokeStyle = '#1e88e5';
      const s = 12 * u;
      // Kept inside the photo, so the handles at its edges are seen whole.
      HANDLES.forEach(([hx, hy]) => {
        const x = Math.min(Math.max(b.x + b.w * hx - s / 2, v.x + u), v.x + v.w - s - u), y = Math.min(Math.max(b.y + b.h * hy - s / 2, v.y + u), v.y + v.h - s - u);
        g.fillRect(x, y, s, s); g.strokeRect(x, y, s, s);
      });
      g.restore();
    };
    const paint = (clean) => {
      const v = view();
      if (cv.width !== v.w || cv.height !== v.h) { cv.width = v.w; cv.height = v.h; }
      g.setTransform(1, 0, 0, 1, -v.x, -v.y);
      g.fillStyle = '#fff'; g.fillRect(v.x, v.y, v.w, v.h); g.drawImage(img, 0, 0, W, H);
      items.forEach((it) => { if (it.t !== 'crop') paintItem(it); }); if (cur) paintItem(cur);
      if (box && !clean) paintBox();
    };
    const cap = (t) => { el.querySelector('.pm-cap').textContent = (opts.caption ? opts.caption + ' · ' : '') + t; };
    const sync = () => {
      el.classList.toggle('pm-cropping', tool === 'crop');
      el.querySelector('[data-cropok]').disabled = boxFull();
      cap(tool === 'crop' ? 'גררו על התמונה כדי לבחור את האזור שיישאר' : 'סמנו על התמונה כדי להדגיש, או חתכו אותה ב-✂️');
      el.querySelectorAll('[data-t]').forEach((b) => b.classList.toggle('on', b.dataset.t === tool));
      el.querySelectorAll('[data-c]').forEach((b) => b.classList.toggle('on', b.dataset.c === color));
      el.querySelectorAll('[data-w]').forEach((b) => b.classList.toggle('on', Number(b.dataset.w) === wl));
    };
    const pt = (e) => { const r = cv.getBoundingClientRect(); const v = view(); return [v.x + (e.clientX - r.left) * v.w / r.width, v.y + (e.clientY - r.top) * v.h / r.height]; };
    const setTool = (t) => {
      if (t === 'crop') { if (tool !== 'crop') markTool = tool; box = { ...view() }; } else box = null;
      tool = t; drag = null; cv.style.cursor = ''; sync(); paint();
    };
    // Cuts the photo to the chosen area and goes back to the marking tool.
    const applyCrop = () => {
      if (boxFull()) return;
      const x = Math.round(box.x), y = Math.round(box.y);
      items.push({ t: 'crop', r: { x, y, w: Math.max(1, Math.round(box.x + box.w) - x), h: Math.max(1, Math.round(box.y + box.h) - y) } });
      setTool(markTool);
    };
    // What a press at q does: moves a handle, moves the area, or (outside it, or when it is the whole photo) starts a new one.
    const hit = (q, touch) => {
      const R = (touch ? 24 : 12) * unit();
      const h = HANDLES.find(([hx, hy]) => Math.abs(q[0] - box.x - box.w * hx) <= R && Math.abs(q[1] - box.y - box.h * hy) <= R);
      if (h) return { h };
      if (!boxFull() && q[0] > box.x && q[0] < box.x + box.w && q[1] > box.y && q[1] < box.y + box.h) return { move: true };
      return { h: [1, 1], fresh: true };
    };
    const cropDown = (e) => { const q = pt(e); drag = { ...hit(q, e.pointerType === 'touch'), q, b: { ...box } }; };
    const cropMove = (e) => {
      const v = view(), q = pt(e);
      if (!drag) { if (e.pointerType !== 'touch') { const t = hit(q); cv.style.cursor = t.fresh ? 'crosshair' : t.move ? 'move' : t.h[0] === 0.5 ? 'ns-resize' : t.h[1] === 0.5 ? 'ew-resize' : t.h[0] === t.h[1] ? 'nwse-resize' : 'nesw-resize'; } return; }
      const lim = (n, a, b) => Math.min(Math.max(n, a), b);
      const b = drag.b, dx = q[0] - drag.q[0], dy = q[1] - drag.q[1];
      if (drag.move) box = { x: lim(b.x + dx, v.x, v.x + v.w - b.w), y: lim(b.y + dy, v.y, v.y + v.h - b.h), w: b.w, h: b.h };
      else {
        // One side stays, the other follows the pointer (also past it, to the other direction).
        const side = (h, from, size, start, d, lo, hi) => {
          if (h === 0.5) return [from, size];
          const fix = drag.fresh ? start : h ? from : from + size;
          const to = lim(drag.fresh ? start + d : (h ? from + size : from) + d, lo, hi);
          return [Math.min(fix, to), Math.abs(to - fix)];
        };
        const [x, w] = side(drag.h[0], b.x, b.w, lim(drag.q[0], v.x, v.x + v.w), dx, v.x, v.x + v.w);
        const [y, h] = side(drag.h[1], b.y, b.h, lim(drag.q[1], v.y, v.y + v.h), dy, v.y, v.y + v.h);
        box = { x, y, w, h };
      }
      paint();
    };
    const cropEnd = () => {
      if (!drag) return;
      // A tap, or an area too small to be meant: back to the one before.
      const min = 16 * unit(); if (box.w < min || box.h < min) box = drag.b;
      drag = null; sync(); paint();
    };
    const undo = () => {
      if (tool === 'crop' && !boxFull()) { setTool('crop'); return; }
      items.pop(); if (tool === 'crop') setTool('crop'); else paint();
    };
    cv.addEventListener('pointerdown', (e) => { e.preventDefault(); cv.setPointerCapture(e.pointerId); if (box) { cropDown(e); return; } cur = { t: tool, c: color, w: lw(), p: [pt(e)] }; paint(); });
    cv.addEventListener('pointermove', (e) => { if (box) { cropMove(e); return; } if (!cur) return; const q = pt(e); if (cur.t === 'pen') cur.p.push(q); else cur.p[1] = q; paint(); });
    const end = () => {
      if (box) { cropEnd(); return; }
      if (!cur) return;
      const a = cur.p[0], b = cur.p[cur.p.length - 1];
      // A tap with no drag: a shape of a default size around the point.
      if (cur.t !== 'pen' && Math.hypot(b[0] - a[0], b[1] - a[1]) < 8) { const s = Math.max(view().w, view().h) / 12; cur.p = cur.t === 'arrow' ? [[a[0] + s, a[1] + s], a] : [[a[0] - s, a[1] - s], [a[0] + s, a[1] + s]]; }
      items.push(cur); cur = null; paint();
    };
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
    el.querySelectorAll('[data-t]').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.t)));
    el.querySelectorAll('[data-c]').forEach((b) => b.addEventListener('click', () => { color = b.dataset.c; sync(); }));
    el.querySelectorAll('[data-w]').forEach((b) => b.addEventListener('click', () => { wl = Number(b.dataset.w); sync(); }));
    el.querySelector('[data-undo]').addEventListener('click', undo);
    el.querySelector('[data-clear]').addEventListener('click', () => { items.length = 0; setTool(tool); });
    el.querySelector('[data-cropok]').addEventListener('click', applyCrop);
    el.querySelector('[data-cropno]').addEventListener('click', () => setTool(markTool));
    // The frame and its handles keep their size on the screen.
    const onSize = () => { if (box) paint(); }; window.addEventListener('resize', onSize);
    // An area that was chosen and not confirmed yet is cropped too: what is saved is what was chosen.
    const blob = () => new Promise((res) => { if (box) applyCrop(); paint(true); cv.toBlob((b) => { paint(); res(b); }, 'image/jpeg', 0.9); });
    const outName = () => baseName(file.name) + (items.some((it) => it.t !== 'crop') ? '-סימון' : cropped() ? '-חיתוך' : '') + '.jpg';
    sync(); paint();
    return new Promise((resolve) => {
      const key = (e) => {
        if (e.key === 'Escape') { e.stopPropagation(); if (box) setTool(markTool); else done({ cancel: true }); }
        else if (e.key === 'Enter' && box && !boxFull()) { e.preventDefault(); e.stopPropagation(); applyCrop(); }
        else if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); undo(); }
      };
      const done = (r) => { document.removeEventListener('keydown', key, true); window.removeEventListener('resize', onSize); el.remove(); URL.revokeObjectURL(img.src); resolve(r); };
      document.addEventListener('keydown', key, true);
      el.querySelector('[data-dl]').addEventListener('click', async () => { const b = await blob(); if (b) download(b, file.name ? outName() : 'תמונה-' + stamp() + '.jpg'); });
      const q = (s, f) => { const b = el.querySelector(s); if (b) b.addEventListener('click', f); };
      q('[data-cancel]', () => done({ cancel: true }));
      q('[data-skip]', () => done({ skip: true, file }));
      q('[data-all]', () => done({ all: true, file }));
      q('[data-save]', async () => {
        if (box) applyCrop();
        if (!items.length && opts.needMark) { cap('סמנו משהו על התמונה או חתכו אותה לפני השמירה'); return; }
        if (!items.length) return done({ file });
        const b = await blob(); if (!b) return done({ file });
        // Keep the original's time, so the photo is filed under the day it was taken.
        done({ cropped: cropped(), file: new File([b], outName(), { type: 'image/jpeg', lastModified: file.lastModified || Date.now() }) });
      });
    });
  }

  // A copy of the photo in memory. On Android the chosen file is only a pointer to the photo in the phone's storage,
  // and Chrome refuses to send it once the phone has touched that photo (a photo just taken is still being written, the
  // gallery updates it, or it comes from the cloud): the upload then fails as if there were no connection. Read
  // right away, the photo can be sent at any later time.
  // Some Android pickers hand a photo without its type: Drive then keeps it as a plain file and it does not show in the gallery.
  const imgType = (n) => { const x = (/\.(\w+)$/.exec(n || '') || [])[1]; return { png: 'image/png', webp: 'image/webp', gif: 'image/gif', heic: 'image/heic', heif: 'image/heif' }[(x || '').toLowerCase()] || 'image/jpeg'; };
  async function inMemory(f) {
    if (!f || f.__pmMem || typeof f.arrayBuffer !== 'function') return f;
    const c = new File([await f.arrayBuffer()], f.name || 'photo.jpg', { type: f.type || imgType(f.name), lastModified: f.lastModified || Date.now() });
    c.__pmMem = true; return c;
  }
  const allInMemory = (files) => Promise.all(Array.from(files || []).map((f) => inMemory(f).catch(() => f)));

  // Photos through the editor one by one. Returns the files to save (marked or original); a cancelled photo is left out.
  async function markupFiles(files) {
    const out = []; let rest = false;
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      if (rest || !/^image\//.test(f.type || 'image/')) { out.push(f); continue; }
      const r = await editOne(f, { caption: files.length > 1 ? `תמונה ${i + 1} מתוך ${files.length}` : '', many: files.length - i > 1 });
      if (r.cancel) continue;
      if (r.all) rest = true;
      out.push(r.file);
    }
    return out;
  }

  // Any image <input type="file"> of the page: the editor opens before the page's own handler gets the files.
  // The handler then gets the marked files in place of the originals.
  // Whether this browser can put other files into a file input (older Safari on the iPhone cannot). When it cannot,
  // the photos go to the page as they are, without the editor, instead of being held back.
  let swap = null;
  const canSwap = () => {
    if (swap !== null) return swap;
    try { const dt = new DataTransfer(); dt.items.add(new File(['x'], 'x.txt', { type: 'text/plain' })); swap = dt.files.length === 1; } catch (x) { swap = false; }
    return swap;
  };
  const SKIP = (inp) => inp.id === 'logoFile' || inp.hasAttribute('data-nomark');
  async function intercept(e) {
    const inp = e.target;
    if (!(inp instanceof HTMLInputElement) || inp.type !== 'file' || !/image/.test(inp.accept || '') || SKIP(inp)) return;
    if (inp.__pmPass) { inp.__pmPass = false; return; }
    const files = Array.from(inp.files || []); if (!files.length || !canSwap()) return;
    e.stopImmediatePropagation();
    const mem = await allInMemory(files);
    let out = mem;
    try { out = await markupFiles(mem); } catch (x) { out = mem; }
    if (!out.length) { inp.value = ''; return; }
    // The page's handler gets the files in any case: the marked ones, or the originals when they cannot be swapped.
    try { const dt = new DataTransfer(); out.forEach((f) => dt.items.add(f)); inp.files = dt.files; } catch (x) { /* the originals stay */ }
    inp.__pmPass = true;
    try { inp.dispatchEvent(new Event('change', { bubbles: true })); } finally { inp.__pmPass = false; }
  }
  // Capture on window: before any handler on the input itself or its parents.
  window.addEventListener('change', intercept, true);

  // A photo that is not attached to the page (an input made in code): the same, by hand.
  window.photoMarkup = { files: async (files) => markupFiles(await allInMemory(files)), edit: editOne, intercept, inMemory: allInMemory };
})();
