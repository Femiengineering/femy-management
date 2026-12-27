// פמי הנדסה - עריכה משותפת בלייב: כמה משתמשים עורכים יחד אותו דוח או סיכום, וכל אחד רואה מיד מה שהאחרים כותבים.
// No page here: the merge of two users' changes, and the connection between the open editors. The editors themselves
// (index.html, "Live editing") give and take the document as a snapshot:
//   { f: { field: text }, l: { list: { o: [row id, in order], r: { row id: { key: text } } } } }   (empty texts are left out)
//
// Two ways to connect, chosen by whether the server (worker/) offers live rooms (GET /live/status):
//   server  A WebSocket room per document. The room keeps the document and a version number, and takes a change only
//           when it was made on its latest version. An editor whose change is refused has already received the other's
//           change: it merges its own on top and sends again. Everyone therefore ends with the same document.
//   drive   While the server has no rooms: every device writes what it has open to a file of its own
//           ("live-<device>.json" in the shared folder), and reads the others' files every 2 seconds.
(function (root) {
  'use strict';

  // ---------- Merging texts ----------
  // The way from text a to text b: which characters of a are deleted, and what is inserted before each place in a.
  function script(a, b) {
    const del = new Uint8Array(a.length), ins = new Map();
    const hunk = (as, ae, bs, be) => { // a[as..ae) -> b[bs..be), only the part that differs
      while (as < ae && bs < be && a[as] === b[bs]) { as++; bs++; }
      while (as < ae && bs < be && a[ae - 1] === b[be - 1]) { ae--; be--; }
      for (let i = as; i < ae; i++) del[i] = 1;
      if (be > bs) ins.set(as, (ins.get(as) || '') + b.slice(bs, be));
    };
    let p = 0; while (p < a.length && p < b.length && a[p] === b[p]) p++;
    let q = 0; while (q < a.length - p && q < b.length - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q++;
    const cut = (s) => s.match(/\s|[^\s]+/g) || [];
    const A = cut(a.slice(p, a.length - q)), B = cut(b.slice(p, b.length - q)), n = A.length, m = B.length;
    if (!n || !m || n * m > 400000) { hunk(p, a.length - q, p, b.length - q); return { del, ins }; }
    // The longest common run of words between the two (in between them are the changes).
    const w = m + 1, T = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) T[i * w + j] = A[i] === B[j] ? T[(i + 1) * w + j + 1] + 1 : Math.max(T[(i + 1) * w + j], T[i * w + j + 1]);
    let i = 0, j = 0, x = p, y = p, sx = p, sy = p;
    while (i < n && j < m) {
      if (A[i] === B[j]) { hunk(sx, x, sy, y); x += A[i++].length; y += B[j++].length; sx = x; sy = y; }
      else if (T[(i + 1) * w + j] >= T[i * w + j + 1]) x += A[i++].length;
      else y += B[j++].length;
    }
    hunk(sx, a.length - q, sy, b.length - q);
    return { del, ins };
  }
  // Both users' changes on the same text. Written at the same place: both stay, the first one's before.
  // o.grown: one of the two may be an earlier state of the other's typing, and is then not written twice.
  function mergeText(base, mine, theirs, o) {
    if (mine === theirs || theirs === base) return mine;
    if (mine === base) return theirs;
    const M = script(base, mine), T = script(base, theirs); let out = '';
    for (let i = 0; i <= base.length; i++) {
      const x = M.ins.get(i) || '', y = T.ins.get(i) || '';
      if (x === y) out += x;
      else if (o && o.grown && x && y && (x.startsWith(y) || y.startsWith(x))) out += x.length > y.length ? x : y;
      else out += o && o.mineFirst ? x + y : y + x;
      if (i < base.length && !M.del[i] && !T.del[i]) out += base[i];
    }
    return out;
  }
  // Where a place in text a is after a became b (the cursor of a user while another user's change comes in).
  function mapPos(a, b, pos) {
    if (a === b) return pos;
    const s = script(a, b); let out = 0;
    for (let i = 0; i < pos; i++) { out += (s.ins.get(i) || '').length; if (!s.del[i]) out++; }
    return Math.min(out, b.length);
  }

  // ---------- Merging documents ----------
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o || {}, k);
  const val = (o, k) => (has(o, k) && o[k] != null ? String(o[k]) : '');
  const copy = (v) => JSON.parse(JSON.stringify(v));
  const keysOf = (...os) => Array.from(new Set([].concat(...os.map((o) => Object.keys(o || {})))));
  // Three versions of an order (ids): the changes of both. Moved by both: `win` decides.
  function mergeOrder(b, m, t, keep, mineWins) {
    const inAll = new Set(b.filter((x) => m.includes(x) && t.includes(x)));
    const seq = (l) => l.filter((x) => inAll.has(x)).join('\n');
    const mMoved = seq(m) !== seq(b), tMoved = seq(t) !== seq(b);
    const [lead, other] = mMoved && (!tMoved || mineWins) ? [m, t] : [t, m];
    const out = lead.filter(keep);
    other.forEach((id, i) => {
      if (!keep(id) || out.includes(id)) return;
      let at = 0; for (let k = i - 1; k >= 0; k--) { const j = out.indexOf(other[k]); if (j >= 0) { at = j + 1; break; } }
      out.splice(at, 0, id);
    });
    return out;
  }
  // o.kind(key, list): 'text' (merged inside), 'ids' (ids with commas, merged as a list) or 'atom' (one of the two).
  function mergeVal(b, m, t, kind, o) {
    if (m === t || t === b) return m;
    if (m === b) return t;
    if (kind === 'text') return mergeText(b, m, t, o);
    if (kind === 'ids') {
      const cut = (s) => s.split(',').map((x) => x.trim()).filter(Boolean), B = cut(b), M = cut(m), T = cut(t);
      return mergeOrder(B, M, T, (x) => (M.includes(x) && T.includes(x)) || !B.includes(x), o.mineWins).join(',');
    }
    return o.mineWins ? m : t;
  }
  function mergeMap(b, m, t, kind, o) {
    const out = {};
    keysOf(b, m, t).forEach((k) => { const v = mergeVal(val(b, k), val(m, k), val(t, k), kind(k), o); if (v) out[k] = v; });
    return out;
  }
  const same = (a, b) => keysOf(a, b).every((k) => val(a, k) === val(b, k));
  const listOf = (s, n) => (s && s.l && s.l[n]) || { o: [], r: {} };
  function merge(base, mine, theirs, opts) {
    const o = Object.assign({ kind: () => 'text', mineWins: true }, opts);
    const out = { f: mergeMap(base.f, mine.f, theirs.f, (k) => o.kind(k, ''), o), l: {} };
    keysOf(base.l, mine.l, theirs.l).forEach((n) => {
      const B = listOf(base, n), M = listOf(mine, n), T = listOf(theirs, n);
      // A row deleted by one user stays only when the other one wrote in it meanwhile.
      const keep = (id) => (has(M.r, id) ? has(T.r, id) || !has(B.r, id) || !same(M.r[id], B.r[id]) : has(T.r, id) && (!has(B.r, id) || !same(T.r[id], B.r[id])));
      const L = { o: mergeOrder(B.o, M.o, T.o, keep, o.mineWins), r: {} };
      L.o.forEach((id) => { L.r[id] = !has(M.r, id) ? copy(T.r[id]) : !has(T.r, id) ? copy(M.r[id]) : mergeMap(B.r[id], M.r[id], T.r[id], (k) => o.kind(k, n), o); });
      out.l[n] = L;
    });
    return out;
  }
  // What changed from a to b, as a small message; null when nothing did. An empty text means it was taken off,
  // null a row that was deleted. apply() puts it on a copy of a.
  function diff(a, b) {
    const map = (x, y) => { const d = {}; let any = false; keysOf(x, y).forEach((k) => { if (val(x, k) !== val(y, k)) { d[k] = val(y, k); any = true; } }); return any ? d : null; };
    const out = {}; let any = false;
    const f = map(a.f, b.f); if (f) { out.f = f; any = true; }
    keysOf(a.l, b.l).forEach((n) => {
      const A = listOf(a, n), B = listOf(b, n), d = {}, r = {}; let some = false;
      if (A.o.join('\n') !== B.o.join('\n')) { d.o = B.o; some = true; }
      keysOf(A.r, B.r).forEach((id) => {
        if (!has(B.r, id)) { r[id] = null; some = true; return; }
        const x = has(A.r, id) ? map(A.r[id], B.r[id]) : Object.assign({}, B.r[id]);
        if (x) { r[id] = x; some = true; }
      });
      if (some) { d.r = r; (out.l = out.l || {})[n] = d; any = true; }
    });
    return any ? out : null;
  }
  function apply(a, d) {
    const out = copy(a); out.f = out.f || {}; out.l = out.l || {};
    const put = (o, x) => Object.keys(x || {}).forEach((k) => { if (val(x, k)) o[k] = String(x[k]); else delete o[k]; });
    put(out.f, d.f);
    Object.keys(d.l || {}).forEach((n) => {
      const L = out.l[n] = out.l[n] || { o: [], r: {} }, x = d.l[n];
      Object.keys(x.r || {}).forEach((id) => { if (x.r[id] === null) delete L.r[id]; else put(L.r[id] = L.r[id] || {}, x.r[id]); });
      if (x.o) L.o = x.o.slice();
      L.o = L.o.filter((id) => has(L.r, id));
    });
    return out;
  }
  // What comes from another device is put into the page: only plain texts, under plain names.
  function clean(s) {
    const id = (x) => /^[\w.:-]{1,80}$/.test(x) && x !== '__proto__', out = { f: {}, l: {} };
    Object.keys((s && s.f) || {}).forEach((k) => { if (k !== '__proto__' && k.length < 400 && val(s.f, k)) out.f[k] = val(s.f, k); });
    Object.keys((s && s.l) || {}).filter(id).forEach((n) => {
      const L = s.l[n] || {}, r = {};
      Object.keys(L.r || {}).filter(id).forEach((i) => { r[i] = {}; Object.keys(L.r[i] || {}).filter(id).forEach((k) => { if (val(L.r[i], k)) r[i][k] = val(L.r[i], k); }); });
      out.l[n] = { o: Array.from(new Set((L.o || []).map(String))).filter((i) => has(r, i)), r };
      Object.keys(r).forEach((i) => { if (!out.l[n].o.includes(i)) out.l[n].o.push(i); });
    });
    return out;
  }
  const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-3);

  // ---------- An open editor, shared with the others who have the same document open ----------
  // o: { room, name, at (when the saved document was last changed), fresh (an empty room starts from this editor's copy), take(), put(snapshot, was), kind, hold() (not now:
  //      a menu is open...), alive(), cursor() -> where the user is, peers(list), gone() (the document was deleted), link }
  // link: 'server' { url, key } or 'drive' { store, dev }
  function open(o) {
    const S = { room: o.room, peers: [], ready: false, closed: false, merged: 0 };
    S.base = o.take(); // the document as last agreed with the others
    const merged = (m) => { const was = o.take(); if (!diff(was, m)) return; S.merged++; o.put(m, was); };
    S.show = (list) => { const s = JSON.stringify(list); if (s === S.shown) return; S.shown = s; S.peers = list; o.peers(list); };
    const link = (o.link.url ? serverLink : driveLink)(o, S, merged);
    S.tick = () => { if (S.closed) return; if (o.alive && !o.alive()) { S.close(); return; } link.tick(); };
    let soon = null, dropped = false;
    S.touch = () => { if (S.closed || soon) return; soon = setTimeout(() => { soon = null; S.tick(); }, S.peers.length ? 120 : 1000); };
    const every = setInterval(S.tick, 700);
    // The first of those who have it open does what only one of them should (writing rows into the client's file).
    S.leader = () => !S.peers.some((p) => p.first);
    S.remove = () => { if (dropped) return; link.remove(); S.close(); };
    S.close = () => {
      if (S.closed) return;
      S.closed = true; clearInterval(every); clearTimeout(soon);
      // What was typed in the last moment, only while the page still shows this document. The connection itself ends
      // a moment later: deleting a document closes its window first, and the others still have to be told.
      if (!o.alive || o.alive()) link.flush();
      setTimeout(() => { dropped = true; link.close(); }, 0);
      S.peers = []; o.peers([]);
    };
    return S;
  }

  function serverLink(o, S, merged) {
    let ws = null, v = 0, epoch = '', remote = S.base, sent = null, me = 0, conns = [], tries = 0, timer = null, beat = null, heard = 0, cur = '';
    const say = (m) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); };
    const show = () => S.show(conns.filter((c) => c.n !== me).map((c) => ({ id: String(c.n), n: c.n, name: c.name, at: c.at || '', first: c.n < me })));
    // The others' changes into the editor, unless it is in the middle of something.
    const take = () => {
      if (S.base === remote || (o.hold && o.hold())) return S.base === remote;
      const m = merge(S.base, o.take(), remote, { kind: o.kind, mineWins: true });
      S.base = remote; merged(m);
      return true;
    };
    const tick = () => {
      if (!S.ready || !take()) return;
      const at = o.cursor ? o.cursor() : ''; if (at !== cur) { cur = at; say({ t: 'at', at }); }
      if (sent) return;
      const now = o.take(), d = diff(S.base, now); if (!d) return;
      sent = now; say({ t: 'set', v, d });
    };
    const on = (m) => {
      if (m.t === 'state') {
        me = m.you; v = m.v; epoch = m.epoch; remote = clean(m.s); sent = null; S.ready = true; tries = 0; cur = '';
        conns = m.peers || []; show(); tick();
      } else if (m.t === 'set') {
        if (m.v !== v + 1) { ws.close(); return; } // something was missed: join again
        v = m.v; remote = clean(apply(remote, m.d)); tick();
      } else if (m.t === 'ok') {
        const s = sent; sent = null; v = m.v; if (!s) return;
        // Accepted: nobody changed anything in between, so the agreed document is what was sent.
        S.base = remote = s; tick();
      } else if (m.t === 'no') { sent = null; tick(); }
      else if (m.t === 'peers') { conns = m.peers || []; show(); }
      else if (m.t === 'gone') o.gone && o.gone(m.name);
    };
    const join = () => {
      if (S.closed) return;
      try { ws = new WebSocket(o.link.url + '?room=' + encodeURIComponent(o.room), ['femy-live', o.link.key]); } catch (e) { return; }
      const w = ws; heard = Date.now();
      w.onopen = () => say({ t: 'join', name: o.name, at: o.at || '', fresh: !!o.fresh, epoch, v, s: epoch ? S.base : o.take() });
      w.onmessage = (e) => { if (w !== ws || S.closed) return; heard = Date.now(); if (e.data === 'pong') return; let m; try { m = JSON.parse(e.data); } catch (x) { return; } on(m); };
      w.onclose = () => { if (w !== ws || S.closed) return; ws = null; S.ready = false; sent = null; conns = []; show(); clearTimeout(timer); timer = setTimeout(join, Math.min(30000, 700 * Math.pow(2, tries++))); };
    };
    beat = setInterval(() => { if (!ws || ws.readyState !== 1) return; if (Date.now() - heard > 50000) { const w = ws; w.close(); w.onclose(); return; } ws.send('ping'); }, 20000);
    join();
    return {
      tick,
      remove: () => say({ t: 'gone' }),
      flush: () => { if (S.ready && !sent && S.base === remote) { const d = diff(S.base, o.take()); if (d) say({ t: 'set', v, d }); } },
      close: () => {
        clearInterval(beat); clearTimeout(timer);
        const w = ws; ws = null; if (w) { w.onclose = null; try { w.close(1000); } catch (e) { /* closed already */ } }
      },
    };
  }

  // ---------- Through files in Drive ----------
  // One file per device, with every document open on it: { name, rooms: { room: { id, born, at, lv, s, cur, left, gone } } }.
  // lv counts the changes each editor made that the snapshot includes ({ editor: number }), so two snapshots
  // are compared with the last one both know, and nobody's writing goes over another's.
  const hubs = new WeakMap(); // store -> the device's file and the others'
  function hubOf(store, dev) {
    let H = hubs.get(store); if (H) return H;
    H = { rooms: {}, links: new Set(), files: new Map(), dirty: false, busy: false, name: '', skew: 0, wrote: 0, polled: 0 };
    const mine = 'live-' + dev + '.json';
    const write = async () => {
      H.dirty = false; H.wrote = Date.now();
      const now = Date.now(); Object.keys(H.rooms).forEach((r) => { if (H.rooms[r].left && now - H.rooms[r].left > 60000) delete H.rooms[r]; });
      try { const f = await store.write(mine, JSON.stringify({ v: 1, name: H.name, rooms: H.rooms })); if (f && f.modifiedTime) H.skew = Date.parse(f.modifiedTime) - Date.now(); }
      catch (e) { H.dirty = true; throw e; }
    };
    const poll = async () => {
      H.polled = Date.now();
      const list = await store.list('live-', new Date(Date.now() + H.skew - 150000).toISOString());
      const on = new Set();
      for (const f of list) {
        if (f.name === mine) continue;
        on.add(f.id); const was = H.files.get(f.id);
        if (was && was.mod === f.modifiedTime) continue;
        try { const j = JSON.parse(await store.read(f.id)); H.files.set(f.id, { mod: f.modifiedTime, name: String(j.name || ''), rooms: j.rooms || {} }); } catch (e) { /* in the middle of being written: next time */ }
      }
      Array.from(H.files.keys()).forEach((id) => { if (!on.has(id)) H.files.delete(id); });
      H.links.forEach((l) => l.look(H.files));
    };
    H.run = async (now) => {
      if (H.busy) { if (now) H.again = true; return; }
      const near = Array.from(H.links).some((l) => l.near());
      const doPoll = H.links.size && Date.now() - H.polled > (near ? 1700 : 5000);
      const doWrite = now || (H.dirty && Date.now() - H.wrote > (near ? 1000 : 3000)) || (H.links.size && Date.now() - H.wrote > 45000);
      if (!doPoll && !doWrite) return;
      H.busy = true;
      try { if (doPoll) await poll(); if (doWrite || H.dirty && near) await write(); } catch (e) { H.polled = H.wrote = Date.now() + 5000; }
      H.busy = false; if (H.again) { H.again = false; H.run(true); }
    };
    setInterval(() => { if (H.links.size) H.run(); }, 400);
    hubs.set(store, H); return H;
  }
  const lvLe = (a, b) => Object.keys(a).every((k) => a[k] <= (b[k] || 0));
  function driveLink(o, S, merged) {
    const H = hubOf(o.link.store, o.link.dev), id = o.link.dev + '-' + rid(), born = Date.now() + H.skew;
    H.name = o.name;
    let lv = {}, last = S.base, first = true, files = null, seen = {}, cur = '', known = new Set();
    let hist = [{ lv: {}, s: S.base }]; // the documents this editor had, the newest last
    const keep = (s) => { last = s; hist.push({ lv: Object.assign({}, lv), s }); if (hist.length > 80) hist.splice(1, 1); };
    const publish = (x) => { H.rooms[o.room] = Object.assign({ id, born, lv, s: last, cur }, x); H.dirty = true; };
    // What was typed here since the last look.
    const own = () => { const now = o.take(); if (!diff(last, now)) return false; lv = Object.assign({}, lv, { [id]: (lv[id] || 0) + 1 }); keep(now); publish(); return true; };
    const mix = () => {
      if (!files || (o.hold && o.hold())) return;
      const list = [];
      files.forEach((f) => { const r = f.rooms[o.room]; if (r && r.id && r.id !== id) list.push(Object.assign({ name: f.name }, r)); });
      files = null; own();
      list.forEach((r) => {
        if (r.left && !known.has(r.id)) return;
        known.add(r.id);
        if (r.gone) { if (o.gone) o.gone(r.name); return; }
        const rl = r.lv || {}, sig = JSON.stringify(rl); if (!Object.keys(rl).length || seen[r.id] === sig) return;
        seen[r.id] = sig;
        const s = clean(r.s);
        if (lvLe(rl, lv)) { // nothing new, but both may have merged the same changes in another order: one of them gives way
          if (lvLe(lv, rl) && id > r.id && diff(last, s)) { merged(s); keep(o.take()); publish(); }
          return;
        }
        const from = hist.slice().reverse().find((h) => lvLe(h.lv, rl)) || hist[0], before = id < r.id;
        const m = merge(from.s, last, s, { kind: o.kind, mineWins: before, mineFirst: before, grown: true });
        Object.keys(rl).forEach((k) => { lv[k] = Math.max(lv[k] || 0, rl[k]); }); lv = Object.assign({}, lv);
        merged(m); keep(o.take()); publish();
      });
      S.ready = true;
      S.show(list.filter((r) => !r.left && !r.gone).map((r) => ({ id: r.id, n: r.born % 997, name: r.name, at: r.cur || '', first: r.born < born || (r.born === born && r.id < id) })));
    };
    const self = { near: () => S.peers.length > 0, look: (f) => { files = f; first = false; mix(); } };
    H.links.add(self); publish(); H.run();
    return {
      tick: () => { if (!first) { mix(); own(); } const at = o.cursor ? o.cursor() : ''; if (at !== cur) { cur = at; publish(); } H.run(); },
      remove: () => { publish({ gone: 1, left: Date.now() }); H.run(true); self.gone = true; },
      flush: () => { own(); },
      close: () => { if (!self.gone) publish({ left: Date.now() }); H.links.delete(self); H.run(true); },
    };
  }

  const api = { merge, mergeText, mapPos, diff, apply, clean, open, rid };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FemyLive = api;
})(typeof window !== 'undefined' ? window : globalThis);
