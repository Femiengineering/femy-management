// Mail search: turns what the user typed into a Gmail search that finds what they meant.
// Gmail (field q) searches the subject, the body, the sender and the recipients, but only for whole words as they are:
// "חשבון" does not find "החשבון" or "חשבונות", תב"ע is read as an open quotation, and through the API all the words must
// be in one mail and not only in one conversation. So:
//   1. each free word becomes a group of its forms: with ה ו ב ל מ ש כ, singular / plural, the spelling, the words it
//      begins, the addresses of the people with that name. Quoted text and operators (from:, has: ...) stay as typed.
//   2. few results: also conversations where the words are in different mails.
//   3. none: a typing mistake or the wrong keyboard language, then spam and trash, then mails with some of the words.
// No page or network here: `gmail` and `known` are given (see mbFind in index.html).
(function (root) {
  'use strict';
  const OPS = 'from|to|cc|bcc|subject|label|has|is|in|filename|newer_than|older_than|newer|older|after|before|larger|smaller|size|category|deliveredto|list|rfc822msgid';
  const STOP = new Set(['של', 'את', 'עם', 'על', 'אל', 'או', 'גם', 'the', 'of', 'and', 'a', 'an', 'for', 'to', 'in']);
  const SPELL = [['תוכנית', 'תכנית'], ['תוכניות', 'תכניות'], ['פרויקט', 'פרוייקט'], ['פרויקטים', 'פרוייקטים'], ['בניין', 'בנין'], ['בניינים', 'בנינים'], ['עירייה', 'עיריה'], ['עיריית', 'עירית'], ['אישור', 'אשור'], ['מייל', 'מיילים', 'אימייל'], ['דוח', 'דו"ח', 'דוחות'], ['ישיבה', 'ישיבת'], ['קבלן', 'קבלנים']];
  const PREFIX = ['ה', 'ב', 'ל', 'ו', 'מ', 'ש', 'כ', 'וה', 'מה', 'שה', 'וב', 'ול'];
  const FINAL = { 'כ': 'ך', 'מ': 'ם', 'נ': 'ן', 'פ': 'ף', 'צ': 'ץ' }, MEDIAL = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };
  const isHe = (w) => /^[א-ת]+$/.test(w);
  const fin = (w) => w.slice(0, -1) + (FINAL[w.slice(-1)] || w.slice(-1));
  const med = (w) => w.slice(0, -1) + (MEDIAL[w.slice(-1)] || w.slice(-1));
  const uniq = (a) => Array.from(new Set(a));
  // Vowel points out, one kind of quotation marks; a " between two Hebrew letters is a gershayim, as in תב"ע.
  const clean = (s) => String(s || '').normalize('NFC').replace(/[\u0591-\u05BD\u05BF-\u05C7\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/[“”„]/g, '"').replace(/[׳’‘`]/g, "'")
    .replace(/([א-ת])(?:"|''|״)(?=[א-ת](?:[^א-ת]|$))/g, '$1״').replace(/״(?![א-ת])/g, '"').replace(/(^|[^א-ת])״/g, '$1"').replace(/\s+/g, ' ').trim();
  const wordsOf = (s) => clean(s).toLowerCase().split(/[^\p{L}\p{N}״']+/u).filter((w) => w.length > 1);

  // The parts of a search: { raw } stays as it is, { word } is a free word, { op, val } a name after from: / to: / cc:.
  // raw: true for the whole when the user built the logic (OR, brackets that don't close).
  function parse(q) {
    const s = clean(q), parts = []; let i = 0;
    const close = { '(': ')', '{': '}' };
    const group = (at) => { // the end of "...", (...) or {...} that starts at `at`, or -1
      if (s[at] === '"') { const e = s.indexOf('"', at + 1); return e < 0 ? -1 : e + 1; }
      let d = 0, inQ = false;
      for (let k = at; k < s.length; k++) {
        if (s[k] === '"') inQ = !inQ;
        else if (!inQ && close[s[k]]) d++;
        else if (!inQ && (s[k] === ')' || s[k] === '}') && !--d) return k + 1;
      }
      return -1;
    };
    while (i < s.length) {
      if (s[i] === ' ') { i++; continue; }
      const m = new RegExp('^([-+]?)((?:' + OPS + '):)?', 'i').exec(s.slice(i)), at = i + m[0].length;
      if (s[at] === '"' || close[s[at]]) {
        const e = group(at); if (e < 0 && s[at] !== '"') return { raw: s, parts: [] };
        if (e < 0) { i = at + 1; continue; } // a quotation that is still being typed: its words are free words
        const g = s.slice(i, e);
        parts.push({ raw: /^"[^"]*״/.test(g) ? '{' + g.replace(/״/g, ' ') + ' ' + g + '}' : g, neg: m[1] === '-' }); i = e; continue;
      }
      let e = s.indexOf(' ', at); if (e < 0) e = s.length;
      const tok = s.slice(i, e), val = s.slice(at, e); i = e;
      if (tok === 'OR' || tok === 'AND' || tok === '|' || /^AROUND$/.test(tok)) return { raw: s, parts: [] };
      const op = (m[2] || '').slice(0, -1).toLowerCase();
      if (m[1] || (op && !/^(from|to|cc)$/.test(op))) { if (val) parts.push({ raw: tok, neg: m[1] === '-' }); continue; }
      if (op) { if (val) parts.push(/@|^me$/i.test(val) ? { raw: tok } : { op, val }); continue; }
      const w = tok.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}']+$/gu, '');
      if (w) parts.push({ word: w, src: tok });
    }
    const free = parts.filter((p) => p.word), kept = free.filter((p) => !STOP.has(p.word.toLowerCase()));
    return { parts: kept.length ? parts.filter((p) => !p.word || kept.includes(p)) : parts };
  }

  // known: { words: Map(word -> how often), people: [{ name, email }] } - from the contacts, projects and mails already read.
  const NONE = { words: new Map(), people: [] };
  function peopleOf(w, known) {
    const x = w.toLowerCase(), out = [];
    for (const p of known.people) {
      if (!p.email || out.length >= 5) continue;
      if (wordsOf(p.name).some((n) => n === x || (x.length > 2 && n.startsWith(x)))) out.push(p.email.toLowerCase());
    }
    return uniq(out);
  }
  // A letter that may be a prefix comes off when a real word is likely to be left.
  function bare(w, known) {
    if (!isHe(w)) return [];
    const out = [];
    for (const m of [/^(?:וה|מה|שה|וב|ול|ומ|וש|כש)(.{3,})$/, /^[הובלמשכ](.{2,})$/]) {
      const r = (m.exec(w) || [])[1];
      if (r && (r.length > 3 || (r.length > 2 && /^[הו]/.test(w)) || known.words.has(r) || peopleOf(r, known).length)) out.push(r);
    }
    return out;
  }
  function inflect(w) {
    if (!isHe(w) || w.length < 3) return [];
    const b = (n) => w.slice(0, -n);
    if (/יות$/.test(w) && w.length > 4) return [b(3) + 'ית', b(3) + 'יה'];
    if (/ות$/.test(w) && w.length > 4) return [b(2) + 'ה', b(2) + 'ת', fin(b(2))];
    if (/ים$/.test(w) && w.length > 4) return [fin(b(2)), b(1), b(2) + 'ה'];
    if (/ית$/.test(w)) return [b(1) + 'ות'];
    if (/ה$/.test(w)) return [b(1) + 'ת', b(1) + 'ות', b(1) + 'ים'];
    if (/ת$/.test(w)) return [b(1) + 'ה', b(1) + 'ות'];
    return [med(w) + 'ים', med(w) + 'ות', med(w) + 'י'];
  }
  function spellings(w) {
    const out = [];
    SPELL.forEach((g) => { if (g.includes(w)) out.push(...g); });
    if (isHe(w)) { if (/יי/.test(w)) out.push(w.replace(/יי/g, 'י')); if (/וו/.test(w)) out.push(w.replace(/וו/g, 'ו')); }
    return out;
  }
  // The words that begin with what was typed, the common ones first (Gmail itself finds only whole words).
  function begins(w, known, n) {
    if (w.length < 3 && known.words.has(w)) return [];
    if (w.length < 2) return [];
    const out = [], he = w.length > 2 && isHe(w); // also with a prefix letter: "חשב" -> "החשבון"
    known.words.forEach((c, k) => { if (k !== w && k.length - w.length < 8 && (k.startsWith(w) || (he && k.startsWith(w, 1) && k.length > w.length + 1 && /^[הובלמשכ]/.test(k)))) out.push([k, c]); });
    return out.sort((a, b) => b[1] - a[1]).slice(0, n).map((x) => x[0]);
  }
  const term = (t) => (/^[א-ת]+״[א-ת]+$/.test(t) ? '"' + t.replace('״', ' ') + '" "' + t + '"' : /^[\p{L}\p{N}]+$/u.test(t) || /^(?:from|to|cc|filename):/.test(t) || /^[^\s"(){}]+@[^\s"(){}]+$/.test(t) ? t : '"' + t.replace(/["״]/g, ' ').replace(/\s+/g, ' ').trim() + '"');
  // The forms of a word, the likely ones first, within `room` characters.
  function forms(word, known, room) {
    const w = word.toLowerCase(), out = [word];
    const add = (a) => a.forEach((x) => { if (x && x.length > 1) out.push(x); });
    if (/״/.test(w)) { const x = w.replace(/״/g, ''); add([x].concat(['ה', 'ב', 'ל', 'ו', 'מ'].flatMap((p) => [p + w, p + x]))); }
    else if (/^\d{4,9}$/.test(w)) add([w.replace(/\B(?=(\d{3})+$)/g, ',')]);
    else if (/^\d{1,3}(,\d{3})+$/.test(w)) add([w.replace(/,/g, '')]);
    else if (/'/.test(w)) add([w.replace(/'/g, '')]);
    else if (/[^\p{L}\p{N}]/u.test(w)) add([w.replace(/[^\p{L}\p{N}]+/gu, ' ')]);
    else {
      const roots = uniq([w].concat(bare(w, known)));
      add(roots.slice(1));
      add(uniq([w].concat(roots.slice(1))).flatMap((r) => peopleOf(r, known)).slice(0, 5).flatMap((e) => ['from:' + e, 'to:' + e]));
      add(begins(w, known, 6));
      const more = uniq(roots.flatMap((r) => { const sp = spellings(r); return sp.concat(inflect(r), sp.flatMap(inflect)); }));
      add(more);
      if (w.length > 2) add(['filename:' + w]);
      if (isHe(w)) { roots.forEach((r) => add(PREFIX.map((p) => p + r))); more.filter((x) => isHe(x)).slice(0, 4).forEach((x) => add(['ה', 'ב', 'ל', 'ו', 'מ'].map((p) => p + x))); }
    }
    const got = []; let len = 0;
    for (const t of uniq(out.map(term))) { if (t === '""') continue; if (got.length && len + t.length + 1 > room) break; got.push(t); len += t.length + 1; }
    return got;
  }
  const any = (a) => (a.length > 1 ? '{' + a.join(' ') + '}' : a[0] || '');
  // { q: the search for Gmail, units: the group of each free word, fixed: the rest }.
  function build(q, known) {
    known = known || NONE;
    const p = parse(q);
    if (p.raw !== undefined) return { q: p.raw, units: [], fixed: p.raw, words: [] };
    const free = p.parts.filter((x) => x.word), room = Math.max(60, Math.floor(1100 / Math.max(1, free.length)));
    const units = [], fixed = [];
    const all = p.parts.map((x) => {
      if (x.word) { const u = any(forms(x.word, known, room)); units.push(u); return u; }
      const f = x.op ? any([x.op + ':' + x.val].concat(peopleOf(x.val, known).map((e) => x.op + ':' + e))) : x.raw;
      fixed.push(f); return f;
    });
    return { q: all.join(' '), units, fixed: fixed.join(' '), words: free.map((x) => x.word), parts: p.parts };
  }
  // Every free word in quotation marks: Gmail finds it only as typed.
  function exact(q) {
    const p = parse(q); if (p.raw !== undefined) return p.raw;
    return p.parts.map((x) => (x.word ? '"' + x.word.replace(/["״]/g, ' ') + '"' : x.op ? x.op + ':' + x.val : x.raw)).join(' ');
  }

  // ---------- Typing mistakes ----------
  const KEYS = Object.fromEntries(Array.from("ekrtyuiopasdfghjklzxcvbnm,.;'/w").map((k, i) => [k, Array.from("קלראטוןםפשדגכעיחלךזסבהנמצתץף,.'")[i]]));
  Object.assign(KEYS, { e: 'ק', k: 'ל', l: 'ך' });
  const toHe = (w) => Array.from(w.toLowerCase()).map((c) => KEYS[c] || c).join('');
  const EN = Object.fromEntries(Object.entries(KEYS).map(([a, b]) => [b, a]));
  const toEn = (w) => Array.from(w).map((c) => EN[c] || c).join('');
  // One letter missing, added, changed or swapped with its neighbour.
  function near(a, b) {
    if (a === b || Math.abs(a.length - b.length) > 1) return false;
    let i = 0; while (i < a.length && a[i] === b[i]) i++;
    const x = a.slice(i), y = b.slice(i);
    return x.slice(1) === y.slice(1) || x === y.slice(1) || x.slice(1) === y || (x.length > 1 && x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2));
  }
  function fixWord(word, src, known) { // src: as typed, as , . ; are also letters on the Hebrew keyboard
    const w = word.toLowerCase(), has = (x) => known.words.has(x) || bare(x, NONE).some((r) => known.words.has(r)) || (x.length > 2 && isHe(x) && PREFIX.some((p) => known.words.has(p + x)));
    if (has(w)) return word;
    for (const k of [toHe(src), toHe(w), toEn(w)]) if (k !== w && k.length > 1 && (has(k) || begins(k, known, 1).length)) return k;
    if (w.length < 4 || /\d/.test(w) || begins(w, known, 1).length) return word;
    let best = '', n = 0;
    known.words.forEach((c, k) => { if (c > n && near(w, k)) { best = k; n = c; } });
    return best || word;
  }
  // The search with its mistakes corrected, or '' when there is nothing to correct.
  function correct(q, known) {
    const p = parse(q); if (p.raw !== undefined || !known) return '';
    let hit = false;
    const out = p.parts.map((x) => {
      if (!x.word) return x.op ? x.op + ':' + x.val : x.raw;
      const f = fixWord(x.word, x.src, known); if (f !== x.word) hit = true; return f;
    }).join(' ');
    return hit ? out : '';
  }

  // Runs a search. gmail: { threads({ q, n, pageToken, spamTrash, onPart }), ids(q) -> [thread id], rows(ids) -> [row] }.
  // Returns a page as gmail.threads does, with note: '' | 'fixed' | 'some' | 'trash', and fixed: the corrected search.
  // live: while typing, so only the quick steps. plan: { q } of the first page, for the pages after it.
  async function run(o) {
    const { q, gmail, known, live, onPart, pageToken } = o, n = o.n || 50, plan = o.plan || build(q, known);
    const page = (p, part, spamTrash) => gmail.threads({ q: p.q, n, onPart: part, spamTrash });
    if (pageToken) return Object.assign(await gmail.threads({ q: plan.q, n, pageToken, onPart }), { note: '', plan });
    // The search as typed, when Gmail does not take the wider one or finds nothing with it.
    const typed = { q: clean(q).replace(/״/g, ' '), units: [], fixed: '' };
    let first;
    try { first = await page(plan, onPart); } catch (e) { if (!e || e.status !== 400 || typed.q === plan.q) throw e; return Object.assign(await page(typed, onPart), { note: '', plan: typed }); }
    let r = Object.assign({}, first, { note: '', plan });
    if (first.next || first.threads.length >= Math.min(8, n)) return r;
    try {
      const sorted = (a) => a.sort((x, y) => y.date - x.date).slice(0, n);
      const done = (threads, note, more) => Object.assign({ threads, next: '', estimate: threads.length, note, plan }, more);
      const lists = async (p) => (p.units.length > 1 && p.units.length < 7 ? Promise.all(p.units.map((u) => gmail.ids((u + ' ' + p.fixed).trim()))) : []);
      // Conversations that have all the words, each perhaps in another mail.
      const across = async (p, had, ls) => {
        if (!ls.length) return had;
        const ids = ls.slice(1).reduce((a, l) => { const s = new Set(l); return a.filter((id) => s.has(id)); }, ls[0]).filter((id) => !had.some((t) => t.id === id)).slice(0, n);
        return ids.length ? sorted(had.concat(await gmail.rows(ids))) : had;
      };
      const ls = await lists(plan), wide = await across(plan, first.threads, ls);
      if (wide.length) return wide.length > first.threads.length ? done(wide, '') : r;
      if (!live && typed.q !== plan.q) { const t = await page(typed); if (t.threads.length) return Object.assign(t, { note: '', plan: typed }); }
      const fixed = correct(q, known);
      if (fixed) {
        const p = build(fixed, known), f = await page(p), got = f.next || f.threads.length ? f.threads : await across(p, [], await lists(p));
        if (got.length) return Object.assign({}, f, { threads: got, estimate: f.estimate || got.length, note: 'fixed', fixed, plan: p });
      }
      if (live) return r;
      if (!/(^|\s)-?in:/.test(q)) { const t = await page(plan, null, true); if (t.threads.length) return done(t.threads, 'trash'); }
      if (ls.length) {
        const hits = new Map(); ls.forEach((l) => l.forEach((id) => hits.set(id, (hits.get(id) || 0) + 1)));
        const top = Math.max(0, ...hits.values()), ids = Array.from(hits.keys()).filter((id) => hits.get(id) === top);
        // Gmail's ids grow with time, so the newest come first.
        const age = (id) => id.padStart(20, '0');
        if (ids.length) return done(sorted(await gmail.rows(ids.sort((a, b) => (age(a) < age(b) ? 1 : -1)).slice(0, 25))), 'some');
      }
    } catch (e) { if (e && e.status === 401) throw e; /* the extra steps are a help only: what Gmail found is shown */ }
    return r;
  }

  const api = { parse, build, exact, correct, run, wordsOf, toHe };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.FemyMailSearch = api;
})(typeof window !== 'undefined' ? window : globalThis);
