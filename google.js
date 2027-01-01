// פמי הנדסה - חיבור לחשבון Google האישי של כל משתמש: יומן, Gmail ו-Google Drive.
// Uses Google Identity Services (OAuth 2.0 token flow in the browser, no server).
// Each signed-in user of the site connects their own Google account. What this
// browser keeps is stored under that user's key only, so one user never sees
// another user's calendar, mail or files.
// With tokenServer set in google-config.js (the worker/ folder), the connection
// is permanent: one approval per device, then silent renewal. Without it, tokens
// last about an hour and one click renews them.
(function () {
  'use strict';
  const cfg = window.FEMY_GOOGLE || {};
  const enabled = !!cfg.clientId;

  const SCOPES = [
    'https://www.googleapis.com/auth/calendar.events', // read and add events in the user's calendars
    'https://www.googleapis.com/auth/gmail.readonly', // read the inbox
    'https://www.googleapis.com/auth/gmail.send', // send mail as the user
    'https://www.googleapis.com/auth/gmail.compose', // a reply ready in the project's thread, to send from Gmail
    'https://www.googleapis.com/auth/gmail.modify', // a mail read on the site is marked as read in Gmail too
    'https://www.googleapis.com/auth/drive.readonly', // browse the user's Drive files
    'https://www.googleapis.com/auth/drive.file', // create and update files the site made
    'https://www.googleapis.com/auth/drive', // write the reports into the Google Docs the office opened in the project folders
    'https://www.googleapis.com/auth/contacts.readonly', // participants for a new meeting, from the user's Google contacts
    'https://www.googleapis.com/auth/contacts.other.readonly', // ... and from the people they have mailed ("other contacts")
  ];
  // A wide permission includes the narrow ones, so only what is really missing is asked for again.
  const INCLUDED = { 'gmail.readonly': 'gmail.modify', 'gmail.send': 'gmail.modify', 'gmail.compose': 'gmail.modify', 'drive.readonly': 'drive', 'drive.file': 'drive' };
  // The permissions of SCOPES that this connection does not have (added to the site since, or not ticked), by short name.
  function missingScopes() {
    if (!rec || !rec.email || !rec.scope) return [];
    const has = new Set(rec.scope.split(/\s+/).map((x) => x.split('/auth/')[1]));
    return SCOPES.map((x) => x.split('/auth/')[1]).filter((x) => !has.has(x) && !has.has(INCLUDED[x]));
  }
  const STORE = 'femy-google:';

  let userKey = null; // the site user this browser is signed in as
  let hint = ''; // their email, suggested to Google as the account to pick
  let rec = null; // { token, exp, scope, email }
  let client = null; // token client (hourly mode)
  let pending = null;
  let popup = null; // Google's window, while the user approves in it
  const listeners = [];

  // Load the Google Identity Services library up front, so a click can open the popup right away.
  let gisReady = null;
  function loadGis() {
    if (gisReady) return gisReady;
    gisReady = new Promise((resolve, reject) => {
      if (window.google && google.accounts && google.accounts.oauth2) { resolve(); return; }
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => { gisReady = null; reject(new Error('טעינת ספריית Google נכשלה')); };
      document.head.appendChild(s);
    });
    return gisReady;
  }

  function read() {
    try { rec = JSON.parse(localStorage.getItem(STORE + userKey) || 'null'); } catch (e) { rec = null; }
  }
  function write() {
    try { if (rec) localStorage.setItem(STORE + userKey, JSON.stringify(rec)); else localStorage.removeItem(STORE + userKey); } catch (e) { /* ignore */ }
    notify();
  }
  const notify = () => listeners.forEach((f) => { try { f(status()); } catch (e) { /* ignore */ } });
  // What another tab of the site stored for this user, or null.
  function stored() {
    try { return JSON.parse(localStorage.getItem(STORE + userKey) || 'null'); } catch (e) { return null; }
  }
  // Another tab renewed the connection, or connected again: this tab goes on with what that tab stored, and never
  // with an old device key of its own (the server refuses it, and the good connection would be deleted with it).
  function adopt() {
    const o = stored();
    if (o && (!rec || o.device !== rec.device || (o.token !== rec.token && (o.exp || 0) > (rec.exp || 0)))) { rec = o; return true; }
    return false;
  }
  window.addEventListener('storage', (e) => {
    if (!userKey || (e.key !== null && e.key !== STORE + userKey)) return;
    const was = JSON.stringify([rec && rec.email, rec && rec.device, valid()]);
    rec = stored(); // null: disconnected in the other tab
    if (JSON.stringify([rec && rec.email, rec && rec.device, valid()]) !== was) notify();
  });

  function init(key, email) {
    userKey = String(key || '').toLowerCase();
    hint = email || '';
    client = null; pending = popup = null;
    read();
    if (enabled) loadGis().catch(() => {});
  }
  // Always-on mode: with a token server (worker/), the browser keeps only a device key
  // and gets fresh access tokens from the server, with no popup, for as long as the
  // user stays connected. Without one, tokens last an hour and renewing needs a click.
  const server = String(cfg.tokenServer || '').replace(/\/+$/, '');
  const persistent = enabled && !!server;
  // The connection server could not be reached: until it answers again, the site works like the hourly mode
  // (a token straight from Google's popup), so calendar, mail and Drive keep working.
  let serverDown = false;
  // One failed request says little (a computer that woke up, a network that changed): the connection counts as down
  // only after the server missed several checks in a row, and it is checked until it answers. No click is needed.
  let misses = 0, probeT = null, probing = false;
  function serverUp() {
    const was = misses > 0;
    misses = 0; serverDown = false; clearTimeout(probeT); probeT = null;
    if (was) notify();
  }
  function serverMissed() {
    if (navigator.onLine !== false) misses++; // no internet at all says nothing about the server
    else misses = Math.max(misses, 1);
    if (misses >= 4 && !serverDown) { serverDown = true; notify(); }
    clearTimeout(probeT);
    probeT = setTimeout(probe, serverDown ? 30000 : 5000);
  }
  async function probe() {
    if (probing || !misses) return;
    probing = true; clearTimeout(probeT);
    let ok = false;
    try { await fetch(server + '/zoom/status', { cache: 'no-store', signal: limit(10000) }); ok = true; } catch (e) { /* still down */ }
    probing = false;
    if (ok) serverUp(); else serverMissed();
  }
  const limit = (ms) => (window.AbortSignal && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined);
  window.addEventListener('online', probe);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') probe(); });

  const fresh = () => !!(rec && rec.token && rec.exp > Date.now() + 60000);
  // "valid" = the site can call Google now without asking the user for anything.
  const valid = () => fresh() || !!(persistent && !serverDown && rec && rec.device);
  function status() {
    return { enabled, persistent, serverDown, connected: !!(rec && rec.email), valid: valid(), missing: missingScopes(), gmailCompose: rec && rec.scope ? /auth\/gmail\.compose( |$)/.test(rec.scope) : null, gmailModify: rec && rec.scope ? /auth\/gmail\.modify( |$)/.test(rec.scope) : null, driveWrite: rec && rec.scope ? / https:\/\/www\.googleapis\.com\/auth\/drive( |$)/.test(' ' + rec.scope) : null, contacts: rec && rec.scope ? /auth\/contacts\.(other\.)?readonly( |$)/.test(rec.scope) : null, email: (rec && rec.email) || '', exp: rec ? rec.exp : 0 };
  }
  const onChange = (f) => listeners.push(f);

  const gisMissing = () => !(window.google && google.accounts && google.accounts.oauth2);
  const notReady = () => { loadGis().catch(() => {}); return Promise.reject(new Error('ספריית Google עדיין נטענת. נסו שוב בעוד רגע')); };
  const popupError = (e) => {
    const t = e && e.type;
    return Object.assign(new Error(t === 'popup_closed' ? 'החלון נסגר לפני שהחיבור הסתיים' : t === 'popup_failed_to_open' ? 'הדפדפן חסם את החלון. אפשרו חלונות קופצים ונסו שוב' : 'החיבור נכשל'), { code: t });
  };
  const hintFor = () => (rec && rec.email) || hint || undefined;

  async function post(path, body) {
    let r;
    const renew = path === '/token'; // safe to ask again, and must never hang: every read waits for it
    // A phone that comes back from the camera (or from the background) often fails the first requests for a
    // moment: a few more tries before giving up.
    for (let i = 0; ; i++) {
      try {
        r = await fetch(server + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: renew ? limit(15000) : undefined });
        if (!renew || r.status < 500 || i >= 3) break;
      } catch (e) {
        if (i >= 3) {
          serverMissed();
          throw Object.assign(new Error(navigator.onLine === false ? 'אין חיבור לאינטרנט' : serverDown ? 'שרת החיבור ל-Google לא זמין. לחצו "חיבור לחשבון Google" כדי להתחבר ישירות לשעה' : 'שרת החיבור ל-Google לא ענה. האתר ממשיך לנסות לבד'), { network: true, code: serverDown ? 'reconnect' : 'server' });
        }
      }
      await new Promise((res) => setTimeout(res, 700 * (i + 1)));
    }
    serverUp();
    let j = {};
    try { j = await r.json(); } catch (e) { /* ignore */ }
    if (!r.ok) throw Object.assign(new Error(renew && r.status >= 500 ? 'חידוש החיבור ל-Google לא הצליח כרגע. נסו שוב בעוד רגע' : j.error || 'HTTP ' + r.status), { status: r.status, code: j.error });
    return j;
  }
  function keep(j, extra) {
    rec = Object.assign({}, rec, extra, { token: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000, scope: j.scope, email: j.email || (rec && rec.email) || '' });
    write();
    return rec.token;
  }

  // Returns a valid access token. In always-on mode it renews silently from the server.
  // When the user still has to approve (first time, or after a disconnect) it opens
  // Google's popup, so call it straight from a click, before any other await.
  function token() {
    if (!enabled) return Promise.reject(Object.assign(new Error('החיבור ל-Google עדיין לא הוגדר באתר'), { code: 'not-configured' }));
    if (!userKey) return Promise.reject(new Error('לא מחובר למערכת'));
    if (fresh()) return Promise.resolve(rec.token);
    if (pending) return pending;
    if (adopt() && fresh()) return Promise.resolve(rec.token);
    if (persistent && !serverDown && rec && rec.device) {
      const device = rec.device;
      const mine = pending = post('/token', { device }).then((j) => {
        if (pending === mine) pending = null;
        if (rec && rec.device === device) return keep(j);
        // Disconnected, or connected again, while the answer was on its way: it belongs to the old connection.
        if (rec) return token();
        throw Object.assign(new Error('החיבור ל-Google נותק'), { code: 'reconnect' });
      }, (e) => {
        if (pending === mine) pending = null;
        if (e.status === 401) {
          const o = stored(); // connected again in another tab: go on with that connection
          if (o && o.device && o.device !== device) rec = o;
          if (rec && rec.device && rec.device !== device) return token();
          mailWipe(); rec = null; write(); e.message = 'החיבור ל-Google בוטל. לחצו "חיבור לחשבון Google" כדי להתחבר מחדש'; e.code = 'reconnect';
        }
        throw e;
      });
      return pending;
    }
    return connect();
  }

  // True when a token can be had without a popup (for background work such as syncing).
  const silent = () => !!(enabled && userKey && (fresh() || (persistent && !serverDown && rec && rec.device)));

  // The key that shows the sync server this device is connected ('' when it is not): the server gives the
  // company's data only with it.
  const deviceKey = () => (enabled && userKey && persistent && rec && rec.device) || '';

  // Opens Google's popup and asks the user to approve. Call straight from a click.
  function connect() {
    if (!enabled) return token();
    if (gisMissing()) return notReady();
    if (popup) return popup; // a silent renewal that is under way does not hold back the user's click
    popup = pending = new Promise((resolve, reject) => {
      const done = () => { popup = pending = null; };
      const fail = (e) => { done(); reject(e); };
      if (persistent && !serverDown) {
        // Authorization code flow: the server trades the code for a long-lived refresh token.
        const cc = google.accounts.oauth2.initCodeClient({
          client_id: cfg.clientId, scope: SCOPES.join(' '), ux_mode: 'popup', include_granted_scopes: true, login_hint: hintFor(),
          callback: (r) => {
            if (!r || r.error || !r.code) { fail(Object.assign(new Error(r && (r.error_description || r.error) || 'החיבור נכשל'), { code: r && r.error })); return; }
            post('/exchange', { code: r.code }).then((j) => { done(); resolve(keep(j, { device: j.device })); }, (e) => {
              if (e.code === 'no_refresh_token') { e.message = 'עוד שלב אחד: לחצו שוב על "חיבור לחשבון Google" ואשרו את כל ההרשאות'; e.code = 'retry'; }
              fail(e);
            });
          },
          error_callback: (e) => fail(popupError(e)),
        });
        cc.requestCode();
        return;
      }
      if (!client) client = google.accounts.oauth2.initTokenClient({ client_id: cfg.clientId, scope: SCOPES.join(' '), include_granted_scopes: true, callback: () => {} });
      client.callback = async (r) => {
        if (!r || r.error || !r.access_token) { fail(Object.assign(new Error(r && (r.error_description || r.error) || 'החיבור נכשל'), { code: r && r.error })); return; }
        done();
        keep(r);
        if (!rec.email) {
          try { rec.email = (await (await api(null, 'https://gmail.googleapis.com/gmail/v1/users/me/profile')).json()).emailAddress || ''; write(); } catch (e) { /* not fatal */ }
        }
        resolve(rec.token);
      };
      client.error_callback = (e) => fail(popupError(e));
      client.requestAccessToken({ prompt: '', login_hint: hintFor() });
    });
    return pending;
  }

  // Sign-in to the site itself with Google (the sign-in page, for who forgot the password). Nobody is signed in yet, so
  // nothing is stored here and the rest of the site is not told: the caller checks the email against the site's users,
  // then accept(user) keeps the connection under that user, or refuse() drops it. The address comes from the connection
  // server, which asks Google for it. Call it straight from a click.
  function signIn(email) {
    if (!persistent) return Promise.reject(new Error('הכניסה עם Google לא הוגדרה באתר'));
    if (gisMissing()) return notReady();
    return new Promise((resolve, reject) => {
      google.accounts.oauth2.initCodeClient({
        client_id: cfg.clientId, scope: SCOPES.join(' '), ux_mode: 'popup', include_granted_scopes: true, login_hint: email || undefined,
        callback: (r) => {
          if (!r || r.error || !r.code) { reject(new Error(r && r.error === 'access_denied' ? 'הכניסה לא אושרה בחלון של Google' : 'הכניסה עם Google נכשלה. נסו שוב')); return; }
          post('/exchange', { code: r.code }).then((j) => resolve({
            email: String(j.email || '').toLowerCase(),
            accept(key) {
              const one = { token: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000, scope: j.scope, email: j.email || '', device: j.device };
              localStorage.setItem(STORE + String(key).toLowerCase(), JSON.stringify(one));
            },
            refuse() { post('/forget', { device: j.device }).catch(() => {}); },
          }), (e) => reject(e.code === 'no_refresh_token' ? new Error('עוד שלב אחד: לחצו שוב על "כניסה עם Google" ואשרו את כל ההרשאות') : e));
        },
        error_callback: (e) => reject(popupError(e)),
      }).requestCode();
    });
  }

  // A one-hour token straight from Google's popup, without the connection server: for when the server cannot be
  // reached. The device stays connected to the server as before. Call it straight from a click.
  function direct() {
    if (!enabled) return token();
    if (gisMissing()) return notReady();
    return new Promise((resolve, reject) => {
      const c = google.accounts.oauth2.initTokenClient({
        client_id: cfg.clientId, scope: SCOPES.join(' '), include_granted_scopes: true,
        callback: (r) => {
          if (!r || r.error || !r.access_token) { reject(Object.assign(new Error(r && (r.error_description || r.error) || 'החיבור נכשל'), { code: r && r.error })); return; }
          pending = null; keep(r); resolve(rec.token);
        },
        error_callback: (e) => reject(popupError(e)),
      });
      c.requestAccessToken({ prompt: '', login_hint: hintFor() });
    });
  }

  // "ניתוק": removes access in Google itself (on all devices, in always-on mode).
  function disconnect() {
    const t = rec && rec.token, device = rec && rec.device;
    mailWipe(); rec = null; write();
    if (persistent && device) { post('/revoke', { device }).catch(() => {}); return; }
    if (t && !gisMissing()) { try { google.accounts.oauth2.revoke(t, () => {}); } catch (e) { /* ignore */ } }
  }
  // On sign-out from the site: forget this user's connection in this browser only.
  // In always-on mode the next sign-in here takes one click, with no consent screen.
  function forget() {
    const device = rec && rec.device;
    const wiped = mailWipe();
    rec = null; write();
    if (persistent && device) post('/forget', { device }).catch(() => {});
    return wiped; // the page reloads after this: wait for it, so the kept mail list is really gone
  }

  // Google says "slow down" as 429, and also as 403 with a rate limit reason. The second is not a missing permission, so
  // it gets the status 429 here and the rest of the site never takes it for one. A full Drive is not "slow down".
  const slowDown = (status, err) => {
    if (status === 429) return true;
    if (status !== 403 || !err) return false;
    const why = [].concat(err.errors || [], err.details || []).map((x) => (x && x.reason) || '').join(' ');
    return !/storage/i.test(why + ' ' + err.message) && (/rate_?limit_?exceeded/i.test(why) || /rate ?limit|quota exceeded for|too many concurrent/i.test(err.message || ''));
  };
  // ---------- Gmail's limits ----------
  // Gmail lets each user do so much at the same moment and so much a minute; over that it refuses everything, also
  // opening a mail or moving it. So every Gmail request passes here: only some run together, what the user waits for goes
  // first, and background reading (opts.bg) leaves most of the minute to the user and stops while Gmail is busy.
  const GMAIL = /^https:\/\/gmail\.googleapis\.com\//;
  const GQ_MAX = 16, GQ_BG_UNITS = 2500; // requests together (each one in a batch counts); units in a minute, of about 6,000
  const gq = { on: 0, line: [], used: [], hot: 0, timer: 0 };
  const gqUnits = () => { const t = Date.now() - 60000; while (gq.used.length && gq.used[0][0] < t) gq.used.shift(); return gq.used.reduce((n, x) => n + x[1], 0); };
  const gqBusy = () => Date.now() < gq.hot;
  const gqHot = () => { gq.hot = Date.now() + 15000; };
  function gqNext() {
    clearTimeout(gq.timer);
    for (;;) {
      const quiet = !gqBusy() && gqUnits() < GQ_BG_UNITS;
      // 0: the user's action, 1: what the page shows, 2: background. An action gets a little extra room.
      const x = gq.line.filter((y) => y.pri < 2 || quiet).sort((a, b) => a.pri - b.pri)[0];
      if (!x || (gq.on && gq.on + x.n > GQ_MAX + (x.pri ? 0 : 4))) break;
      gq.line.splice(gq.line.indexOf(x), 1);
      gq.on += x.n; gq.used.push([Date.now(), x.units]);
      let held = true;
      const free = () => { if (held) { held = false; clearTimeout(late); gq.on -= x.n; gqNext(); } };
      const late = setTimeout(free, 30000); // a request that hangs does not hold the others
      x.go(free);
    }
    if (gq.line.length) gq.timer = setTimeout(gqNext, 1000);
  }
  const gqEnter = (url, o) => new Promise((go) => {
    const n = o.count || 1, write = !!o.method && o.method !== 'GET' && !o.count;
    gq.line.push({ n, go, units: n * (/\/threads\/[^/?]+(\?|$)/.test(o.count ? o.like : url) ? 40 : 10), pri: o.bg ? 2 : write || /format=full/.test(url) ? 0 : 1 });
    gqNext();
  });

  // Refused because Gmail is busy: waits and asks again, for a little over a minute (the limit is by the minute).
  // once: the caller does the waiting. e.waited: it was already asked again, so callers don't start over.
  async function api(tok, url, opts, again) {
    if (!GMAIL.test(url) || again) return apiOnce(tok, url, opts, again);
    const o = opts || {}, until = Date.now() + (o.bg ? 180000 : 70000);
    for (let i = 0; ; i++) {
      const free = await gqEnter(url, o);
      try { return await apiOnce(i ? await token() : tok, url, opts); } catch (e) {
        if (e.status !== 429) throw e;
        gqHot();
        const ms = Math.min(12000, 800 * Math.pow(2, i)) + Math.random() * 400;
        if (o.once || Date.now() + ms > until) throw Object.assign(e, { waited: !o.once });
        free(); await new Promise((res) => setTimeout(res, ms));
      } finally { free(); }
    }
  }
  async function apiOnce(tok, url, opts, again) {
    const t = tok || (rec && rec.token);
    let r;
    for (let i = 0; ; i++) {
      try { r = await fetch(url, Object.assign({}, opts, { headers: Object.assign({ Authorization: 'Bearer ' + t }, (opts && opts.headers) || {}) })); break; }
      catch (e) {
        if (i >= 2) throw Object.assign(new Error(navigator.onLine === false ? 'אין חיבור לאינטרנט' : 'אין חיבור ל-Google'), { network: true });
        await new Promise((res) => setTimeout(res, 700 * (i + 1)));
      }
    }
    if (r.status === 401 && rec) {
      if (rec.token === t) rec.exp = 0; // not a newer token that came meanwhile
      // Google ended the token early: a new one from the server and one more try, without bothering the user.
      if (!again && silent()) return apiOnce(await token(), url, opts, true);
      write();
    }
    if (!r.ok) {
      let err = null;
      try { err = (await r.json()).error; } catch (e) { /* ignore */ }
      const msg = (err && err.message) || '';
      throw Object.assign(new Error(msg || 'HTTP ' + r.status), { status: slowDown(r.status, err) ? 429 : r.status, needScope: r.status === 403 && /insufficient.*scope/i.test(msg) });
    }
    return r;
  }
  const json = async (url, opts) => (await api(await token(), url, opts)).json();

  // ---------- Calendar ----------
  const CAL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
  async function events(days) {
    const from = new Date(); from.setHours(0, 0, 0, 0);
    const to = new Date(from); to.setDate(to.getDate() + (days || 14));
    const q = new URLSearchParams({ timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: 'true', orderBy: 'startTime', maxResults: '100' });
    return ((await json(CAL + '?' + q)).items || []).filter((e) => e.status !== 'cancelled');
  }
  const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Jerusalem';
  // ev: { title, date (YYYY-MM-DD), start (HH:MM, empty for all day), end, location, description, attendees: [emails] }
  function eventBody(ev) {
    const body = { summary: ev.title, location: ev.location || undefined, description: ev.description || undefined };
    if (ev.start) {
      const end = ev.end || addMinutes(ev.start, 60);
      body.start = { dateTime: ev.date + 'T' + ev.start + ':00', timeZone: tz() };
      body.end = { dateTime: ev.date + 'T' + end + ':00', timeZone: tz() };
    } else {
      const d = new Date(ev.date + 'T00:00:00'); d.setDate(d.getDate() + 1);
      const z = (n) => String(n).padStart(2, '0');
      body.start = { date: ev.date };
      body.end = { date: d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate()) };
    }
    // attendees: emails, or the event's own attendee objects (an edit keeps who already answered)
    if (ev.attendees && ev.attendees.length) body.attendees = ev.attendees.map((a) => (typeof a === 'string' ? { email: a } : a));
    else if (ev.attendees) body.attendees = [];
    // recurrence: ['RRULE:...', 'EXDATE...'] for a repeating meeting, [] to make it a single one again.
    if (Array.isArray(ev.recurrence)) body.recurrence = ev.recurrence;
    if (ev.zoomId) body.extendedProperties = { private: { zoomId: String(ev.zoomId) } };
    return body;
  }
  function addMinutes(hhmm, m) {
    const [h, mi] = hhmm.split(':').map(Number);
    const t = Math.min(h * 60 + mi + m, 23 * 60 + 59);
    return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0');
  }
  // notify: 'all' / 'none' — whether Google mails the participants (default: all when there are any).
  async function createEvent(ev, eventId, notify) {
    const tok = await token();
    const body = JSON.stringify(eventBody(ev));
    const h = { 'Content-Type': 'application/json' };
    const invite = notify ? '?sendUpdates=' + notify : ev.attendees && ev.attendees.length ? '?sendUpdates=all' : '';
    if (eventId) {
      try { return await (await api(tok, CAL + '/' + encodeURIComponent(eventId) + invite, { method: 'PATCH', headers: h, body })).json(); }
      catch (e) { if (e.status !== 404 && e.status !== 410) throw e; }
    }
    return (await api(tok, CAL + invite, { method: 'POST', headers: h, body })).json();
  }

  // Changes some fields of an event (e.g. the end of a repeating series), as they are.
  async function patchEvent(eventId, fields, notify) {
    return (await api(await token(), CAL + '/' + encodeURIComponent(eventId) + '?sendUpdates=' + (notify || 'none'), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fields) })).json();
  }

  // Cancels (deletes) an event; notify 'all' mails the participants a cancellation.
  async function removeEvent(eventId, notify) {
    await api(await token(), CAL + '/' + encodeURIComponent(eventId) + '?sendUpdates=' + (notify || 'none'), { method: 'DELETE' });
  }

  // Answers an invitation (accepted / declined / tentative) as in Google Calendar: the user's own attendee entry
  // gets the new answer, and Google tells the organizer. Returns the updated event.
  async function getEvent(eventId, calendarId) {
    return json('https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(calendarId || 'primary') + '/events/' + encodeURIComponent(eventId));
  }
  async function respondEvent(eventId, status, calendarId) {
    const tok = await token();
    const url = 'https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(calendarId || 'primary') + '/events/' + encodeURIComponent(eventId);
    const e = await (await api(tok, url)).json();
    const list = e.attendees || [];
    const me = list.find((a) => a.self);
    if (!me) throw Object.assign(new Error('not_invited'), { code: 'not_invited' });
    const attendees = list.map((a) => (a.self ? Object.assign({}, a, { responseStatus: status }) : a));
    return (await api(tok, url + '?sendUpdates=all', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ attendees }) })).json();
  }

  // ---------- Google contacts (People API): participants for a new meeting ----------
  // Searches the user's contacts and "other contacts" (people they have mailed). Google asks for one empty
  // search first to warm its cache, so the first real search does that before.
  const PEOPLE = 'https://people.googleapis.com/v1/';
  let peopleWarm = null;
  let peopleOff = false; // Google refuses the contact search although the user approved it (People API is not enabled)
  async function contactSearch(q) {
    if (!(rec && rec.scope && /auth\/contacts\.(other\.)?readonly( |$)/.test(rec.scope))) return [];
    const tok = await token();
    const errs = [];
    const one = (path, mask) => api(tok, PEOPLE + path + '?' + new URLSearchParams({ query: q, readMask: mask, pageSize: '15' })).then((r) => r.json()).catch((e) => { errs.push(e); return {}; });
    if (!peopleWarm) {
      peopleWarm = Promise.all([
        api(tok, PEOPLE + 'people:searchContacts?query=&readMask=names').catch(() => null),
        api(tok, PEOPLE + 'otherContacts:search?query=&readMask=names').catch(() => null),
      ]);
    }
    await peopleWarm;
    const [a, b] = await Promise.all([one('people:searchContacts', 'names,emailAddresses'), one('otherContacts:search', 'names,emailAddresses')]);
    if (errs.length) peopleWarm = null; // the next search warms it again
    peopleOff = errs.length === 2 && errs.every((e) => e.status === 403 && !e.needScope);
    const out = [], seen = new Set();
    [].concat(a.results || [], b.results || []).forEach((x) => {
      const p = x.person || {};
      const name = ((p.names || [])[0] || {}).displayName || '';
      (p.emailAddresses || []).forEach((e) => {
        const email = String(e.value || '').toLowerCase();
        if (email && !seen.has(email)) { seen.add(email); out.push({ name, email }); }
      });
    });
    return out;
  }

  // ---------- Zoom: the company's account, through the connection server (worker/, docs/ZOOM-SETUP.md) ----------
  let zoomState = null;
  // { configured } — false when there is no server, or the company's Zoom keys are not set on it.
  function zoomStatus() {
    if (!server) return Promise.resolve({ configured: false });
    if (!zoomState) zoomState = fetch(server + '/zoom/status').then((r) => r.json()).catch(() => { zoomState = null; return { configured: false, down: true }; });
    return zoomState;
  }
  // m: { topic, start: 'YYYY-MM-DDTHH:MM' (local), duration (minutes), agenda } -> { id, join_url, password }
  async function zoomCreate(m) {
    return post('/zoom/meeting', Object.assign({ timezone: tz() }, m, { token: await token() }));
  }
  // Moves / renames a meeting in the company's account, or deletes it. Older servers lack these: callers ignore errors.
  async function zoomUpdate(m) {
    return post('/zoom/update', Object.assign({ timezone: tz() }, m, { token: await token() }));
  }
  async function zoomRemove(id) {
    return post('/zoom/delete', { id, token: await token() });
  }
  async function zoomUpcoming() {
    return (await post('/zoom/upcoming', { token: await token() })).meetings || [];
  }

  // ---------- Gmail ----------
  const GM = 'https://gmail.googleapis.com/gmail/v1/users/me';
  async function inbox(query, n) {
    const tok = await token();
    const q = new URLSearchParams({ maxResults: String(n || 20), q: query || 'in:inbox' });
    const list = (await (await api(tok, GM + '/messages?' + q)).json()).messages || [];
    const head = (m, name) => ((m.payload && m.payload.headers) || []).find((x) => x.name.toLowerCase() === name.toLowerCase());
    const full = await Promise.all(list.map((m) => api(tok, GM + '/messages/' + m.id + '?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date')
      .then((r) => r.json()).catch(() => null)));
    return full.filter(Boolean).map((m) => ({
      id: m.id, threadId: m.threadId, snippet: decode(m.snippet || ''),
      from: (head(m, 'From') || {}).value || '', subject: (head(m, 'Subject') || {}).value || '(ללא נושא)',
      date: Number(m.internalDate) || 0, unread: (m.labelIds || []).includes('UNREAD'),
    }));
  }
  // One page of mails for the mail section: { messages, next } (next: the token for the following page).
  async function list(query, n, pageToken) {
    const tok = await token();
    const q = new URLSearchParams({ maxResults: String(n || 25), q: query || '' });
    if (pageToken) q.set('pageToken', pageToken);
    const r = await (await api(tok, GM + '/messages?' + q)).json();
    const ids = r.messages || [];
    const full = await Promise.all(ids.map((m) => api(tok, GM + '/messages/' + m.id + '?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date')
      .then((x) => x.json()).catch(() => null)));
    return {
      next: r.nextPageToken || '',
      messages: full.filter(Boolean).map((m) => ({
        id: m.id, threadId: m.threadId, snippet: decode(m.snippet || ''),
        from: hdr(m, 'From'), to: hdr(m, 'To'), subject: hdr(m, 'Subject') || '(ללא נושא)',
        date: Number(m.internalDate) || 0, unread: (m.labelIds || []).includes('UNREAD'),
        sent: (m.labelIds || []).includes('SENT'),
      })),
    };
  }
  // How many unread mails are in the inbox.
  async function unreadCount() { return Number((await json(GM + '/labels/INBOX')).messagesUnread) || 0; }
  // An emoji reaction, as Gmail sends it: a mail with a small JSON part, answering the mail it reacts to.
  // https://developers.google.com/workspace/gmail/reactions/format
  const REACT_MIME = 'text/vnd.google.email-reaction+json';
  function reactionPart(p) {
    if (!p) return null;
    const disp = ((p.headers || []).find((h) => h.name.toLowerCase() === 'content-disposition') || {}).value || '';
    if ((p.mimeType || '').toLowerCase() === REACT_MIME && !/^\s*attachment/i.test(disp)) return p;
    for (const c of p.parts || []) { const r = reactionPart(c); if (r) return r; }
    return null;
  }
  // Exactly one emoji. An older browser doesn't know this test (as a literal it would stop the whole file): any emoji there.
  let emojiRe = null;
  function oneEmoji(s) {
    if (!emojiRe) try { emojiRe = new RegExp('^\\p{RGI_Emoji}$', 'v'); } catch (e) { emojiRe = /^(?=.*[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3])[^\s<>&"'a-z]+$/iu; }
    return emojiRe.test(s);
  }
  // The emoji of a reaction mail, or '' when it is not a valid one (it then shows as an ordinary mail).
  async function reactionOf(m) {
    const p = reactionPart(m.payload); if (!p || !p.body) return '';
    try {
      const data = p.body.data || (await json(GM + '/messages/' + encodeURIComponent(m.id) + '/attachments/' + encodeURIComponent(p.body.attachmentId))).data;
      const r = JSON.parse(partDecode({ headers: p.headers, body: { data } }));
      return r.version === 1 && typeof r.emoji === 'string' && r.emoji.length <= 32 && oneEmoji(r.emoji) ? r.emoji : '';
    } catch (e) { return ''; }
  }
  // A mail's parts: its text (html and plain), its files and the pictures inside it (cid:).
  function walk(p, out) {
    if (!p) return out;
    const type = (p.mimeType || '').toLowerCase();
    if (type === REACT_MIME) return out; // an emoji reaction, not text and not a file: see reactionPart
    const cid = (((p.headers || []).find((h) => h.name.toLowerCase() === 'content-id') || {}).value || '').replace(/[<>]/g, '');
    const disp = (((p.headers || []).find((h) => h.name.toLowerCase() === 'content-disposition') || {}).value || '').toLowerCase();
    if (p.filename || (p.body && p.body.attachmentId && !type.startsWith('text/'))) {
      const f = { name: p.filename || 'קובץ', mime: p.mimeType, size: (p.body && p.body.size) || 0, id: p.body && p.body.attachmentId, data: p.body && p.body.data, cid };
      if (cid && type.startsWith('image/') && !disp.startsWith('attachment')) out.inline.push(f); else out.files.push(f);
    } else if (type === 'text/html' && p.body && p.body.data && !out.html) out.html = partDecode(p);
    else if (type === 'text/plain' && p.body && p.body.data && !out.text) out.text = partDecode(p);
    (p.parts || []).forEach((c) => walk(c, out));
    return out;
  }
  // A text part in its own charset (Hebrew mail often comes as windows-1255 or iso-8859-8).
  function partDecode(p) {
    const ct = (((p.headers || []).find((h) => h.name.toLowerCase() === 'content-type') || {}).value || '');
    const cs = ((/charset="?([^";\s]+)/i.exec(ct) || [])[1] || 'utf-8').toLowerCase();
    const bin = atob(p.body.data.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return textOf(bytes, cs);
  }
  // Text that was already garbled before it was sent (UTF-8 read as windows-1255 on the way, e.g. ׳©׳œ׳•׳):
  // turned back into windows-1255 bytes and read again as UTF-8. Left as is when it isn't that.
  let w1255 = null;
  function unmangle(t) {
    if (!/(?:\u05f3[\u0080-\u05ea\u2000-\u20ff]){3}/.test(t)) return t;
    if (!w1255) {
      w1255 = new Map();
      const dec = new TextDecoder('windows-1255');
      for (let b = 0x80; b < 0x100; b++) { const c = dec.decode(new Uint8Array([b])); if (c !== '\ufffd') w1255.set(c, b); }
    }
    const out = [];
    for (const ch of t) {
      const c = ch.codePointAt(0);
      if (c < 0x80) out.push(c); else if (w1255.has(ch)) out.push(w1255.get(ch)); else return t;
    }
    try { return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(out)); } catch (e) { return t; }
  }
  // Bytes to text. Many mails say windows-1255 / iso-8859-8 while the text is really UTF-8, which then shows
  // as gibberish (׳©׳œ׳•׳). Bytes that read cleanly as UTF-8 are UTF-8 (Hebrew in an old charset never does),
  // so that is tried first; only otherwise is the declared charset used.
  function textOf(bytes, cs) {
    try { return unmangle(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch (e) { /* not UTF-8 */ }
    cs = String(cs || '').toLowerCase();
    if (cs === 'iso-8859-8-i' || cs === 'iso-8859-8-e') cs = 'iso-8859-8';
    if (!cs || cs === 'utf-8' || cs === 'utf8' || cs === 'us-ascii') cs = 'windows-1255';
    try { return new TextDecoder(cs).decode(bytes); } catch (e) { return new TextDecoder('utf-8').decode(bytes); }
  }
  // A whole conversation, for reading on the site: every mail in it, oldest first.
  // Emoji reactions are not mails in it: each is listed in `reactions` of the mail it answers.
  async function conversation(threadId, bg) { // bg: nobody waits for it
    const t = await json(GM + '/threads/' + encodeURIComponent(threadId) + '?format=full', { bg });
    const emojis = await Promise.all((t.messages || []).map(reactionOf));
    const all = (t.messages || []).map((m, i) => {
      const b = walk(m.payload, { html: '', text: '', files: [], inline: [] });
      return {
        id: m.id, threadId: m.threadId, labels: m.labelIds || [], unread: (m.labelIds || []).includes('UNREAD'),
        from: hdr(m, 'From'), to: hdr(m, 'To'), cc: hdr(m, 'Cc'), replyTo: hdr(m, 'Reply-To'), subject: hdr(m, 'Subject') || '(ללא נושא)',
        messageId: hdr(m, 'Message-ID') || hdr(m, 'Message-Id'), references: hdr(m, 'References'),
        date: Number(m.internalDate) || 0, snippet: decode(m.snippet || ''), html: b.html, text: b.text, files: b.files, inline: b.inline,
        reactions: [], emoji: emojis[i], inReplyTo: hdr(m, 'In-Reply-To').trim(),
        bulk: !!(hdr(m, 'List-Id') || hdr(m, 'List-Unsubscribe') || hdr(m, 'List-Post')),
      };
    });
    const target = (m) => (m.emoji && m.inReplyTo && !m.labels.includes('DRAFT') ? all.find((x) => !x.emoji && x.messageId === m.inReplyTo) : null);
    // ids: of every mail in it, reactions too, to tell later whether another one came.
    return Object.assign(all.filter((m) => {
      const to = target(m); if (!to) return true;
      if (m.labels.includes('TRASH') && !to.labels.includes('TRASH')) return false;
      to.reactions.push({ emoji: m.emoji, from: m.from, mine: m.labels.includes('SENT') });
      // What the conversation's buttons go by: a new reaction makes it unread, and brings it back to the inbox.
      if (m.unread) to.unread = true;
      ['UNREAD', 'INBOX'].forEach((l) => { if (m.labels.includes(l) && !to.labels.includes(l)) to.labels.push(l); });
      return false;
    }), { ids: all.map((m) => m.id) });
  }
  // A file attached to a mail, as a Blob.
  async function attachment(messageId, att) {
    let data = att.data;
    if (!data) data = (await json(GM + '/messages/' + encodeURIComponent(messageId) + '/attachments/' + encodeURIComponent(att.id))).data || '';
    const bin = atob(data.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: att.mime || 'application/octet-stream' });
  }
  // Marks the conversation as read in Gmail (needs the gmail.modify permission; without it, does nothing).
  async function markRead(threadId) {
    if (!(rec && rec.scope && /auth\/gmail\.modify( |$)/.test(rec.scope))) return false;
    await json(GM + '/threads/' + encodeURIComponent(threadId) + '/modify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ removeLabelIds: ['UNREAD'] }) });
    return true;
  }
  // The newest mail thread that matches a Gmail search, or null.
  async function findThread(query) {
    const q = new URLSearchParams({ maxResults: '1', q: query });
    const m = ((await json(GM + '/messages?' + q)).messages || [])[0];
    return m ? m.threadId : null;
  }
  // The newest thread with a mail the user sent that matches a Gmail search, or null.
  const findSent = (query) => findThread('in:sent ' + query);
  const hdr = (m, name) => ((m && m.payload && m.payload.headers) || []).reduce((v, x) => (!v && x.name.toLowerCase() === name.toLowerCase() ? x.value : v), '');
  // A mail thread: its subject, what a reply needs (Message-ID, References), and the mail it answers.
  const hasFile = (p) => !!p && (!!(p.filename && p.body && p.body.attachmentId) || (p.parts || []).some(hasFile));
  // The reply goes to the previous report: the last mail the user sent in the thread with a file attached
  // (else the last mail the user sent, else the last mail). to / cc / from: its recipients, for "reply to all".
  async function thread(id) {
    const t = await json(GM + '/threads/' + encodeURIComponent(id) + '?format=full');
    // A draft left in the thread, or an emoji reaction, is not a mail to reply to.
    const real = (t.messages || []).filter((m) => !(m.labelIds || []).includes('DRAFT') && !reactionPart(m.payload)), msgs = real.length ? real : t.messages || [];
    const last = msgs[msgs.length - 1];
    const sent = msgs.filter((m) => (m.labelIds || []).includes('SENT'));
    const target = sent.filter((m) => hasFile(m.payload)).pop() || sent.pop() || last;
    const mine = (target.labelIds || []).includes('SENT') ? target : null;
    const b = walk(target.payload, { html: '', text: '', files: [], inline: [] });
    const mid = hdr(target, 'Message-ID') || hdr(target, 'Message-Id');
    return {
      id, subject: hdr(target, 'Subject') || hdr(msgs[0], 'Subject'), messageId: mid, references: [hdr(target, 'References'), mid].filter(Boolean).join(' '),
      from: hdr(target, 'From'), to: hdr(target, 'To'), cc: hdr(target, 'Cc'), mine: !!mine, count: msgs.length, date: Number(target.internalDate) || 0,
      last: { from: hdr(target, 'From'), date: Number(target.internalDate) || 0, html: b.html, text: b.text, files: b.files.map((f) => f.name),
        sent: msgs.filter((m) => (m.labelIds || []).includes('SENT')).slice(-10).map((m) => walk(m.payload, { html: '', text: '', files: [], inline: [] }).html).filter(Boolean) }, // the reply's text and quote
    };
  }
  const searchLink = (query) => 'https://mail.google.com/mail/u/?authuser=' + encodeURIComponent((rec && rec.email) || '') + '#search/' + encodeURIComponent(query);
  function decode(s) { const t = document.createElement('textarea'); t.innerHTML = s; return t.value; }
  const mailLink = (m) => 'https://mail.google.com/mail/u/?authuser=' + encodeURIComponent((rec && rec.email) || '') + '#all/' + m.threadId;

  const b64utf8 = (s) => btoa(unescape(encodeURIComponent(s)));
  const wrap = (s) => s.replace(/.{1,76}/g, '$&\r\n');
  const encWord = (s) => '=?UTF-8?B?' + b64utf8(s) + '?=';
  // To / Cc / Bcc: a display name in Hebrew (any non-ASCII) goes as a MIME encoded word. Written raw, it broke
  // building the mail (btoa accepts only Latin-1), so a mail to "מוטי" <x@y> was never sent.
  // Invisible direction marks (pasted with a Hebrew list) are dropped: next to an address they broke it the same way.
  const addrHdr = (s) => String(s || '').replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '').split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((a) => a.trim()).filter(Boolean).map((a) => {
    if (!/[^\x00-\x7f]/.test(a)) return a;
    const m = /^"?([^"<]*?)"?\s*<([^<>\s]+)>$/.exec(a);
    if (m) return (m[1].trim() ? encWord(m[1].trim()) + ' ' : '') + '<' + m[2] + '>';
    const e = /[^\s<>",;]+@[^\s<>",;]+/.exec(a);
    return e ? e[0] : '';
  }).filter(Boolean).join(', ');
  async function blobB64(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  // Sends an emoji reaction to a mail: shown on the mail itself in Gmail, and as a short mail elsewhere.
  // The reaction part goes between the text and the html, as Gmail asks.
  async function react({ to, cc, subject, threadId, inReplyTo, references, emoji }) {
    const bd = 'femy' + Math.random().toString(36).slice(2), by = (rec && rec.email) || '';
    const part = (type, s) => `--${bd}\r\nContent-Type: ${type}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap(b64utf8(s))}`;
    const m = `To: ${addrHdr(to)}\r\n` + (cc ? `Cc: ${addrHdr(cc)}\r\n` : '') + `Subject: ${encWord(subject || '')}\r\nMIME-Version: 1.0\r\n`
      + `In-Reply-To: ${inReplyTo}\r\nReferences: ${references || inReplyTo}\r\nContent-Type: multipart/alternative; boundary="${bd}"\r\n\r\n`
      + part('text/plain', `${emoji}\n\nתגובה למייל, מאת ${by}`)
      + part(REACT_MIME, JSON.stringify({ version: 1, emoji }))
      + part('text/html', `<div dir="rtl"><p style="font-size:40px;margin:0">${emoji}</p><p>תגובה למייל, מאת <span dir="ltr">${by.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</span></p></div>`)
      + `--${bd}--\r\n`;
    const raw = btoa(m).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return json(GM + '/messages/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ raw, threadId }) });
  }
  // threadId / inReplyTo / references: sent as a reply in that thread.
  // html: sent with the text as an alternative. attachments: [{ name, blob }] (attachment: one, as before).
  async function rawMail({ to, cc, bcc, subject, text, html, attachment, attachments, inReplyTo, references }) {
    const bd = 'femy' + Math.random().toString(36).slice(2);
    const files = (attachments || []).concat(attachment ? [attachment] : []);
    let m = `To: ${addrHdr(to)}\r\n` + (cc ? `Cc: ${addrHdr(cc)}\r\n` : '') + (bcc ? `Bcc: ${addrHdr(bcc)}\r\n` : '') + `Subject: ${encWord(subject || '')}\r\nMIME-Version: 1.0\r\n`
      + (inReplyTo ? `In-Reply-To: ${inReplyTo}\r\nReferences: ${references || inReplyTo}\r\n` : '')
      + `Content-Type: multipart/mixed; boundary="${bd}"\r\n\r\n`;
    if (html) {
      const ab = bd + 'a';
      m += `--${bd}\r\nContent-Type: multipart/alternative; boundary="${ab}"\r\n\r\n`
        + `--${ab}\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap(b64utf8(text || ''))}`
        + `--${ab}\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap(b64utf8(html))}`
        + `--${ab}--\r\n`;
    } else m += `--${bd}\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap(b64utf8(text || ''))}`;
    for (const f of files) {
      const fn = encWord(f.name);
      m += `--${bd}\r\nContent-Type: ${f.blob.type || 'application/octet-stream'}; name="${fn}"\r\n`
        + `Content-Disposition: attachment; filename="${fn}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap(await blobB64(f.blob))}`;
    }
    m += `--${bd}--\r\n`;
    return btoa(m).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  // ---------- Signature ----------
  // Gmail adds the signature only in its own compose window: a mail sent through the API goes without it.
  // So the site reads the signature from the Gmail settings (sendAs, the default address) and adds it itself,
  // once: a body that already has one (the site's marker, or Gmail's own gmail_signature) is left as is.
  // Read again after a minute, so a signature changed in Gmail is used at once, without reloading the site.
  let sigP = null, sigAt = 0;
  function signature() {
    if (sigP && Date.now() - sigAt > 60000) sigP = null;
    if (!sigP) sigAt = Date.now();
    if (!sigP) sigP = json(GM + '/settings/sendAs').then((r) => {
      const as = (r && r.sendAs) || [];
      const me = as.find((a) => a.isDefault) || as.find((a) => a.isPrimary) || as[0];
      return (me && me.signature) || '';
    }).catch(() => { sigP = null; return ''; });
    return sigP;
  }
  const SIG_CLASS = 'gmail_signature';
  const sigBlock = (sig) => `<div dir="auto" class="${SIG_CLASS}" data-femy-sig="1">${sig}</div>`;
  // Where the quoted / forwarded mails start in a body (its end when there is none).
  const QUOTE_RE = /<div[^>]*class="[^"]*gmail_quote|<blockquote|-{5,}\s*(?:הודעה שהועברה|Forwarded message)/i;
  const quoteAt = (html) => { const i = String(html || '').search(QUOTE_RE); return i < 0 ? String(html || '').length : i; };
  const hasSig = (html) => { const own = String(html || '').slice(0, quoteAt(html)); return /data-femy-sig|gmail_signature/.test(own); };
  const sigText = (sig) => { const d = document.createElement('div'); d.innerHTML = sig.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|tr)>/gi, '\n'); return (d.textContent || '').replace(/\n{3,}/g, '\n\n').trim(); };
  // The body with the signature: above the quoted mails, at the end when there are none.
  function addSig(html, sig) {
    html = String(html || '');
    const i = quoteAt(html);
    return html.slice(0, i) + '<br>' + sigBlock(sig) + html.slice(i);
  }
  async function withSig(o) {
    if (!o || o.noSig) return o;
    const sig = await signature();
    if (!sig) return o;
    const html = o.html || (o.text ? `<div dir="auto">${String(o.text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')}</div>` : '');
    if (hasSig(html)) return o.html ? o : Object.assign({}, o, { html });
    const st = sigText(sig), t = String(o.text || '');
    const tq = t.search(/\n(?:בתאריך .*מאת |-{5,}\s*(?:הודעה שהועברה|Forwarded))/);
    const text = t.indexOf(st) >= 0 ? t : tq >= 0 ? t.slice(0, tq) + '\n\n' + st + t.slice(tq) : (t ? t + '\n\n' : '') + st;
    return Object.assign({}, o, { html: addSig(html, sig), text });
  }
  // Existing drafts that went without the signature: saved again with it, once per account.
  // A draft with an inline picture is left as is (saving it again would lose the picture).
  let fixing = null;
  function fixDraftSigs() {
    const key = 'femy_draft_sig_fixed_' + ((rec && rec.email) || '');
    if (fixing || !(rec && rec.email)) return fixing || Promise.resolve(0);
    try { if (localStorage.getItem(key)) return Promise.resolve(0); } catch (e) { /* no storage */ }
    fixing = (async () => {
      const sig = await signature();
      if (!sig) { fixing = null; return 0; }
      let n = 0, failed = 0;
      for (const d of await drafts()) {
        try {
          const full = await json(GM + '/drafts/' + encodeURIComponent(d.id) + '?format=full');
          const m = full.message || {};
          const b = walk(m.payload, { html: '', text: '', files: [], inline: [] });
          if (b.inline.length) continue;
          if (b.html && hasSig(b.html)) continue;
          if (!b.html && !b.text && !b.files.length) continue;
          const attachments = [];
          for (const f of b.files) attachments.push({ name: f.name, blob: await attachment(m.id, f) });
          await saveDraft({ to: hdr(m, 'To'), cc: hdr(m, 'Cc'), bcc: hdr(m, 'Bcc'), subject: hdr(m, 'Subject'), text: b.text, html: b.html,
            attachments, threadId: m.threadId, inReplyTo: hdr(m, 'In-Reply-To'), references: hdr(m, 'References') }, d.id);
          n++;
        } catch (e) { failed++; }
      }
      if (!failed) try { localStorage.setItem(key, String(Date.now())); } catch (e) { /* no storage */ }
      fixing = null;
      return n;
    })();
    return fixing;
  }
  async function send(o) {
    o = await withSig(o);
    const tok = await token(); const raw = await rawMail(o);
    return (await api(tok, GM + '/messages/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o.threadId ? { raw, threadId: o.threadId } : { raw }) })).json();
  }
  // The same mail as a draft (in the thread when threadId is given), to check and send from Gmail.
  async function draft(o) {
    o = await withSig(o);
    const tok = await token(); const raw = await rawMail(o);
    return (await api(tok, GM + '/drafts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: o.threadId ? { raw, threadId: o.threadId } : { raw } }) })).json();
  }

  // ---------- Gmail mailbox: labels, conversations, actions, drafts (the mail page) ----------
  const JH = { 'Content-Type': 'application/json' };

  // What the mail page keeps in this browser (IndexedDB), under the connected Gmail address only: the lines of the
  // conversations it already read (no mail bodies), the last lists and the labels. The page then opens at once, and
  // only what changed since is read again. Deleted when the account is disconnected and on sign-out.
  const KEEP_MAX = 1500;
  let keepDbP = null;
  const keepDb = () => keepDbP || (keepDbP = new Promise((res, rej) => {
    const r = indexedDB.open('femy-mail', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('k');
    r.onsuccess = () => { res(r.result); setTimeout(keepPrune, 20000); };
    r.onerror = () => { keepDbP = null; rej(r.error); };
  }));
  const keepDo = (mode, fn) => keepDb().then((d) => new Promise((res, rej) => {
    const tx = d.transaction('k', mode), out = fn(tx.objectStore('k'));
    tx.oncomplete = () => res(out); tx.onerror = tx.onabort = () => rej(tx.error);
  }));
  // A browser that blocks or stalls its storage must not hold the mail back.
  const soon = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(r, ms))]).catch(() => undefined);
  const keepKey = (kind, id) => rec.email.toLowerCase() + '|' + kind + '|' + id;
  async function keepRead(kind, ids) {
    if (!(rec && rec.email) || !ids.length) return [];
    const keys = ids.map((id) => keepKey(kind, id));
    const rs = await soon(keepDo('readonly', (st) => keys.map((k) => st.get(k))), 1500);
    return (rs || []).map((r) => r.result);
  }
  function keepWrite(kind, rows) { // rows: [[id, value]]
    if (!(rec && rec.email) || !rows.length) return;
    const list = rows.map(([id, v]) => [keepKey(kind, id), v]);
    keepDo('readwrite', (st) => { list.forEach(([k, v]) => st.put(v, k)); }).catch(() => {});
  }
  const keepView = (name, value) => keepWrite('v', [[name, value]]);
  const kept = async (name) => (await keepRead('v', [name]))[0] || null;
  function mailWipe() {
    if (!(rec && rec.email)) return Promise.resolve();
    const p = rec.email.toLowerCase() + '|';
    return soon(keepDo('readwrite', (st) => { st.delete(IDBKeyRange.bound(p, p + '\uffff')); }), 1500);
  }
  // Only the newest conversations stay.
  function keepPrune() {
    keepDo('readonly', (st) => [st.getAllKeys(), st.getAll()]).then(([k, v]) => {
      const t = k.result.map((key, i) => [key, v.result[i].at || 0]).filter(([key]) => key.split('|')[1] === 't');
      if (t.length <= KEEP_MAX) return null;
      const old = t.sort((a, b) => b[1] - a[1]).slice(KEEP_MAX);
      return keepDo('readwrite', (st) => { old.forEach(([key]) => st.delete(key)); });
    }).catch(() => {});
  }

  // Many reads in one request (Gmail's batch), instead of a request, and a CORS check before it, for each one.
  // paths: '/labels/X', '/threads/Y?...'. Returns [{ status, body }], in the same order.
  async function batch(paths, bg) {
    const b = 'femy' + Math.random().toString(36).slice(2);
    const body = paths.map((p, i) => `--${b}\r\nContent-Type: application/http\r\nContent-ID: <${i}>\r\n\r\nGET /gmail/v1/users/me${p}\r\n\r\n`).join('') + `--${b}--\r\n`;
    const r = await api(await token(), 'https://gmail.googleapis.com/batch/gmail/v1', { method: 'POST', headers: { 'Content-Type': 'multipart/mixed; boundary=' + b }, body, count: paths.length, like: paths[0], once: true, bg });
    const sep = (/boundary="?([^";]+)/i.exec(r.headers.get('content-type') || '') || [])[1];
    if (!sep) throw new Error('batch');
    const out = paths.map(() => ({ status: 500, body: null }));
    (await r.text()).split('--' + sep).forEach((part) => {
      const id = /content-id:\s*<?response-<?(\d+)/i.exec(part), st = /HTTP\/[\d.]+ (\d+)/.exec(part);
      if (!id || !st || !out[id[1]]) return;
      const rest = part.slice(st.index), at = rest.search(/\r?\n\r?\n/);
      try { out[id[1]] = { status: Number(st[1]), body: JSON.parse(rest.slice(at)) }; } catch (e) { /* stays 500: asked again */ }
    });
    return out;
  }
  // Reads many paths, `size` in a batch and two batches at a time; onSome(results so far) after each batch.
  // Gmail allows each user a number of units a minute: what it turned down is asked again, waiting longer each time.
  async function readMany(paths, size, onSome, bg) {
    const out = new Array(paths.length).fill(null);
    let left = paths.map((p, i) => i);
    for (let t = 0; left.length && t < 9; t++) {
      if (t) await new Promise((r) => setTimeout(r, Math.min(15000, 700 * Math.pow(2, t - 1)) + Math.random() * 300));
      const chunks = [], again = [];
      for (let i = 0; i < left.length; i += size) chunks.push(left.slice(i, i + size));
      let c = 0, lost = null;
      await Promise.all([0, 1].map(async () => {
        while (c < chunks.length && !lost) {
          const ix = chunks[c++];
          let rs;
          try { rs = await batch(ix.map((i) => paths[i]), bg); } catch (e) {
            if (e.status === 429 || e.status >= 500) { again.push(...ix); continue; }
            if (e.network || e.status === 401) { lost = e; return; }
            rs = (await pool(ix, 4, (i) => json(GM + paths[i]))).map((body) => ({ status: body ? 200 : 404, body })); // no batch here: one by one
          }
          rs.forEach((r, j) => {
            const msg = (r.body && r.body.error && r.body.error.message) || '';
            if (r.status === 200) out[ix[j]] = r.body;
            else if (r.status === 401) { if (rec) rec.exp = 0; if (silent()) again.push(ix[j]); else lost = Object.assign(new Error(msg), { status: 401 }); }
            else if (slowDown(r.status, r.body && r.body.error)) { gqHot(); again.push(ix[j]); } else if (r.status >= 500) again.push(ix[j]);
          });
          if (onSome) onSome(out);
        }
      }));
      if (lost) throw lost;
      left = again.sort((a, b) => a - b);
    }
    return out;
  }
  // Runs fn over items, a few at a time, retrying when Google asks to slow down (429).
  async function pool(items, n, fn) {
    const out = new Array(items.length); let i = 0;
    // Gmail answers a burst with 429, or 403 "rate limit exceeded", or a passing 5xx: wait and try again.
    const busy = (e) => (e.status === 429 && !e.waited) || e.status >= 500;
    const one = async (k) => { for (let t = 0; ; t++) { try { return await fn(items[k]); } catch (e) { if (!busy(e) || t > 4) throw e; await new Promise((r) => setTimeout(r, 600 * (t + 1))); } } };
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await one(k).catch(() => null); } }));
    return out;
  }
  // Every label with its counts: [{ id, name, type: 'system'|'user', threadsUnread, threadsTotal, messagesTotal, color }].
  // onNames(labels) comes first, with the names only.
  async function labels(onNames) {
    const all = (await json(GM + '/labels')).labels || [];
    if (onNames) onNames(all);
    const full = await readMany(all.map((l) => '/labels/' + encodeURIComponent(l.id)), 15);
    const out = all.map((l, k) => Object.assign({}, l, full[k] || {}));
    keepView('labels', out);
    return out;
  }
  // Some labels with their counts, in one request.
  async function labelCounts(ids) { return (await readMany(ids.map((id) => '/labels/' + encodeURIComponent(id)), 15)).filter(Boolean); }
  // Only the names and ids, without the counts (fast).
  async function labelList() { return (await json(GM + '/labels')).labels || []; }
  // The ids of every conversation with a label (up to 500).
  async function threadIds(labelId) { return ((await json(GM + '/threads?' + new URLSearchParams({ labelIds: labelId, maxResults: '500', fields: 'threads/id' }))).threads || []).map((t) => t.id); }
  async function createLabel(o) { return json(GM + '/labels', { method: 'POST', headers: JH, body: JSON.stringify(Object.assign({ labelListVisibility: 'labelShow', messageListVisibility: 'show' }, o)) }); }
  async function updateLabel(id, o) { return json(GM + '/labels/' + encodeURIComponent(id), { method: 'PATCH', headers: JH, body: JSON.stringify(o) }); }
  async function deleteLabel(id) { await api(await token(), GM + '/labels/' + encodeURIComponent(id), { method: 'DELETE' }); }
  // A page of conversations, as in Gmail's list: { threads, next, estimate }.
  // Reading a conversation costs a lot of the user's Gmail quota (50 of them: a third of a minute's worth), so only
  // those that are new or changed since they were kept (another historyId in the list) are read.
  // onPart(threads): the first rows of the page, as they arrive.
  async function threads({ q, labelIds, n, pageToken, spamTrash, onPart, bg }) {
    const p = new URLSearchParams({ maxResults: String(n || 50) });
    if (q) p.set('q', q);
    if (spamTrash) p.set('includeSpamTrash', 'true');
    (labelIds || []).forEach((l) => p.append('labelIds', l));
    if (pageToken) p.set('pageToken', pageToken);
    const r = await json(GM + '/threads?' + p, { bg });
    const ids = r.threads || [];
    const known = await keepRead('t', ids.map((t) => t.id));
    const full = ids.map((t, k) => (known[k] && t.historyId && known[k].h === t.historyId ? known[k].t : null));
    const miss = ids.map((t, k) => k).filter((k) => !full[k]);
    const meta = '?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&fields=' + encodeURIComponent('id,snippet,messages(id,labelIds,snippet,internalDate,payload(mimeType,headers))');
    let shown = 0;
    const part = () => { let k = 0; while (k < full.length && full[k]) k++; if (onPart && k > shown && k < full.length) { shown = k; onPart(full.slice(0, k).map((t) => threadRow(t, labelIds))); } };
    part();
    const saved = new Set();
    const take = (got) => {
      const rows = [];
      miss.forEach((k, j) => { if (!got[j] || saved.has(k)) return; saved.add(k); full[k] = got[j]; if (ids[k].historyId) rows.push([ids[k].id, { h: ids[k].historyId, at: Date.now(), t: got[j] }]); });
      keepWrite('t', rows); part();
    };
    if (miss.length) await readMany(miss.map((k) => '/threads/' + ids[k].id + meta), 10, take, bg);
    // One that could not be read now is shown as it was kept, so the page doesn't silently show fewer rows.
    miss.forEach((k) => { if (!full[k] && known[k]) full[k] = known[k].t; });
    return {
      next: r.nextPageToken || '', estimate: r.resultSizeEstimate || 0,
      threads: full.filter(Boolean).map((t) => threadRow(t, labelIds)),
    };
  }
  // One thread as a row, by its id or by the id of a mail in it (a link may have either).
  async function threadOf(id) {
    const get = async (x) => threadRow(await json(GM + '/threads/' + encodeURIComponent(x) + '?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date'));
    try { return await get(id); } catch (e) {
      if (e.status !== 404 && e.status !== 400) throw e;
      return get((await json(GM + '/messages/' + encodeURIComponent(id) + '?format=minimal')).threadId);
    }
  }
  function threadRow(t, inLabels) {
    const msgs = t.messages || [];
    // The date and snippet are of the newest mail in the view (in Sent: the newest mail sent).
    const inView = inLabels && inLabels.length ? msgs.filter((m) => inLabels.every((l) => (m.labelIds || []).includes(l))) : msgs;
    const last = (inView.length ? inView : msgs)[(inView.length ? inView : msgs).length - 1] || {};
    const labelSet = new Set(); msgs.forEach((m) => (m.labelIds || []).forEach((l) => labelSet.add(l)));
    const people = [];
    msgs.forEach((m) => { const f = hdr(m, 'From'); const k = f.toLowerCase(); if (f && !people.some((x) => x.k === k)) people.push({ k, from: f, unread: (m.labelIds || []).includes('UNREAD'), sent: (m.labelIds || []).includes('SENT'), draft: (m.labelIds || []).includes('DRAFT') }); else if (f) { const x = people.find((y) => y.k === k); if ((m.labelIds || []).includes('UNREAD')) x.unread = true; } });
    const attach = msgs.some((m) => /multipart\/mixed/i.test((m.payload && m.payload.mimeType) || ''));
    return {
      id: t.id, count: msgs.length, subject: hdr(msgs[0], 'Subject') || '', snippet: decode(last.snippet || t.snippet || ''),
      date: Number(last.internalDate) || 0, labels: Array.from(labelSet), people, to: hdr(last, 'To'),
      unread: labelSet.has('UNREAD'), starred: labelSet.has('STARRED'), important: labelSet.has('IMPORTANT'),
      drafts: msgs.filter((m) => (m.labelIds || []).includes('DRAFT')).length, attach,
      lastId: last.id,
    };
  }
  // How many conversations match a search (up to max), counted from the ids only.
  async function countThreads(q, max) {
    let n = 0, pageToken = '';
    for (let i = 0; i < 10; i++) {
      const p = new URLSearchParams({ maxResults: '500', q, fields: 'threads/id,nextPageToken' });
      if (pageToken) p.set('pageToken', pageToken);
      const r = await json(GM + '/threads?' + p);
      n += (r.threads || []).length;
      if (!(pageToken = r.nextPageToken) || n >= (max || 5000)) break;
    }
    return n;
  }
  // Adds / removes labels on conversations (archive, read, star, spam, a label...).
  async function modify(ids, add, remove) {
    let err = null; // pool gives null for what failed: told to the caller, so a refused change isn't shown as done
    const out = await pool([].concat(ids), 6, (id) => json(GM + '/threads/' + encodeURIComponent(id) + '/modify', { method: 'POST', headers: JH, body: JSON.stringify({ addLabelIds: add || [], removeLabelIds: remove || [] }) }).catch((e) => { err = e; throw e; }));
    if (out.includes(null)) throw err;
  }
  async function modifyMessage(id, add, remove) { return json(GM + '/messages/' + encodeURIComponent(id) + '/modify', { method: 'POST', headers: JH, body: JSON.stringify({ addLabelIds: add || [], removeLabelIds: remove || [] }) }); }
  async function trashThreads(ids) { await pool([].concat(ids), 6, (id) => json(GM + '/threads/' + encodeURIComponent(id) + '/trash', { method: 'POST' })); }
  async function untrashThreads(ids) { await pool([].concat(ids), 6, (id) => json(GM + '/threads/' + encodeURIComponent(id) + '/untrash', { method: 'POST' })); }
  // Drafts: [{ id, message: { id, threadId } }].
  async function drafts() { return (await json(GM + '/drafts?maxResults=200')).drafts || []; }
  async function getDraft(id) {
    const d = await json(GM + '/drafts/' + encodeURIComponent(id) + '?format=full');
    const m = d.message || {};
    const b = walk(m.payload, { html: '', text: '', files: [], inline: [] });
    return { id: d.id, threadId: m.threadId, messageId: m.id, to: hdr(m, 'To'), cc: hdr(m, 'Cc'), bcc: hdr(m, 'Bcc'), subject: hdr(m, 'Subject'),
      inReplyTo: hdr(m, 'In-Reply-To'), references: hdr(m, 'References'), html: b.html, text: b.text, files: b.files };
  }
  // Creates the draft, or updates it when draftId is given: { id, message }.
  async function saveDraft(o, draftId) {
    o = await withSig(o);
    const raw = await rawMail(o);
    const message = o.threadId ? { raw, threadId: o.threadId } : { raw };
    if (draftId) return json(GM + '/drafts/' + encodeURIComponent(draftId), { method: 'PUT', headers: JH, body: JSON.stringify({ id: draftId, message }) });
    return json(GM + '/drafts', { method: 'POST', headers: JH, body: JSON.stringify({ message }) });
  }
  async function sendDraft(draftId) { return json(GM + '/drafts/send', { method: 'POST', headers: JH, body: JSON.stringify({ id: draftId }) }); }
  async function deleteDraft(id) { await api(await token(), GM + '/drafts/' + encodeURIComponent(id), { method: 'DELETE' }); }
  // For the smart search (mail-search.js): the ids of the conversations of a search (up to 500), rows by their ids,
  // and the rows that are kept in this browser, whose words and people help to complete what is typed.
  async function searchIds(q) { return ((await json(GM + '/threads?' + new URLSearchParams({ q, maxResults: '500', fields: 'threads/id' }))).threads || []).map((t) => t.id); }
  // Who the mails of a search are from and to, for completing names: [{ id, from, to, cc, sent }], the newest `max`
  // that are not in skip (ids already read). bg: background reading, after everything the user waits for.
  async function heads(q, { max, skip, bg } = {}) {
    const n = max || 10;
    const r = await json(GM + '/messages?' + new URLSearchParams({ q, maxResults: String(skip ? 500 : n), fields: 'messages/id' }), { bg });
    const ids = (r.messages || []).map((m) => m.id).filter((id) => !skip || !skip.has(id)).slice(0, n);
    const meta = '?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&fields=' + encodeURIComponent('id,labelIds,payload(headers)');
    return (await readMany(ids.map((id) => '/messages/' + id + meta), 15, null, bg)).filter(Boolean)
      .map((m) => ({ id: m.id, from: hdr(m, 'From'), to: hdr(m, 'To'), cc: hdr(m, 'Cc'), sent: (m.labelIds || []).includes('SENT') }));
  }
  async function rowsOf(ids) {
    const meta = '?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&fields=' + encodeURIComponent('id,snippet,messages(id,labelIds,snippet,internalDate,payload(mimeType,headers))');
    return (await readMany(ids.map((id) => '/threads/' + encodeURIComponent(id) + meta), 10)).filter(Boolean).map((t) => threadRow(t));
  }
  async function keptRows() {
    if (!(rec && rec.email)) return [];
    const p = rec.email.toLowerCase() + '|t|';
    const r = await soon(keepDo('readonly', (st) => st.getAll(IDBKeyRange.bound(p, p + '\uffff'))), 1500);
    return ((r && r.result) || []).filter((v) => v && v.t).map((v) => threadRow(v.t));
  }
  const canModify = () => !!(rec && rec.scope && /auth\/gmail\.modify( |$)/.test(rec.scope));

  // ---------- Drive ----------
  const DAPI = 'https://www.googleapis.com/drive/v3/files';
  const UP = 'https://www.googleapis.com/upload/drive/v3/files';
  const FOLDER = 'פמי הנדסה - מערכת ניהול';
  const FIELDS = 'files(id,name,mimeType,webViewLink,modifiedTime,iconLink,thumbnailLink,size)';
  const qs = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  async function files(search) {
    const q = 'trashed=false' + (search ? ` and name contains '${qs(search)}'` : '');
    const p = new URLSearchParams({ q, orderBy: search ? 'modifiedTime desc' : 'viewedByMeTime desc', pageSize: '30', fields: FIELDS, includeItemsFromAllDrives: 'true', supportsAllDrives: 'true' });
    return (await json(DAPI + '?' + p)).files || [];
  }
  // The company's shared projects folder: the Drive tab on the site shows only what is inside it.
  const PROJECTS_NAME = (window.FEMY_GOOGLE && window.FEMY_GOOGLE.projectsFolderName) || 'פרויקטים פמי';
  let projectsId = (window.FEMY_GOOGLE && window.FEMY_GOOGLE.projectsFolderId) || '';
  const FOLDER_MIME = 'application/vnd.google-apps.folder';
  async function projectsRoot() {
    if (projectsId) return projectsId;
    // Not configured: find the folder by name (it may be shared with the user rather than in their My Drive).
    const q = `name contains '${qs(PROJECTS_NAME.trim())}' and mimeType='${FOLDER_MIME}' and trashed=false`;
    const p = new URLSearchParams({ q, fields: 'files(id,name)', pageSize: '20', includeItemsFromAllDrives: 'true', supportsAllDrives: 'true' });
    const found = ((await json(DAPI + '?' + p)).files || []).find((f) => f.name.trim() === PROJECTS_NAME.trim());
    if (!found) { const e = new Error(`התיקייה "${PROJECTS_NAME}" לא נמצאה ב-Drive שלך`); e.status = 404; throw e; }
    return (projectsId = found.id);
  }
  // Lists one folder inside the projects folder: subfolders first, then files (or only folders).
  async function browse(parentId, opts) {
    const o = opts || {};
    const parent = parentId || await projectsRoot();
    let q = `'${qs(parent)}' in parents and trashed=false`;
    if (o.foldersOnly) q += ` and mimeType='${FOLDER_MIME}'`;
    if (o.search) q += ` and name contains '${qs(o.search)}'`;
    const p = new URLSearchParams({ q, orderBy: 'folder,name', pageSize: '200', fields: FIELDS, includeItemsFromAllDrives: 'true', supportsAllDrives: 'true' });
    const list = (await json(DAPI + '?' + p)).files || [];
    list.forEach((f) => { f.folder = f.mimeType === FOLDER_MIME; });
    return { id: parent, files: list };
  }
  let folderId = null, folderAsk = null;
  // Asked for once, also when several files are saved together (else the folder could be made twice).
  function folder(tok) { return folderAsk || (folderAsk = findFolder(tok).finally(() => { folderAsk = null; })); }
  async function findFolder(tok) {
    if (folderId) return folderId;
    const q = encodeURIComponent(`name='${FOLDER}' and mimeType='application/vnd.google-apps.folder' and trashed=false and 'root' in parents`);
    const found = await (await api(tok, `${DAPI}?q=${q}&fields=files(id)&spaces=drive`)).json();
    if (found.files && found.files.length) return (folderId = found.files[0].id);
    const made = await (await api(tok, `${DAPI}?fields=id`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: FOLDER, mimeType: 'application/vnd.google-apps.folder' }),
    })).json();
    return (folderId = made.id);
  }
  async function appFiles() {
    const tok = await token();
    const parent = await folder(tok);
    const q = encodeURIComponent(`'${parent}' in parents and trashed=false`);
    return (await (await api(tok, `${DAPI}?q=${q}&orderBy=modifiedTime desc&pageSize=50&fields=${FIELDS}`)).json()).files || [];
  }
  // Creates the file in the site's folder, or replaces it when fileId is given and still reachable.
  // opts.gdoc: a Word file is kept as a Google Doc (Drive converts it on every upload). opts.keepName: the
  // existing file keeps its own name (a document the office opened, that the site only writes into).
  async function save(name, blob, fileId, parentId, opts) {
    const tok = await token();
    const conv = opts && opts.gdoc ? { mimeType: 'application/vnd.google-apps.document' } : {};
    const form = (meta) => {
      const f = new FormData();
      f.append('metadata', new Blob([JSON.stringify(meta)], { type: 'application/json' }));
      f.append('file', blob);
      return f;
    };
    if (fileId) {
      try { return await (await api(tok, `${UP}/${fileId}?uploadType=multipart&fields=id,name,webViewLink&supportsAllDrives=true`, { method: 'PATCH', body: form(opts && opts.keepName ? {} : { name }) })).json(); }
      catch (e) { if ((opts && opts.noFallback) || (e.status !== 404 && e.status !== 403)) throw e; }
    }
    if (parentId) {
      // Into a folder the user chose (for example a project folder). Falls back to the site's own folder
      // when Google does not let the site write there.
      try { const f = await (await api(tok, `${UP}?uploadType=multipart&fields=id,name,webViewLink&supportsAllDrives=true`, { method: 'POST', body: form(Object.assign({ name, parents: [parentId] }, conv)) })).json(); f.inFolder = true; return f; }
      catch (e) { if (e.status !== 404 && e.status !== 403) throw e; }
    }
    const parent = await folder(tok);
    return (await api(tok, `${UP}?uploadType=multipart&fields=id,name,webViewLink`, { method: 'POST', body: form(Object.assign({ name, parents: [parent] }, conv)) })).json();
  }
  // An upload that begins before it is known where the file goes (Drive's resumable upload): everything but the last
  // piece is sent now, and Drive makes the file only when finish() sends that piece. -> { finish(name, folder), cancel() }
  // finish gives the file, or null when it did not work and the file should be saved in the ordinary way.
  function ahead(name, blob, parentId) {
    const size = blob.size, cut = Math.floor((size - 1) / 262144) * 262144, stop = new AbortController();
    let url = '', off = false;
    const send = (body, range, signal) => fetch(url, { method: 'PUT', headers: { 'Content-Range': range }, body, signal });
    const first = (async () => {
      const r = await fetch(`${UP}?uploadType=resumable&fields=id,name,webViewLink&supportsAllDrives=true`, {
        method: 'POST', signal: stop.signal, body: JSON.stringify({ name, parents: [parentId] }),
        headers: { Authorization: 'Bearer ' + await token(), 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': blob.type || 'application/octet-stream', 'X-Upload-Content-Length': String(size) },
      });
      url = r.ok ? r.headers.get('Location') || '' : '';
      if (!url) return false;
      return !cut || (await send(blob.slice(0, cut), `bytes 0-${cut - 1}/${size}`, stop.signal)).status === 308;
    })().catch(() => false);
    const cancel = () => { if (off) return; off = true; stop.abort(); if (url) fetch(url, { method: 'DELETE' }).catch(() => {}); };
    async function finish(toName, folder) {
      if (off) return null;
      if (!(await first)) { cancel(); return null; }
      off = true;
      let f = null;
      try { const r = await send(blob.slice(cut), `bytes ${cut}-${size - 1}/${size}`); if (r.ok) f = await r.json(); } catch (e) { /* asked below */ }
      // The answer was lost: the file may be there all the same.
      if (!f) { try { const r = await send(null, `bytes */${size}`); if (r.ok) f = await r.json(); } catch (e) { /* not there */ } }
      if (!f || !f.id) return null;
      if (toName === name && folder === parentId) return f;
      try { await patchFile(f.id, folder === parentId ? {} : { addParents: folder, removeParents: parentId }, { name: toName }); return f; }
      catch (e) { await trash(f.id).catch(() => {}); return null; }
    }
    return { finish, cancel };
  }
  // ---------- Photo documentation: <project folder>/ניהול ובקרה/תיעוד ביצוע/<YYYY-MM-DD>/ ----------
  const DOC_NAME = 'תיעוד ביצוע';
  // "תיעוד ביצוע" as typed in Drive ("תיעוד ביצוע ", direction marks), or the older "תיעוד" the site used to make.
  const DOC_RE = /^תיעוד(\s*ביצוע)?$/;
  const DOC_MAIN_RE = /^תיעוד\s*ביצוע$/;
  const childFolders = {};
  // A folder by its name inside parentId; made when it is missing (unless create is false).
  async function childFolder(parentId, name, create) {
    const key = parentId + '/' + name;
    if (childFolders[key]) return childFolders[key];
    const q = `'${qs(parentId)}' in parents and name='${qs(name)}' and mimeType='${FOLDER_MIME}' and trashed=false`;
    const p = new URLSearchParams({ q, fields: 'files(id)', pageSize: '5', includeItemsFromAllDrives: 'true', supportsAllDrives: 'true' });
    const f = ((await json(DAPI + '?' + p)).files || [])[0];
    if (f) return (childFolders[key] = f.id);
    if (create === false) return '';
    const made = await json(`${DAPI}?fields=id&supportsAllDrives=true`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] }),
    });
    return (childFolders[key] = made.id);
  }
  // The project's "ניהול ובקרה" folder (the name as typed in Drive may vary a little: "ניהול ובקרה", "ניהול
  // בקרה", invisible direction marks). '' when there is none and create is false.
  const MGMT_NAME = 'ניהול ובקרה';
  const MGMT_RE = /ניהול\s*ו?בקרה/;
  const plainName = (n) => (n || '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').trim();
  async function mgmtFolder(projectFolder, create) {
    const key = projectFolder + '/#mgmt';
    if (childFolders[key]) return childFolders[key];
    const q = `'${qs(projectFolder)}' in parents and mimeType='${FOLDER_MIME}' and trashed=false`;
    const p = new URLSearchParams({ q, fields: 'files(id,name)', pageSize: '200', includeItemsFromAllDrives: 'true', supportsAllDrives: 'true' });
    const f = ((await json(DAPI + '?' + p)).files || []).filter((x) => MGMT_RE.test(plainName(x.name)))
      .sort((a, b) => plainName(a.name).length - plainName(b.name).length)[0];
    if (f) return (childFolders[key] = f.id);
    if (create === false) return '';
    return (childFolders[key] = await childFolder(projectFolder, MGMT_NAME, true));
  }
  // The project's "תיעוד ביצוע" folder, inside "ניהול ובקרה": <project>/ניהול ובקרה/תיעוד ביצוע (made when missing,
  // or '' when there is none yet and create is false). The name may be typed a little differently in Drive (a space at
  // the end). A "תיעוד" folder the site made before is folded into it: renamed to "תיעוד ביצוע" when it is the only one,
  // or its date folders are moved into "תיעוד ביצוע" when both exist. A folder left at the top of the project folder
  // (where it used to be) is moved into "ניהול ובקרה"; when Drive does not allow a move, it keeps being used where it is.
  async function docFolders(parentId) {
    const q = `'${qs(parentId)}' in parents and mimeType='${FOLDER_MIME}' and trashed=false`;
    const p = new URLSearchParams({ q, fields: 'files(id,name,createdTime)', pageSize: '200', includeItemsFromAllDrives: 'true', supportsAllDrives: 'true' });
    const l = ((await json(DAPI + '?' + p)).files || []).filter((x) => DOC_RE.test(plainName(x.name)));
    const main = l.filter((x) => DOC_MAIN_RE.test(plainName(x.name))).sort((a, b) => (a.createdTime || '').localeCompare(b.createdTime || ''));
    // The oldest "תיעוד ביצוע" is the one; any other (an older "תיעוד", or a second copy) is folded into it.
    return { main: main[0] || null, old: l.filter((x) => x !== main[0]) };
  }
  const patchFile = (id, params, body) => json(`${DAPI}/${encodeURIComponent(id)}?${new URLSearchParams(Object.assign({ fields: 'id', supportsAllDrives: 'true' }, params))}`,
    { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  async function childrenOf(id, fields) {
    const out = []; let pageToken = '';
    do {
      const p = new URLSearchParams({ q: `'${qs(id)}' in parents and trashed=false`, fields: `nextPageToken,files(${fields || 'id,name,mimeType'})`, pageSize: '1000', includeItemsFromAllDrives: 'true', supportsAllDrives: 'true' });
      if (pageToken) p.set('pageToken', pageToken);
      const r = await json(DAPI + '?' + p); out.push(...(r.files || [])); pageToken = r.nextPageToken;
    } while (pageToken);
    return out;
  }
  // Moves everything in "תיעוד" into "תיעוד ביצוע": a date folder that is already there gets the photos; the empty
  // "תיעוד" goes to the trash. Best effort: what Drive refuses stays where it is (and is still shown).
  async function foldDoc(fromId, fromParent, toId) {
    try {
      const target = {}; (await childrenOf(toId)).forEach((f) => { if (f.mimeType === FOLDER_MIME) target[plainName(f.name)] = f.id; });
      for (const f of await childrenOf(fromId)) {
        const same = f.mimeType === FOLDER_MIME && target[plainName(f.name)];
        if (same) {
          for (const g of await childrenOf(f.id)) await patchFile(g.id, { addParents: same, removeParents: f.id }).catch(() => {});
          if (!(await childrenOf(f.id)).length) await patchFile(f.id, {}, { trashed: true }).catch(() => {});
        } else await patchFile(f.id, { addParents: toId, removeParents: fromId }).catch(() => {});
      }
      if (!(await childrenOf(fromId)).length) await patchFile(fromId, {}, { trashed: true });
    } catch (e) { /* keep what could not be moved */ }
    delete childFolders[fromParent + '/תיעוד'];
  }
  const docRoots = {};
  const docExtra = {};
  async function docRoot(projectFolder, create) {
    if (docRoots[projectFolder]) return docRoots[projectFolder];
    const mgmt = await mgmtFolder(projectFolder, create);
    let inMgmt = mgmt ? await docFolders(mgmt) : { main: null, old: [] };
    // A "תיעוד ביצוע" / "תיעוד" left at the top of the project folder: moved into "ניהול ובקרה".
    const top = await docFolders(projectFolder);
    const tops = (top.main ? [top.main] : []).concat(top.old);
    if (!mgmt) {
      const t = top.main || top.old[0];
      return t ? t.id : '';
    }
    let moved = false;
    for (const t of tops) {
      try { await patchFile(t.id, { addParents: mgmt, removeParents: projectFolder }); moved = true; }
      catch (e) { docExtra[projectFolder] = (docExtra[projectFolder] || []).concat(t.id); }
    }
    if (moved) inMgmt = await docFolders(mgmt);
    let root = inMgmt.main ? inMgmt.main.id : '';
    for (const o of inMgmt.old) {
      if (!root) {
        // Only the older "תיעוד": it becomes "תיעוד ביצוע".
        try { await patchFile(o.id, {}, { name: DOC_NAME }); } catch (e) { /* no permission: used under its old name */ }
        root = o.id;
      } else await foldDoc(o.id, mgmt, root);
    }
    if (!root) {
      const extra = docExtra[projectFolder] || [];
      if (extra.length) return (docRoots[projectFolder] = extra.shift());
      if (create === false) return '';
      root = await childFolder(mgmt, DOC_NAME, true);
    }
    childFolders[mgmt + '/' + DOC_NAME] = root;
    return (docRoots[projectFolder] = root);
  }
  // Uploads a photo into <project>/ניהול ובקרה/תיעוד ביצוע/<date>/ (the folders are made when missing).
  async function docUpload(projectFolder, date, name, blob) {
    const day = await childFolder(await docRoot(projectFolder, true), date, true);
    const form = new FormData();
    // A photo without a type (some Android pickers): saved as a JPEG image, so it shows in the gallery.
    const meta = { name, parents: [day] }; if (!blob.type || !/^image\//.test(blob.type)) meta.mimeType = /\.png$/i.test(name) ? 'image/png' : 'image/jpeg';
    form.append('metadata', new Blob([JSON.stringify(meta)], { type: 'application/json' }));
    form.append('file', blob);
    const f = await json(`${UP}?uploadType=multipart&fields=id,name,webViewLink,thumbnailLink&supportsAllDrives=true`, { method: 'POST', body: form });
    return Object.assign(f, { day: date, folderId: day });
  }
  // The project's latest photos: from the newest date folders of "תיעוד ביצוע" (and photos put there directly).
  async function docPhotos(projectFolder, max, maxDays) {
    const root = await docRoot(projectFolder, false);
    if (!root) return { root: '', files: [] };
    const days = (await browse(root, { foldersOnly: true })).files.filter((f) => /^\d{4}-\d{2}-\d{2}/.test(f.name))
      .sort((a, b) => b.name.localeCompare(a.name)).slice(0, maxDays || 12);
    const dayName = {}; days.forEach((d) => { dayName[d.id] = d.name.slice(0, 10); });
    const parents = [root].concat(days.map((d) => d.id)).map((id) => `'${qs(id)}' in parents`).join(' or ');
    const q = `(${parents}) and mimeType contains 'image/' and trashed=false`;
    const p = new URLSearchParams({ q, orderBy: 'createdTime desc', pageSize: String(max || 60), fields: 'files(id,name,mimeType,thumbnailLink,webViewLink,createdTime,parents)', includeItemsFromAllDrives: 'true', supportsAllDrives: 'true' });
    const files = ((await json(DAPI + '?' + p)).files || []);
    files.forEach((f) => { f.day = dayName[(f.parents || [])[0]] || (f.createdTime || '').slice(0, 10); });
    files.sort((a, b) => (b.day + b.createdTime).localeCompare(a.day + a.createdTime));
    return { root, files };
  }
  // A picture for Google Docs: Docs takes pictures only from a public link, so the picture is uploaded to Drive,
  // opened to anyone with the link, and removed (with remove) once Docs has copied it into the document.
  // -> { id, uris: [links to try, the best first] }
  async function publicImage(blob, name) {
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify({ name: name || 'femy-picture.jpg' })], { type: 'application/json' }));
    form.append('file', blob);
    const f = await json(`${UP}?uploadType=multipart&fields=id&supportsAllDrives=true`, { method: 'POST', body: form });
    try {
      await json(`${DAPI}/${encodeURIComponent(f.id)}/permissions?supportsAllDrives=true`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role: 'reader', type: 'anyone' }) });
    } catch (e) { await remove(f.id).catch(() => {}); throw e; }
    const q = encodeURIComponent(f.id);
    return { id: f.id, uris: [`https://lh3.googleusercontent.com/d/${q}`, `https://drive.google.com/uc?export=download&id=${q}`, `https://drive.google.com/uc?export=view&id=${q}`] };
  }
  // The file itself, as a Blob (to put a photo from Drive into a report).
  async function readBlob(id) { return (await api(await token(), `${DAPI}/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`)).blob(); }

  // A search over every file the user can see (My Drive, shared with them and shared drives), page after page.
  async function search(q, fields, maxPages) {
    const out = []; let pageToken = '';
    for (let i = 0; i < (maxPages || 10); i++) {
      const p = new URLSearchParams({ q, pageSize: '1000', fields: `nextPageToken,files(${fields || 'id,name,mimeType,parents,modifiedTime,createdTime'})`, includeItemsFromAllDrives: 'true', supportsAllDrives: 'true', corpora: 'allDrives' });
      if (pageToken) p.set('pageToken', pageToken);
      const r = await json(DAPI + '?' + p);
      out.push(...(r.files || []));
      if (!(pageToken = r.nextPageToken)) break;
    }
    return out;
  }
  // A copy of a file, in the same folder (a new monthly report from the previous one).
  // A copy of a file (with all its design), in parentId when given, else next to the original.
  async function copy(id, name, parentId) { return json(`${DAPI}/${encodeURIComponent(id)}/copy?fields=id,name,webViewLink,parents&supportsAllDrives=true`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(parentId ? { name, parents: [parentId] } : { name }) }); }
  async function meta(id, fields) { return json(`${DAPI}/${encodeURIComponent(id)}?fields=${encodeURIComponent(fields || 'id,name,parents')}&supportsAllDrives=true`); }
  async function rename(id, name) { return json(`${DAPI}/${encodeURIComponent(id)}?fields=id,name&supportsAllDrives=true`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) }); }
  async function folderName(id) { return (await json(`${DAPI}/${encodeURIComponent(id)}?fields=name&supportsAllDrives=true`)).name || ''; }
  // Downloads a Google file converted to another format (for example a Sheet as .xlsx).
  // Google's export endpoint refuses files over 10MB (a report with many photos, 403): those go through the file's
  // export link, which has no such limit.
  async function exportFile(id, mime) {
    const tok = await token();
    try { return (await api(tok, `${DAPI}/${encodeURIComponent(id)}/export?mimeType=${encodeURIComponent(mime)}`)).arrayBuffer(); }
    catch (e) {
      if (e.status !== 403 || !/export|large|size|limit/i.test(String(e.message || ''))) throw e;
      const links = (await json(`${DAPI}/${encodeURIComponent(id)}?fields=exportLinks&supportsAllDrives=true`)).exportLinks || {};
      if (!links[mime]) throw e;
      try { return (await api(tok, links[mime])).arrayBuffer(); }
      catch (e2) { throw Object.assign(new Error('הקובץ גדול מדי לייצוא PDF דרך Google (מעל 10MB, בדרך כלל בגלל תמונות גדולות)'), { status: e.status, big: true }); }
    }
  }
  async function readBuffer(id) { return (await api(await token(), `${DAPI}/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`)).arrayBuffer(); }
  // To the trash (can be restored from Drive's trash).
  // Moves a file from one folder to another.
  const move = (id, to, from) => patchFile(id, { addParents: to, removeParents: from });
  async function trash(id) { await api(await token(), `${DAPI}/${encodeURIComponent(id)}?supportsAllDrives=true`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) }); }
  async function remove(id) { await api(await token(), `${DAPI}/${encodeURIComponent(id)}?supportsAllDrives=true`, { method: 'DELETE' }); }
  async function readFile(id) { return (await api(await token(), `${DAPI}/${id}?alt=media`)).text(); }

  // ---------- Shared data: files every user of the site reads and writes ----------
  // Kept in a folder inside the company's projects folder, so every user with access to that folder (with their
  // own Google account) sees the same data. sub: a folder inside it (the protocols' photos).
  const SHARED_NAME = (window.FEMY_GOOGLE && window.FEMY_GOOGLE.sharedFolderName) || 'נתוני מערכת הניהול';
  async function sharedFolder(sub) {
    const root = await childFolder(await projectsRoot(), SHARED_NAME, true);
    return sub ? childFolder(root, sub, true) : root;
  }
  const SHARED_FIELDS = 'id,name,modifiedTime,version,trashed';
  // The file by its name; when two users made it at the same moment, the oldest one is the one everybody uses.
  async function sharedFind(name, sub) {
    const q = `'${qs(await sharedFolder(sub))}' in parents and name='${qs(name)}' and trashed=false`;
    const p = new URLSearchParams({ q, orderBy: 'createdTime', pageSize: '5', fields: `files(${SHARED_FIELDS})`, includeItemsFromAllDrives: 'true', supportsAllDrives: 'true' });
    return ((await json(DAPI + '?' + p)).files || [])[0] || null;
  }
  // The files whose name starts with prefix and that changed after since (ISO time).
  async function sharedList(prefix, since) {
    const q = `'${qs(await sharedFolder())}' in parents and name contains '${qs(prefix)}' and modifiedTime > '${since}' and trashed=false`;
    const p = new URLSearchParams({ q, pageSize: '50', fields: `files(${SHARED_FIELDS})`, includeItemsFromAllDrives: 'true', supportsAllDrives: 'true' });
    return ((await json(DAPI + '?' + p, { cache: 'no-store' })).files || []).filter((f) => f.name.startsWith(prefix));
  }
  const sharedMeta = (id) => meta(id, SHARED_FIELDS);
  async function sharedRead(id) { return (await api(await token(), `${DAPI}/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`, { cache: 'no-store' })).text(); }
  // Replaces the file's content (fileId), or makes it in the shared folder.
  async function sharedWrite(name, blob, fileId, sub) {
    if (fileId) return json(`${UP}/${encodeURIComponent(fileId)}?uploadType=media&fields=${SHARED_FIELDS}&supportsAllDrives=true`, { method: 'PATCH', headers: { 'Content-Type': blob.type || 'application/octet-stream' }, body: blob });
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify({ name, parents: [await sharedFolder(sub)] })], { type: 'application/json' }));
    form.append('file', blob);
    return json(`${UP}?uploadType=multipart&fields=${SHARED_FIELDS}&supportsAllDrives=true`, { method: 'POST', body: form });
  }

  // ---------- The user's own data: a file in their My Drive that the other users of the site do not see ----------
  async function mineFind(name) {
    const p = new URLSearchParams({ q: `'root' in parents and 'me' in owners and name='${qs(name)}' and trashed=false`, orderBy: 'createdTime', pageSize: '1', fields: 'files(id)' });
    return ((await json(DAPI + '?' + p)).files || [])[0] || null;
  }
  async function mineWrite(name, blob, fileId) {
    if (fileId) return json(`${UP}/${encodeURIComponent(fileId)}?uploadType=media&fields=id`, { method: 'PATCH', headers: { 'Content-Type': blob.type }, body: blob });
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify({ name, parents: ['root'] })], { type: 'application/json' }));
    form.append('file', blob);
    return json(`${UP}?uploadType=multipart&fields=id`, { method: 'POST', body: form });
  }

  // ---------- Google Docs: reading a document's structure and editing it in place (the client's status report) ----------
  // Needs "Google Docs API" enabled in the site's Google Cloud project (docs/GOOGLE-SETUP.md); the drive scope covers it.
  const DOCS = 'https://docs.googleapis.com/v1/documents/';
  // A new, empty document in the user's Drive -> its id.
  async function docCreate(name) { return (await json(`${DAPI}?fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.document' }) })).id; }
  async function docGet(id) { return json(DOCS + encodeURIComponent(id)); }
  // rev: the document's revision the requests were computed on; Google refuses them if the document changed since.
  async function docUpdate(id, requests, rev) {
    const body = { requests };
    if (rev) body.writeControl = { requiredRevisionId: rev };
    return json(DOCS + encodeURIComponent(id) + ':batchUpdate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  }

  // ---------- Google Sheets: the tasks sheet ("משימות פמי"), written back from the site ----------
  // Needs "Google Sheets API" enabled in the site's Google Cloud project (docs/GOOGLE-SETUP.md); the drive scope covers it.
  const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets/';
  // The tabs (title -> numeric sheetId), for inserting and deleting rows.
  async function sheetTabs(id) {
    const j = await json(SHEETS + encodeURIComponent(id) + '?fields=' + encodeURIComponent('sheets.properties(sheetId,title)'));
    const out = {}; (j.sheets || []).forEach((s) => { out[s.properties.title] = s.properties.sheetId; });
    return out;
  }
  // One tab's cells as shown in the sheet (formatted text), rows from 1.
  async function sheetValues(id, tab) {
    const range = "'" + String(tab).replace(/'/g, "''") + "'!A1:Z";
    return (await json(SHEETS + encodeURIComponent(id) + '/values/' + encodeURIComponent(range) + '?valueRenderOption=FORMATTED_VALUE', { cache: 'no-store' })).values || [];
  }
  // data: [{ range: "'tab'!C5", values: [[...]] }], as they are: text stays text (no formulas), dates go as day numbers.
  async function sheetWrite(id, data) {
    return json(SHEETS + encodeURIComponent(id) + '/values:batchUpdate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ valueInputOption: 'RAW', data }) });
  }
  async function sheetUpdate(id, requests) {
    return json(SHEETS + encodeURIComponent(id) + ':batchUpdate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requests }) });
  }

  window.FemyGoogle = {
    enabled, init, status, valid, silent, deviceKey, onChange, token, connect, signIn, loadGis, direct, disconnect, forget,
    calendar: { events, create: createEvent, patch: patchEvent, remove: removeEvent, respond: respondEvent, get: getEvent },
    contacts: { search: contactSearch, off: () => peopleOff },
    zoom: { status: zoomStatus, create: zoomCreate, update: zoomUpdate, remove: zoomRemove, upcoming: zoomUpcoming },
    gmail: { inbox, list, unreadCount, conversation, attachment, markRead, send, react, draft, link: mailLink, findThread, findSent, thread, threadOf, searchLink,
      labels, labelCounts, labelList, threadIds, createLabel, updateLabel, deleteLabel, threads, modify, modifyMessage, trashThreads, untrashThreads, drafts, getDraft, saveDraft, sendDraft, deleteDraft, canModify, busy: gqBusy, countThreads, searchIds, heads, rowsOf, keptRows, keep: keepView, kept,
      signature, sigBlock, hasSig, fixDraftSigs },
    docs: { create: docCreate, get: docGet, update: docUpdate },
    sheets: { tabs: sheetTabs, values: sheetValues, write: sheetWrite, update: sheetUpdate },
    drive: { children: childrenOf, exportFile, copy, rename, files, search, meta, browse, projectsRoot, folderName, projectsName: PROJECTS_NAME, appFiles, save, ahead, remove, trash, move, read: readFile, readBuffer, readBlob, publicImage, docRoot, docUpload, docPhotos, docName: DOC_NAME, subfolder: (parentId, name, create) => childFolder(parentId, name, create !== false),
      shared: { find: sharedFind, list: sharedList, meta: sharedMeta, read: sharedRead, write: sharedWrite, folderName: SHARED_NAME },
      mine: { find: mineFind, read: sharedRead, write: mineWrite } },
  };
})();
