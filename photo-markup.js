// Marking a photo before it is saved: a pen, a circle, a rectangle or an arrow over the photo, then save or download.
// Every image picker of the app (camera or gallery) goes through it: the marked photo replaces the original.
(function () {
  const COLORS = ['#e53935', '#ffd600', '#43a047', '#1e88e5', '#ffffff', '#111111'];
  const TOOLS = [['pen', '✏️', 'עט'], ['circle', '⭕', 'עיגול'], ['rect', '⬜', 'ריבוע'], ['arrow', '➜', 'חץ']];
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

  // One photo in the editor. Resolves to { file } (marked, or the original when nothing was drawn), { skip: true }
  // (keep the original), { all: true } (keep this and all the next ones as they are) or { cancel: true }.
  // opts: { caption, many, downloadOnly, saveLabel, noSkip, needMark }
  // saveLabel: the text of the save button ("✓ הוספה לסעיף"); noSkip: no "בלי סימון"; needMark: save only after something was marked.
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
        <div class="pm-grp">${COLORS.map((c) => `<button type="button" class="pm-c" data-c="${c}" style="background:${c}" title="צבע"></button>`).join('')}</div>
        <span class="pm-sep"></span>
        <div class="pm-grp"><button type="button" data-w="1" title="קו דק">דק</button><button type="button" data-w="2" title="קו בינוני">בינוני</button><button type="button" data-w="3" title="קו עבה">עבה</button></div>
        <span class="pm-sep"></span>
        <div class="pm-grp"><button type="button" data-undo title="ביטול הסימון האחרון">↶ בטל</button><button type="button" data-clear title="מחיקת כל הסימונים">🗑 נקה</button></div>
        <span class="pm-cap"></span>
      </div>
      <div class="pm-stage"><canvas></canvas></div>
      <div class="pm-bar pm-bot">
        <div class="pm-grp">${opts.downloadOnly ? '' : `<button type="button" class="pm-pri" data-save>${opts.saveLabel || '✓ שמירה'}</button>`}<button type="button" data-dl title="הורדת התמונה עם הסימון למחשב או לטלפון">⬇ הורדה</button></div>
        <div class="pm-grp">${opts.downloadOnly ? '<button type="button" data-cancel>סגירה</button>' : `${opts.noSkip ? '' : '<button type="button" data-skip title="שמירת התמונה כמו שהיא">בלי סימון</button>'}${opts.many ? '<button type="button" data-all title="כל התמונות שנותרו יישמרו כמו שהן">בלי סימון לכולן</button>' : ''}<button type="button" data-cancel title="לא לשמור את התמונה">ביטול</button>`}</div>
      </div>`;
    document.body.appendChild(el);
    el.querySelector('.pm-cap').textContent = (opts.caption ? opts.caption + ' · ' : '') + 'סמנו על התמונה כדי להדגיש';
    const cv = el.querySelector('canvas'); cv.width = W; cv.height = H;
    const g = cv.getContext('2d');
    const items = []; let cur = null;
    let tool = 'circle', color = COLORS[0], wl = 2;
    const lw = () => Math.max(2, Math.round(Math.max(W, H) / [0, 260, 150, 90][wl]));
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
    const paint = () => { g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.drawImage(img, 0, 0, W, H); items.forEach(paintItem); if (cur) paintItem(cur); };
    const sync = () => {
      el.querySelectorAll('[data-t]').forEach((b) => b.classList.toggle('on', b.dataset.t === tool));
      el.querySelectorAll('[data-c]').forEach((b) => b.classList.toggle('on', b.dataset.c === color));
      el.querySelectorAll('[data-w]').forEach((b) => b.classList.toggle('on', Number(b.dataset.w) === wl));
    };
    const pt = (e) => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * W / r.width, (e.clientY - r.top) * H / r.height]; };
    cv.addEventListener('pointerdown', (e) => { e.preventDefault(); cv.setPointerCapture(e.pointerId); cur = { t: tool, c: color, w: lw(), p: [pt(e)] }; paint(); });
    cv.addEventListener('pointermove', (e) => { if (!cur) return; const q = pt(e); if (cur.t === 'pen') cur.p.push(q); else cur.p[1] = q; paint(); });
    const end = () => {
      if (!cur) return;
      const a = cur.p[0], b = cur.p[cur.p.length - 1];
      // A tap with no drag: a shape of a default size around the point.
      if (cur.t !== 'pen' && Math.hypot(b[0] - a[0], b[1] - a[1]) < 8) { const s = Math.max(W, H) / 12; cur.p = cur.t === 'arrow' ? [[a[0] + s, a[1] + s], a] : [[a[0] - s, a[1] - s], [a[0] + s, a[1] + s]]; }
      items.push(cur); cur = null; paint();
    };
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
    el.querySelectorAll('[data-t]').forEach((b) => b.addEventListener('click', () => { tool = b.dataset.t; sync(); }));
    el.querySelectorAll('[data-c]').forEach((b) => b.addEventListener('click', () => { color = b.dataset.c; sync(); }));
    el.querySelectorAll('[data-w]').forEach((b) => b.addEventListener('click', () => { wl = Number(b.dataset.w); sync(); }));
    el.querySelector('[data-undo]').addEventListener('click', () => { items.pop(); paint(); });
    el.querySelector('[data-clear]').addEventListener('click', () => { items.length = 0; paint(); });
    const blob = () => new Promise((res) => cv.toBlob((b) => res(b), 'image/jpeg', 0.9));
    const outName = () => baseName(file.name) + (items.length ? '-סימון' : '') + '.jpg';
    sync(); paint();
    return new Promise((resolve) => {
      const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done({ cancel: true }); } else if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); items.pop(); paint(); } };
      const done = (r) => { document.removeEventListener('keydown', key, true); el.remove(); URL.revokeObjectURL(img.src); resolve(r); };
      document.addEventListener('keydown', key, true);
      el.querySelector('[data-dl]').addEventListener('click', async () => { const b = await blob(); if (b) download(b, file.name ? outName() : 'תמונה-' + stamp() + '.jpg'); });
      const q = (s, f) => { const b = el.querySelector(s); if (b) b.addEventListener('click', f); };
      q('[data-cancel]', () => done({ cancel: true }));
      q('[data-skip]', () => done({ skip: true, file }));
      q('[data-all]', () => done({ all: true, file }));
      q('[data-save]', async () => {
        if (!items.length && opts.needMark) { el.querySelector('.pm-cap').textContent = 'סמנו משהו על התמונה לפני ההוספה'; return; }
        if (!items.length) return done({ file });
        const b = await blob(); if (!b) return done({ file });
        // Keep the original's time, so the photo is filed under the day it was taken.
        done({ file: new File([b], outName(), { type: 'image/jpeg', lastModified: file.lastModified || Date.now() }) });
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
