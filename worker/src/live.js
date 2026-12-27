// פמי הנדסה - חדר עריכה משותפת: דוח או סיכום אחד שפתוח אצל כמה משתמשים (Durable Object, WebSocket).
//
// The room keeps the document (a snapshot, see live-edit.js) and its version. A change is taken only when it was made
// on the latest version, and is then passed on to the others; otherwise the sender merges and sends again. The merging
// is all in the browser. Who may enter is checked by the worker (index.js) before a request gets here.
//
//   -> { t: 'join', name, at, fresh, epoch, v, s }   s: the sender's document; it becomes the room's when the room has none
//        (fresh: also over what an earlier editing left, since the document's saved copy is a file of its own)
//   <- { t: 'state', epoch, v, s, you, peers }
//   -> { t: 'set', v, d }                     a change (diff) made on version v
//   <- { t: 'ok', v } | { t: 'no', v }        to the sender;  { t: 'set', v, d } to the others
//   -> { t: 'at', at }  <- { t: 'peers', peers: [{ n, name, at }] }   who is here, and in which field
//   -> { t: 'gone' }    <- { t: 'gone', name }  the document was deleted
import { DurableObject } from 'cloudflare:workers';
import LE from '../../live-edit.js';

const MAX = 1000000; // characters in one message
const KEEP = 10 * 60 * 1000; // how long a document stays after the last one left (its saved copy is in Drive)

export class LiveRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.doc = null; this.saving = null;
    ctx.blockConcurrencyWhile(async () => { this.doc = (await ctx.storage.get('doc')) || null; });
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch() {
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client, headers: { 'Sec-WebSocket-Protocol': 'femy-live' } });
  }

  // Those who joined, in the order they came.
  joined(except) {
    return this.ctx.getWebSockets().filter((w) => w !== except && w.readyState === 1).map((w) => ({ w, a: w.deserializeAttachment() })).filter((x) => x.a && x.a.n).sort((x, y) => x.a.n - y.a.n);
  }
  tell(list, m) { const s = JSON.stringify(m); list.forEach(({ w }) => { try { w.send(s); } catch (e) { /* on its way out */ } }); }
  peers(except) { const l = this.joined(except); this.tell(l, { t: 'peers', peers: l.map((x) => x.a) }); }
  // Written to storage at most once in 2 seconds.
  save() {
    if (this.saving) return;
    this.saving = setTimeout(() => { this.saving = null; if (this.doc) this.ctx.storage.put('doc', this.doc); }, 2000);
  }

  async webSocketMessage(ws, data) {
    if (typeof data !== 'string' || data.length > MAX) { ws.close(1009, 'too big'); return; }
    let m; try { m = JSON.parse(data); } catch (e) { return; }
    const me = ws.deserializeAttachment();
    if (m.t === 'join') {
      const others = this.joined(ws);
      // The room's document is replaced by the sender's when there is none, when nobody is here and the sender's was
      // saved after it, or when the room lost changes the sender already had (it was restarted before writing them).
      const d = this.doc, at = Date.parse(m.at) || 0;
      if (!d || (!others.length && m.epoch !== d.epoch && (m.fresh || at > d.at)) || (m.epoch === d.epoch && m.v > d.v)) {
        this.doc = { epoch: d && m.epoch === d.epoch ? d.epoch : crypto.randomUUID(), v: Math.max(1, Number(m.v) || 0), at: Date.now(), s: LE.clean(m.s) };
        this.save();
      }
      await this.ctx.storage.deleteAlarm();
      const n = others.reduce((x, o) => Math.max(x, o.a.n), 0) + 1;
      ws.serializeAttachment({ n, name: String(m.name || '').slice(0, 60), at: '' });
      ws.send(JSON.stringify({ t: 'state', epoch: this.doc.epoch, v: this.doc.v, s: this.doc.s, you: n, peers: this.joined().map((x) => x.a) }));
      this.peers();
      return;
    }
    if (!me || !me.n || !this.doc) { ws.close(1008, 'join first'); return; }
    if (m.t === 'set') {
      if (m.v !== this.doc.v || !m.d) { ws.send(JSON.stringify({ t: 'no', v: this.doc.v })); return; }
      const s = LE.clean(LE.apply(this.doc.s, m.d));
      if (JSON.stringify(s).length > MAX) { ws.close(1009, 'too big'); return; }
      this.doc = { epoch: this.doc.epoch, v: this.doc.v + 1, at: Date.now(), s };
      ws.send(JSON.stringify({ t: 'ok', v: this.doc.v }));
      this.tell(this.joined(ws), { t: 'set', v: this.doc.v, d: m.d });
      this.save();
    } else if (m.t === 'at') {
      ws.serializeAttachment(Object.assign(me, { at: String(m.at || '').slice(0, 200) }));
      this.peers();
    } else if (m.t === 'gone') {
      this.tell(this.joined(ws), { t: 'gone', name: me.name });
      clearTimeout(this.saving); this.saving = null; this.doc = null;
      await this.ctx.storage.deleteAll();
    }
  }

  async left(ws) {
    this.peers(ws);
    if (this.joined(ws).length || !this.doc) return;
    clearTimeout(this.saving); this.saving = null;
    await this.ctx.storage.put('doc', this.doc);
    await this.ctx.storage.setAlarm(Date.now() + KEEP);
  }
  async webSocketClose(ws) { try { ws.close(); } catch (e) { /* closed already */ } await this.left(ws); }
  async webSocketError(ws) { await this.left(ws); }
  async alarm() { if (this.joined().length) return; this.doc = null; await this.ctx.storage.deleteAll(); }
}
