// פמי הנדסה - שרת החיבור התמידי ל-Google (Cloudflare Worker).
//
// Keeps each user's Google refresh token so the site never has to ask again.
// The browser signs in once per device (authorization code, popup mode) and gets
// back a random device key. From then on the site trades that key for a fresh
// one-hour access token whenever it needs one, with no popup.
//
// Storage (KV namespace TOKENS), every value encrypted with AES-GCM (ENC_KEY):
//   u:<SHA-256 of the Google email>  -> that account's refresh token
//   d:<SHA-256 of the device key>    -> which Google account the device uses
// One refresh token per Google account, shared by all of that user's devices,
// because Google hands one out only on the first consent. A leak of the KV data
// alone reveals neither device keys nor refresh tokens.
//
// Settings (wrangler.toml / `wrangler secret put`):
//   GOOGLE_CLIENT_ID      the same OAuth Client ID as in google-config.js
//   GOOGLE_CLIENT_SECRET  secret, from the same OAuth client
//   ENC_KEY               secret, any long random string (e.g. 32 random bytes in base64)
//   ALLOWED_ORIGINS       comma separated, e.g. https://femiengineering.github.io
//
// Background Drive sync (no user signed in to Google on the device): every 15 minutes (cron trigger)
// the worker reads the company's Drive with the refresh token it already keeps for the account that
// connected on the site (the "sync account"), and keeps a copy in KV:
//   sync:drive   { at, root, files, folders }  the protocol documents in the projects folder and every
//                folder between them and it, for FemyDriveProtocols.buildItems() on the site
//   sync:sheet   the tasks sheet ("משימות פמי") exported as .xlsx, for FemySheet on the site
//   sync:tree    { at, root, folders } every folder under the projects folder ({ id: [parent, name] }),
//                so GET /data/folder?id= can list one of them live for the folder browser on the site
//   sync:status  { at, ok, error, ... } of the last run
//   sync:account the KV key (u:<hash>) of the sync account, chosen as the first stored account that can
//                open the projects folder. If its token can no longer be renewed, the run is logged and
//                the last good copy stays; the next sign-in on the site picks the account again.
// Each part is replaced only after a good read, so the site always gets the last good copy.
// The site reads them with GET /data/drive, GET /data/sheet or GET /api/sync-data (all in one),
// and POST /data/refresh syncs now. All of /data/* and /api/sync-data need a connected device:
// Authorization: Bearer <device key>, of a Google account on DATA_ALLOWED.
//   DATA_ALLOWED                who may read the data: emails, or @domain
//   PROJECTS_FOLDER_ID          the "פרויקטים פמי" folder
//   TASKS_SHEET_ID              the "משימות פמי" sheet
//   GOOGLE_SERVICE_ACCOUNT_KEY  optional secret: a service account JSON key, used only when no
//                               connected account can read the folder
//
// Zoom (the company's Zoom account, one for everyone; docs/ZOOM-SETUP.md): a Server-to-Server OAuth app.
// The site asks the worker to open a Zoom meeting; the worker checks that the caller is signed in to the
// site's Google app (a Google access token issued to GOOGLE_CLIENT_ID), then creates the meeting in the
// company's account. The Zoom keys never reach the browser.
//   ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID, ZOOM_CLIENT_SECRET  secrets, from the Zoom app (wrangler secret put)
//   ZOOM_USER                   optional: the Zoom user (email) that hosts the meetings. Default: the app's owner ("me")
//   GET  /zoom/status            { configured }
//   POST /zoom/meeting           { token, topic, start: 'YYYY-MM-DDTHH:MM', timezone, duration, agenda, recurring } -> { id, join_url, password }
//                                recurring: a repeating meeting in the calendar. Zoom opens a recurring meeting with no
//                                fixed time (type 3), so one link stays valid for every time the meeting repeats.
//   POST /zoom/update            { token, id, topic, start, timezone, duration, agenda } (a meeting edited on the site)
//   POST /zoom/delete            { token, id } (a meeting cancelled on the site)
//   POST /zoom/upcoming          { token } -> { meetings: [{ id, topic, start_time, duration, timezone, join_url }] }

// Claude (one company key for everyone; docs/CLAUDE-SETUP.md): the site's assistant and the mail scan send their
// requests here, and the worker adds the key. The key never reaches the browser.
//   ANTHROPIC_API_KEY           secret (wrangler secret put)
//   AI_ALLOWED                  who may use it, by the Google account connected on the site: emails, or @domain
//   GET  /ai/status             { configured }
//   POST /ai/messages           { token, request } -> Claude's answer (Messages API)

// New devices (two-step sign-in): with APPROVER set, a device that connects for the first time with one of the
// company's Google accounts gets nothing until the approver says yes. The approver gets a mail with a link to a page
// here (GET /approve), and only a press on that page approves, so a mail scanner that opens links approves nothing.
//   APPROVER                    the approver's email, set in the Cloudflare dashboard (a deploy keeps it).
//                               Empty: no approval is asked, as before
//   t:<SHA-256 of the trust key> -> { email, at, ok, ... } one approved or waiting device. The browser keeps the trust
//                                key also after a sign-out, so the same device is approved only once. The d: record of
//                                a device names its t: record; removing the t: record blocks the device.
//   GET  /approval/status        { on }
//   POST /approval/wait          { device, trust } -> { state: 'approved' | 'pending' | 'gone' | 'other_account', code, mailed }
//   POST /approval/resend        { device }
//   POST /approval/list          { device } of the approver -> { devices } (the way in when the mail does not arrive)
//   POST /approval/decide        { device, id, approve } of the approver
// Devices that were connected before this existed stay connected, and get their trust key on the next /token.

import DP from '../../drive-protocols.js';

const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOKE = 'https://oauth2.googleapis.com/revoke';
const GMAIL_SEND = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
const GMAIL_PROFILE = 'https://gmail.googleapis.com/gmail/v1/users/me/profile';

export default {
  // Cron trigger (wrangler.toml [triggers]): the background Drive sync.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(syncDrive(env).catch((e) => console.error('femy-google sync: ' + (e && e.stack || e))));
  },

  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
    const cors = allowed.includes(origin)
      ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Expose-Headers': 'X-Synced-At', 'Access-Control-Max-Age': '86400', Vary: 'Origin' }
      : null;
    const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: Object.assign({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, cors || {}) });

    const path = new URL(req.url).pathname;
    // Opened from the approver's mail, not from the site, so it has no allowed Origin: the link itself is the key.
    if (path === '/approve') {
      try { return await approvePage(env, req); } catch (e) {
        console.error('femy-google /approve: ' + (e && e.stack || e));
        return page(500, 'משהו השתבש', '<p>נסו לפתוח שוב את הקישור מהמייל.</p>');
      }
    }
    if (!cors) return reply(403, { error: 'origin_not_allowed' });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    try {
      // The company's data goes only to a device connected with one of the company's Google accounts.
      if (path.startsWith('/data/') || path === '/api/sync-data') {
        const denied = await dataDenied(env, req);
        if (denied) return reply(...denied);
      }
      if (req.method === 'GET' && path === '/data/drive') {
        const d = await env.TOKENS.get('sync:drive');
        if (!d) return reply(404, { error: (await syncError(env)) || 'no_data' });
        return new Response(d, { headers: Object.assign({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, cors) });
      }
      if (req.method === 'GET' && path === '/data/sheet') {
        const { value, metadata } = await env.TOKENS.getWithMetadata('sync:sheet', 'arrayBuffer');
        if (!value) return reply(404, { error: (await syncError(env)) || 'no_data' });
        return new Response(value, { headers: Object.assign({ 'Content-Type': XLSX, 'Cache-Control': 'no-store', 'X-Synced-At': String((metadata && metadata.at) || '') }, cors) });
      }
      if (req.method === 'GET' && path === '/api/sync-data') return reply(...(await syncData(env)));
      if (req.method === 'GET' && path === '/data/folder') return reply(...(await listFolder(env, new URL(req.url).searchParams.get('id') || '')));
      if (req.method === 'GET' && path === '/data/doc') {
        const [st, out] = await readDoc(env, new URL(req.url).searchParams.get('id') || '');
        if (st !== 200) return reply(st, out);
        return new Response(out, { headers: Object.assign({ 'Content-Type': DOCX, 'Cache-Control': 'no-store' }, cors) });
      }
      if (req.method === 'GET' && path === '/data/protocols') return reply(...(await readProtocols(env, new URL(req.url).searchParams.get('mod') || '')));
      if (req.method === 'GET' && path === '/data/settings') return reply(...(await readProtocols(env, new URL(req.url).searchParams.get('mod') || '', SS_FILE)));
      if (req.method === 'GET' && path === '/data/tasks') return reply(...(await readProtocols(env, new URL(req.url).searchParams.get('mod') || '', TS_FILE)));
      if (req.method === 'GET' && path === '/data/photo') {
        const [st, out] = await readPhoto(env, new URL(req.url).searchParams.get('id') || '');
        if (st !== 200) return reply(st, out);
        return new Response(out, { headers: Object.assign({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400' }, cors) });
      }
      if (req.method === 'GET' && path === '/approval/status') return reply(200, { on: !!approver(env) });
      if (req.method === 'GET' && path === '/zoom/status') return reply(200, { configured: zoomConfigured(env) });
      if (req.method === 'GET' && path === '/ai/status') return reply(200, { configured: !!env.ANTHROPIC_API_KEY });
      if (req.method === 'GET' && path === '/data/status') return reply(200, JSON.parse((await env.TOKENS.get('sync:status')) || '{}'));
      if (req.method === 'POST' && path === '/data/refresh') return reply(...(await refresh(env)));
    } catch (e) {
      console.error('femy-google ' + path + ': ' + (e && e.stack || e));
      return reply(500, { error: 'server_error' });
    }
    if (req.method !== 'POST') return reply(405, { error: 'method_not_allowed' });

    let body;
    try { body = await req.json(); } catch (e) { return reply(400, { error: 'bad_json' }); }
    try {
      if (path === '/exchange') return reply(...(await exchange(env, body, req)));
      if (path === '/token') return reply(...(await token(env, body, req)));
      if (path === '/revoke') return reply(...(await revoke(env, body)));
      if (path === '/forget') return reply(...(await forget(env, body)));
      if (path === '/approval/wait') return reply(...(await approvalWait(env, body)));
      if (path === '/approval/resend') return reply(...(await approvalResend(env, body, req)));
      if (path === '/approval/list') return reply(...(await approvalList(env, body)));
      if (path === '/approval/decide') return reply(...(await approvalDecide(env, body)));
      if (path === '/ai/messages') return reply(...(await aiMessages(env, body)));
      if (path === '/zoom/meeting') return reply(...(await zoomMeeting(env, body)));
      if (path === '/zoom/upcoming') return reply(...(await zoomUpcoming(env, body)));
      if (path === '/zoom/update') return reply(...(await zoomUpdate(env, body)));
      if (path === '/zoom/delete') return reply(...(await zoomDelete(env, body)));
      return reply(404, { error: 'not_found' });
    } catch (e) {
      console.error('femy-google ' + path + ': ' + (e && e.stack || e));
      return reply(500, { error: 'server_error' });
    }
  },
};

// First sign-in on a device: trade the authorization code for tokens and keep the refresh token.
async function exchange(env, { code, trust }, req) {
  if (!code || typeof code !== 'string') return [400, { error: 'missing_code' }];
  const r = await fetch(GOOGLE_TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: 'postmessage', grant_type: 'authorization_code' }),
  });
  const t = await r.json();
  if (!r.ok || !t.access_token) return [400, { error: t.error || 'exchange_failed' }];
  let email = '';
  try { email = String((await (await fetch(GMAIL_PROFILE, { headers: { Authorization: 'Bearer ' + t.access_token } })).json()).emailAddress || '').toLowerCase(); } catch (e) { /* handled below */ }
  if (!email) return [502, { error: 'no_email' }];
  const ukey = 'u:' + await hash(email);
  if (t.refresh_token) {
    await env.TOKENS.put(ukey, await seal(env, JSON.stringify({ rt: t.refresh_token, at: Date.now() })));
  } else if (!(await env.TOKENS.get(ukey))) {
    // Google gives a refresh token only on a fresh consent, and we have none for this
    // account. Dropping the old grant makes the next sign-in ask again, with one.
    await fetch(GOOGLE_REVOKE + '?token=' + encodeURIComponent(t.access_token), { method: 'POST' }).catch(() => {});
    return [409, { error: 'no_refresh_token' }];
  }
  // No working sync account yet (first sign-in, or its token died): the next cron run tries this one first.
  if (!(await env.TOKENS.get('sync:account'))) await env.TOKENS.put('sync:account', ukey);
  const device = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const dkey = 'd:' + await hash(device);
  if (!needsApproval(env, email)) {
    await env.TOKENS.put(dkey, await seal(env, JSON.stringify({ email, at: Date.now() })));
    return [200, { device, access_token: t.access_token, expires_in: t.expires_in, scope: t.scope, email }];
  }
  // A device that was approved (or is already waiting) for this account shows its trust key.
  let key = validDevice(trust) ? trust : '';
  let tkey = key && 't:' + await hash(key);
  let rec = tkey && await readTrust(env, tkey);
  const known = !!rec && rec.email === email;
  if (!known) {
    key = b64url(crypto.getRandomValues(new Uint8Array(32)));
    tkey = 't:' + await hash(key);
    rec = newTrust(email, req, false);
  }
  await env.TOKENS.put(dkey, await seal(env, JSON.stringify({ email, at: Date.now(), t: tkey })));
  if (rec.ok) return [200, { device, trust: key, access_token: t.access_token, expires_in: t.expires_in, scope: t.scope, email }];
  const mailed = await askApproval(env, tkey, rec, req);
  return [200, { pending: true, device, trust: key, email, code: rec.code, mailed }];
}

// Any later moment: a fresh access token for this device, no popup.
async function token(env, { device, trust }, req) {
  const rec = await load(env, device);
  if (!rec) return [401, { error: 'not_connected' }];
  if (rec.pending) return [403, { error: 'pending_approval' }];
  const r = await fetch(GOOGLE_TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ refresh_token: rec.rt, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, grant_type: 'refresh_token' }),
  });
  const t = await r.json();
  if (!r.ok || !t.access_token) {
    // invalid_grant: the user removed access in Google, changed password, or the grant expired.
    if (t.error === 'invalid_grant') { await env.TOKENS.delete(rec.ukey); await env.TOKENS.delete(rec.dkey); return [401, { error: 'not_connected' }]; }
    return [502, { error: t.error || 'refresh_failed' }];
  }
  const out = { access_token: t.access_token, expires_in: t.expires_in, scope: t.scope, email: rec.email };
  // Connected before approvals existed: it stays approved, and gets a trust key to come back with after a sign-out.
  // trust is sent (even empty) only by a site version that knows how to keep it.
  if (typeof trust === 'string' && !rec.tkey && needsApproval(env, rec.email)) {
    out.trust = b64url(crypto.getRandomValues(new Uint8Array(32)));
    const tkey = 't:' + await hash(out.trust);
    await writeTrust(env, tkey, newTrust(rec.email, req, true));
    await env.TOKENS.put(rec.dkey, await seal(env, JSON.stringify({ email: rec.email, at: Date.now(), t: tkey })));
  }
  return [200, out];
}

// Disconnect: revoke at Google and forget the account, on all of its devices.
async function revoke(env, { device }) {
  const rec = await load(env, device);
  if (rec) {
    await fetch(GOOGLE_REVOKE + '?token=' + encodeURIComponent(rec.rt), { method: 'POST' }).catch(() => {});
    await env.TOKENS.delete(rec.ukey);
    await env.TOKENS.delete(rec.dkey);
  }
  return [200, { ok: true }];
}

// Sign-out from the site on one device: forget only this device. The account stays
// connected elsewhere, and signing in here again takes one click with no consent screen.
async function forget(env, { device }) {
  if (validDevice(device)) await env.TOKENS.delete('d:' + await hash(device));
  return [200, { ok: true }];
}

const validDevice = (d) => typeof d === 'string' && d.length >= 40 && d.length <= 64;
async function load(env, device) {
  if (!validDevice(device)) return null;
  const dkey = 'd:' + await hash(device);
  const d = await env.TOKENS.get(dkey);
  if (!d) return null;
  try {
    const { email, t: tkey } = JSON.parse(await open(env, d));
    // An approved device names its t: record. No record any more: refused, removed, or the request ran out.
    let trust = null;
    if (tkey && approver(env)) { trust = await readTrust(env, tkey); if (!trust) return null; }
    const ukey = 'u:' + await hash(email);
    const u = await env.TOKENS.get(ukey);
    if (!u) { await env.TOKENS.delete(dkey); return null; }
    return { email, rt: JSON.parse(await open(env, u)).rt, dkey, ukey, tkey: tkey || '', trust, pending: !!(trust && !trust.ok) };
  } catch (e) { return null; }
}

// ---------- Approval of new devices ----------
const WAIT_TTL = 24 * 3600; // a request that nobody answered runs out after a day
const MAIL_GAP = 60000; // at most one approval mail a minute for each device
const approver = (env) => String(env.APPROVER || '').trim().toLowerCase();
// Accounts that are not the company's get no company data anyway, so they do not reach the approver's mail.
const needsApproval = (env, email) => !!approver(env) && (email === approver(env) || onList(env.DATA_ALLOWED, email));

async function readTrust(env, tkey) {
  const v = await env.TOKENS.get(tkey);
  if (!v) return null;
  try { return JSON.parse(await open(env, v)); } catch (e) { return null; }
}
async function writeTrust(env, tkey, rec) {
  await env.TOKENS.put(tkey, await seal(env, JSON.stringify(rec)), rec.ok ? undefined : { expirationTtl: WAIT_TTL });
}
function newTrust(email, req, ok) {
  const cf = req.cf || {};
  return {
    email, at: Date.now(), ok,
    ua: deviceName(req.headers.get('User-Agent') || ''),
    where: [cf.city, cf.country].filter(Boolean).join(', ').slice(0, 80),
    // Shown on the waiting screen and in the mail, so the approver can tell it is the same request.
    code: String(crypto.getRandomValues(new Uint32Array(1))[0] % 9000 + 1000),
  };
}
function deviceName(ua) {
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'מכשיר לא מזוהה';
  const br = /Edg/.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : '';
  return os + (br ? ', ' + br : '');
}
const when = (t) => new Date(t).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', dateStyle: 'short', timeStyle: 'short' });
const escHtml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const facts = (rec) => `<p>חשבון: <b dir="ltr">${escHtml(rec.email)}</b><br>מכשיר: <b>${escHtml(rec.ua)}</b>${rec.where ? `<br>מיקום משוער: <b dir="ltr">${escHtml(rec.where)}</b>` : ''}<br>זמן: <b>${escHtml(when(rec.at))}</b></p><p>קוד במסך הממתין: <b style="font-size:24px;letter-spacing:3px">${escHtml(rec.code)}</b></p>`;

// Saves the request and mails the approver a link for it. Returns true when a mail is on its way (also one from less
// than a minute ago). It is sent only from the approver's own account: from anyone else's, the link would stay in
// their "Sent" folder and they could approve themselves.
async function askApproval(env, tkey, rec, req) {
  if (rec.mailAt && Date.now() - rec.mailAt < MAIL_GAP) return true;
  let saved = false;
  try {
    const u = await env.TOKENS.get('u:' + await hash(approver(env)));
    if (!u) throw new Error('the approver has no connected Google account');
    const r = await fetch(GOOGLE_TOKEN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ refresh_token: JSON.parse(await open(env, u)).rt, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, grant_type: 'refresh_token' }),
    });
    const t = await r.json();
    if (!r.ok || !t.access_token) throw new Error('token: ' + (t.error || r.status));
    const secret = b64url(crypto.getRandomValues(new Uint8Array(32)));
    const link = new URL(req.url).origin + '/approve?k=' + tkey.slice(2) + '.' + secret;
    const utf8 = (x) => b64(new TextEncoder().encode(x));
    const html = `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:16px;line-height:1.6"><p>מכשיר חדש מבקש להיכנס למערכת פמי.</p>${facts(rec)}<p><a href="${escHtml(link)}" style="display:inline-block;background:#1d4ed8;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none">לבדיקה ולאישור</a></p><p>אם אינכם מכירים את הבקשה, פתחו את הקישור ולחצו "לדחות", או התעלמו. בלי אישור המכשיר לא נכנס. הקישור תקף ל-24 שעות.</p></div>`;
    const mime = ['To: ' + approver(env), 'Subject: =?UTF-8?B?' + utf8('כניסה חדשה לפמי: ' + rec.code) + '?=', 'MIME-Version: 1.0', 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', utf8(html).replace(/.{76}/g, '$&\r\n')].join('\r\n');
    // One write before the mail goes out: the link has to work when it arrives, and KV takes one write a second per key.
    rec.link = await hash(secret);
    rec.mailAt = Date.now();
    await writeTrust(env, tkey, rec);
    saved = true;
    const s = await fetch(GMAIL_SEND, { method: 'POST', headers: { Authorization: 'Bearer ' + t.access_token, 'Content-Type': 'application/json' }, body: JSON.stringify({ raw: b64url(new TextEncoder().encode(mime)) }) });
    if (!s.ok) throw new Error('gmail: ' + s.status);
    return true;
  } catch (e) {
    console.error('femy-google approval mail: ' + (e && e.message || e));
    // The request itself stays, so it can be approved from the site, and "send again" tries at once.
    rec.mailAt = 0;
    if (saved) await new Promise((res) => setTimeout(res, 1100));
    await writeTrust(env, tkey, rec);
    return false;
  }
}

async function approvalWait(env, { device, trust }) {
  const rec = await load(env, device);
  if (!rec) {
    // Signed out, but this device was approved before.
    const t = validDevice(trust) && await readTrust(env, 't:' + await hash(trust));
    return [200, { state: t && t.ok ? 'approved' : 'gone' }];
  }
  if (approver(env) && !needsApproval(env, rec.email)) return [200, { state: 'other_account' }];
  if (!rec.pending) return [200, { state: 'approved' }];
  return [200, { state: 'pending', code: rec.trust.code, mailed: !!rec.trust.mailAt }];
}
async function approvalResend(env, { device }, req) {
  const rec = await load(env, device);
  if (!rec) return [200, { state: 'gone' }];
  if (!rec.pending) return [200, { state: 'approved' }];
  return [200, { state: 'pending', code: rec.trust.code, mailed: await askApproval(env, rec.tkey, rec.trust, req) }];
}

// From the site, on an approved device of the approver.
async function approverDevice(env, device) {
  const rec = approver(env) && await load(env, device);
  return rec && !rec.pending && rec.email === approver(env) ? rec : null;
}
async function approvalList(env, { device }) {
  const mine = await approverDevice(env, device);
  if (!mine) return [403, { error: 'not_allowed' }];
  const devices = []; let cursor;
  do {
    const l = await env.TOKENS.list({ prefix: 't:', cursor });
    const recs = await Promise.all(l.keys.map((k) => readTrust(env, k.name)));
    recs.forEach((r, i) => { if (r) devices.push({ id: l.keys[i].name.slice(2), email: r.email, at: r.at, ok: !!r.ok, ua: r.ua, where: r.where, code: r.ok ? '' : r.code, me: l.keys[i].name === mine.tkey }); });
    cursor = l.list_complete ? '' : l.cursor;
  } while (cursor);
  return [200, { devices: devices.sort((a, b) => a.ok - b.ok || b.at - a.at) }];
}
async function approvalDecide(env, { device, id, approve }) {
  if (!(await approverDevice(env, device))) return [403, { error: 'not_allowed' }];
  if (!/^[0-9a-f]{64}$/.test(String(id || ''))) return [400, { error: 'bad_id' }];
  return (await decide(env, 't:' + id, approve === true)) ? [200, { ok: true }] : [404, { error: 'gone' }];
}
async function decide(env, tkey, yes) {
  const rec = await readTrust(env, tkey);
  if (!rec) return false;
  if (!yes) await env.TOKENS.delete(tkey);
  else if (!rec.ok) await writeTrust(env, tkey, { email: rec.email, at: Date.now(), ok: true, ua: rec.ua, where: rec.where });
  return true;
}

// The page behind the link in the mail. GET shows the request; only the POST of its buttons decides.
async function approvePage(env, req) {
  if (req.method !== 'GET' && req.method !== 'POST') return page(405, 'הבקשה לא נתמכת', '');
  const form = req.method === 'POST' ? await req.formData() : null;
  const k = String((form ? form.get('k') : new URL(req.url).searchParams.get('k')) || '');
  const m = /^([0-9a-f]{64})\.([\w-]{43})$/.exec(k);
  const rec = m && approver(env) ? await readTrust(env, 't:' + m[1]) : null;
  if (!rec || rec.ok || !rec.link || rec.link !== await hash(m[2])) {
    return page(410, 'הקישור לא פעיל', '<p>ייתכן שהבקשה כבר נענתה, שעברו 24 שעות, או שנשלח מייל חדש יותר. אם המייל הגיע ממש עכשיו, נסו שוב בעוד דקה. אם המכשיר עדיין מחכה, לוחצים בו "לשלוח שוב" ופותחים את המייל האחרון.</p>');
  }
  if (!form) {
    return page(200, 'מכשיר חדש מבקש להיכנס', `${facts(rec)}<p>לאשר רק אם אותו קוד מופיע במסך של מי שנכנס עכשיו.</p>
      <form method="post" action="/approve"><input type="hidden" name="k" value="${escHtml(k)}">
      <button name="do" value="yes" class="yes">לאשר את המכשיר</button><button name="do" value="no">לדחות</button></form>`);
  }
  const yes = form.get('do') === 'yes';
  await decide(env, 't:' + m[1], yes);
  return yes ? page(200, 'המכשיר אושר', '<p>המסך שמחכה ייפתח לבד, בדרך כלל תוך דקה.</p>') : page(200, 'הבקשה נדחתה', '<p>המכשיר לא ייכנס.</p>');
}
function page(status, title, body) {
  return new Response(`<!DOCTYPE html><html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>
body{font-family:system-ui,Arial,sans-serif;background:#f1f5f9;color:#0f172a;margin:0;padding:24px 16px;font-size:17px;line-height:1.6}main{max-width:420px;margin:0 auto;background:#fff;border-radius:16px;padding:24px}h1{font-size:22px;margin:0 0 12px}
button{display:block;width:100%;min-height:48px;margin-top:10px;border:1px solid #cbd5e1;border-radius:10px;background:#fff;font:inherit;cursor:pointer}.yes{background:#1d4ed8;border-color:#1d4ed8;color:#fff}</style></head><body><main><h1>${title}</h1>${body}</main></body></html>`, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" },
  });
}

// ---------- Zoom: the company account (Server-to-Server OAuth) ----------
const ZOOM_TOKEN = 'https://zoom.us/oauth/token';
const ZOOM_API = 'https://api.zoom.us/v2';
const zoomConfigured = (env) => !!(env.ZOOM_ACCOUNT_ID && env.ZOOM_CLIENT_ID && env.ZOOM_CLIENT_SECRET);

// Only people signed in to the site's Google app may use the company's Zoom: the caller sends its Google
// access token, and Google tells us which app it was issued to.
async function siteUser(env, tok) {
  if (!tok || typeof tok !== 'string' || tok.length > 4096) return '';
  const r = await fetch('https://oauth2.googleapis.com/tokeninfo?access_token=' + encodeURIComponent(tok));
  if (!r.ok) return '';
  const t = await r.json();
  if (t.azp !== env.GOOGLE_CLIENT_ID && t.aud !== env.GOOGLE_CLIENT_ID) return '';
  return String(t.email || 'user');
}

// An access token for the company's Zoom account, kept (encrypted) in KV until a few minutes before it ends.
async function zoomToken(env) {
  const kept = await env.TOKENS.get('zoom:token');
  if (kept) {
    try { const k = JSON.parse(await open(env, kept)); if (k.exp > Date.now() + 120000) return k.t; } catch (e) { /* get a new one */ }
  }
  const r = await fetch(ZOOM_TOKEN + '?grant_type=account_credentials&account_id=' + encodeURIComponent(env.ZOOM_ACCOUNT_ID), {
    method: 'POST',
    headers: { Authorization: 'Basic ' + btoa(env.ZOOM_CLIENT_ID + ':' + env.ZOOM_CLIENT_SECRET) },
  });
  const t = await r.json().catch(() => ({}));
  if (!r.ok || !t.access_token) throw Object.assign(new Error('zoom token: ' + (t.reason || t.error || r.status)), { zoom: t.reason || t.error || 'zoom_auth_failed' });
  const exp = Date.now() + (Number(t.expires_in) || 3600) * 1000;
  await env.TOKENS.put('zoom:token', await seal(env, JSON.stringify({ t: t.access_token, exp })), { expirationTtl: Math.max(60, (Number(t.expires_in) || 3600) - 60) });
  return t.access_token;
}

async function zoomCall(env, path, opts) {
  const tok = await zoomToken(env);
  const r = await fetch(ZOOM_API + path, Object.assign({}, opts, { headers: Object.assign({ Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, (opts && opts.headers) || {}) }));
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401) await env.TOKENS.delete('zoom:token');
    return [r.status === 401 || r.status === 403 ? 502 : r.status, { error: 'zoom_' + (j.code || r.status), message: j.message || '' }];
  }
  return [200, j];
}
const zoomHost = (env) => encodeURIComponent(env.ZOOM_USER || 'me');

async function zoomGuard(env, body) {
  if (!zoomConfigured(env)) return [503, { error: 'zoom_not_configured' }];
  if (!(await siteUser(env, body && body.token))) return [401, { error: 'not_connected' }];
  if (approver(env)) {
    const rec = await load(env, body.device);
    if (!rec) return [401, { error: 'not_connected' }];
    if (rec.pending) return [403, { error: 'pending_approval' }];
  }
  return null;
}

// A scheduled meeting in the company's account. start is local time in `timezone`.
async function zoomMeeting(env, body) {
  const no = await zoomGuard(env, body); if (no) return no;
  const start = String(body.start || '');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(start)) return [400, { error: 'bad_start' }];
  const duration = Math.min(Math.max(Math.round(Number(body.duration) || 60), 5), 24 * 60);
  const req = {
    topic: String(body.topic || 'פגישה').slice(0, 200),
    type: body.recurring ? 3 : 2,
    start_time: start.length === 16 ? start + ':00' : start,
    timezone: String(body.timezone || 'Asia/Jerusalem').slice(0, 64),
    duration,
    agenda: String(body.agenda || '').slice(0, 2000),
    settings: { join_before_host: true, jbh_time: 0, mute_upon_entry: false },
  };
  try {
    const [st, m] = await zoomCall(env, `/users/${zoomHost(env)}/meetings`, { method: 'POST', body: JSON.stringify(req) });
    if (st !== 200) return [st, m];
    return [200, { id: m.id, join_url: m.join_url, password: m.password || '', topic: m.topic, start_time: m.start_time, duration: m.duration }];
  } catch (e) { return [502, { error: e.zoom || 'zoom_failed' }]; }
}

const zoomId = (id) => (/^\d{9,12}$/.test(String(id || '')) ? String(id) : '');
async function zoomUpdate(env, body) {
  const no = await zoomGuard(env, body); if (no) return no;
  const id = zoomId(body.id); if (!id) return [400, { error: 'bad_id' }];
  const req = {};
  if (body.topic) req.topic = String(body.topic).slice(0, 200);
  if (body.agenda !== undefined) req.agenda = String(body.agenda || '').slice(0, 2000);
  if (body.start) {
    const start = String(body.start);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(start)) return [400, { error: 'bad_start' }];
    req.start_time = start.length === 16 ? start + ':00' : start;
    req.timezone = String(body.timezone || 'Asia/Jerusalem').slice(0, 64);
  }
  if (body.duration) req.duration = Math.min(Math.max(Math.round(Number(body.duration) || 60), 5), 24 * 60);
  try {
    const r = await zoomFetch(env, `/meetings/${id}`, { method: 'PATCH', body: JSON.stringify(req) });
    return r;
  } catch (e) { return [502, { error: e.zoom || 'zoom_failed' }]; }
}
async function zoomDelete(env, body) {
  const no = await zoomGuard(env, body); if (no) return no;
  const id = zoomId(body.id); if (!id) return [400, { error: 'bad_id' }];
  try { return await zoomFetch(env, `/meetings/${id}`, { method: 'DELETE' }); } catch (e) { return [502, { error: e.zoom || 'zoom_failed' }]; }
}
// PATCH and DELETE answer 204 with no body.
async function zoomFetch(env, path, opts) {
  const tok = await zoomToken(env);
  const r = await fetch(ZOOM_API + path, Object.assign({}, opts, { headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' } }));
  if (r.ok) return [200, { ok: true }];
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) await env.TOKENS.delete('zoom:token');
  return [r.status === 401 || r.status === 403 ? 502 : r.status, { error: 'zoom_' + (j.code || r.status), message: j.message || '' }];
}

// The account's upcoming meetings (also the ones opened straight in Zoom), for the meetings list on the site.
async function zoomUpcoming(env, body) {
  const no = await zoomGuard(env, body); if (no) return no;
  try {
    const [st, j] = await zoomCall(env, `/users/${zoomHost(env)}/meetings?type=upcoming&page_size=100`, { method: 'GET' });
    if (st !== 200) return [st, j];
    return [200, { meetings: (j.meetings || []).map((m) => ({ id: m.id, topic: m.topic, start_time: m.start_time, duration: m.duration, timezone: m.timezone, join_url: m.join_url })) }];
  } catch (e) { return [502, { error: e.zoom || 'zoom_failed' }]; }
}

// ---------- Who may read the company's data ----------
// The Origin header is no protection outside a browser, so /data/* and /api/sync-data also need the key of a device
// that is connected to Google (Authorization: Bearer <device key>, from /exchange), with an account on DATA_ALLOWED.
// Returns the refusal, or null when the request may go on. With no DATA_ALLOWED nobody gets in.
async function dataDenied(env, req) {
  const m = /^Bearer (\S+)$/.exec(req.headers.get('Authorization') || '');
  const rec = m && await load(env, m[1]);
  if (!rec) return [401, { error: 'not_connected' }];
  if (rec.pending) return [403, { error: 'pending_approval' }];
  return onList(env.DATA_ALLOWED, rec.email) ? null : [403, { error: 'not_allowed' }];
}
// list: emails, or @domain, comma separated.
function onList(list, email) {
  return String(list || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean)
    .some((a) => (a.startsWith('@') ? email.endsWith(a) : email === a));
}

// ---------- Claude: the company's key ----------
const AI_API = 'https://api.anthropic.com/v1/messages';
const AI_MODELS = ['claude-haiku-5-5'];
const AI_FIELDS = ['model', 'max_tokens', 'system', 'messages', 'tools', 'output_config'];

// The Google account behind an access token of the site's app, or ''. The site does not ask Google for the
// "email" scope, so the address comes from the account's Gmail profile, as on sign-in.
async function siteEmail(env, tok) {
  if (!(await siteUser(env, tok))) return '';
  const r = await fetch(GMAIL_PROFILE, { headers: { Authorization: 'Bearer ' + tok } });
  return r.ok ? String((await r.json()).emailAddress || '').toLowerCase() : '';
}
async function aiMessages(env, body) {
  if (!env.ANTHROPIC_API_KEY) return [503, { error: 'ai_not_configured' }];
  const email = await siteEmail(env, body && body.token);
  if (!email) return [401, { error: 'not_connected' }];
  if (!onList(env.AI_ALLOWED, email)) return [403, { error: 'ai_not_allowed', email }];
  if (approver(env)) {
    const rec = await load(env, body.device);
    if (!rec || rec.email !== email) return [401, { error: 'not_connected' }];
    if (rec.pending) return [403, { error: 'pending_approval' }];
  }
  const q = body.request || {};
  if (!AI_MODELS.includes(q.model) || !Array.isArray(q.messages)) return [400, { error: 'bad_request' }];
  const send = {};
  AI_FIELDS.forEach((k) => { if (q[k] !== undefined) send[k] = q[k]; });
  send.max_tokens = Math.min(Math.max(Math.round(Number(q.max_tokens) || 4000), 1), 16000);
  const r = await fetch(AI_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify(send),
  });
  const j = await r.json().catch(() => ({}));
  if (r.ok) return [200, j];
  const type = (j.error && j.error.type) || '';
  console.error('femy-google claude: ' + r.status + ' ' + type + ' ' + ((j.error && j.error.message) || ''));
  // 401 to the site means "connect Google again", so a bad company key is told apart from it.
  return r.status === 401 || r.status === 403 ? [502, { error: 'ai_bad_key' }] : [r.status, { error: 'ai_failed', message: (j.error && j.error.message) || '' }];
}

// ---------- Background Drive sync (the connected account's stored token) ----------
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

// "Sync now" on the site: runs the sync unless one finished less than a minute ago.
async function refresh(env) {
  const st = JSON.parse((await env.TOKENS.get('sync:status')) || '{}');
  if (st.at && Date.now() - st.at < 60000) return [200, st];
  const r = await syncDrive(env);
  // A failed run still leaves the last good copy, so the site can go on and read it.
  const cached = r.ok || (await env.TOKENS.get('sync:drive')) !== null;
  return [cached ? 200 : 503, r];
}
async function syncError(env) {
  try { return JSON.parse((await env.TOKENS.get('sync:status')) || '{}').error || ''; } catch (e) { return ''; }
}

// Everything in one answer: the last good copy of the protocols list and of the tasks sheet
// (base64 .xlsx), with the status of the last run. Served from KV even when the last run failed.
async function syncData(env) {
  const [drive, sheet, status] = await Promise.all([
    env.TOKENS.get('sync:drive', 'json'),
    env.TOKENS.getWithMetadata('sync:sheet', 'arrayBuffer'),
    env.TOKENS.get('sync:status', 'json'),
  ]);
  if (!drive && !sheet.value) return [404, { error: (status && status.error) || 'no_data', status: status || {} }];
  return [200, {
    status: status || {},
    drive: drive || null,
    sheet: sheet.value ? { at: (sheet.metadata && sheet.metadata.at) || 0, xlsx: b64(new Uint8Array(sheet.value)) } : null,
  }];
}

// Reads the protocol documents (with their folders) and the tasks sheet, and keeps them in KV.
// Each part is saved on its own, so a failure in one keeps the last good copy of the other.
async function syncDrive(env) {
  const status = { at: Date.now(), ok: true, error: '' };
  const fail = (what, e) => { status.ok = false; status.error = status.error || (what + ': ' + (e && e.message || e)); console.error('femy-google sync ' + what + ': ' + (e && e.stack || e)); };
  let auth = null;
  try { auth = await syncAuth(env); } catch (e) { fail('auth', e); }
  if (auth) {
    const tok = auth.token;
    status.via = auth.via;
    if (env.PROJECTS_FOLDER_ID) {
      try {
        const root = env.PROJECTS_FOLDER_ID;
        // A user account sees its whole Drive, so search every folder and protocol document it can
        // see, then keep only what sits under the projects folder (and the folders on the way there).
        const [files, flist] = await Promise.all([
          driveSearch(tok, DP.driveQuery(), 'id,name,mimeType,parents,modifiedTime,createdTime'),
          driveSearch(tok, `mimeType='${FOLDER_MIME}' and trashed=false`, 'id,name,parents'),
        ]);
        const all = {};
        flist.forEach((f) => { all[f.id] = [(f.parents || [])[0] || '', f.name || '']; });
        const folders = {}; const under = new Map(); under.set(root, true);
        const inRoot = (id) => {
          const path = []; let at = id; let res = false;
          for (let g = 0; at && g < 40; g++) {
            if (under.has(at)) { res = under.get(at); break; }
            if (!all[at]) break;
            path.push(at); at = all[at][0];
          }
          path.forEach((p) => { under.set(p, res); if (res) folders[p] = all[p]; });
          return res;
        };
        const docs = files.filter((f) => DP.DOC_MIMES[f.mimeType] && inRoot((f.parents || [])[0]))
          .map((f) => ({ id: f.id, name: f.name, mimeType: f.mimeType, parents: f.parents, modifiedTime: f.modifiedTime, createdTime: f.createdTime }));
        // Every folder under the projects folder, so /data/folder knows which folders it may list.
        const tree = {};
        flist.forEach((f) => { if (inRoot(f.id)) tree[f.id] = all[f.id]; });
        await env.TOKENS.put('sync:tree', JSON.stringify({ at: status.at, root, folders: tree }));
        status.tree = Object.keys(tree).length;
        if (!docs.length) throw new Error('no protocol documents found under the projects folder');
        await env.TOKENS.put('sync:drive', JSON.stringify({ at: status.at, root, files: docs, folders }));
        status.files = docs.length; status.folders = Object.keys(folders).length;
      } catch (e) { fail('drive', e); }
    }
    if (env.TASKS_SHEET_ID) {
      try {
        const r = await gfetch(tok, `${DRIVE}/${encodeURIComponent(env.TASKS_SHEET_ID)}/export?mimeType=${encodeURIComponent(XLSX)}`);
        const buf = await r.arrayBuffer();
        await env.TOKENS.put('sync:sheet', buf, { metadata: { at: status.at } });
        status.sheetBytes = buf.byteLength;
      } catch (e) { fail('sheet', e); }
    }
  }
  await env.TOKENS.put('sync:status', JSON.stringify(status));
  return status;
}

// One folder under the projects folder, listed live with the sync account (subfolders first), for the
// folder browser on a project's page when the device has no Google account connected. Only the projects
// folder itself and the folders under it (sync:tree) can be listed.
async function listFolder(env, id) {
  if (!/^[\w-]{10,80}$/.test(id)) return [400, { error: 'bad_id' }];
  const tree = await env.TOKENS.get('sync:tree', 'json');
  const root = env.PROJECTS_FOLDER_ID;
  if (!root) return [404, { error: 'no_data' }];
  if (id !== root && !(tree && tree.folders && tree.folders[id])) return [404, { error: tree ? 'not_found' : 'no_data' }];
  const tok = await syncToken(env);
  const files = []; let pageToken = '';
  for (let i = 0; i < 5; i++) {
    const p = new URLSearchParams({ q: `'${id}' in parents and trashed=false`, orderBy: 'folder,name', pageSize: '1000', fields: 'nextPageToken,files(id,name,mimeType,webViewLink,modifiedTime,iconLink,size)', includeItemsFromAllDrives: 'true', supportsAllDrives: 'true' });
    if (pageToken) p.set('pageToken', pageToken);
    const j = await (await gfetch(tok, DRIVE + '?' + p)).json();
    files.push(...(j.files || []));
    if (!(pageToken = j.nextPageToken)) break;
  }
  files.forEach((f) => { f.folder = f.mimeType === FOLDER_MIME; });
  const name = id === root ? '' : tree.folders[id][1];
  return [200, { id, name, root, at: Date.now(), files }];
}
// One report / meeting summary from the projects folder as a Word file (a Google Doc is exported), so the site can
// offer the topics of the latest report for copying. Only documents inside the projects folder tree.
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const GDOC = 'application/vnd.google-apps.document';
async function readDoc(env, id) {
  if (!/^[\w-]{10,80}$/.test(id)) return [400, { error: 'bad_id' }];
  const tree = await env.TOKENS.get('sync:tree', 'json');
  const root = env.PROJECTS_FOLDER_ID;
  if (!root || !tree) return [404, { error: 'no_data' }];
  const tok = await syncToken(env);
  const meta = await (await gfetch(tok, `${DRIVE}/${id}?fields=id,mimeType,parents,size&supportsAllDrives=true`)).json();
  const parent = (meta.parents || [])[0] || '';
  if (parent !== root && !(tree.folders && tree.folders[parent])) return [404, { error: 'not_found' }];
  if (meta.mimeType !== GDOC && meta.mimeType !== DOCX) return [415, { error: 'not_a_document' }];
  if (Number(meta.size) > 20 * 1024 * 1024) return [413, { error: 'too_large' }];
  const url = meta.mimeType === GDOC ? `${DRIVE}/${id}/export?mimeType=${encodeURIComponent(DOCX)}` : `${DRIVE}/${id}?alt=media&supportsAllDrives=true`;
  return [200, await (await gfetch(tok, url)).arrayBuffer()];
}
// The protocols written on the site (local mode) are shared in "נתוני מערכת הניהול/protocols.json" inside the projects
// folder, which every user's site reads and writes with their own Google account. A device with no Google account
// connected (a phone, usually) reads it here instead, with the sync account, so it still sees the latest protocols
// and reports. Read only. mod: the file's modifiedTime the device already has; when it is the same, only that is sent.
const PS_FOLDER = 'נתוני מערכת הניהול', PS_FILE = 'protocols.json', PS_PHOTOS = 'תמונות';
// The settings and the projects are shared the same way, in settings.json beside it (GET /data/settings).
const SS_FILE = 'settings.json';
// And the tasks, in tasks.json (GET /data/tasks).
const TS_FILE = 'tasks.json';
const qs = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
async function childId(tok, parent, name, folder) {
  const q = `'${qs(parent)}' in parents and name='${qs(name)}' and trashed=false` + (folder ? ` and mimeType='${FOLDER_MIME}'` : '');
  const p = new URLSearchParams({ q, orderBy: 'createdTime', pageSize: '5', fields: 'files(id,modifiedTime)', includeItemsFromAllDrives: 'true', supportsAllDrives: 'true' });
  return ((await (await gfetch(tok, DRIVE + '?' + p)).json()).files || [])[0] || null;
}
// The shared folder's id (and its photos folder), kept in KV for a day.
async function sharedFolderId(env, tok, sub) {
  const key = 'sync:psfolder' + (sub ? ':' + sub : '');
  const c = await env.TOKENS.get(key);
  if (c) return c;
  let f = await childId(tok, env.PROJECTS_FOLDER_ID, PS_FOLDER, true);
  if (f && sub) f = await childId(tok, f.id, sub, true);
  if (!f) return '';
  await env.TOKENS.put(key, f.id, { expirationTtl: 86400 });
  return f.id;
}
async function readProtocols(env, mod, name) {
  if (!env.PROJECTS_FOLDER_ID) return [404, { error: 'no_data' }];
  const tok = await syncToken(env);
  const folder = await sharedFolderId(env, tok);
  const file = folder ? await childId(tok, folder, name || PS_FILE) : null;
  if (!file) return [404, { error: 'no_file' }];
  if (mod && file.modifiedTime === mod) return [200, { fileId: file.id, modifiedTime: file.modifiedTime, same: true }];
  const txt = await (await gfetch(tok, `${DRIVE}/${encodeURIComponent(file.id)}?alt=media&supportsAllDrives=true`)).text();
  let data = {};
  try { data = JSON.parse(txt) || {}; } catch (e) { data = {}; }
  return [200, { fileId: file.id, modifiedTime: file.modifiedTime, data }];
}
// One photo of a shared protocol ("<id>.jpg" in the photos folder beside protocols.json).
async function readPhoto(env, id) {
  if (!/^[\w-]{4,120}$/.test(id)) return [400, { error: 'bad_id' }];
  if (!env.PROJECTS_FOLDER_ID) return [404, { error: 'no_data' }];
  const tok = await syncToken(env);
  const folder = await sharedFolderId(env, tok, PS_PHOTOS);
  const f = folder ? await childId(tok, folder, id + '.jpg') : null;
  if (!f) return [404, { error: 'not_found' }];
  return [200, await (await gfetch(tok, `${DRIVE}/${encodeURIComponent(f.id)}?alt=media&supportsAllDrives=true`)).arrayBuffer()];
}

// The sync account's access token, kept (sealed) in KV for 50 minutes so browsing a folder costs one Drive call.
async function syncToken(env) {
  try {
    const c = await env.TOKENS.get('sync:at');
    if (c) { const t = JSON.parse(await open(env, c)); if (t.exp > Date.now() && t.tok) return t.tok; }
  } catch (e) { /* renew below */ }
  const { token } = await syncAuth(env);
  await env.TOKENS.put('sync:at', await seal(env, JSON.stringify({ tok: token, exp: Date.now() + 50 * 60 * 1000 })), { expirationTtl: 3600 });
  return token;
}

// An access token for the sync: the sync account's stored refresh token first, then every other
// connected account (the first that can open the projects folder becomes the sync account), and
// last the optional service account. With none of them working, it throws and the cache stays.
async function syncAuth(env) {
  const tried = new Set(); const why = [];
  const tryKey = async (ukey) => {
    if (!ukey || tried.has(ukey)) return null;
    tried.add(ukey);
    try {
      const sealed = await env.TOKENS.get(ukey);
      if (!sealed) return null;
      const { rt } = JSON.parse(await open(env, sealed));
      const r = await fetch(GOOGLE_TOKEN, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ refresh_token: rt, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, grant_type: 'refresh_token' }),
      });
      const t = await r.json();
      if (!r.ok || !t.access_token) {
        // invalid_grant: access removed in Google, password changed, or the grant expired. Nothing to do
        // here but wait: the user's next sign-in on the site stores a new token.
        console.warn('femy-google sync: stored token ' + ukey.slice(0, 10) + '… cannot be renewed (' + (t.error || r.status) + '), waiting for the next sign-in');
        why.push(t.error || 'refresh_failed');
        return null;
      }
      if (env.PROJECTS_FOLDER_ID) await gfetch(t.access_token, `${DRIVE}/${encodeURIComponent(env.PROJECTS_FOLDER_ID)}?fields=id&supportsAllDrives=true`);
      return t.access_token;
    } catch (e) { why.push(String(e && e.message || e)); return null; }
  };
  const current = await env.TOKENS.get('sync:account');
  let tok = await tryKey(current);
  if (tok) return { token: tok, via: 'account' };
  let cursor;
  do {
    const page = await env.TOKENS.list({ prefix: 'u:', cursor });
    for (const k of page.keys) {
      tok = await tryKey(k.name);
      if (tok) { await env.TOKENS.put('sync:account', k.name); return { token: tok, via: 'account' }; }
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  if (current) await env.TOKENS.delete('sync:account');
  if (env.GOOGLE_SERVICE_ACCOUNT_KEY) return { token: await saToken(env), via: 'service_account' };
  throw new Error(tried.size ? 'no connected Google account can read the Drive (' + why.join(', ') + '); waiting for the next sign-in on the site' : 'no Google account is connected yet; sign in once on the site');
}

async function gfetch(tok, url) {
  const r = await fetch(url, { headers: { Authorization: 'Bearer ' + tok } });
  if (!r.ok) {
    let msg = '';
    try { msg = (await r.json()).error.message; } catch (e) { /* ignore */ }
    throw new Error('HTTP ' + r.status + (msg ? ' ' + msg : ''));
  }
  return r;
}
// Every page of a Drive search over all the files the account can see.
async function driveSearch(tok, q, fields) {
  const out = []; let pageToken = '';
  for (let i = 0; i < 10; i++) {
    const p = new URLSearchParams({ q, pageSize: '1000', fields: `nextPageToken,files(${fields})`, includeItemsFromAllDrives: 'true', supportsAllDrives: 'true', corpora: 'allDrives' });
    if (pageToken) p.set('pageToken', pageToken);
    const j = await (await gfetch(tok, DRIVE + '?' + p)).json();
    out.push(...(j.files || []));
    if (!(pageToken = j.nextPageToken)) break;
  }
  return out;
}

// A one-hour access token for the service account: a JWT signed with its private key (RS256).
async function saToken(env) {
  let key;
  try { key = JSON.parse(String(env.GOOGLE_SERVICE_ACCOUNT_KEY || '')); } catch (e) { throw new Error('GOOGLE_SERVICE_ACCOUNT_KEY is missing or not valid JSON'); }
  if (!key.client_email || !key.private_key) throw new Error('GOOGLE_SERVICE_ACCOUNT_KEY has no client_email / private_key');
  const now = Math.floor(Date.now() / 1000);
  const part = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const unsigned = part({ alg: 'RS256', typ: 'JWT' }) + '.' + part({ iss: key.client_email, scope: 'https://www.googleapis.com/auth/drive.readonly', aud: GOOGLE_TOKEN, iat: now, exp: now + 3600 });
  const der = Uint8Array.from(atob(key.private_key.replace(/-----[^-]+-----/g, '').replace(/\\n/g, '').replace(/\s+/g, '')), (c) => c.charCodeAt(0));
  const pk = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pk, new TextEncoder().encode(unsigned)));
  const r = await fetch(GOOGLE_TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: unsigned + '.' + b64url(sig) }),
  });
  const t = await r.json();
  if (!r.ok || !t.access_token) throw new Error('service account token: ' + (t.error_description || t.error || r.status));
  return t.access_token;
}

// ---------- crypto helpers ----------
function b64(bytes) { let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(bin); }
function b64url(bytes) { let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function fromB64(s) { return Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)); }
async function hash(s) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}
let keyCache = null;
// The AES key is the SHA-256 of ENC_KEY, so any long random string works, and a stray
// space, newline or wrong length in the pasted secret can't break encryption.
async function aesKey(env) {
  if (!keyCache) {
    const secret = String(env.ENC_KEY || '').trim();
    if (secret.length < 16) throw new Error('ENC_KEY is missing or too short');
    keyCache = crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))
      .then((raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']));
    keyCache.catch(() => { keyCache = null; });
  }
  return keyCache;
}
async function seal(env, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(env), new TextEncoder().encode(text)));
  return b64url(iv) + '.' + b64url(ct);
}
async function open(env, sealed) {
  const [iv, ct] = sealed.split('.');
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv) }, await aesKey(env), fromB64(ct)));
}
