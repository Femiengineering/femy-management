// פמי הנדסה - משימות משותפות: המיזוג בין המשימות שבדפדפן לבין הקובץ המשותף (tasks.json ב-Drive).
// Pure logic, no network and no page: what changed here since the last sync (stamp), and how it is merged with the
// shared file (merge). The site (index.html, "Shared tasks") reads and writes the file.
//
// The file: { v, updatedAt, updatedBy, tasks: { id: { v: task, at, by, f: { field: time } } }, deleted: { id: time } }
// Kept in each browser:
//   base   { id: { at, s } }  the task as last agreed with the file (at '' = here before sharing began, never agreed)
//   edits  { id: { at, s, f } }  changed here and not in the file yet (f: when each field was last changed)
//   del    { id: time }       deleted here (kept for a week and written every time, so it is not lost when two users
//                             write the file at the same moment)
//   sent   { w, base }        this browser's last write, until it is known that the others build on it: two users who
//                             write at the same moment replace each other's file. The file lists the last write of each
//                             browser it includes (seen: { device: w }); a write that is missing there is merged again.
// Two users who changed different fields of one task both keep their change; in the same field the last edit wins,
// by the time of the edit in that field and not by who synced first.
(function (root) {
  'use strict';

  const DAY = 86400000;
  const empty = (v) => v === undefined || v === null || v === '';
  function str(v) {
    if (Array.isArray(v)) return '[' + v.map(str).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + str(v[k])).join(',') + '}';
    return JSON.stringify(v === undefined ? null : v);
  }
  // A task's content as one string that compares (empty fields left out). The project of a task from the sheet is
  // not compared: every browser finds it by the sheet's heading.
  function sig(t) {
    const c = {};
    Object.keys(t).forEach((k) => { if (!empty(t[k]) && !(k === 'projectId' && t.sheet)) c[k] = t[k]; });
    return str(c);
  }
  // The tasks once taken from the status reports are replaced by the sheet, and are not shared.
  const shareable = (t) => !!(t && t.id) && !/^drv-t-/.test(t.id);
  // The time of a change, always later than the version it was made on, also when this computer's clock is behind.
  const after = (now, prev) => (prev && prev >= now ? new Date(Date.parse(prev) + 1).toISOString() : now);
  const same = (x, y) => (empty(x) && empty(y)) || str(x) === str(y);
  const copy = (v) => JSON.parse(JSON.stringify(v));

  // Notes what changed in the tasks since base. Returns true when something did.
  // o.dev / o.pending: a change that still has to be written to the tasks sheet is marked with the device that made it
  // (sheetDev), and that device writes it, so a new task does not get a row from every user.
  // o.importing: the tasks were just read from the sheet. o.trusted: that copy of the sheet is the latest one, so
  // what it changed or removed counts for everyone.
  function stamp(st, tasks, now, o) {
    const seen = new Set(); let changed = false;
    tasks.forEach((t) => {
      if (!shareable(t)) return;
      seen.add(t.id);
      const b = st.base[t.id], e = st.edits[t.id];
      let s = sig(t);
      if (b && b.s === s) { if (e) { delete st.edits[t.id]; changed = true; } return; }
      if (e && e.s === s) return;
      if (o.importing && !o.trusted) { if (!e) st.base[t.id] = { at: '', s }; return; }
      if (o.pending && o.pending(t) && (!t.sheetDev || !(o.importing || t.sheetNew)) && t.sheetDev !== o.dev) { t.sheetDev = o.dev; s = sig(t); }
      const at = after(now, b && b.at), f = Object.assign({}, e && e.f);
      const was = JSON.parse((e || b || { s: '{}' }).s), is = JSON.parse(s);
      new Set(Object.keys(was).concat(Object.keys(is))).forEach((k) => { if (!same(was[k], is[k])) f[k] = at; });
      st.edits[t.id] = { at, s, f }; changed = true;
    });
    Object.keys(st.edits).forEach((id) => { if (!seen.has(id) && !st.base[id]) delete st.edits[id]; });
    Object.keys(st.base).forEach((id) => {
      if (seen.has(id)) return;
      if (!o.importing || o.trusted) { st.del[id] = after(now, st.base[id].at); changed = true; }
      delete st.base[id]; delete st.edits[id];
    });
    return changed;
  }

  // These versions are agreed: they are what the next changes are compared to.
  function agree(st, tasks, list) {
    const L = new Map(tasks.map((t) => [t.id, t]));
    Object.keys(list).forEach((id) => {
      st.base[id] = list[id];
      const t = L.get(id);
      if (t && sig(t) === list[id].s) delete st.edits[id];
    });
  }
  // Before a merge: whether this browser's last write is in the file (remote; true: the file is the one it wrote).
  function confirm(st, tasks, remote, dev) {
    if (!st.sent) return;
    if (remote === true || (remote && remote.seen && remote.seen[dev] === st.sent.w)) agree(st, tasks, st.sent.base);
    st.sent = null;
  }

  // remote: the file's content, or null when there is no file yet. o: { now, by, first }
  // first: this browser never synced; tasks of the sheet it has and the file lacks are old rows.
  // Returns { changes: Map(id -> task, or undefined to remove), tasks, deleted, seen (the file's new content), push (the
  // file has to be written), agreed (base entries that hold already), sent (that hold once the write is confirmed) }.
  function merge(st, tasks, remote, o) {
    const R = (remote && remote.tasks) || {}, D = Object.assign({}, (remote && remote.deleted) || {});
    const ago = (days) => new Date(Date.parse(o.now) - days * DAY).toISOString();
    const res = { changes: new Map(), tasks: {}, deleted: D, push: !remote, agreed: {}, sent: {},
      seen: Object.fromEntries(Object.entries((remote && remote.seen) || {}).filter(([, w]) => w > ago(7))) }; // w starts with its time
    const L = new Map(tasks.filter(shareable).map((t) => [t.id, t]));
    Object.keys(st.del).forEach((id) => {
      const at = st.del[id];
      if (at < ago(7) || (R[id] && R[id].at > at)) { delete st.del[id]; return; } // old, or changed by someone after it
      if (!D[id] || D[id] < at) { D[id] = at; res.push = true; }
    });
    const drop = (id) => { res.changes.set(id, undefined); };
    new Set(Object.keys(R).concat(Array.from(L.keys()))).forEach((id) => {
      const r = R[id], l = L.get(id), b = st.base[id], e = st.edits[id];
      const rt = (r && r.at) || '';
      const lt = l ? (e ? after(e.at, b && b.at) : (b && b.at) || '') : '';
      if (D[id] && D[id] >= (rt > lt ? rt : lt)) { if (l) drop(id); if (r) res.push = true; return; }
      delete D[id];
      const take = () => { // the file's version
        res.tasks[id] = r; res.agreed[id] = { at: rt, s: sig(r.v) };
        if (!l || sig(l) !== sig(r.v)) res.changes.set(id, copy(r.v));
      };
      const give = (v, at, f) => { // this browser's version
        res.tasks[id] = { v, at, by: o.by, f: f || Object.assign({}, r && r.f, e && e.f) }; res.sent[id] = { at, s: sig(v) }; res.push = true;
      };
      if (!l) { take(); return; }
      if (!r) {
        const stale = remote && !e && ((o.first && l.sheet) || (b && b.at && b.at < ago(90)));
        if (stale) drop(id); else give(l, lt || o.now);
        return;
      }
      if (sig(l) === sig(r.v)) { take(); return; }
      if (b && b.at && rt <= b.at) { // nobody changed it since (or another user's write went over this one's)
        if (e || rt < b.at) give(l, lt); else take();
        return;
      }
      if (!e) { take(); return; }
      if (!b) { if (e.at > rt) give(l, lt); else take(); return; }
      // Changed on both sides: field by field, against the version both started from.
      const was = JSON.parse(b.s), v = {}, f = Object.assign({}, r.f);
      new Set(Object.keys(l).concat(Object.keys(r.v))).forEach((k) => {
        const mine = !same(l[k], was[k]), theirs = !same(r.v[k], was[k]);
        const mt = (e.f && e.f[k]) || e.at, won = mine && (!theirs || mt > ((r.f && r.f[k]) || rt));
        if (won) f[k] = mt;
        const x = won ? l[k] : r.v[k];
        if (x !== undefined) v[k] = x;
      });
      if (sig(v) === sig(r.v)) { take(); return; }
      give(v, after(o.now, rt > lt ? rt : lt), f);
      // From here on the change here is on top of the file's version, whether or not this write gets in.
      res.agreed[id] = { at: rt, s: sig(r.v) }; e.s = sig(v);
      if (sig(v) !== sig(l)) res.changes.set(id, copy(v));
    });
    Object.keys(D).forEach((id) => { if (D[id] < ago(183)) delete D[id]; }); // old marks
    return res;
  }

  // ---------- Reports and summaries (protocols.json) ----------
  // One report that was changed on two devices. base: the version the change here was made on (null: not known), mine: the
  // one here, theirs: the shared file's. Each field (and each topic) that only one of them changed keeps that change; where
  // both did, the later one (mineWins). A report that was finished ("סיום עריכה", or sent) on one device stays
  // finished: a device that still had it open as a draft neither opens it again nor moves its date to today.
  const DRAFT = ['draft', 'draftRows', 'askDone', 'prevSnap', 'editing', 'redated', 'live'];
  const finished = (p) => !!(p.doneAt || p.sentAt);
  function rowsOf(list) {
    if (list !== undefined && !Array.isArray(list)) return null;
    const L = { o: [], r: {} };
    for (const [n, i] of (list || []).entries()) {
      const id = String((i && i.rid) || 's' + n); if (!i || typeof i !== 'object' || L.r[id]) return null;
      const r = Object.assign({}, i); delete r.rid; L.o.push(id); L.r[id] = r;
    }
    return { f: {}, l: { x: L } };
  }
  function mergeRows(b, m, t, mineWins) {
    const LE = typeof module !== 'undefined' && module.exports ? require('./live-edit.js') : root.FemyLive;
    const B = rowsOf(b), M = rowsOf(m), T = rowsOf(t);
    if (!LE || !B || !M || !T) return copy(mineWins ? m : t);
    const L = LE.merge(B, M, T, { kind: () => 'atom', mineWins }).l.x;
    return L.o.map((id) => Object.assign({}, L.r[id], { rid: id }));
  }
  function mergeProto(base, mine, theirs, mineWins) {
    let out = {};
    if (!base) out = copy(mineWins ? mine : theirs);
    else {
      new Set(Object.keys(mine).concat(Object.keys(theirs))).forEach((k) => {
        const m = !same(mine[k], base[k]), t = !same(theirs[k], base[k]);
        let v = m && (!t || mineWins) ? mine[k] : theirs[k];
        if (m && t && (k === 'items' || k === 'draftRows') && mine[k] && theirs[k]) v = mergeRows(base[k], mine[k], theirs[k], mineWins);
        if (v !== undefined) out[k] = copy(v);
      });
    }
    out.updatedAt = theirs.updatedAt; out.updatedBy = theirs.updatedBy;
    if (finished(mine) !== finished(theirs)) {
      const done = finished(mine) ? mine : theirs, open = done === mine ? theirs : mine;
      ['doneAt', 'sentAt', 'pdfId', 'pdfLink', 'pdfFolder', 'pdfAt'].forEach((k) => { if (!empty(done[k])) out[k] = done[k]; });
      if (!base || (open.redated && out.date === open.redated.date)) out.date = done.date;
      if (open.redated && out.subject === open.redated.subject) out.subject = done.subject;
    }
    if (finished(out)) DRAFT.forEach((k) => { if (k !== 'live' || finished(mine) !== finished(theirs)) delete out[k]; });
    Object.keys(out).forEach((k) => { if (out[k] === undefined) delete out[k]; });
    return out;
  }

  const api = { sig, shareable, stamp, agree, confirm, merge, mergeProto };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FemyTaskShare = api;
})(typeof window !== 'undefined' ? window : globalThis);
