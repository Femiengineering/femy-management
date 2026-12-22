// פמי הנדסה - קריאת גיליון המשימות ("משימות פמי" ב-Drive) לתוך האתר.
// מקבל את קובץ ה-Excel שמייצאים מהגיליון, ומחזיר משימות (מכל לשונית לקוח) ואנשי קשר (מלשונית "סיכום").
// מבנה הגיליון: בכל לשונית לקוח, שורה 3 היא הכותרות, שורה עם טקסט רק בעמודה A היא שם פרויקט,
// ומתחתיה שורות המשימות. בלשונית "סיכום" יש טבלת "אנשי קשר" עם שורות קטגוריה ושורות אנשי קשר.
(function (root) {
  'use strict';

  const SUMMARY = 'סיכום';
  const PRIORITY = { 'דחוף מאוד': 'urgent', 'דחוף': 'high', 'רגיל': 'medium', 'נמוך': 'low' };
  const STATUS = { 'פתוח': 'todo', 'בטיפול': 'doing', 'ממתין לאחרים': 'waiting', 'ממתין': 'waiting', 'בוצע': 'done', 'הושלם': 'done' };

  const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  // A cell that is empty, or holds only a formula error (#REF!, #N/A ...), counts as empty when finding project headings.
  const blank = (x) => { const c = clean(x); return !c || /^#(REF!|N\/A|VALUE!|NAME\?|DIV\/0!|NUM!|NULL!|ERROR!)$/.test(c); };
  // Headings that gather a client's general tasks, not a project ("כללי – עיריית נתיבות", "משימות משרד").
  const GENERAL_GROUP = /^(כללי|משימות משרד|משימות כלליות)/;
  const pad = (n) => String(n).padStart(2, '0');
  // Short stable hash, for ids of rows that have no number.
  function hash(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }

  // "17.11.2026", "25/11/2026", "17.11.2026 11:38" or an Excel day number -> "2026-11-17".
  function toDate(v) {
    if (v == null || v === '') return '';
    if (typeof v === 'number' && v > 20000 && v < 80000) {
      const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000);
      return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
    }
    const m = String(v).match(/(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/);
    if (!m) return '';
    const y = m[3].length === 2 ? '20' + m[3] : m[3];
    return `${y}-${pad(m[2])}-${pad(m[1])}`;
  }

  // ---------- Minimal .xlsx reader (needs JSZip) ----------
  const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16))).replace(/&amp;/g, '&');
  const texts = (xml) => { let out = ''; xml.replace(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g, (_, t) => { out += decode(t); }); return out; };
  const colIndex = (ref) => { let n = 0; const letters = ref.match(/^[A-Z]+/)[0]; for (const ch of letters) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };

  async function readXlsx(data, JSZipLib) {
    const zip = await (JSZipLib || root.JSZip).loadAsync(data);
    const file = (p) => zip.file(p) ? zip.file(p).async('string') : Promise.resolve('');
    const shared = [];
    (await file('xl/sharedStrings.xml')).replace(/<si>([\s\S]*?)<\/si>/g, (_, si) => { shared.push(texts(si)); });
    const wb = await file('xl/workbook.xml');
    const rels = await file('xl/_rels/workbook.xml.rels');
    const target = {};
    rels.replace(/<Relationship\s([^>]*)\/?>/g, (_, a) => {
      const id = (a.match(/Id="([^"]+)"/) || [])[1]; const t = (a.match(/Target="([^"]+)"/) || [])[1];
      if (id && t) target[id] = t.replace(/^\/?xl\//, '').replace(/^\//, '');
    });
    const sheets = [];
    const re = /<sheet\s([^>]*)\/?>/g; let m;
    while ((m = re.exec(wb))) {
      const name = decode((m[1].match(/name="([^"]*)"/) || [])[1] || '');
      const rid = (m[1].match(/r:id="([^"]+)"/) || [])[1];
      const xml = await file('xl/' + target[rid]);
      const rows = [];
      xml.replace(/<row\s[^>]*?r="(\d+)"[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g, (_, r, body) => {
        const cells = [];
        (body || '').replace(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, (__, attrs, inner) => {
          const ref = (attrs.match(/r="([A-Z]+)\d+"/) || [])[1]; if (!ref) return;
          const type = (attrs.match(/t="([^"]+)"/) || [])[1];
          const v = ((inner || '').match(/<v>([\s\S]*?)<\/v>/) || [])[1];
          let val = '';
          if (type === 's') val = shared[Number(v)] || '';
          else if (type === 'inlineStr') val = texts(inner || '');
          else if (type === 'str' || type === 'e') val = decode(v || '');
          else if (type === 'b') val = v === '1';
          else if (v != null && v !== '') val = Number(v);
          cells[colIndex(ref)] = val;
        });
        rows[Number(r) - 1] = cells;
      });
      sheets.push({ name, rows });
    }
    return sheets;
  }

  // ---------- Sheet -> site data ----------
  // The header row of a client's tab (row 3, "משימה" in column B) and the column of each field, or null.
  function columns(rows) {
    const hi = rows.findIndex((r) => r && clean(r[1]) === 'משימה');
    if (hi < 0) return null;
    const head = rows[hi].map(clean);
    const col = (name) => head.findIndex((h) => h === name);
    return { hi, C: { num: 0, title: 1, detail: col('פירוט'), who: col('מטפל'), due: col('תאריך יעד'), pri: col('דחיפות'), status: col('סטטוס'),
      source: col('מקור / הערות'), updated: col('עדכון אחרון'), contact: col('מי מטפל'), phone: col('טלפון') } };
  }
  const taskId = (client, group, num, title) => 'sh-' + hash(clean(client) + '|' + group + '|' + (num || clean(title)));
  function parse(sheets) {
    const tasks = [], groups = [], contacts = [];
    sheets.forEach((sh) => {
      const rows = sh.rows;
      if (clean(sh.name) === SUMMARY) { parseContacts(rows, contacts); return; }
      const tab = columns(rows);
      if (!tab) return;
      const { hi, C } = tab;
      const client = clean(sh.name);
      let group = '';
      for (let i = hi + 1; i < rows.length; i++) {
        const r = rows[i]; if (!r) continue;
        const get = (k) => (C[k] >= 0 ? r[C[k]] : '');
        const a = clean(r[0]), title = clean(get('title'));
        if (a && !title && !/^[\d.]+$/.test(a) && r.slice(1).every(blank)) {
          group = GENERAL_GROUP.test(a) ? '' : a;
          if (group) groups.push({ client, name: group });
          continue;
        }
        if (!title) continue;
        const contact = clean(get('contact')), phone = clean(get('phone'));
        const notes = [clean(get('detail')), contact ? `איש קשר: ${contact}${phone ? ' ' + phone : ''}` : '', clean(get('source')) ? 'מקור: ' + clean(get('source')) : ''].filter(Boolean).join('\n');
        tasks.push({
          id: taskId(client, group, a, title),
          num: a, client, group, title, notes, tab: sh.name, row: i + 1, detail: clean(get('detail')), source: clean(get('source')),
          assignee: clean(get('who')), contactName: contact, contactPhone: phone,
          due: toDate(get('due')),
          priority: PRIORITY[clean(get('pri'))] || 'medium',
          status: STATUS[clean(get('status'))] || 'todo',
          sheetUpdated: clean(typeof get('updated') === 'number' ? toDate(get('updated')) : get('updated')),
        });
      }
    });
    return { tasks, groups, contacts };
  }

  // The contacts table of the "סיכום" tab: { hi: its header row (from 0), C: the column of each field, list: its contacts
  // (each with its row, from 1) }, or null.
  function contactTable(rows) {
    const start = rows.findIndex((r) => r && /^אנשי קשר/.test(clean(r[0])));
    if (start < 0) return null;
    const hi = rows.findIndex((r, i) => i > start && r && clean(r[1]) === 'שם');
    if (hi < 0) return null;
    const head = rows[hi].map(clean);
    const col = (name) => head.findIndex((h) => h === name);
    const C = { category: 0, name: col('שם'), phone: col('טלפון'), email: col('מייל'), role: col('ארגון / תפקיד'), projects: col('פרויקטים') };
    const list = [];
    let section = '';
    for (let i = hi + 1; i < rows.length; i++) {
      const r = rows[i]; if (!r) continue;
      const get = (k) => (C[k] >= 0 ? clean(r[C[k]]) : '');
      const first = clean(r[0]), name = get('name');
      if (first && !name && r.slice(1).every((x) => !clean(x))) { section = first; continue; }
      if (!name) continue;
      list.push({ id: 'ct-' + hash(name + '|' + get('email') + '|' + get('phone')), section, category: first, name, phone: get('phone'), email: get('email'), role: get('role'), projects: get('projects'), row: i + 1 });
    }
    return { hi, C, list };
  }
  function parseContacts(rows, out) {
    const t = contactTable(rows);
    if (t) t.list.forEach((c) => { const x = Object.assign({}, c); delete x.row; out.push(x); });
  }
  // The cells of a contact's fields: [{ col (from 0), value }].
  const contactCells = (table, ch) => Object.keys(ch).filter((k) => table.C[k] >= 0).map((k) => ({ col: table.C[k], value: ch[k] }));
  // Where a new contact goes: the row (from 1) right after the last contact of its category, else after the last contact.
  function contactRowFor(table, category) {
    const same = table.list.filter((c) => c.category === clean(category));
    const after = (clean(category) && same.length ? same : table.list).slice(-1)[0];
    return after ? after.row + 1 : table.hi + 2;
  }

  // Matches a project heading in the sheet ("מכבי השלום – בריאות הנפש, שטח גדול (אגדתא)") to a project
  // on the site, by the distinctive words they share (names, numbers), not generic ones like "בית ספר".
  // Returns the best project, or null when nothing fits well enough.
  const GENERIC = ['של', 'עם', 'את', 'בית', 'ספר', 'בתי', 'בי"ס', 'ביס', 'מגרש', 'רחוב', 'מרכז', 'עיריית', 'כללי', 'שלב', 'תוספת', 'תכנון', 'מבנה', 'מבני', 'פרויקט', 'משימות'];
  const words = (s) => clean(s).replace(/[–\-(),'׳״/+:.]/g, ' ').split(' ').map((w) => w.replace(/^ו(?=..)/, ''))
    .filter((w) => w.length > 1 && !GENERIC.includes(w));
  const same = (a, b) => a === b || (a.length > 2 && b.length > 2 && (a.startsWith(b) || b.startsWith(a)));
  function matchProject(group, client, projects) {
    const cw = words(client);
    const g = words(group).filter((w) => !cw.some((c) => same(w, c)));
    let best = null, bestScore = 0;
    projects.forEach((p) => {
      // A project's other names (p.aliases, e.g. its heading in the sheet) count like its name.
      [p.name].concat(p.aliases || []).forEach((name) => {
        const nw = words(name), pw = words(name + ' ' + (p.location || ''));
        const hit = g.filter((w) => pw.some((x) => same(w, x))).length;
        let score = hit ? hit / Math.max(Math.min(g.length, nw.length), 1) : 0;
        if (hit && cw.some((w) => words(p.client || '').some((x) => same(w, x)))) score += 0.2;
        if (score > bestScore) { bestScore = score; best = p; }
      });
    });
    if (bestScore >= 0.6) return best;
    // A tab that is itself one project ("שמידמן 3").
    const own = cw.length ? projects.filter((p) => cw.every((w) => words(p.name).some((x) => same(w, x)))) : [];
    return own.length === 1 ? own[0] : null;
  }

  // ---------- Site -> sheet (the way back) ----------
  // What the site changed in a task is written into its row: the site's values in the sheet's words.
  const STATUS_OUT = { todo: 'פתוח', doing: 'בטיפול', waiting: 'ממתין לאחרים', done: 'בוצע' };
  const PRIORITY_OUT = { urgent: 'דחוף מאוד', high: 'דחוף', medium: 'רגיל', low: 'נמוך' };
  // Dates are written as the sheet keeps them: a day number (the column's format shows it as 17.11.2026), so the
  // sheet's own counts ("באיחור") keep working. "2026-11-17" -> 46343; '' clears the cell.
  const outDate = (iso) => { const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 + 25569 : ''; };
  // "עדכון אחרון": the local date and time as a day number with its fraction (the column shows 26.11.2026 12:08).
  const stamp = (d) => (Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()) / 86400000) + 25569;
  // The task's notes on the site are the sheet's "פירוט" with the contact and "מקור / הערות" lines added (see parse);
  // this splits them back. The contact line is left out: the contact has fields of its own.
  function splitNotes(notes) {
    const detail = [], source = [];
    String(notes || '').split('\n').forEach((l) => {
      const c = clean(l);
      if (!c || /^איש קשר:/.test(c)) return;
      const m = c.match(/^מקור:\s*(.*)$/);
      if (m) source.push(m[1]); else detail.push(c);
    });
    return { detail: detail.join(' '), source: source.join(' ') };
  }
  // The fields the sheet keeps, of a task on the site, in a form that compares.
  function fields(t) {
    const n = splitNotes(t.notes);
    return { title: clean(t.title), detail: n.detail, source: n.source, who: clean(t.assignee), due: t.due || '', pri: t.priority || 'medium',
      status: t.status || 'todo', contact: clean(t.contactName), phone: clean(t.contactPhone) };
  }
  // The fields that differ from base (what the sheet had), as sheet cell values.
  // The phone is not written: the sheet fills it from its contacts list (a formula over the "מי מטפל" column).
  function changes(now, base) {
    const out = {};
    Object.keys(now).forEach((k) => {
      if (k === 'phone' || (base && now[k] === base[k])) return;
      if (k === 'due') out.due = outDate(now.due);
      else if (k === 'pri') out.pri = PRIORITY_OUT[now.pri] || '';
      else if (k === 'status') out.status = STATUS_OUT[now.status] || '';
      else out[k] = now[k];
    });
    return out;
  }
  // The row (from 1) of a task in a tab's current cells: by its id, else in its group by its number, else by its title.
  function findRow(tab, rows, want) {
    const list = parse([{ name: tab, rows }]).tasks;
    let t = list.find((x) => x.id === want.id);
    if (!t && want.num) t = list.find((x) => x.group === want.group && x.num === want.num);
    if (!t && want.title) t = list.find((x) => x.group === want.group && clean(x.title) === clean(want.title));
    return t ? t.row : 0;
  }
  // Where a new task of a group goes: the row (from 1) right after the group's last task, or right after its heading.
  // group '' is the tab's first tasks (before any project heading). 0 when the group is not in the tab.
  function groupEnd(rows, group) {
    const tab = columns(rows); if (!tab) return 0;
    const parsed = parse([{ name: 'x', rows }]);
    const mine = parsed.tasks.filter((t) => t.group === group);
    if (mine.length) return mine[mine.length - 1].row + 1;
    if (!group) return tab.hi + 2;
    const h = rows.findIndex((r, i) => i > tab.hi && r && clean(r[0]) === group && r.slice(1).every(blank));
    return h < 0 ? 0 : h + 2;
  }
  // The cells to write in a row: [{ col (from 0), value }], with "עדכון אחרון" set to now.
  function cells(rows, ch, now) {
    const tab = columns(rows); if (!tab) return [];
    const out = [];
    Object.keys(ch).forEach((k) => { if (tab.C[k] >= 0) out.push({ col: tab.C[k], value: ch[k] }); });
    if (out.length && tab.C.updated >= 0) out.push({ col: tab.C.updated, value: stamp(now || new Date()) });
    return out;
  }
  const colName = (i) => { let s = ''; i += 1; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };

  const api = { SUMMARY, contactTable, contactCells, contactRowFor, readXlsx, parse, matchProject, toDate, hash, taskId, fields, changes, findRow, groupEnd, cells, colName, splitNotes, outDate };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FemySheet = api;
})(typeof window !== 'undefined' ? window : globalThis);
