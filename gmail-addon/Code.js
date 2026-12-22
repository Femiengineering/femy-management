// פמי הנדסה - תוסף ל-Gmail: פתיחת משימה באתר מתוך מייל פתוח.
// Runs in Google Apps Script as the user who opened the mail, with their own access to the company's Drive. It has no
// server and no key. It writes where the site writes: tasks.json in "נתוני מערכת הניהול", and a row in the sheet
// "משימות פמי" when the project has a heading there. The sheet's rules come from sheet-sync.js, which is a file of this
// Apps Script project too (see README.md).

var FEMY = {
  site: 'https://femiengineering.github.io/femy-management/',
  // The same ids as in google-config.js.
  projectsFolderId: '1rb3m55bbrVh0rFku9uRB5GaCBsR-VLCV',
  tasksSheetId: '1kwUxnrAQ6zAz2AkFjsR5rHEIKzQGbjo2_Qr0Sm8gSwQ',
  sharedFolder: 'נתוני מערכת הניהול'
};
// As in index.html.
var STATUS = { todo: 'לביצוע', doing: 'בתהליך', waiting: 'ממתין', done: 'הושלם' };
var PRIORITY = { urgent: 'דחוף', high: 'גבוהה', medium: 'בינונית', low: 'נמוכה' };
var MAX_OPTIONS = 100; // a card's list takes no more

// ---------- The card on an open mail ----------
function onMail(e) {
  try { return mailCard(e); } catch (err) { return errorCard(err); }
}

function mailCard(e) {
  var mail = readMail(e), data = readTasks().data;
  data = rewrite(data);
  var card = CardService.newCardBuilder().setHeader(CardService.newCardHeader().setTitle('משימות פמי'));
  tasksOfThread(data, mail).forEach(function (t) { card.addSection(taskSection(t)); });
  return card.addSection(formSection(mail, data)).build();
}

function taskSection(t) {
  var lines = [STATUS[t.status] || '', t.assignee ? 'אחראי: ' + t.assignee : '', t.due ? 'יעד: ' + t.due.split('-').reverse().join('.') : ''].filter(Boolean);
  var s = CardService.newCardSection().setHeader('כבר נפתחה משימה מהמייל הזה')
    .addWidget(CardService.newDecoratedText().setText(esc(t.title)).setWrapText(true).setBottomLabel(lines.join(' · ')));
  var row = CardService.newButtonSet();
  // Finishing a recurring task opens the next one, and only the site does that.
  if (t.status !== 'done' && !t.repeat) row.addButton(CardService.newTextButton().setText('סימון שהושלמה').setOnClickAction(action('onDone', { id: t.id })));
  row.addButton(CardService.newTextButton().setText('למשימות באתר').setOpenLink(CardService.newOpenLink().setUrl(FEMY.site + '#tasks')));
  return s.addWidget(row);
}

function formSection(mail, data) {
  var s = CardService.newCardSection().setHeader('משימה חדשה מהמייל');
  s.addWidget(CardService.newTextInput().setFieldName('title').setTitle('כותרת').setValue(mail.subject));
  var place = select('place', 'פרויקט');
  placeOptions(readSettings()).forEach(function (o, i) { place.addItem(o[1], o[0], i === 0); });
  s.addWidget(place);
  var who = select('assignee', 'אחראי').addItem('ללא', '', true);
  assignees(data).slice(0, MAX_OPTIONS - 1).forEach(function (a) { who.addItem(a, a, false); });
  s.addWidget(who);
  s.addWidget(CardService.newDatePicker().setFieldName('due').setTitle('תאריך יעד'));
  var pri = select('priority', 'עדיפות');
  Object.keys(PRIORITY).forEach(function (k) { pri.addItem(PRIORITY[k], k, k === 'medium'); });
  s.addWidget(pri);
  s.addWidget(CardService.newTextInput().setFieldName('notes').setTitle('הערות').setMultiline(true));
  return s.addWidget(CardService.newTextButton().setText('שמירה במשימות פמי').setTextButtonStyle(CardService.TextButtonStyle.FILLED).setOnClickAction(action('onSave')));
}

function select(name, title) {
  return CardService.newSelectionInput().setType(CardService.SelectionInputType.DROPDOWN).setFieldName(name).setTitle(title);
}
function action(fn, params) {
  var a = CardService.newAction().setFunctionName(fn).setLoadIndicator(CardService.LoadIndicator.SPINNER);
  return params ? a.setParameters(params) : a;
}
function esc(s) { return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function say(text, card) {
  var r = CardService.newActionResponseBuilder().setNotification(CardService.newNotification().setText(text));
  if (card) r.setNavigation(CardService.newNavigation().updateCard(card));
  return r.build();
}
function errorCard(err) {
  return CardService.newCardBuilder().setHeader(CardService.newCardHeader().setTitle('משימות פמי'))
    .addSection(CardService.newCardSection().addWidget(CardService.newTextParagraph().setText('לא הצלחתי לקרוא את המשימות: ' + esc(err && err.message)))).build();
}

// ---------- The buttons ----------
function onSave(e) {
  try {
    var f = formOf(e), mail = readMail(e);
    if (!f.title) return say('צריך לכתוב כותרת למשימה');
    var msg = addTask(f, mail);
    return say(msg, mailCard(e));
  } catch (err) { return say('המשימה לא נשמרה: ' + err.message); }
}
function onDone(e) {
  try {
    var id = (e.commonEventObject.parameters || {}).id;
    finishTask(id);
    return say('המשימה סומנה כהושלמה', mailCard(e));
  } catch (err) { return say('המשימה לא עודכנה: ' + err.message); }
}

function formOf(e) {
  var inp = (e.commonEventObject && e.commonEventObject.formInputs) || {};
  var text = function (k) { return inp[k] && inp[k].stringInputs ? String(inp[k].stringInputs.value[0] || '').trim() : ''; };
  var ms = inp.due && inp.due.dateInput && inp.due.dateInput.msSinceEpoch;
  return { title: text('title').replace(/\s+/g, ' '), place: text('place'), assignee: text('assignee'), priority: PRIORITY[text('priority')] ? text('priority') : 'medium',
    notes: text('notes'), due: ms ? new Date(Number(ms)).toISOString().slice(0, 10) : '' };
}

// ---------- The mail ----------
function readMail(e) {
  GmailApp.setCurrentMessageAccessToken(e.gmail.accessToken);
  var m = GmailApp.getMessageById(e.gmail.messageId);
  var user = Session.getEffectiveUser().getEmail().toLowerCase();
  return { subject: m.getSubject() || '(ללא נושא)', from: m.getFrom(), threadId: threadHex(e.gmail.threadId) || m.getThread().getId(), user: user,
    snippet: function () { return m.getPlainBody().replace(/\s+/g, ' ').trim().slice(0, 200); } };
}
// Gmail gives a thread either as the hex id its links use, or as "thread-f:<decimal>".
function threadHex(id) {
  var m = String(id || '').match(/^(?:thread-f:)(\d+)$/);
  if (m) return BigInt(m[1]).toString(16);
  return /^[0-9a-f]{10,}$/.test(String(id || '')) ? id : '';
}
// The same text the site puts in a task made from a mail, so the site finds the thread too (tlNotes in index.html).
function notesOf(f, mail) {
  return [f.notes, 'ממייל של ' + mail.from + ':', mail.snippet(), 'https://mail.google.com/mail/u/?authuser=' + encodeURIComponent(mail.user) + '#all/' + mail.threadId].filter(Boolean).join('\n');
}
// A thread's id is different in every mailbox, so only links of this user's own mailbox count.
function threadOf(notes, user) {
  var re = /mail\.google\.com\/mail\/u\/[^\s#]*authuser=([^&#\s]+)[^\s#]*#all\/([\w-]+)/g, m, id = '';
  while ((m = re.exec(String(notes || '')))) { var who = m[1]; try { who = decodeURIComponent(who); } catch (x) { /* as is */ } if (who.toLowerCase() === user) id = m[2]; }
  return id;
}
function tasksOfThread(data, mail) {
  return tasksOf(data).filter(function (t) { return mail.threadId && threadOf(t.notes, mail.user) === mail.threadId; });
}

// ---------- The site's files ----------
function sharedFile(name) {
  var cache = CacheService.getUserCache(), id = cache.get('file:' + name);
  if (id) return DriveApp.getFileById(id);
  var dirs = DriveApp.getFolderById(FEMY.projectsFolderId).getFoldersByName(FEMY.sharedFolder), found = null;
  while (dirs.hasNext()) {
    var files = dirs.next().getFilesByName(name);
    while (files.hasNext()) { var x = files.next(); if (!x.isTrashed() && (!found || x.getDateCreated() < found.getDateCreated())) found = x; } // the oldest, as on the site
  }
  if (!found) throw new Error('הקובץ ' + name + ' לא נמצא ב-Drive');
  cache.put('file:' + name, found.getId(), 21600);
  return found;
}
function readTasks() {
  var file = sharedFile('tasks.json'), data = JSON.parse(file.getBlob().getDataAsString('UTF-8'));
  if (!data || !data.tasks) throw new Error('קובץ המשימות לא נקרא'); // never written over
  return { file: file, data: data };
}
function readSettings() { return JSON.parse(sharedFile('settings.json').getBlob().getDataAsString('UTF-8')).entries || {}; }
function tasksOf(data) { return Object.keys(data.tasks).map(function (id) { return data.tasks[id].v; }).filter(Boolean); }
function assignees(data) {
  var seen = {}; tasksOf(data).forEach(function (t) { if (t.assignee) seen[t.assignee] = 1; });
  return Object.keys(seen).sort();
}
// The places of the site's task form: none ("משימות פמי"), a project, or a client's general tasks ("cl:" + the client).
function placeOptions(entries) {
  var projects = Object.keys(entries).filter(function (k) { return /^p:/.test(k); }).map(function (k) { return entries[k].v; }).filter(Boolean);
  var clients = {}; projects.forEach(function (p) { var c = (p.client || '').trim(); if (c) clients[c] = 1; });
  var open = projects.filter(function (p) { return p.status !== 'done'; }).sort(function (a, b) { return String(a.name).localeCompare(String(b.name), 'he'); });
  return [['', 'משימות פמי']].concat(open.map(function (p) { return [p.id, p.name || p.id]; }), Object.keys(clients).sort().map(function (c) { return ['cl:' + c, c + ' - כללי']; })).slice(0, MAX_OPTIONS);
}

// ---------- Writing a task ----------
// The open sites write tasks.json too, and whoever writes last replaces the file. A site finds out that its write was
// lost and merges it again (task-share.js). Here: read just before writing, look again a moment later, and put the
// change back if a site went over it. What is still not certain is looked at again when the add-on opens (rewrite).
function change(edit, ok) {
  var lock = LockService.getUserLock(); lock.waitLock(10000);
  try {
    for (var i = 0; i < 3; i++) {
      var r = readTasks();
      if (i && ok(r.data)) return;
      edit(r.data);
      r.data.updatedAt = new Date().toISOString(); r.data.updatedBy = Session.getEffectiveUser().getEmail();
      r.file.setContent(JSON.stringify(r.data));
      Utilities.sleep(2500);
    }
    if (!ok(readTasks().data)) throw new Error('הקובץ תפוס, נסו שוב בעוד רגע');
  } finally { lock.releaseLock(); }
}

function addTask(f, mail) {
  var cl = /^cl:/.test(f.place) ? f.place.slice(3) : '';
  var t = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7), title: f.title, projectId: cl ? '' : f.place, client: cl, assignee: f.assignee,
    contactName: '', contactPhone: '', priority: f.priority, status: 'todo', due: f.due, notes: notesOf(f, mail) };
  var data = readTasks().data;
  if (tasksOfThread(data, mail).some(function (x) { return x.title === t.title && x.status !== 'done'; })) return 'המשימה הזאת כבר נפתחה מהמייל';
  var msg = 'המשימה נוספה למשימות פמי';
  try { sheetRow(t, data); } catch (err) { console.error(err); msg = 'המשימה נוספה לאתר, אבל לא נכתבה בגיליון'; }
  var entry = entryOf(t);
  keep(entry);
  change(function (d) { put(d, entry); }, function (d) { return has(d, entry); });
  return msg;
}
function entryOf(t) {
  var at = new Date().toISOString(), f = {};
  Object.keys(t).forEach(function (k) { if (t[k] !== '') f[k] = at; });
  return { v: t, at: at, by: Session.getEffectiveUser().getEmail(), f: f };
}
function put(d, entry) { d.tasks[entry.v.id] = entry; if (d.deleted) delete d.deleted[entry.v.id]; }
// Also true once it was deleted on the site, so it does not come back.
function has(d, entry) { return !!d.tasks[entry.v.id] || !!(d.deleted && d.deleted[entry.v.id]); }

function keep(entry) { try { PropertiesService.getUserProperties().setProperty('last', JSON.stringify(entry)); } catch (x) { /* too long to keep: only the look a moment later is left */ } }
function rewrite(data) {
  var P = PropertiesService.getUserProperties(), s = P.getProperty('last'), entry = null;
  if (!s) return data;
  try { entry = JSON.parse(s); } catch (x) { /* ignore */ }
  // A row of the sheet comes back with the sheet, maybe under another id.
  var fresh = entry && !entry.v.sheet && Date.now() - Date.parse(entry.at) < 3600000;
  if (fresh && !has(data, entry)) { change(function (d) { put(d, entry); }, function (d) { return has(d, entry); }); data = readTasks().data; }
  else if (!fresh) P.deleteProperty('last');
  return data;
}

function finishTask(id) {
  var at = '';
  change(function (d) {
    var r = d.tasks[id]; if (!r) throw new Error('המשימה כבר לא קיימת');
    var now = new Date().toISOString();
    at = r.at >= now ? new Date(Date.parse(r.at) + 1).toISOString() : now;
    r.v.status = 'done'; r.v.doneAt = Date.now();
    delete r.v.sheetDev; // any open site writes it to the sheet
    r.at = at; r.by = Session.getEffectiveUser().getEmail(); r.f = Object.assign({}, r.f, { status: at, doneAt: at, sheetDev: at });
  }, function (d) { return !d.tasks[id] || d.tasks[id].v.status === 'done' || d.tasks[id].at > at; });
}

// A new task of a project that has a heading in the sheet gets its row, as flushSheetOut in index.html does. The heading
// is known from the project's other tasks. A task with no such heading stays on the site only.
function sheetRow(t, data) {
  var mate = t.projectId && tasksOf(data).filter(function (x) { return x.sheet && x.sheetGroup && x.projectId === t.projectId; })[0];
  if (!mate) return;
  var fold = function (s) { return String(s).replace(/\s+/g, ' ').trim(); };
  var tab = mate.sheetTab || mate.sheetClient, group = mate.sheetGroup;
  var sheet = SpreadsheetApp.openById(FEMY.tasksSheetId).getSheets().filter(function (s) { return fold(s.getName()) === fold(tab); })[0];
  if (!sheet) throw new Error('הלשונית ' + tab + ' לא נמצאה בגיליון');
  var rows = sheet.getDataRange().getDisplayValues(), at = FemySheet.groupEnd(rows, group);
  if (!at) return;
  sheet.insertRowAfter(at - 1);
  var f = FemySheet.fields(t);
  FemySheet.cells(rows.slice(0, at - 1).concat([[]], rows.slice(at - 1)), FemySheet.changes(f, null), new Date()).forEach(function (c) {
    if (c.value === '') return;
    // The apostrophe keeps a text from the mail a text: never a formula or a date.
    var text = typeof c.value === 'string' && (c.value === f.title || c.value === f.detail || c.value === f.source);
    sheet.getRange(at, c.col + 1).setValue(text ? "'" + c.value : c.value);
  });
  SpreadsheetApp.flush();
  var id = FemySheet.taskId(tab, group, '', t.title);
  Object.assign(t, { sheet: true, sheetClient: tab, sheetTab: tab, sheetGroup: group, sheetNum: '', sheetBase: f, sheetStatus: t.status, sheetWroteAt: Date.now() });
  if (!data.tasks[id]) { t.wasId = t.id; t.id = id; }
}
