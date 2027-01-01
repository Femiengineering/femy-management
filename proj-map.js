/* The projects map (window.FemyMap): a map of Israel over the whole screen, opened by a button.
 *
 * Every project can be marked on the map (p.map.lng / lat), and can have its siting plan laid on the ground
 * (p.map.plan), a 3D model standing on it (p.map.model), and interior plans, floor by floor (p.map.inner). They show
 * when the map comes close to the project. The map itself is pale, and only the project is in full colour.
 * The map moves, tilts and turns freely; "walk" puts the camera at eye height, to move inside the project.
 *
 *   p.map = { lng, lat,
 *     plan:  { img (photo id), iw, ih (pixels), name, c: [lng, lat] (its center), w (width on the ground, meters),
 *              rot (degrees, clockwise), op (0..1), clear (white is see-through), pw (width on paper, meters), hide },
 *     model: { id (Drive file, or "local-..."), name, ext, c: [lng, lat], rot, s (scale), alt (meters), z (Z is up), hide,
 *              front: { r, u, b, h } (where a walk starts: meters right / up of its center and the direction, all in the
 *              model's own axes, and the height of the ground there; pin: chosen by a user, so it is kept exactly),
 *              land: { h, c, ring, line } (the measured height of the land under it, above the sea, where it was measured, and
 *              the outline of the yard: only the buildings inside it are not drawn; line: for a street on a slope, points along it,
 *              [lng, lat, height of the land under the model, height of the street], above the sea) },
 *     inner: [{ id, name, img, iw, ih, pw, c, w, rot, clear, alt (the height of the floor above the ground) }] }
 *
 * The drawings of the project that are in Drive (mapSheets in drive-projects.json) are only ids of files: { kind, id, name,
 * on }. Each is read from Drive with the account of the person who looks, when it is opened, and is kept only in the
 * memory of the page: nothing of the drawing is saved, in the site or in the shared data. on: how it lies on the model,
 * { box: [x, y, w, h] (the part of the page, 0..1), ratio (width / height of the page it was measured on), x, y (the
 * middle of that part, meters right / up of the middle of the model), w (meters), rot, h (height, in the model) }.
 *
 * The page gives it `host` (see init in index.html): the data, saving, choosing files. The libraries in vendor/
 * (MapLibre GL for the map, three.js for the models) load only when the map is opened. The element is made once, and
 * sits on the body, outside the page's content, so a redraw of the page does not move the map.
 */
(function () {
  'use strict';
  const ISRAEL = [[34.2, 29.45], [35.95, 33.35]];
  const NEAR = 14; // from this zoom the plans and the models show
  const VENDOR = new URL('vendor/', document.baseURI).href;
  const rad = (d) => d * Math.PI / 180, deg = (r) => r * 180 / Math.PI;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const norm360 = (d) => ((d % 360) + 360) % 360;
  const round = (v, n) => { const k = Math.pow(10, n); return Math.round(v * k) / k; };

  // ---------- Places ----------
  // Moves a point by meters east and north.
  const LAT_M = 111320;
  const move = (c, east, north) => [c[0] + east / (LAT_M * Math.cos(rad(c[1]))), c[1] + north / LAT_M];
  const metersBetween = (a, b) => [(b[0] - a[0]) * LAT_M * Math.cos(rad((a[1] + b[1]) / 2)), (b[1] - a[1]) * LAT_M];
  // A point given in meters right / up of the center of something turned by rot (clockwise).
  const local = (c, rot, right, up) => { const r = rad(rot); return move(c, right * Math.cos(r) + up * Math.sin(r), -right * Math.sin(r) + up * Math.cos(r)); };

  // Israel TM grid (EPSG:2039, "רשת ישראל החדשה") -> [lng, lat]. Inverse Transverse Mercator on GRS80, then the shift
  // of the Israeli datum to WGS84 ("Israel 1993 to WGS 84 (2)", accurate to half a meter).
  function fromItm(E, N) {
    const a = 6378137, f = 1 / 298.257222101, e2 = f * (2 - f), k0 = 1.0000067;
    const lat0 = rad(31.734393611111), lng0 = rad(35.204516944444);
    const arc = (p) => a * ((1 - e2 / 4 - 3 * e2 * e2 / 64) * p - (3 * e2 / 8 + 3 * e2 * e2 / 32) * Math.sin(2 * p) + (15 * e2 * e2 / 256) * Math.sin(4 * p));
    const M = arc(lat0) + (N - 626907.39) / k0;
    let p = lat0; for (let i = 0; i < 12; i++) p += (M - arc(p)) / (a * (1 - e2 / 4));
    const ep = e2 / (1 - e2), C = ep * Math.cos(p) ** 2, T = Math.tan(p) ** 2, w = 1 - e2 * Math.sin(p) ** 2;
    const n = a / Math.sqrt(w), R = a * (1 - e2) / Math.pow(w, 1.5), D = (E - 219529.584) / (n * k0);
    let lat = p - (n * Math.tan(p) / R) * (D * D / 2 - (5 + 3 * T + 10 * C - 4 * C * C - 9 * ep) * D ** 4 / 24);
    let lng = lng0 + (D - (1 + 2 * T + C) * D ** 3 / 6 + (5 - 2 * C + 28 * T) * D ** 5 / 120) / Math.cos(p);
    const v = a / Math.sqrt(1 - e2 * Math.sin(lat) ** 2);
    const x = v * Math.cos(lat) * Math.cos(lng), y = v * Math.cos(lat) * Math.sin(lng), z = v * (1 - e2) * Math.sin(lat);
    const [rx, ry, rz] = [0.3132, 1.85274, -1.67299].map((s) => rad(s / 3600)), k = 1 - 5.4262e-6;
    const X = 23.772 + k * (x + rz * y - ry * z), Y = 17.49 + k * (y - rz * x + rx * z), Z = 17.859 + k * (z + ry * x - rx * y);
    const q = Math.hypot(X, Y); lng = Math.atan2(Y, X); lat = Math.atan2(Z, q * (1 - e2));
    for (let i = 0; i < 6; i++) lat = Math.atan2(Z + e2 * a / Math.sqrt(1 - e2 * Math.sin(lat) ** 2) * Math.sin(lat), q);
    return [deg(lng), deg(lat)];
  }
  const inIsrael = (c) => c[0] > 33.5 && c[0] < 36.5 && c[1] > 29 && c[1] < 34;
  // "31.42, 34.59", a Google Maps link, or a point of the Israeli grid ("161250 592300") -> [lng, lat] or null.
  function parsePlace(txt) {
    const s = String(txt || '').trim();
    let m = s.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/) || s.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/) || s.match(/[?&](?:q|ll|query)=(-?\d+\.\d+)(?:,|%2C)\s*(-?\d+\.\d+)/i);
    if (!m && !/^https?:/i.test(s)) m = s.match(/^\D{0,4}(\d+(?:\.\d+)?)\s*[,;\s/]\s*\D{0,4}(\d+(?:\.\d+)?)\D?$/);
    if (!m) return null;
    const a = Number(m[1]), b = Number(m[2]);
    const tries = a > 1000 ? [[a, b], [b, a]].filter(([e, n]) => e > 100000 && e < 300000 && n > 350000 && n < 820000).map(([e, n]) => fromItm(e, n)) : [[b, a], [a, b]];
    return tries.find(inIsrael) || null;
  }

  // ---------- Loading the libraries ----------
  let libP = null, L = null, threeP = null, T3 = null;
  function loadLib() {
    if (libP) return libP;
    const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = VENDOR + 'maplibre/maplibre-gl.css'; document.head.prepend(css);
    libP = new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = VENDOR + 'maplibre/maplibre-gl.js';
      s.onload = () => { L = window.maplibregl; res(L); }; s.onerror = () => { libP = null; s.remove(); css.remove(); rej(new Error('טעינת המפה נכשלה')); };
      document.head.appendChild(s);
    });
    return libP;
  }
  function loadThree() {
    if (!threeP) threeP = import(VENDOR + 'three/three-models.min.mjs').then((m) => (T3 = m), (e) => { threeP = null; throw e; });
    return threeP;
  }

  // ---------- 3D models ----------
  const MODEL_EXT = ['glb', 'gltf', 'fbx', 'obj', 'dae', 'stl'];
  // Reads a model file -> a three.js object, Y up.
  async function readModel(buf, ext) {
    const t = await loadThree();
    const text = () => new TextDecoder().decode(buf);
    if (ext === 'glb' || ext === 'gltf') {
      const g = new t.GLTFLoader(), d = new t.DRACOLoader(); d.setDecoderPath(VENDOR + 'three/draco/');
      g.setDRACOLoader(d); g.setMeshoptDecoder(t.MeshoptDecoder);
      try { return (await g.parseAsync(buf, '')).scene; } finally { d.dispose(); }
    }
    if (ext === 'obj') return new t.OBJLoader().parse(text());
    if (ext === 'fbx') return new t.FBXLoader().parse(buf, '');
    if (ext === 'dae') return new t.ColladaLoader().parse(text(), '').scene;
    if (ext === 'stl') { const geo = new t.STLLoader().parse(buf); geo.computeVertexNormals(); const g = new t.Group(); g.add(new t.Mesh(geo, new t.MeshStandardMaterial({ color: 0xd9dde3 }))); return g; }
    throw new Error('סוג הקובץ לא נתמך');
  }
  // The object, set with its middle on the point and its bottom on the ground. zUp: the file's Z axis is the height.
  function standModel(obj, zUp) {
    const t = T3, turn = new t.Group(), base = new t.Group();
    if (zUp) turn.rotation.x = -Math.PI / 2;
    turn.add(obj); base.add(turn); base.updateMatrixWorld(true);
    const box = new t.Box3().setFromObject(base);
    if (box.isEmpty()) throw new Error('לא נמצאו גופים במודל');
    const c = box.getCenter(new t.Vector3()), s = box.getSize(new t.Vector3());
    turn.position.set(-c.x, -box.min.y, -c.z);
    obj.traverse((o) => {
      if (!o.isMesh) return;
      (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => { if (m) m.side = t.DoubleSide; });
      if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals();
    });
    return { base, size: [s.x, s.y, s.z] };
  }
  // The floors in the file: groups named "01 Ground Floor", "Level 2", "קומה א"... -> [{ id, name, y }], y: the top of the slab.
  const NTH = { basement: 'מרתף', ground: 'קומת קרקע', first: 'קומה ראשונה', second: 'קומה שנייה', third: 'קומה שלישית', fourth: 'קומה רביעית', fifth: 'קומה חמישית' };
  function ownFloors(v) {
    if (v.floors) return v.floors;
    const out = [], box = new T3.Box3(); v.base.updateMatrixWorld(true);
    (function look(o) {
      // userData.name is the name as written in the file: three.js numbers repeated names, so a part "Floor" becomes "Floor_2".
      const n = String(o.userData.name || o.name || '').replace(/_/g, ' ').trim().replace(/^\d+[ .-]+(?=\D)/, '');
      const nth = /^(basement|ground|first|second|third|fourth|fifth)(?: (?:floor|level|storey))?$/i.exec(n), num = /^(?:floor|level|storey) ?(-?\d+)$/i.exec(n);
      const name = nth ? NTH[nth[1].toLowerCase()] : num ? (Number(num[1]) ? 'קומה ' + num[1] : NTH.ground) : /^(קומת|קומה|מרתף)(?= |$)/.test(n) ? n : '';
      if (!name || !o.children.length || out.some((x) => x.name === name)) { o.children.forEach(look); return; }
      const slab = o.children.find((c) => /slab|^floor|רצפה/i.test(c.name) && !/ceiling|soffit|roof|tops|תקרה/i.test(c.name));
      box.setFromObject(slab || o); if (!box.isEmpty()) out.push({ id: 'own-' + out.length, name, y: slab ? box.max.y : box.min.y });
    })(v.base);
    return (v.floors = out);
  }
  // The trees of a model, by the names of its parts ("Street" is not one), or by what they are made of. Shrubs stay.
  const TREE = /(^|[^s])trees?(?![a-z])|^עץ|עצים/i, LEAF = /(^|[_ ])(trunk|bark|leaves|foliage)([_ ]|$)/i, SHRUB = /shrub|bush|hedge|שיח/i;
  function treesOf(v) {
    if (v.trees) return v.trees;
    const all = [], out = [];
    v.base.traverse((o) => {
      if (!o.isMesh) return; all.push(o); let tree = false, shrub = false;
      for (let x = o; x && x !== v.base; x = x.parent) { const n = String(x.userData.name || x.name || ''); if (TREE.test(n)) tree = true; if (SHRUB.test(n)) shrub = true; }
      if (tree || (!shrub && [].concat(o.material || []).some((x) => x && LEAF.test(x.name)))) out.push(o);
    });
    return (v.trees = out.length < all.length ? out : []); // a whole file called "Tree House" is not a tree
  }
  // Shows or hides them, and lets go of what was drawn with them.
  function setTrees(v) {
    if ((v.treesOn !== false) === trees) return;
    v.treesOn = trees; if (!treesOf(v).length) return;
    v.trees.forEach((o) => { o.visible = trees; }); v.pics = {}; v.cuts = null;
  }
  function dropModel(m) {
    if (m && m.stage) m.stage.dispose();
    if (m && m.obj) m.obj.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      [].concat(o.material || []).forEach((x) => { Object.values(x).forEach((v) => { if (v && v.isTexture) v.dispose(); }); x.dispose(); });
    });
  }
  // A file without units: a building is not kilometers long, so it was drawn in centimeters or millimeters.
  const guessScale = (size) => { const m = Math.max(...size); return m > 20000 ? 0.001 : m > 1500 ? 0.01 : 1; };

  // ---------- The map ----------
  let host = null, root = null, map = null, ready = false, failed = '';
  let shown = [];             // the projects of the list now
  let markers = [];           // the pins on the screen
  let active = '';            // the project the map is at
  let coming = '';            // the project the map is flying to now
  let base = 'auto';          // 'auto' (a map from afar, a satellite photo from near), 'map', 'sat'
  let d3 = true;              // the shape of the land and the buildings stand up
  let placing = '';           // the project that is being marked
  let edit = null;            // { pid, tab ('plan' | 'model' | 'inner'), marks: [] }
  let align = null;           // the two-point alignment: { pid, step, a, A, b }
  let floor = '';             // the interior plan that is open, of the active project ('' = the building from outside)
  let kind = '';              // the kind of drawings whose list is open in the strip ('' = closed)
  let sheet = null;           // the drawing from Drive that lies on the model of the active project, or null
  let whole = true;           // that drawing lies over the whole model, see-through (false = on its floor, with the model cut open)
  let paper = 0.35;           // how much its white paper covers then
  let editAfter = '';         // the tab to open after the project is marked
  let pip = { level: '', big: false, shut: false }; // the small window of a walk: the floor it shows ('' = from outside)
  let trees = true; try { trees = localStorage.getItem('femy-map-trees') !== 'off'; } catch (e) { /* private window */ } // the trees of the models are shown (on this device)
  let walk = null;            // { lng, lat, alt, bearing, pitch, keys }
  const plans = new Map();    // project id -> { sig, url, busy }
  const models = new Map();   // model key -> { obj, base, size, busy, err }
  const $ = (s) => root.querySelector(s);
  const esc = (s) => host.esc(s);
  const proj = (id) => host.project(id);
  const at = (p) => (p && p.map && isFinite(p.map.lng) && isFinite(p.map.lat) && p.map.lng != null ? [p.map.lng, p.map.lat] : null);
  const floors = (p) => ((p && p.map && p.map.inner) || []).slice().sort((a, b) => (a.alt || 0) - (b.alt || 0));
  // The floors to look at: the plans that were added, and the floors that the model itself has (own: without an image).
  function levels(p) {
    const added = floors(p), m = p && p.map && p.map.model, v = m && !m.hide && models.get(modelKey(m)); if (!v || !v.base) return added;
    const own = ownFloors(v).map((f) => ({ id: f.id, name: f.name, alt: (m.alt || 0) + f.y * (m.s || 1), own: true }));
    return added.concat(own.filter((f) => !added.some((x) => Math.abs((x.alt || 0) - f.alt) < 1.5))).sort((a, b) => (a.alt || 0) - (b.alt || 0));
  }
  const floorOf = (p) => (p && p.id === active && sheet && !edit && canLay(p, sheet) ? sheetFloor(p) : p && p.id === active && floor && (edit ? floors(p) : levels(p)).find((f) => f.id === floor)) || null;
  const setActive = (id) => { if (id !== active) { active = id; floor = ''; sheet = null; kind = ''; } };
  const KINDS = { arch: '📐 אדריכלות', struct: '🏗️ קונסטרוקציה', site: '🌳 פיתוח' };
  const canLay = (p, s) => !!(s.on && p && p.map && p.map.model && !p.map.model.hide);
  // A drawing from Drive that is open on the model, as a floor: its place is measured from the model, so it moves with it.
  function sheetFloor(p) {
    const m = p.map.model, o = sheet.on, k = m.s || 1;
    return { id: 'sheet', name: sheet.name, sheet, img: 'drive:' + sheet.id, iw: o.box[2] * o.ratio, ih: o.box[3], w: o.w * k, rot: (m.rot || 0) + o.rot, over: whole, site: sheet.kind === 'site',
      c: local(m.c, m.rot || 0, o.x * k, o.y * k), alt: (m.alt || 0) + o.h * k };
  }
  const modelKey = (m) => m.id + (m.z ? '|z' : '');
  const isFull = () => !!root && root.isConnected;

  function build() {
    root = document.createElement('section');
    root.className = 'fmap'; root.setAttribute('aria-label', 'מפת הפרויקטים');
    root.innerHTML = `<div class="fm-map" dir="ltr"></div>
      <div class="fm-top"><button type="button" class="fm-b pri" data-f="side" aria-expanded="false">☰ פרויקטים</button><span class="fm-seg"><button type="button" data-base="map">מפה</button><button type="button" data-base="sat">לוויין</button></span><button type="button" class="fm-b tg on" data-f="d3" aria-pressed="true" title="תבליט השטח והבניינים בתלת מימד">3D</button><span class="fm-sp"></span><button type="button" class="fm-b fm-loc" data-f="me" title="המיקום הנוכחי שלי על המפה" aria-label="מיקום שלי"><i></i><span>מיקום שלי</span></button><button type="button" class="fm-b" data-f="israel" title="חזרה למפת כל הארץ">🇮🇱 כל הארץ</button><button type="button" class="fm-b" data-f="close">✕ סגירה</button></div>
      <aside class="fm-side" aria-label="רשימת הפרויקטים" hidden>
        <div class="fm-sh"><b>פרויקטים</b><button type="button" class="fm-x" data-f="side" title="סגירת הרשימה" aria-label="סגירת הרשימה">✕</button></div>
        <div class="fm-seg wide"><button type="button" data-by="city">לפי עיר</button><button type="button" data-by="client">לפי לקוח</button></div>
        <input type="search" class="input" placeholder="🔍 חיפוש פרויקט" aria-label="חיפוש פרויקט">
        <div class="fm-items"></div></aside>
      <div class="fm-msg" hidden></div>
      <div class="fm-edit" hidden></div>
      <div class="fm-bar" hidden></div>
      <div class="fm-pip" role="region" aria-label="תצוגת פנים" hidden></div>
      <div class="fm-walk" hidden>
        <div class="fm-pad" dir="ltr"><button type="button" data-k="up" aria-label="קדימה">▲</button><button type="button" data-k="left" aria-label="שמאלה">◀</button><button type="button" data-k="down" aria-label="אחורה">▼</button><button type="button" data-k="right" aria-label="ימינה">▶</button></div>
        <div class="fm-alt"><button type="button" data-k="rise" aria-label="עלייה">⬆</button><output></output><button type="button" data-k="sink" aria-label="ירידה">⬇</button></div>
        <button type="button" class="fm-b tg" data-f="trees" title="הצגה או הסתרה של העצים במודלים" hidden>🌳 עצים</button>
        <button type="button" class="fm-b pri" data-f="unwalk">✕ סיום הליכה</button></div>
      <div class="fm-load">טוען את המפה...</div>`;
    root.addEventListener('click', onClick);
    $('.fm-pip').addEventListener('click', pipClick);
    $('.fm-side input').addEventListener('input', drawSide);
  }
  // Takes the map off the screen. It keeps its place for the next time.
  function close() {
    if (!isFull()) return;
    goLater = null; endWalk(); stopPlacing(); stopEdit(); stopMe();
    root.remove(); document.documentElement.classList.remove('fm-lock');
    host.layers();
  }

  async function start() {
    try {
      await loadLib();
      L.addProtocol('flat', async (q, ab) => { const [z, x, y] = q.url.split('/').slice(-3).map(Number); return { data: await flatTile(z, x, y, ab && ab.signal) }; });
      map = new L.Map({
        container: $('.fm-map'), bounds: ISRAEL, fitBoundsOptions: { padding: 12 }, pitch: 30,
        minZoom: 5.5, maxZoom: 23, maxPitch: 80, maxBounds: BOUNDS, renderWorldCopies: false, attributionControl: false,
        canvasContextAttributes: { antialias: true },
        locale: {
          'NavigationControl.ZoomIn': 'התקרבות', 'NavigationControl.ZoomOut': 'התרחקות', 'NavigationControl.ResetBearing': 'גרירה: סיבוב והטיה. לחיצה: חזרה לצפון', 'AttributionControl.ToggleAttribution': 'מקורות המפה', 'Map.Title': 'מפת הפרויקטים',
        },
        style: {
          version: 8,
          // Over the shape of the land, MapLibre keeps what it drew at the start of a colour change: so there are no gradual ones.
          transition: { duration: 0, delay: 0 },
          sky: { 'sky-color': '#cfe0ee', 'horizon-color': '#f1f5f8', 'sky-horizon-blend': 0.7 },
          sources: {
            osm: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>' },
            // blankTile=false: where there is no closer photo, the last one there is stays (and not a grey "no data" tile).
            sat: { type: 'raster', tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?blankTile=false'], tileSize: 256, maxzoom: 19, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics' },
            dem: { type: 'raster-dem', tiles: [demUrl()], encoding: 'terrarium', tileSize: 256, maxzoom: 14, attribution: '<a href="https://registry.opendata.aws/terrain-tiles/" target="_blank" rel="noopener">Terrain Tiles</a>' },
            shade: { type: 'raster-dem', tiles: [demUrl()], encoding: 'terrarium', tileSize: 256, maxzoom: 14 },
            veil: { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, maxzoom: 18, tolerance: 0.1 },
            me: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
            bld: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
          },
          terrain: { source: 'dem', exaggeration: 1 },
          light: { anchor: 'map', position: [1.5, SUN.az, 90 - SUN.el], intensity: 0.35, color: '#fff6e8' },
          layers: [
            { id: 'bg', type: 'background', paint: { 'background-color': '#dfe6ea' } },
            { id: 'osm', type: 'raster', source: 'osm' },
            { id: 'shade', type: 'hillshade', source: 'shade', paint: { 'hillshade-exaggeration': 0.35 } },
            { id: 'sat', type: 'raster', source: 'sat', layout: { visibility: 'none' } },
            { id: 'veil', type: 'fill', source: 'veil', paint: { 'fill-color': '#ffffff', 'fill-opacity': 0, 'fill-antialias': false } },
            { id: 'me', type: 'fill', source: 'me', paint: { 'fill-color': '#1a73e8', 'fill-opacity': 0.16 } },
            { id: 'bld', type: 'fill-extrusion', source: 'bld', 'source-layer': 'building', minzoom: 14.5, filter: BLD, paint: { 'fill-extrusion-color': '#ebe4d6', 'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 5], 'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0], 'fill-extrusion-opacity': 0.96 } },
          ],
        },
      });
    } catch (e) {
      console.warn('map', e); failed = 'המפה לא נטענה. ' + (navigator.onLine === false ? 'אין חיבור לאינטרנט.' : 'ייתכן שהדפדפן לא תומך בתצוגת תלת מימד (WebGL).');
      $('.fm-load').textContent = failed; $('.fm-load').hidden = false; return;
    }
    map.addControl(new L.NavigationControl({ visualizePitch: true }), 'top-left');
    map.addControl(new L.AttributionControl({ compact: true }), 'bottom-right');
    map.addControl(new L.ScaleControl({ maxWidth: 90 }), 'bottom-right');
    map.on('error', (e) => { console.warn('map', e && e.error && e.error.message); });
    // MapLibre 5.24 stops following the height of the land when a flight starts, and does not start again when it
    // ends: the camera would stay at sea level, under the ground of Jerusalem.
    map.on('moveend', () => { coming = ''; map._elevationFreeze = false; map.triggerRepaint(); if (!walk) near(); drawPins(); });
    map.on('zoom', setBase);
    // The height of the camera settles after the last 'move', and a marker follows only 'move'.
    map.on('render', () => { if (me && me.mark && !walk) me.mark.setLngLat(me.c); });
    map.on('click', (e) => mapClick([e.lngLat.lng, e.lngLat.lat]));
    map.once('style.load', () => {
      ready = true; $('.fm-load').hidden = true; setBase();
      map.addLayer(modelLayer());
      drawPins(); near();
      drawSide(); if (goLater) { const g = goLater; goLater = null; g(); }
    });
  }
  const DEM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
  // The heights of the land come from a coarse survey (a point every 8 meters, often with a building that stood there), so
  // a model could sink into a slope that is not there. Under a model, and 10 meters around it, the land is flat at the
  // height of its middle, and joins the land around it over the next 40. A model with a measured height of its own
  // (land) uses that one, as long as it was not moved away from there.
  // Two projects can share one plot, each with a measured height: inside the outline (ring) of the lower one the land
  // is at its own height, and not at the height of its neighbour, which would cover its yards.
  // Under a street on a slope (land.line) the land goes down with it, and a walk goes along at the height of the street.
  let sites = [];  // { c, rot, w, d (half sizes, meters), h (the measured height, or null), ring (its outline, or null), line (or null) }
  // The height along a line of [x, y, height] at the place nearest to a point.
  function along(pts, x, y) {
    let best = Infinity, h = pts[0][2];
    for (let k = 0; k + 1 < pts.length; k++) {
      const [ax, ay, ah] = pts[k], [bx, by, bh] = pts[k + 1], ex = bx - ax, ey = by - ay;
      const f = clamp(((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1), 0, 1), d = Math.hypot(ax + f * ex - x, ay + f * ey - y);
      if (d < best) { best = d; h = ah + f * (bh - ah); }
    }
    return h;
  }
  const atLand = (m) => !!m.land && Math.hypot(...metersBetween(m.land.c, m.c)) < 5, landOf = (m) => atLand(m) ? m.land.h : null;
  let siteSig = '';
  const demUrl = () => 'flat://' + encodeURIComponent(siteSig) + '/{z}/{x}/{y}';
  const tileOf = (c, z) => { const n = 2 ** z; return [(c[0] + 180) / 360 * n, (1 - Math.asinh(Math.tan(rad(c[1]))) / Math.PI) / 2 * n]; };
  const demTile = (z, x, y, signal) => fetch(DEM.replace('{z}', z).replace('{x}', x).replace('{y}', y), { signal }).then((q) => { if (!q.ok) throw new Error('HTTP ' + q.status); return q.arrayBuffer(); });
  async function demPixels(buf) {
    const im = await createImageBitmap(new Blob([buf]), { colorSpaceConversion: 'none' }), c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(im, 0, 0); return { c, g, d: g.getImageData(0, 0, c.width, c.height) };
  }
  const heights = new Map(); // place -> its height, as a promise
  function heightAt(p) {
    const k = p.join(); if (heights.has(k)) return heights.get(k);
    const h = (async () => {
      const [x, y] = tileOf(p, 14), t = await demPixels(await demTile(14, Math.floor(x), Math.floor(y))), w = t.c.width;
      const i = (Math.min(w - 1, Math.floor((y % 1) * w)) * w + Math.min(w - 1, Math.floor((x % 1) * w))) * 4, a = t.d.data;
      return a[i] * 256 + a[i + 1] + a[i + 2] / 256;
    })();
    heights.set(k, h); h.catch(() => heights.delete(k)); return h;
  }
  // How far a point is from a closed outline; 0 inside it.
  function gap(pts, x, y) {
    let inside = false, d = Infinity;
    pts.forEach(([ax, ay], k) => {
      const [bx, by] = pts[(k + 1) % pts.length], ex = bx - ax, ey = by - ay;
      if ((ay > y) !== (by > y) && x < ax + (y - ay) / ey * ex) inside = !inside;
      const f = clamp(((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1), 0, 1); d = Math.min(d, Math.hypot(ax + f * ex - x, ay + f * ey - y));
    });
    return inside ? 0 : d;
  }
  async function flatTile(z, x, y, signal) {
    const buf = await demTile(z, x, y, signal), n = 2 ** z, px = 40075016.686 / n / 256 * Math.cos(rad(31.5));
    const here = sites.filter((s) => { const [sx, sy] = tileOf(s.c, z), far = (Math.hypot(s.w, s.d) + 50) / px / 256; return sx > x - far && sx < x + 1 + far && sy > y - far && sy < y + 1 + far; });
    if (!here.length) return buf;
    const hs = await Promise.all(here.map((s) => s.h === null ? heightAt(s.c) : 32768 + s.h)), t = await demPixels(buf), a = t.d.data, W = t.c.width;
    here.forEach((s, k) => {
      const down = s.line && s.line.map((q) => { const [e, n] = metersBetween(s.c, q); return [e, -n, 32768 + q[2]]; });
      const [sx, sy] = tileOf(s.c, z), cos = Math.cos(rad(s.rot)), sin = Math.sin(rad(s.rot)), m = px * 256 / W;
      for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) {
        const e = (i + 0.5 - (sx - x) * W) * m, u = (j + 0.5 - (sy - y) * W) * m; // meters east and south of the middle
        const off = Math.max(Math.abs(e * cos + u * sin) - s.w, Math.abs(-e * sin + u * cos) - s.d); if (off > 50) continue;
        const o = (j * W + i) * 4, f = clamp((50 - off) / 40, 0, 1), v = (a[o] * 256 + a[o + 1] + a[o + 2] / 256) * (1 - f) + (down ? along(down, e, u) : hs[k]) * f;
        a[o] = Math.floor(v / 256); a[o + 1] = Math.floor(v % 256); a[o + 2] = Math.floor((v % 1) * 256);
      }
    });
    const shared = (s) => s.ring && here.some((q) => q.ring && q.h > s.h && Math.hypot(...metersBetween(q.c, s.c)) < Math.max(q.w, q.d));
    here.filter(shared).sort((p, q) => q.h - p.h).forEach((s) => {
      const m = px * 256 / W, pts = s.ring.map((c) => { const [tx, ty] = tileOf(c, z); return [(tx - x) * W, (ty - y) * W]; });
      const reach = Math.min(1, 10 / m), lo = (k) => Math.max(0, Math.floor(Math.min(...pts.map((q) => q[k])) - 1)), hi = (k) => Math.min(W - 1, Math.ceil(Math.max(...pts.map((q) => q[k])) + 1));
      for (let j = lo(1); j <= hi(1); j++) for (let i = lo(0); i <= hi(0); i++) {
        const o = (j * W + i) * 4, v = 32768 + s.h; if (a[o] * 256 + a[o + 1] + a[o + 2] / 256 <= v || gap(pts, i + 0.5, j + 0.5) > reach) continue;
        a[o] = Math.floor(v / 256); a[o + 1] = Math.floor(v % 256); a[o + 2] = Math.floor((v % 1) * 256);
      }
    });
    t.g.putImageData(t.d, 0, 0);
    return (await new Promise((res) => t.c.toBlob(res))).arrayBuffer();
  }
  function flatLand(list) {
    const now = list.filter((p) => p.map.model && !p.map.model.hide).map((p) => { const m = p.map.model, v = models.get(modelKey(m)), k = m.s || 1; return v && v.size ? { c: m.c, rot: m.rot || 0, w: v.size[0] * k / 2, d: v.size[2] * k / 2, h: landOf(m), ring: atLand(m) && m.land.ring || null, line: atLand(m) && m.land.line || null } : null; }).filter(Boolean);
    // A model out of view keeps its flat land, so going around the map does not load the heights again and again.
    sites.forEach((s) => { if (now.length < 6 && !now.some((q) => Math.hypot(...metersBetween(q.c, s.c)) < 200) && !edit) now.push(s); });
    const sig = now.map((s) => [s.c[0].toFixed(5), s.c[1].toFixed(5), Math.round(s.rot), Math.round(s.w), Math.round(s.d), s.h, s.line ? s.line.map((q) => q[2]) : ''].join()).sort().join(';');
    if (sig === siteSig || (edit && edit.drag)) return;
    sites = now; siteSig = sig;
    ['dem', 'shade'].forEach((k) => map.getSource(k).setTiles([demUrl()]));
    // MapLibre keeps the old heights for some parts of the view, which would cover half of the model: once the new ones
    // are here, the land is put up again.
    map.once('idle', () => { if (siteSig === sig && map.getTerrain()) { map.setTerrain(null); setLand(); } });
  }
  const BLD = ['!=', ['get', 'hide_3d'], true];
  // Walking is on flat ground: the floors of a model are flat, and the heights of the land are too coarse for eye height.
  function setLand() {
    const on = d3 && !walk;
    if (!!map.getTerrain() !== on) map.setTerrain(on ? { source: 'dem', exaggeration: 1 } : null);
    map.setLayoutProperty('bld', 'visibility', d3 ? 'visible' : 'none');
    map.setLayoutProperty('shade', 'visibility', d3 && $('[data-base="map"]').classList.contains('on') ? 'visible' : 'none');
  }
  function toggle3d() {
    d3 = !d3; const b = $('[data-f="d3"]'); b.classList.toggle('on', d3); b.setAttribute('aria-pressed', d3);
    setLand(); if (!walk) map.easeTo({ pitch: d3 ? 55 : 0, bearing: d3 ? map.getBearing() : 0, animate: !calm() });
  }
  // The height of the land under a point, as the map shows it.
  const land = (c) => (map.getTerrain() && map.queryTerrainElevation(c)) || 0;
  // A model with a measured height stands at it: its middle can be on the land of a lower neighbour.
  // Without the shape of the land (in a walk) the land of the open project is the zero, and a neighbour keeps its step from it.
  const landUnder = (m) => {
    if (!atLand(m)) return land(m.c); if (map.getTerrain()) return m.land.h;
    const p = active && proj(active), a = p && p.map && p.map.model;
    return a && a !== m && atLand(a) && Math.hypot(...metersBetween(a.c, m.c)) < 150 ? m.land.h - a.land.h : 0;
  };
  // Where a plan or a model lies, the buildings that stand there today are not drawn.
  let bldSig = '', bldT = null;
  function clearSite(list) {
    const boxes = [];
    list.forEach((p) => {
      const m = p.map, v = m.model && !m.model.hide && models.get(modelKey(m.model));
      if (m.plan && !m.plan.hide) boxes.push(corners(m.plan));
      if (v && v.size) boxes.push(atLand(m.model) && m.model.land.ring || modelCorners(m.model, v));
      else if (floorOf(p) && floorOf(p).img) boxes.push(corners(floorOf(p)));
    });
    const sig = JSON.stringify(boxes); if (sig === bldSig) return; bldSig = sig;
    clearTimeout(bldT);
    bldT = setTimeout(() => map.setFilter('bld', ['all', BLD].concat(boxes.map((b) => ['>', ['distance', { type: 'Polygon', coordinates: [b.concat([b[0]])] }], 0]))), 250);
  }
  const modelCorners = (m, v) => { const s = m.s || 1, w = v.size[0] * s / 2, h = v.size[2] * s / 2; return [[-w, h], [w, h], [w, -h], [-w, -h]].map(([x, y]) => local(m.c, m.rot || 0, x, y)); };

  // ---------- The pale map ----------
  // A white veil lies over the whole map, with a hole over the project the map is at: only it is in full colour.
  // The veil is made of a few thin ones, each with a slightly wider hole, so that its edge is soft.
  const VEILS = 5;
  let veilSig = '';
  // The outline around points, in order (convex hull).
  function hull(pts) {
    const a = pts.slice().sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    const half = (l) => { const h = []; l.forEach((p) => { while (h.length > 1 && (h[h.length - 1][0] - h[h.length - 2][0]) * (p[1] - h[h.length - 2][1]) - (h[h.length - 1][1] - h[h.length - 2][1]) * (p[0] - h[h.length - 2][0]) <= 0) h.pop(); h.push(p); }); h.pop(); return h; };
    return half(a).concat(half(a.reverse()));
  }
  function siteOutline(p) {
    const m = p.map, v = m.model && !m.model.hide && models.get(modelKey(m.model)), f = floorOf(p); let pts = [];
    if (m.plan && !m.plan.hide) pts = pts.concat(corners(m.plan));
    if (v && v.size) pts = pts.concat(modelCorners(m.model, v));
    if (f && f.img) pts = pts.concat(corners(f));
    if (pts.length) return hull(pts);
    return Array.from({ length: 36 }, (_, i) => local(at(p), i * 10, 0, 30)).reverse();
  }
  function pale() {
    const p = active && !placing && proj(active), out = p && at(p) ? siteOutline(p) : null;
    const near = p && p.map.model && !p.map.model.hide && map.getZoom() > 16.5; // beside a model, the surroundings are pale but real
    const strength = walk ? 0 : placing ? 0.15 : edit ? 0.3 : near ? 0.24 : 0.56; // less while the ground has to be seen well
    const sig = JSON.stringify([out, strength]); if (sig === veilSig) return; veilSig = sig;
    const box = [[25, 24], [45, 24], [45, 39], [25, 39], [25, 24]];
    const hole = (k) => {
      const c = [0, 1].map((i) => out.reduce((s, q) => s + q[i], 0) / out.length), size = Math.max(...out.map((q) => Math.hypot(...metersBetween(c, q))));
      const ring = out.map((q) => { const d = metersBetween(c, q), l = Math.hypot(...d) || 1, g = size * (0.06 + 0.045 * k) / l; return move(q, d[0] * g, d[1] * g); });
      return ring.concat([ring[0]]).reverse();
    };
    map.getSource('veil').setData({ type: 'FeatureCollection', features: Array.from({ length: VEILS }, (_, k) => ({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: out ? [box, hole(k)] : [box] } })) });
    map.setPaintProperty('veil', 'fill-opacity', 1 - Math.pow(1 - strength, 1 / VEILS));
  }

  let goLater = null;
  const whenReady = (fn) => { if (ready) fn(); else goLater = fn; };
  const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

  function setBase() {
    if (!ready) return;
    const sat = base === 'sat' || (base === 'auto' && map.getZoom() >= 12.5);
    const v = (id, on) => { const w = on ? 'visible' : 'none'; if ((map.getLayoutProperty(id, 'visibility') || 'visible') !== w) map.setLayoutProperty(id, 'visibility', w); };
    v('osm', !sat); v('sat', sat);
    root.querySelectorAll('[data-base]').forEach((b) => b.classList.toggle('on', (b.dataset.base === 'sat') === sat));
    setLand();
  }

  // ---------- The pins ----------
  // The pin of the project the map is at would stand in the middle of it and hide it, so it goes while the map is close
  // (also on the way there), and comes back when the map moves away. Wide projects fill the screen from higher up.
  function closeTo(p) {
    if (!p || p.id !== active || placing) return false;
    if (coming === p.id) return true;
    const cam = map.cameraForBounds(reach(p), { bearing: 0, maxZoom: 19.5 });
    return map.getZoom() >= Math.min(16, cam ? cam.zoom - 1.5 : 16);
  }
  // Pins that would cover each other from afar become one circle with their number; clicking it comes closer.
  function drawPins() {
    if (!ready) return;
    markers.forEach((m) => m.remove()); markers = [];
    root.classList.toggle('at', !!active);
    map.setLayoutProperty('me', 'visibility', walk ? 'none' : 'visible');
    if (walk) return;
    const list = shown.filter((p) => at(p) && !floorOf(p) && !closeTo(p)).map((p) => ({ p, c: at(p), xy: map.project(at(p)) }));
    const act = active && proj(active);
    if (act && at(act) && !floorOf(act) && !closeTo(act) && !list.some((x) => x.p === act)) list.push({ p: act, c: at(act), xy: map.project(at(act)) });
    const groups = [], z = map.getZoom();
    list.forEach((x) => {
      const g = z < 15 && groups.find((q) => Math.hypot(q.xy.x - x.xy.x, q.xy.y - x.xy.y) < 34);
      if (g) g.items.push(x); else groups.push({ xy: x.xy, items: [x] });
    });
    groups.forEach((g) => {
      const el = document.createElement('button'); el.type = 'button';
      let c;
      if (g.items.length > 1) {
        c = [0, 1].map((i) => g.items.reduce((s, x) => s + x.c[i], 0) / g.items.length);
        el.className = 'fm-many'; el.textContent = g.items.length; el.title = g.items.map((x) => x.p.name).join('\n');
        el.addEventListener('click', (e) => {
          e.stopPropagation(); if (placing || align) return;
          const b = new L.LngLatBounds(); g.items.forEach((x) => b.extend(x.c));
          map.fitBounds(b, { padding: { top: 90, bottom: 90, left: 60, right: 60 }, maxZoom: 16, animate: !calm() });
        });
      } else {
        const p = g.items[0].p, st = host.status(p); c = g.items[0].c;
        el.className = 'fm-pin ' + st.color + (p.id === active ? ' on' : '') + (z >= 11 ? ' lbl' : '');
        el.innerHTML = `<i></i><span dir="rtl">${esc(p.name)}</span>`; el.title = [p.name, p.client, st.label].filter(Boolean).join(' · ');
        el.addEventListener('click', (e) => { e.stopPropagation(); if (!placing && !align) go(p.id); });
      }
      markers.push(new L.Marker({ element: el, anchor: 'bottom', opacityWhenCovered: '1' }).setLngLat(c).addTo(map));
    });
  }

  // ---------- Where the user is ----------
  // A blue dot that follows the device while the map is open, with a circle of how exact it is. The place stays in the
  // browser: it is not saved and not sent. The map comes to it only on a click, so it never moves under the user's hands.
  const BOUNDS = [[28, 26.5], [42, 36.5]]; // the map does not go out of here
  let me = null; // { id (of the watch), c, acc (meters), fly, mark }
  function findMe() {
    if (!ready) return;
    if (!navigator.geolocation) { host.toast('הדפדפן לא תומך באיתור מיקום'); return; }
    endWalk();
    if (me) { me.fly = true; if (me.c) flyToMe(); return; }
    const m = me = { fly: true };
    $('.fm-loc').classList.add('busy');
    m.id = navigator.geolocation.watchPosition((g) => { if (me === m) placeMe(g.coords); }, (e) => {
      if (me !== m || (m.c && e.code !== 1)) return; // a moment without reception: the last place stays
      stopMe();
      host.toast(e.code === 1 ? 'אין הרשאה למיקום. יש לאשר גישה למיקום לאתר הזה בהגדרות הדפדפן או הטלפון, וללחוץ שוב.' : 'המיקום לא נמצא. ודאו ששירותי המיקום במכשיר פועלים, ונסו שוב.');
    }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 10000 });
  }
  function placeMe(g) {
    const c = [g.longitude, g.latitude];
    $('.fm-loc').classList.remove('busy');
    if (c.some((v, i) => v < BOUNDS[0][i] || v > BOUNDS[1][i])) { stopMe(); host.toast('המיקום שלך מחוץ לאזור של המפה'); return; }
    me.c = c; me.acc = g.accuracy || 0;
    if (!me.mark) {
      const el = document.createElement('div'); el.className = 'fm-here'; el.title = 'המיקום שלי';
      me.mark = new L.Marker({ element: el, anchor: 'center', opacityWhenCovered: '1' }).setLngLat(c).addTo(map);
    } else me.mark.setLngLat(c);
    const ring = Array.from({ length: 65 }, (_, i) => local(c, i % 64 * 5.625, 0, me.acc));
    map.getSource('me').setData({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } });
    if (me.fly) flyToMe();
  }
  function flyToMe() {
    me.fly = false; if (walk) return;
    const b = new L.LngLatBounds(); [[-1, -1], [1, 1]].forEach(([x, y]) => b.extend(move(me.c, x * me.acc, y * me.acc)));
    const cam = map.cameraForBounds(b, { padding: 60, maxZoom: 17 });
    map.flyTo({ center: me.c, zoom: cam ? cam.zoom : 15, animate: !calm(), speed: 1.6, maxDuration: 3500 });
    if (me.acc > 500) host.toast(`המיקום משוער: המכשיר מדווח על דיוק של כ-${me.acc < 1000 ? Math.round(me.acc / 10) * 10 + ' מ׳' : round(me.acc / 1000, 1) + ' ק״מ'}`);
  }
  function stopMe() {
    if (!me) return;
    navigator.geolocation.clearWatch(me.id); if (me.mark) me.mark.remove(); me = null;
    $('.fm-loc').classList.remove('busy');
    map.getSource('me').setData({ type: 'FeatureCollection', features: [] });
  }

  // ---------- Coming to a project ----------
  // What of the project is on the ground: the corners of its plan, the reach of its model, and the pin.
  function reach(p) {
    const b = new L.LngLatBounds(), m = p.map; b.extend(at(p));
    if (m.plan && !m.plan.hide) corners(m.plan).forEach((c) => b.extend(c));
    if (m.model && !m.model.hide) {
      const o = models.get(modelKey(m.model)), k = m.model.s || 1, q = o && o.size && core(o), mid = q ? local(m.model.c, m.model.rot || 0, (q.min.x + q.max.x) / 2 * k, -(q.min.z + q.max.z) / 2 * k) : m.model.c;
      const r = (q ? Math.hypot(q.max.x - q.min.x, q.max.z - q.min.z) / 2 : 30) * k;
      [[-r, -r], [r, r]].forEach(([x, y]) => b.extend(move(mid, x, y)));
    }
    if (floorOf(p) && floorOf(p).img) corners(floorOf(p)).forEach((c) => b.extend(c));
    return b;
  }
  function go(id, opts) {
    const p = proj(id), c = at(p); if (!c) return;
    endWalk(); setActive(id);
    if (!floor && !edit && !p.map.model && !p.map.plan && floors(p).length) floor = floors(p)[0].id; // there is nothing else to see
    const has3 = p.map.model && !p.map.model.hide, any = has3 || (p.map.plan && !p.map.plan.hide) || floorOf(p);
    const flat = opts && opts.flat;
    const pad = { top: 80, bottom: edit && !wide() ? root.clientHeight * 0.48 : 110, left: 40, right: edit && wide() ? 340 : 40 };
    const cam = any && map.cameraForBounds(reach(p), { padding: pad, maxZoom: 19.5 });
    map.flyTo(Object.assign({ center: c, zoom: 17 }, cam ? { center: cam.center, zoom: cam.zoom } : {}, { pitch: flat || !d3 && !has3 ? 0 : has3 ? 60 : 50, bearing: flat ? 0 : has3 ? -20 : 0, animate: !calm(), speed: 1.6, maxDuration: 3500 }));
    coming = map.isMoving() ? id : ''; // without an animation the map is already there
    drawPins(); bar(); overlays(); drawSide();
  }
  // Opens one floor of the project ('' = back outside): its plan, with the model cut above it.
  function openFloor(id) { floor = id; sheet = null; drawPins(); bar(); overlays(); }
  // The project the map came close to becomes the active one.
  function near() {
    if (!ready || edit || placing) { overlays(); return; }
    const was = active;
    if (map.getZoom() < NEAR) setActive('');
    else {
      const c = map.getCenter(); let best = '', bd = 1200;
      const act = active && proj(active);
      (act && !shown.includes(act) ? shown.concat([act]) : shown).filter(at).forEach((p) => { const d = Math.hypot(...metersBetween([c.lng, c.lat], at(p))); if (d < bd) { bd = d; best = p.id; } });
      setActive(best);
    }
    bar(); overlays(); if (was !== active) drawSide();
  }

  const TREES = 'הצגה או הסתרה של העצים במודלים';
  // The same button during a walk, where the strip is hidden.
  function walkTrees() {
    const b = $('.fm-walk [data-f="trees"]'), p = walk && proj(active), m = p && p.map.model, v = m && !m.hide && models.get(modelKey(m));
    b.hidden = !(v && v.base && treesOf(v).length); b.classList.toggle('on', trees); b.setAttribute('aria-pressed', trees);
  }
  function toggleTrees() {
    trees = !trees; try { localStorage.setItem('femy-map-trees', trees ? 'on' : 'off'); } catch (e) { /* private window */ }
    models.forEach((v) => { if (v.base) setTrees(v); });
    bar(); if (walk) { walkTrees(); drawPip(); } map.triggerRepaint();
  }
  // The name and the date of each drawing are read from Drive, for those who may see it.
  const info = new Map(); // file id -> { name, date } or { err }
  function readInfo(p) {
    host.sheets(p.id).filter((s) => s.kind === kind && !(info.get(s.id) || {}).name).forEach((s) => {
      info.set(s.id, {}); host.sheetInfo(s).then((i) => info.set(s.id, i), (e) => info.set(s.id, { err: (e && e.message) || 'שגיאה' })).then(bar);
    });
  }
  // Lays a drawing on the model: over all of it, or cut open at its floor (null = takes it off). One whose reading failed is read again.
  function laySheet(s) {
    sheet = s; floor = ''; if (s) { const k = floorKey({ img: 'drive:' + s.id }), v = sheets.get(k); if (v && v.err) sheets.delete(k); }
    if (s) kind = ''; drawPins(); overlays(); bar();
    const f = s && floorOf(proj(active)); if (!f) return;
    // Comes over it, with the drawing the right way up.
    const b = new L.LngLatBounds(); corners(f).forEach((c) => b.extend(c));
    const cam = map.cameraForBounds(b, { padding: { top: 70, bottom: wide() ? 150 : 190, left: 30, right: 30 }, bearing: f.rot, maxZoom: 21 });
    if (cam) map.easeTo({ center: cam.center, zoom: cam.zoom, bearing: f.rot, pitch: f.over ? 0 : 30, duration: calm() ? 0 : 1200 });
  }
  // The strip of the project the map is at.
  function bar() {
    const el = $('.fm-bar'), p = active && proj(active);
    if (!p || !at(p) || walk || placing || edit) { el.hidden = true; return; }
    const m = p.map, st = host.status(p);
    const mo = m.model && models.get(modelKey(m.model));
    const tgl = (k, label) => (m[k] ? `<button type="button" class="fm-b tg${m[k].hide ? '' : ' on'}" data-show="${k}" aria-pressed="${!m[k].hide}">${label}</button>` : '');
    const fl = levels(p);
    const wood = mo && mo.base && !m.model.hide && treesOf(mo).length;
    const dr = host.sheets ? host.sheets(p.id) : [], f = floorOf(p), lay = f && f.sheet && sheets.get(floorKey(f));
    const html = `<div class="fm-name"><b>${esc(p.name)}</b><small>${esc([p.client, st.label].filter(Boolean).join(' · '))}</small></div>
      <div class="fm-acts">${tgl('plan', '📐 תכנית')}${tgl('model', '🏢 תלת מימד')}${wood ? `<button type="button" class="fm-b tg${trees ? ' on' : ''}" data-f="trees" aria-pressed="${trees}" title="${TREES}">🌳 עצים</button>` : ''}
        ${m.plan && !m.plan.hide ? `<label class="fm-op" title="שקיפות התכנית">שקיפות<input type="range" min="0.1" max="1" step="0.05" value="${m.plan.op || 0.85}" data-op></label>` : ''}
        <button type="button" class="fm-b" data-f="walk" title="הליכה בגובה העיניים בתוך הפרויקט">🚶 הליכה</button>
        <button type="button" class="fm-b" data-f="edit">✏️ ${m.plan || m.model || fl.length ? 'עריכה' : 'הוספת תכנית / מודל'}</button>
        <button type="button" class="fm-b pri" data-f="open">לדף הפרויקט</button></div>
      ${fl.length ? `<div class="fm-fl" role="group" aria-label="תכניות פנים"><span>🏠 פנים:</span><button type="button" class="fm-ch${floorOf(p) ? '' : ' on'}" data-floor="">מבחוץ</button>${fl.map((f) => `<button type="button" class="fm-ch${f.id === floor ? ' on' : ''}" data-floor="${esc(f.id)}">${esc(f.name)}</button>`).join('')}</div>` : ''}
      ${dr.length ? `<div class="fm-fl" role="group" aria-label="תכניות מה-Drive"><span>תכניות:</span>${Object.keys(KINDS).filter((k) => dr.some((s) => s.kind === k)).map((k) => `<button type="button" class="fm-ch${k === kind ? ' on' : ''}" data-kind="${k}" aria-expanded="${k === kind}">${KINDS[k]} (${dr.filter((s) => s.kind === k).length})</button>`).join('')}${f && f.sheet ? `<button type="button" class="fm-link" data-lay="">✕ הסרת "${esc(f.name)}" מהמבנה</button>` : ''}</div>` : ''}
      ${f && f.sheet ? `<div class="fm-fl" role="group" aria-label="תצוגת התכנית על המבנה"><span>תצוגה:</span><button type="button" class="fm-ch${whole ? ' on' : ''}" data-whole="1" aria-pressed="${whole}">מעל המודל</button><button type="button" class="fm-ch${whole ? '' : ' on'}" data-whole="" aria-pressed="${!whole}">חתך בקומה</button>${whole ? `<label class="fm-op" title="כמה הרקע הלבן של התכנית מכסה את המודל">רקע<input type="range" min="0" max="1" step="0.05" value="${paper}" data-paper></label>` : ''}</div>` : ''}
      ${lay && lay.busy ? '<div class="fm-note">טוען את התכנית מה-Drive...</div>' : lay && lay.err ? `<div class="fm-note bad">התכנית לא הונחה: ${esc(lay.err)}</div>` : ''}
      ${kind ? `<div class="fm-dr">${dr.filter((s) => s.kind === kind).map((s) => { const i = info.get(s.id) || {}; return `<div><span><b>${esc(s.name)}</b><small>${i.err ? `<span class="bad">${esc(i.err)}</span>` : i.name ? `<bdi>${esc(i.name)}</bdi> · ${esc(i.date)}` : 'בודק ב-Drive...'}</small></span>
        <button type="button" class="fm-b" data-view="${esc(s.id)}">פתיחה</button>${canLay(p, s) ? `<button type="button" class="fm-b tg${sheet === s ? ' on' : ''}" data-lay="${esc(s.id)}" aria-pressed="${sheet === s}">על המבנה</button>` : ''}</div>`; }).join('')}</div>` : ''}
      ${mo && mo.busy ? '<div class="fm-note">טוען את המודל...</div>' : mo && mo.err ? `<div class="fm-note bad">המודל לא נטען: ${esc(mo.err)} <button type="button" class="fm-link" data-f="retry">ניסיון נוסף</button></div>` : ''}`;
    el.hidden = false;
    if (el.contains(document.activeElement) && document.activeElement.matches('[data-op], [data-paper]')) return; // its slider is being moved
    if (el._html === html) return; const was = el.querySelector('.fm-dr'), y = was ? was.scrollTop : 0;
    el._html = html; el.innerHTML = html; const now = el.querySelector('.fm-dr'); if (now) now.scrollTop = y;
    const veil = el.querySelector('[data-paper]');
    if (veil) { veil.addEventListener('input', () => { paper = Number(veil.value); map.triggerRepaint(); }); veil.addEventListener('change', () => veil.blur()); }
    const op = el.querySelector('[data-op]');
    if (op) { op.addEventListener('input', () => { m.plan.op = Number(op.value); overlays(); }); op.addEventListener('change', () => { host.save(); op.blur(); }); }
  }

  // ---------- The siting plan on the ground ----------
  function corners(pl) {
    const w = pl.w / 2, h = pl.w * pl.ih / pl.iw / 2;
    return [[-w, h], [w, h], [w, -h], [-w, -h]].map(([x, y]) => local(pl.c, pl.rot || 0, x, y));
  }
  // The image, with its white paper made see-through (a grey pixel keeps some of its cover).
  async function planImage(pl) {
    if (pl.sheet) return host.sheetImage(pl.sheet, matchMedia('(pointer: coarse)').matches ? 2400 : 4096);
    const data = await host.photo(pl.img); if (!data) throw new Error('התכנית עוד לא הגיעה למכשיר הזה');
    if (!pl.clear) return data;
    const im = new Image(); im.src = data; await im.decode();
    const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(im, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height), a = d.data;
    for (let i = 0; i < a.length; i += 4) {
      const low = Math.min(a[i], a[i + 1], a[i + 2]);
      if (low > 190) a[i + 3] = Math.round(clamp((245 - low) / 55, 0, 1) * 255);
    }
    g.putImageData(d, 0, 0);
    return URL.createObjectURL(await new Promise((r) => c.toBlob(r)));
  }
  // Shows the plans and the models of the projects in view, and removes the others.
  function overlays() {
    if (!ready) return;
    const z = map.getZoom(), vb = map.getBounds(), want = new Set();
    host.projects().concat(shown).forEach((p) => {
      if (!at(p) || !(p.map.plan || p.map.model || floors(p).length) || want.has(p)) return;
      const mine = p.id === active || (edit && edit.pid === p.id);
      if (!mine && !shown.includes(p)) return;
      if (!mine && !walk && (z < NEAR || !vb.intersects(reach(p)))) return;
      want.add(p);
    });
    const ids = new Set(Array.from(want).filter((p) => p.map.plan && !p.map.plan.hide).map((p) => p.id));
    plans.forEach((v, id) => { if (!ids.has(id)) dropPlan(id); });
    want.forEach((p) => {
      const pl = p.map.plan; if (pl && !pl.hide) drawPlan(p.id, pl);
      const m = p.map.model; if (m && !m.hide) needModel(m);
    });
    clearSite(want); flatLand(Array.from(want)); pale();
    standing = Array.from(want).map((p) => ({ m: p.map.model && !p.map.model.hide ? p.map.model : null, f: floorOf(p) }));
    const fk = new Set(standing.filter((x) => x.f && x.f.img).map((x) => { needFloor(x.f); return floorKey(x.f); }));
    if (sheets.size > 3) sheets.forEach((v, k) => { if (!v.busy && !fk.has(k)) { if (v.tex) v.tex.dispose(); sheets.delete(k); } });
    // A model that is not in view stays a while; beyond four, the memory is freed.
    if (models.size > 4) models.forEach((v, k) => { if (!v.busy && !standing.some((x) => x.m && modelKey(x.m) === k)) { dropModel(v); models.delete(k); } });
    map.triggerRepaint();
  }
  function dropPlan(id) {
    const v = plans.get(id), k = 'plan-' + id; plans.delete(id);
    if (map.getLayer(k)) map.removeLayer(k); if (map.getSource(k)) map.removeSource(k);
    if (v && v.url && v.url.startsWith('blob:')) URL.revokeObjectURL(v.url);
  }
  function drawPlan(id, pl) {
    const sig = pl.img + (pl.clear ? '|c' : ''), k = 'plan-' + id; let v = plans.get(id);
    if (v && v.sig === sig) {
      if (map.getSource(k)) { map.getSource(k).setCoordinates(corners(pl)); map.setPaintProperty(k, 'raster-opacity', align ? 0.6 : pl.op || 0.85); }
      return;
    }
    if (v) dropPlan(id);
    v = { sig }; plans.set(id, v);
    planImage(pl).then((url) => {
      const p = proj(id);
      if (plans.get(id) !== v || !p || !p.map || !p.map.plan) { if (url.startsWith('blob:')) URL.revokeObjectURL(url); return; }
      v.url = url;
      map.addSource(k, { type: 'image', url, coordinates: corners(p.map.plan) });
      map.addLayer({ id: k, type: 'raster', source: k, paint: { 'raster-opacity': p.map.plan.op || 0.85, 'raster-fade-duration': 0 } }, 'bld');
    }).catch((e) => { console.warn('plan', e); if (plans.get(id) === v) setTimeout(() => { if (plans.get(id) === v) plans.delete(id); }, 20000); });
  }

  // ---------- The 3D models on the ground ----------
  let standing = [];         // what is drawn now: { m: a model or null, f: the open floor or null }
  function needModel(m) {
    const k = modelKey(m); let v = models.get(k);
    if (v) return v.promise;
    v = { busy: true }; models.set(k, v);
    v.promise = (async () => {
      const buf = await host.modelFile(m);
      v.obj = await readModel(buf, m.ext); Object.assign(v, standModel(v.obj, m.z));
    })().then(() => { v.busy = false; }, (e) => { console.warn('model', e); v.busy = false; v.err = (e && e.message) || 'שגיאה'; })
      .then(() => { overlays(); bar(); if (edit) editPanel(); if (walk) { walkTrees(); drawPip(); } });
    return v.promise;
  }
  // The interior plans: an image lying flat at the height of its floor.
  const sheets = new Map(); // floor key -> { tex, busy }
  const floorKey = (f) => f.img + (f.clear ? '|c' : '');
  function needFloor(f) {
    const k = floorKey(f); if (sheets.has(k)) return;
    const v = { busy: true }; sheets.set(k, v);
    (async () => {
      await loadThree();
      const url = await planImage(f), im = new Image(); im.src = url; await im.decode();
      if (url.startsWith('blob:')) URL.revokeObjectURL(url);
      v.tex = new T3.Texture(im); v.tex.colorSpace = T3.SRGBColorSpace; v.tex.anisotropy = 8; v.tex.needsUpdate = true;
    })().then(() => { v.busy = false; if (f.sheet) bar(); map.triggerRepaint(); }, (e) => {
      console.warn('floor', e); if (!f.sheet) { setTimeout(() => sheets.delete(k), 20000); return; }
      v.busy = false; v.err = (e && e.message) || 'שגיאה'; bar();
    });
  }
  // The height to lay the plan at: just over the floor of the model itself, which it would otherwise be hidden in.
  // Looks down into the model at points across the plan; the height most of them meet is the floor.
  function onSlab(f, m, v) {
    const alt = f.alt || 0; if (f.own || f.sheet) return alt; if (!v) return alt + 0.06;
    const sig = [f.c, f.w, f.rot, alt, m.c, m.rot, m.s, m.alt, modelKey(m)].join();
    const had = v.slabs && v.slabs[f.id];
    if (had && had.sig === sig) return had.h;
    if (had && edit && edit.drag) return alt + had.up; // measured again when the dragging ends
    const k = m.s || 1, ray = new T3.Raycaster(), down = new T3.Vector3(0, -1, 0), hits = [];
    ray.far = 1.8 / k;
    for (let i = 0; i < 25; i++) {
      const q = metersBetween(m.c, local(f.c, f.rot || 0, ((i % 5) - 2) * f.w * 0.19, (Math.floor(i / 5) - 2) * f.w * f.ih / f.iw * 0.19)), a = rad(m.rot || 0);
      const x = q[0] * Math.cos(a) - q[1] * Math.sin(a), y = q[0] * Math.sin(a) + q[1] * Math.cos(a);
      ray.set(new T3.Vector3(x / k, (alt + 1.2 - (m.alt || 0)) / k, -y / k), down);
      const h = ray.intersectObject(v.base, true)[0]; if (h) hits.push(h.point.y * k + (m.alt || 0));
    }
    hits.sort((a, b) => a - b);
    const h = (hits.length > 4 ? hits[hits.length >> 1] : alt) + 0.05;
    (v.slabs = v.slabs || {})[f.id] = { sig, h, up: h - alt }; return h;
  }
  // ---------- Daylight ----------
  // The sun of the satellite photos: measured by the shadows in them, a little before noon. (x east, y up, z south)
  const SUN = { az: 162, el: 45 };
  const sunDir = () => { const a = rad(SUN.az), e = rad(SUN.el); return new T3.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)); };
  // The light of the whole sky, brighter near the horizon, and of the ground under it. Glass and metal reflect it.
  function skyLight(ren) {
    const t = T3, sc = new t.Scene(), gen = new t.PMREMGenerator(ren);
    const ball = new t.Mesh(new t.SphereGeometry(50, 32, 24), new t.ShaderMaterial({
      side: t.BackSide, depthWrite: false, toneMapped: false,
      vertexShader: 'varying vec3 d; void main() { d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `varying vec3 d; void main() { float h = normalize(d).y;
        vec3 sky = mix(vec3(0.95, 0.98, 1.0), vec3(0.50, 0.62, 0.80), pow(clamp(h, 0.0, 1.0), 0.55)), land = vec3(0.42, 0.37, 0.30);
        gl_FragColor = vec4(mix(land, sky, smoothstep(-0.04, 0.04, h)), 1.0); }`,
    }));
    sc.add(ball); const tex = gen.fromScene(sc, 0, 0.1, 100).texture;
    ball.geometry.dispose(); ball.material.dispose(); gen.dispose(); return tex;
  }
  // The world of one model: the model, the sun with the shadows, and the shadows it casts on the photo of the ground.
  function stage(ren, v, sky) {
    const t = T3, [w, h, d] = v.size, scene = new t.Scene(), far = Math.hypot(w, h, d), sun = new t.DirectionalLight(0xfff1dc, 2.6);
    scene.environment = sky; scene.environmentIntensity = 0.8; scene.add(v.base, sun, sun.target);
    const max = Math.min(ren.capabilities.maxTextureSize, matchMedia('(pointer: coarse)').matches ? 2048 : 4096), c = sun.shadow.camera;
    sun.target.position.set(0, h / 2, 0); sun.castShadow = true; sun.shadow.mapSize.set(max, max);
    c.left = c.bottom = -far * 0.56; c.right = c.top = far * 0.56; c.near = far * 0.1; c.far = far * 2.4; c.updateProjectionMatrix();
    sun.shadow.normalBias = far / max * 1.6; sun.shadow.bias = -0.0004; sun.shadow.radius = 2;
    // A thin slab as large as the whole model, and larger than all the rest of it, is the ground around the building.
    let slab = null, top = 0; const rest = new t.Box3(), box = new t.Box3(), s = new t.Vector3(); v.base.updateMatrixWorld(true);
    v.base.traverse((o) => {
      if (!o.isMesh) return;
      box.setFromObject(o).getSize(s);
      if (!slab && s.x > w * 0.95 && s.z > d * 0.95 && s.y < h * 0.05 && box.min.y < h * 0.1) { slab = o; top = box.max.y; } else rest.union(box);
      const mats = [].concat(o.material || []); o.receiveShadow = true; o.castShadow = o !== slab && !mats.every((x) => x.transparent);
      mats.forEach((x) => {
        // What stands there today is often left as a grey block. It gets the light stone colour of the roofs in the photos.
        if (/^existing|^context|קיים/i.test(x.name) && !x.map && x.color) { const q = x.color.getHSL({}); if (q.s < 0.12) x.color.setHSL(0.115, 0.17, clamp(q.l * 1.15, 0.2, 0.64)); }
        ['map', 'normalMap', 'roughnessMap'].forEach((k) => { if (x[k]) { x[k].anisotropy = 8; x[k].needsUpdate = true; } });
        if (x.transparent && x.roughness < 0.2) { x.envMapIntensity = 1.6; x.opacity = Math.max(x.opacity, 0.45); x.depthWrite = false; }
      });
    });
    rest.getSize(s); if (slab && s.x * s.z > w * d * 0.85) { slab.castShadow = true; slab = null; } // it is the floor of the building
    const hard = slab && slab.material, soft = slab && (Array.isArray(hard) ? hard.map((x) => fade(x, w, d)) : fade(hard, w, d));
    const flat = (mat, y, order) => { const o = new t.Mesh(new t.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), mat); o.position.y = y; o.renderOrder = order; scene.add(o); return o; };
    const near = { transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8 };
    const cast = flat(new t.ShadowMaterial(Object.assign({ color: 0x10151f, opacity: 0.5 }, near)), 0, -2); cast.receiveShadow = true; cast.scale.set(far * 3, 1, far * 3);
    let touch = contact(ren, v, slab), shade = trees; const under = flat(new t.MeshBasicMaterial(Object.assign({ color: 0x10151f, alphaMap: touch.tex, opacity: 0.55, toneMapped: false }, near)), 0, slab ? 2 : -1);
    under.scale.set(touch.w, 1, touch.d);
    const small = new t.WebGLRenderTarget(4, 4), eye = new t.Camera(); let sig = '';
    return {
      scene, slab,
      light(m, cut) {
        const k = m.s || 1, q = [m.rot, m.alt, k, cut, trees].join(); if (q === sig) return; sig = q;
        if (shade !== trees) { shade = trees; touch.tex.dispose(); touch = contact(ren, v, slab); under.material.alphaMap = touch.tex; }
        sun.position.copy(sunDir()).applyAxisAngle(new t.Vector3(0, 1, 0), rad(m.rot || 0)).multiplyScalar(far * 1.2); sun.position.y += h / 2;
        const floor = (0.03 - (m.alt || 0)) / k; // the land itself, seen from inside the model
        cast.position.y = floor; under.position.y = slab ? Math.max(top + 0.02 / k, floor) : floor;
        if (slab) slab.material = cut ? hard : soft; // on an open floor it must stay under the plan
        sun.castShadow = !cut; cast.visible = under.visible = !cut;
        ren.shadowMap.needsUpdate = true; ren.setRenderTarget(small); ren.render(scene, eye); ren.setRenderTarget(null); // draws the shadows
      },
      dispose() { if (slab) { slab.material = hard; [].concat(soft).forEach((x) => x.dispose()); } sun.dispose(); small.dispose(); [cast, under].forEach((o) => { o.geometry.dispose(); o.material.dispose(); }); touch.tex.dispose(); },
    };
  }
  // The edge of the ground slab melts into the photo around it.
  function fade(mat, w, d) {
    const m = mat.clone(); m.transparent = true; m.polygonOffset = true; m.polygonOffsetFactor = -3; m.polygonOffsetUnits = -40; const soft = Math.min(w, d) * 0.14;
    m.onBeforeCompile = (q) => {
      q.vertexShader = q.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vSlab;').replace('#include <project_vertex>', '#include <project_vertex>\nvSlab = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      q.fragmentShader = q.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vSlab;').replace('#include <map_fragment>', `#include <map_fragment>
        vec2 edge = vec2(${(w / 2).toFixed(3)}, ${(d / 2).toFixed(3)}) - abs(vSlab.xz);
        diffuseColor.a *= smoothstep(0.0, ${soft.toFixed(3)}, edge.x) * smoothstep(0.0, ${soft.toFixed(3)}, edge.y);`);
    };
    return m;
  }
  // The soft darkness where the walls meet the ground: the outline of the building from above, blurred.
  function contact(ren, v, slab) {
    const t = T3, N = 256, pad = 1.3, w = v.size[0] * pad, d = v.size[2] * pad, rt = new t.WebGLRenderTarget(N, N), sc = new t.Scene(), black = new t.MeshBasicMaterial({ color: 0xffffff, side: t.DoubleSide, toneMapped: false });
    const c = new t.OrthographicCamera(-w / 2, w / 2, d / 2, -d / 2, 0, v.size[1] * 1.2); c.position.y = v.size[1] * 1.1; c.rotation.x = -Math.PI / 2; c.updateMatrixWorld();
    const home = v.base.parent, seen = slab && slab.visible, px = new Uint8Array(N * N * 4), clips = ren.clippingPlanes;
    sc.add(v.base); sc.overrideMaterial = black; if (slab) slab.visible = false; ren.clippingPlanes = [];
    ren.setRenderTarget(rt); ren.clear(); ren.render(sc, c); ren.readRenderTargetPixels(rt, 0, 0, N, N, px); ren.setRenderTarget(null);
    if (slab) slab.visible = seen; if (home) home.add(v.base); ren.clippingPlanes = clips; rt.dispose(); black.dispose();
    let a = Float32Array.from({ length: N * N }, (_, i) => px[i * 4]);
    const blur = (dx, dy, r) => { const o = new Float32Array(N * N); for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { let n = 0; for (let k = -r; k <= r; k++) { const X = x + k * dx, Y = y + k * dy; if (X >= 0 && Y >= 0 && X < N && Y < N) n += a[Y * N + X]; } o[y * N + x] = n / (2 * r + 1); } a = o; };
    const rx = clamp(Math.round(1.6 / guessScale(v.size) / w * N), 1, 24), ry = clamp(Math.round(1.6 / guessScale(v.size) / d * N), 1, 24);
    for (let i = 0; i < 2; i++) { blur(1, 0, rx); blur(0, 1, ry); }
    const out = new Uint8Array(N * N * 4); a.forEach((x, i) => { out.fill(Math.min(255, x), i * 4, i * 4 + 4); });
    const tex = new t.DataTexture(out, N, N); tex.minFilter = tex.magFilter = t.LinearFilter; tex.needsUpdate = true;
    return { tex, w, d };
  }
  // What lies on the floors of the model: not drawn over a drawing from Drive, which has it all in its own lines.
  const LOOSE = /furniture|finish|seating|sanitary|toilet|kitchen|cabinet|planter|equipment|pergola|shrub|plant|flower|hedge|ריהוט|ריצוף/i;
  function looseOf(v) {
    if (v.loose) return v.loose;
    v.loose = []; (function look(o) { if (o !== v.base && LOOSE.test(o.userData.name || o.name || '')) v.loose.push(o); else o.children.forEach(look); })(v.base);
    return v.loose;
  }
  const CUT = 1.2; // meters above an open floor, where the model is cut so that its rooms are seen from above
  function modelLayer() {
    let ren = null, scene = null, cam = null, sheet = null, veil = null, knife = null, sky = null, cap = null;
    return {
      id: 'models', type: 'custom', renderingMode: '3d',
      render(gl, args) {
        const list = standing.map(({ m, f }) => ({ m, f, v: m && models.get(modelKey(m)), s: f && f.img && sheets.get(floorKey(f)) }))
          .map((x) => Object.assign(x, { v: x.v && x.v.base ? x.v : null, s: x.s && x.s.tex ? x.s : null })).filter((x) => x.v || x.s);
        if (!list.length || !T3) return;
        const t = T3;
        if (!ren) {
          ren = new t.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true }); ren.autoClear = false;
          scene = new t.Scene(); cam = new t.Camera(); cam.matrixAutoUpdate = false;
          ren.shadowMap.enabled = true; ren.shadowMap.type = t.PCFShadowMap; ren.shadowMap.autoUpdate = false;
          ren.toneMapping = t.NeutralToneMapping;
          sky = skyLight(ren);
                    // The open floor covers what was drawn before it; the model is drawn after it, so its walls stand on the plan.
          sheet = new t.Mesh(new t.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new t.MeshBasicMaterial({ transparent: true, depthFunc: t.AlwaysDepth, side: t.DoubleSide, toneMapped: false })); scene.add(sheet);
          // A drawing over the whole model: its lines stay, and its white paper lets the model be seen through it.
          // A thin line comes out of the texture mixed with the white around it: its own colour is taken back out of the mix.
          veil = { scene: new t.Scene(), paper: { value: 0 }, mesh: new t.Mesh(sheet.geometry, sheet.material.clone()) }; veil.scene.add(veil.mesh);
          veil.mesh.material.onBeforeCompile = (x) => {
            x.uniforms.paper = veil.paper;
            x.fragmentShader = 'uniform float paper;\n' + x.fragmentShader.replace('#include <map_fragment>', '#include <map_fragment>\n float far = max(1.0 - min(diffuseColor.r, min(diffuseColor.g, diffuseColor.b)), 0.001), ink = smoothstep(0.04, 0.4, far); diffuseColor.rgb = mix(vec3(1.0), 1.0 - (1.0 - diffuseColor.rgb) / far, ink); diffuseColor.a *= mix(paper, 1.0, ink);');
          };
          cap = { scene: new t.Scene(), of: null, mesh: new t.Mesh(new t.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new t.MeshBasicMaterial({ transparent: true, alphaTest: 0.01, side: t.DoubleSide, toneMapped: false })) }; cap.scene.add(cap.mesh);
          knife = new t.Plane(new t.Vector3(0, -1, 0), 0);
        }
        const view = new t.Matrix4().fromArray(args.defaultProjectionData.mainMatrix);
        ren.resetState();
        ren.setViewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
        const put = (c, h, k, rot, world) => {
          const o = L.MercatorCoordinate.fromLngLat(c, h), s = o.meterInMercatorCoordinateUnits() * k;
          cam.projectionMatrix = view.clone().multiply(new t.Matrix4().makeTranslation(o.x, o.y, o.z)).multiply(new t.Matrix4().makeScale(s, -s, s))
            .multiply(new t.Matrix4().makeRotationX(Math.PI / 2)).multiply(new t.Matrix4().makeRotationY(-rad(rot || 0)));
          // MapLibre gives one matrix for everything. The place of the eye is taken out of it, for the reflections and the glass.
          const e = new t.Vector4(0, 0, 1, 0).applyMatrix4(cam.projectionMatrix.clone().invert());
          cam.matrixWorld.makeTranslation(e.x / e.w, e.y / e.w, e.z / e.w); cam.projectionMatrix.multiply(cam.matrixWorld);
          cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert(); cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
          ren.render(world, cam);
        };
        list.forEach(({ m, f, v, s }) => {
          // While a floor is set in its place it is drawn on the ground itself, where its handles are.
          const g = (m ? landUnder(m) : land(f.c)) - (f && edit ? f.alt || 0 : 0);
          const over = f && f.over && v && !walk;
          if (s && !over) {
            sheet.material.map = s.tex; sheet.material.opacity = align ? 0.6 : 1; sheet.material.needsUpdate = true;
            sheet.scale.set(f.w, 1, f.w * f.ih / f.iw); put(f.c, g + onSlab(f, m, v), 1, f.rot, scene);
          }
          if (!v) return;
          const cut = f && !walk && !over;
          if (cut) knife.constant = (onSlab(f, m, v) + CUT - (m.alt || 0)) / (m.s || 1);
          ren.clippingPlanes = cut ? [knife] : [];
          // MapLibre draws into a part of the depth range. The shadows need all of it.
          const depth = gl.getParameter(gl.DEPTH_RANGE); gl.depthRange(0, 1);
          setTrees(v);
          if (!v.stage) v.stage = stage(ren, v, sky);
          v.stage.light(m, cut);
          gl.depthRange(depth[0], depth[1]);
          const off = cut && f.sheet ? looseOf(v).concat(treesOf(v)).filter((o) => o.visible) : []; off.forEach((o) => { o.visible = false; });
          put(m.c, g + (m.alt || 0), m.s || 1, m.rot, v.stage.scene); off.forEach((o) => { o.visible = true; });
          ren.clippingPlanes = [];
          if (cut && !edit) { // the walls are filled where they are cut
            const q = section(v, knife.constant), o = cap.mesh;
            if (cap.of !== q) { cap.of = q; if (o.material.map) o.material.map.dispose(); o.material.map = new t.Texture(q.el); o.material.map.colorSpace = t.SRGBColorSpace; o.material.map.anisotropy = 8; o.material.map.needsUpdate = true; o.material.needsUpdate = true; }
            o.position.y = q.y; o.scale.set(q.w, 1, q.d); put(m.c, g + (m.alt || 0), m.s || 1, m.rot, cap.scene);
          }
          // At the height of the roof, where it meets the outline of the building. A drawing of the yard stays at the yard.
          if (s && over) {
            const q = veil.mesh, x = q.material; if (x.map !== s.tex) { x.map = s.tex; x.needsUpdate = true; } veil.paper.value = paper;
            q.scale.set(f.w, 1, f.w * f.ih / f.iw); put(f.c, g + (f.site ? f.alt : Math.max(f.alt, (m.alt || 0) + core(v).max.y * (m.s || 1))), 1, f.rot, veil.scene);
          }
        });
        if (walk) takePictures(ren, gl);
        ren.resetState();
      },
    };
  }

  // ---------- The model from above, as a picture ----------
  // The small window of a walk shows the whole model from outside, or one floor from above: a picture that is made once
  // (v.pics) with the renderer of the map, so walking stays as light as it was.
  const OLD = /(^|[_ ])(existing|context)|קיים/i; // what stands there today, around the project
  const SITE = /(^|[_ ])site([_ ]|$)|surround|landscap|פיתוח|סביבה/i; // the yard, the garden and the streets of the model
  const PIC = 1600; // pixels, the long side
  function isOld(o, v) { for (let x = o; x && x !== v.base; x = x.parent) if (OLD.test(x.name)) return true; return [].concat(o.material).every((x) => OLD.test(x.name)); }
  // The box of the building itself, without what is around it: what the camera and the plans are framed on.
  function core(v) {
    if (v.core) return v.core;
    const all = new T3.Box3(), box = new T3.Box3(), one = new T3.Box3(); v.base.updateMatrixWorld(true);
    const around = (o) => { for (let x = o; x && x !== v.base; x = x.parent) if (SITE.test(x.name)) return true; return !!(v.stage && o === v.stage.slab) || [].concat(o.material).every((x) => /paving/i.test(x.name)); };
    v.base.traverse((o) => { if (!o.isMesh) return; one.setFromObject(o); all.union(one); if (!isOld(o, v) && !around(o)) box.union(one); });
    return (v.core = box.isEmpty() ? all : box);
  }
  // What a cut at the height y (in the model's own units) goes through, filled as in a plan: a see-through canvas, and
  // its place. The walls of a model are hollow, and often without a top or a bottom, so the filling is worked out from
  // their sides: along each row of pixels, a side that faces left goes into a wall and one that faces right goes out.
  // The two faces of one wall can also be parts of their own (stone outside, plaster inside), and even of other groups (an
  // "Envelope" beside the floors): alone, the outer face would fill the building from side to side. So the walls of a
  // whole building are read together. Where they stay open, the walls of each floor, and then each part.
  const WALL = /wall|clad|plaster|stone|קיר|חיפוי|טיח/i;
  function section(v, y) {
    v.cuts = v.cuts || new Map(); const key = y.toFixed(2); if (v.cuts.has(key)) return v.cuts.get(key);
    const t = T3, [w, , d] = v.size, S = Math.min(3200 / Math.max(w, d), 60 / guessScale(v.size) / guessScale(v.size)), W = Math.max(1, Math.ceil(w * S)), H = Math.max(1, Math.ceil(d * S)), parts = new Map();
    const a = new t.Vector3(), b = new t.Vector3(), c = new t.Vector3(), box = new t.Box3();
    let file = v.base; while (file.children.length === 1 && !file.children[0].isMesh) file = file.children[0]; // what holds the buildings
    const building = (o) => { while (o.parent !== file && o !== file && o.parent) o = o.parent; return o.isMesh ? file : o; };
    const wood = new Set(treesOf(v)); // leaves are not closed bodies: filled, they become stripes
    v.base.updateMatrixWorld(true);
    v.base.traverse((o) => {
      if (!o.isMesh || !o.visible || wood.has(o) || [].concat(o.material).every((x) => x.transparent)) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      box.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld); if (box.min.y > y || box.max.y < y) return;
      if (box.max.x - box.min.x > w * 0.95 && box.max.z - box.min.z > d * 0.95 && isOld(o, v)) return; // the land around, higher than the cut: filled, it would hide the rooms
      // One body with a few materials comes as a few meshes, side by side under one parent.
      const home = o.parent && o.parent.children.every((x) => x.isMesh) ? o.parent : o; if (!parts.has(home)) parts.set(home, { segs: [], old: isOld(o, v), wall: WALL.test(home.name), home });
      const segs = parts.get(home).segs, pos = o.geometry.attributes.position, ix = o.geometry.index, n = ix ? ix.count : pos.count, flip = o.matrixWorld.determinant() < 0 ? -1 : 1;
      const at = (i, q) => q.fromBufferAttribute(pos, ix ? ix.getX(i) : i).applyMatrix4(o.matrixWorld);
      for (let i = 0; i + 2 < n; i += 3) {
        at(i, a); at(i + 1, b); at(i + 2, c); const p = [];
        [[a, b], [b, c], [c, a]].forEach(([q, r]) => { if ((q.y > y) !== (r.y > y)) { const f = (y - q.y) / (r.y - q.y); p.push((q.x + (r.x - q.x) * f + w / 2) * S, (q.z + (r.z - q.z) * f + d / 2) * S); } });
        if (p.length < 4) continue;
        const nx = ((b.y - a.y) * (c.z - a.z) - (b.z - a.z) * (c.y - a.y)) * flip; // which way the side faces
        if (nx) segs.push(p[0], p[1], p[2], p[3], nx < 0 ? 1 : -1);
      }
    });
    const el = document.createElement('canvas'); el.width = W; el.height = H; const g = el.getContext('2d');
    const rowsOf = (segs) => {
      const rows = new Map();
      for (let i = 0; i < segs.length; i += 5) {
        const [x0, z0, x1, z1, way] = segs.slice(i, i + 5), lo = Math.min(z0, z1), hi = Math.max(z0, z1);
        for (let r = Math.max(0, Math.ceil(lo - 0.5)); r + 0.5 < hi && r < H; r++) { if (!rows.has(r)) rows.set(r, []); rows.get(r).push([x0 + (x1 - x0) * (r + 0.5 - z0) / (z1 - z0), way]); }
      }
      return rows;
    };
    const fillRow = (l, r) => {
      if (l.reduce((q, x) => q + x[1], 0)) return false; // an open body has no inside
      l.sort((p, q) => p[0] - q[0]); let on = 0, from = 0;
      l.forEach(([x, way]) => { const was = on; on += way; if (was <= 0 && on > 0) from = x; else if (was > 0 && on <= 0) g.fillRect(from, r, x - from, 1); });
      return true;
    };
    const byGroup = (list, of) => { const m = new Map(); list.forEach((p) => { const k = of(p); if (!m.has(k)) m.set(k, []); m.get(k).push(p); }); return Array.from(m.values()); };
    const joined = (list) => { const all = new Map(); list.forEach((p) => p.rows.forEach((l, r) => all.set(r, (all.get(r) || []).concat(l)))); return all; };
    const closed = (l) => !!l && !l.reduce((q, x) => q + x[1], 0);
    const list = Array.from(parts.values()).sort((p, q) => q.old - p.old), ink = (p) => { g.fillStyle = p.old ? '#a3aab4' : '#29364a'; };
    list.forEach((p) => { p.rows = rowsOf(p.segs); if (!p.wall) { ink(p); p.rows.forEach(fillRow); } });
    [true, false].forEach((old) => byGroup(list.filter((p) => p.wall && p.old === old), (p) => building(p.home)).forEach((walls) => {
      ink(walls[0]); const all = joined(walls), floors = byGroup(walls, (p) => p.home.parent).map((ps) => ({ ps, rows: joined(ps) }));
      all.forEach((l, r) => {
        if (fillRow(l, r)) return;
        const near = [all.get(r - 1), all.get(r + 1)].find(closed); // one row that runs exactly through a corner: as the row beside it
        if (near) fillRow(near, r);
        else floors.forEach((f) => { if (f.rows.has(r) && !fillRow(f.rows.get(r), r)) f.ps.forEach((p) => { if (p.rows.has(r)) fillRow(p.rows.get(r), r); }); });
      });
    }));
    const out = { el, x: -w / 2, z: -d / 2, w, d, y }; if (v.cuts.size > 6) v.cuts.clear(); v.cuts.set(key, out); return out;
  }
  function takePictures(ren, gl) {
    const p = proj(active), m = p && p.map.model, v = m && !m.hide && models.get(modelKey(m)); if (!v || !v.stage) return;
    const l = levels(p).find((f) => f.id === pip.level), key = l ? l.id : ''; if (l && !l.own) return;
    v.pics = v.pics || {}; if (v.pics[key]) return;
    const depth = gl.getParameter(gl.DEPTH_RANGE); gl.depthRange(0, 1);
    try { v.pics[key] = picture(ren, v, m, l ? ownFloors(v).find((f) => f.id === l.id).y : null); } catch (e) { console.warn('picture', e); v.pics[key] = { err: true }; }
    gl.depthRange(depth[0], depth[1]);
    setTimeout(drawPip, 0); map.triggerRepaint(); // the shadows are drawn again for the walk itself
  }
  // y: the floor, or null for the whole model, from the height of a drone in front of its main side.
  function picture(ren, v, m, y) {
    const t = T3, k = m.s || 1, top = y === null ? null : y + CUT / k, scene = v.stage.scene, box = core(v), b = rad(front(m, v).b);
    const mid = box.getCenter(new t.Vector3()), size = box.getSize(new t.Vector3()), reach = Math.hypot(...v.size) * 1.2;
    const eye = y === null ? new t.Vector3(-Math.sin(b + 0.5) * 0.8, 0.6, Math.cos(b + 0.5) * 0.8) : new t.Vector3(0, 1, 0); // from the middle to the camera
    const cam = new t.OrthographicCamera(-1, 1, 1, -1, 0, reach * 2); cam.position.copy(mid).addScaledVector(eye, reach);
    cam.up.set(0, y === null ? 1 : 0, y === null ? 0 : -1); cam.lookAt(mid); cam.updateMatrixWorld(true);
    const right = new t.Vector3().setFromMatrixColumn(cam.matrixWorld, 0), up = new t.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
    const span = (d) => (Math.abs(d.x) * size.x + Math.abs(d.y) * size.y + Math.abs(d.z) * size.z) * 1.08;
    const w = span(right), h = span(up), W = Math.round(PIC * Math.min(1, w / h)), H = Math.round(PIC * Math.min(1, h / w));
    cam.left = -w / 2; cam.right = w / 2; cam.top = h / 2; cam.bottom = -h / 2; cam.updateProjectionMatrix();
    const HALF = 1016, color = new t.WebGLRenderTarget(W, H, { type: HALF, samples: 4 }), out = new t.WebGLRenderTarget(W, H);
    const bg = new t.Vector3(0.86, 0.89, 0.92), flat = new t.Scene();
    const quad = new t.Mesh(new t.PlaneGeometry(2, 2), new t.ShaderMaterial({
      depthTest: false, depthWrite: false, toneMapped: false, uniforms: { a: { value: color.texture }, bg: { value: bg }, toneMappingExposure: { value: 1 } },
      vertexShader: 'varying vec2 u; void main() { u = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `#include <tonemapping_pars_fragment>
        uniform sampler2D a; uniform vec3 bg; varying vec2 u;
        void main() { vec4 p = texture2D(a, u); float w = clamp(p.a, 0.0, 1.0);
          vec3 q = NeutralToneMapping(p.rgb / max(w, 0.001)); q = mix(q * 12.92, 1.055 * pow(max(q, vec3(0.0)), vec3(0.41666)) - 0.055, step(0.0031308, q));
          q = mix(bg, q, w); gl_FragColor = vec4(q, 1.0); }`,
    }));
    quad.frustumCulled = false; flat.add(quad);
    const px = new Uint8Array(W * H * 4), was = ren.getClearAlpha();
    try {
      v.stage.light(m, top !== null);
      ren.setClearAlpha(0); ren.clippingPlanes = top === null ? [] : [new t.Plane(new t.Vector3(0, -1, 0), top)];
      ren.setRenderTarget(color); ren.clear(); ren.render(scene, cam); ren.clippingPlanes = [];
      ren.setRenderTarget(out); ren.clear(); ren.render(flat, new t.Camera()); ren.readRenderTargetPixels(out, 0, 0, W, H, px);
    } finally {
      ren.clippingPlanes = []; ren.setRenderTarget(null); ren.setClearAlpha(was);
      [color, out, quad.geometry, quad.material].forEach((x) => x.dispose());
    }
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d'), d = g.createImageData(W, H); for (let r = 0; r < H; r++) d.data.set(px.subarray((H - 1 - r) * W * 4, (H - r) * W * 4), r * W * 4);
    g.putImageData(d, 0, 0);
    if (top !== null) { const q = section(v, top); g.imageSmoothingQuality = 'high'; g.drawImage(q.el, (q.x - mid.x + w / 2) / w * W, (q.z - mid.z + h / 2) / h * H, q.w / w * W, q.d / h * H); }
    return { el: c, w, h, mid, right, up, eye };
  }
  // A place on the map in the axes of something that lies at c, turned by rot: [meters right, meters up].
  const inside = (c, rot, q) => { const d = metersBetween(c, q), a = rad(rot || 0); return [d[0] * Math.cos(a) - d[1] * Math.sin(a), d[0] * Math.sin(a) + d[1] * Math.cos(a)]; };
  // The picture of the open level: its element, a place on the map -> [0..1, 0..1] in it, and back.
  function pipView() {
    const p = proj(active), m = p && p.map.model, v = m && !m.hide && models.get(modelKey(m)), f = p && levels(p).find((x) => x.id === pip.level);
    if (f && !f.own) {
      const h = f.w * f.ih / f.iw; pip.imgs = pip.imgs || {}; let el = pip.imgs[f.img];
      if (!el) { el = pip.imgs[f.img] = new Image(); host.photo(f.img).then((d) => { if (d) el.src = d; }); }
      return { el, f, ratio: f.iw / f.ih, to: (q) => { const [x, y] = inside(f.c, f.rot, q); return [0.5 + x / f.w, 0.5 - y / h]; }, from: (a, b) => local(f.c, f.rot || 0, (a - 0.5) * f.w, (0.5 - b) * h) };
    }
    const g = v && v.pics && v.pics[f ? f.id : '']; if (!g || g.err) return g ? { err: true } : null;
    const k = m.s || 1, y = f ? (f.alt - (m.alt || 0)) / k : 0;
    return {
      el: g.el, f, ratio: g.w / g.h,
      to: (q) => { const [x, u] = inside(m.c, m.rot, q), d = new T3.Vector3(x / k, y, -u / k).sub(g.mid); return [0.5 + d.dot(g.right) / g.w, 0.5 - d.dot(g.up) / g.h]; },
      from: (a, b) => { const q = g.mid.clone().addScaledVector(g.right, (a - 0.5) * g.w).addScaledVector(g.up, (0.5 - b) * g.h); q.addScaledVector(g.eye, (y - q.y) / g.eye.y); return local(m.c, m.rot || 0, q.x * k, -q.z * k); },
    };
  }
  function drawPip() {
    const el = $('.fm-pip'), p = walk && proj(active), all = p ? levels(p) : [], m = p && p.map.model, solid = !!(m && !m.hide);
    el.hidden = !p || !(all.length || solid); if (el.hidden) return;
    if (pip.level && !all.some((f) => f.id === pip.level)) pip.level = '';
    if (!solid && !pip.level) pip.level = all[0].id; // there is no model to see from outside
    el.classList.toggle('big', pip.big && !pip.shut); el.classList.toggle('shut', pip.shut);
    const list = (solid ? [{ id: '', name: 'מבחוץ' }] : []).concat(all);
    const html = `<div class="fm-ph"><button type="button" class="fm-pt" data-f="pipshut" aria-expanded="${!pip.shut}"><span>${pip.shut ? '◂' : '▾'}</span> 🏠 תצוגת פנים</button>${pip.shut ? '' : `<button type="button" class="fm-x" data-f="pipbig" title="${pip.big ? 'הקטנה' : 'הגדלה'}" aria-label="${pip.big ? 'הקטנת החלון' : 'הגדלת החלון'}">${pip.big ? '✕' : '⤢'}</button>`}</div>
      ${pip.shut ? '' : `<div class="fm-fl" role="group" aria-label="מה לראות בחלון">${list.map((f) => `<button type="button" class="fm-ch${f.id === pip.level ? ' on' : ''}" aria-pressed="${f.id === pip.level}" data-level="${esc(f.id)}">${esc(f.name)}</button>`).join('')}</div>
      <div class="fm-pic" dir="ltr"><div class="fm-note" dir="rtl">מכין את התצוגה...</div><i class="fm-me" hidden></i></div>
      <div class="fm-pf"><small>${pip.level ? 'לחיצה על התכנית מעבירה לשם' : 'לחיצה על התמונה חוזרת לחזית'}</small>${solid ? '<button type="button" class="fm-link" data-f="setfront" title="ההליכה בפרויקט הזה תתחיל מהמקום ומהכיוון של עכשיו, לכל המשתמשים">📌 להתחיל מכאן תמיד</button>' : ''}</div>`}`;
    if (el._html !== html) { el._html = html; el.innerHTML = html; }
    if (pip.shut) return;
    const box = el.querySelector('.fm-pic'), g = pipView(), note = box.querySelector('.fm-note');
    note.hidden = !!(g && g.el); if (g && g.err) note.textContent = 'התצוגה לא נוצרה במכשיר הזה';
    if (g && g.el && g.el.parentNode !== box) { box.querySelectorAll('canvas, img').forEach((x) => x.remove()); box.prepend(g.el); }
    box.style.aspectRatio = g && g.ratio ? String(g.ratio) : '1.45'; box.style.setProperty('--r', g && g.ratio ? g.ratio : 1.45);
    if (!g) map.triggerRepaint(); // makes the picture
    pipMe();
  }
  // Where the walker stands and looks, on the picture.
  function pipMe() {
    const me = $('.fm-pip .fm-me'); if (!me || !walk) return;
    const g = pipView(); me.hidden = !(g && g.el); if (me.hidden) return;
    const at = [walk.lng, walk.lat], a = g.to(at), b = g.to(local(at, walk.bearing, 0, 1)), off = a.some((x) => x < 0.03 || x > 0.97);
    me.style.left = clamp(a[0], 0.03, 0.97) * 100 + '%'; me.style.top = clamp(a[1], 0.03, 0.97) * 100 + '%';
    me.style.setProperty('--a', Math.atan2(b[1] - a[1], (b[0] - a[0]) * g.ratio) + Math.PI / 2 + 'rad');
    me.classList.toggle('off', off || (!!g.f && Math.abs(walk.ground - (g.f.alt || 0)) > 1.5)); // outside the picture, or on another floor
  }
  function pipClick(e) {
    const box = e.target.closest('.fm-pic'), g = box && walk && pipView(); if (!g || !g.el) return;
    if (!g.f) { toFront(); return; }
    const r = box.getBoundingClientRect(), p = proj(active), m = p.map.model, v = m && !m.hide && models.get(modelKey(m));
    [walk.lng, walk.lat] = g.from((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    walk.ground = onSlab(g.f, m, v && v.base ? v : null); walk.alt = 1.7; walk.pitch = 85; if (v && v.base) walk.bearing = open(m, v, walk); pip.big = false; drawPip(); look();
  }
  // The direction with the most room to look into, so that a jump into a room does not end facing its wall.
  function open(m, v, w) {
    const k = m.s || 1, [x, u] = inside(m.c, m.rot, [w.lng, w.lat]), ray = new T3.Raycaster(), eye = new T3.Vector3(x / k, (w.ground + w.alt - (m.alt || 0)) / k, -u / k); let best = w.bearing, far = 0;
    ray.far = 40 / k;
    for (let i = 0; i < 16; i++) {
      const b = w.bearing + i * 22.5, a = rad(b - (m.rot || 0)); ray.set(eye, new T3.Vector3(Math.sin(a), 0, -Math.cos(a)));
      const h = ray.intersectObject(v.base, true).find((x) => x.object.visible), d = h ? h.distance : ray.far; if (d > far * 1.1) { far = d; best = b; }
    }
    return best;
  }

  // ---------- Walking inside the project ----------
  // The place in front of the main side of a model, in its own axes. Until it is set: from the south, all of it in view.
  function front(m, v) {
    if (m.front) return m.front;
    const k = m.s || 1, back = Math.hypot(v.size[0], v.size[2]) / 2 * k + clamp(v.size[1] * k * 1.2, 8, 60), a = rad(m.rot || 0);
    return { r: back * Math.sin(a), u: -back * Math.cos(a), b: -(m.rot || 0), h: m.alt || 0 };
  }
  function toFront() {
    const m = proj(active).map.model, v = m && models.get(modelKey(m)); if (!walk || !v || !v.size) return;
    // On a narrow screen it stands further back, so that all of the building is seen there too.
    const f = front(m, v), box = $('.fm-map'), tall = box.clientWidth < box.clientHeight, more = f.pin ? 0 : Math.hypot(f.r, f.u) * (clamp(1.5 * box.clientHeight / box.clientWidth, 1, 1.9) - 1), a = rad(f.b), c = local(m.c, m.rot || 0, f.r - Math.sin(a) * more, f.u - Math.cos(a) * more);
    Object.assign(walk, { lng: c[0], lat: c[1], alt: 1.7, ground: f.h || 0, bearing: f.b + (m.rot || 0), pitch: f.pin ? 88 : tall ? 94 : 91 }); look();
  }
  function setFront() {
    const m = proj(active).map.model, v = m && models.get(modelKey(m)); if (!walk || !v || !v.size) return;
    const [r, u] = inside(m.c, m.rot, [walk.lng, walk.lat]);
    m.front = { r: round(r, 2), u: round(u, 2), b: round(norm360(walk.bearing - (m.rot || 0)), 1), h: round(walk.ground, 2), pin: true };
    if (v.pics) delete v.pics['']; host.save(); drawPip(); host.toast('ההליכה תתחיל מכאן');
  }
  function startWalk() {
    const p = proj(active); if (!p || !at(p)) return;
    stopEdit(); sheet = null; const open = floorOf(p), f = open && open.img ? open : null; // on a plan that was added: in the middle of it
    const m = p.map, mo = m.model && !m.model.hide && models.get(modelKey(m.model)), solid = mo && mo.size;
    map.stop();
    const s = f ? f.c : local(m.plan && !m.plan.hide ? m.plan.c : at(p), 0, 0, -25);
    walk = { lng: s[0], lat: s[1], alt: 1.7, ground: f ? onSlab(f, m.model, mo && mo.base ? mo : null) : 0, bearing: f ? f.rot || 0 : 0, pitch: f ? 74 : 88, keys: new Set(), last: 0 };
    pip = { level: open ? open.id : '', big: false, shut: false };
    ['dragPan', 'dragRotate', 'scrollZoom', 'touchZoomRotate', 'touchPitch', 'doubleClickZoom', 'keyboard', 'boxZoom'].forEach((h) => map[h].disable());
    map.setMaxPitch(130); map.setMaxZoom(26); map.setCenterClampedToGround(false);
    setLand(); root.classList.add('walking'); $('.fm-walk').hidden = false;
    drawPins(); bar(); overlays(); walkTrees(); if (solid && !f) toFront(); else look();
    drawPip();
    msg(matchMedia('(pointer: coarse)').matches ? 'החצים להליכה, גרירה על המסך להסתכלות, ⬆ ⬇ לשינוי גובה' : 'חצים או WASD להליכה, גרירה בעכבר להסתכלות, גלגלת לקדימה ואחורה, Q / E לשינוי גובה', 6000);
  }
  const AHEAD = 20;
  function look() {
    const m = (proj(active).map || {}).model; // along a street on a slope, the walk goes up and down with it
    if (m && !m.hide && atLand(m) && m.land.line) walk.ground = along(m.land.line.map((q) => metersBetween([walk.lng, walk.lat], q).concat(q[3])), 0, 0) - m.land.h;
    walk.pitch = clamp(walk.pitch, 20, 125); walk.alt = clamp(walk.alt, 0.5, 300);
    // The map is set by the point it looks at: here, always AHEAD meters in front of the eyes (also above the ground).
    const t = map.transform, up = -Math.cos(rad(walk.pitch)) * AHEAD, h = walk.alt + walk.ground;
    const c = local([walk.lng, walk.lat], walk.bearing, 0, Math.sin(rad(walk.pitch)) * AHEAD), px = t.cameraToCenterDistance / AHEAD; // pixels in a meter
    map.jumpTo({ center: c, elevation: h + up, zoom: Math.log2(px * 40075016.686 * Math.cos(rad(c[1])) / 512), bearing: walk.bearing, pitch: walk.pitch });
    map.transform.overrideNearFarZ(0.25 * px, 2500 * px); // walls right in front of the eyes are not cut
    map.triggerRepaint();
    $('.fm-walk output').textContent = 'גובה ' + round(walk.alt, 1) + ' מ׳';
    pipMe();
  }
  function step(now) {
    if (!walk) return;
    const dt = walk.last ? Math.min(0.1, (now - walk.last) / 1000) : 0.016; walk.last = now;
    const k = walk.keys; if (!k.size) { walk.last = 0; walk.raf = 0; return; }
    const v = (k.has('fast') ? 9 : 3.2) * Math.max(1, walk.alt / 12) * dt, f = (k.has('up') ? 1 : 0) - (k.has('down') ? 1 : 0), r = (k.has('stepR') ? 1 : 0) - (k.has('stepL') ? 1 : 0);
    walk.bearing += ((k.has('right') ? 1 : 0) - (k.has('left') ? 1 : 0)) * 70 * dt;
    [walk.lng, walk.lat] = local([walk.lng, walk.lat], walk.bearing, r * v, f * v);
    walk.alt += ((k.has('rise') ? 1 : 0) - (k.has('sink') ? 1 : 0)) * Math.max(3, walk.alt * 0.6) * dt;
    look(); walk.raf = requestAnimationFrame(step);
  }
  const press = (k, on) => { if (!walk) return; if (on) walk.keys.add(k); else walk.keys.delete(k); if (walk.keys.size && !walk.raf) walk.raf = requestAnimationFrame(step); };
  function endWalk() {
    if (!walk) return;
    const w = walk; cancelAnimationFrame(w.raf); walk = null;
    ['dragPan', 'dragRotate', 'scrollZoom', 'touchZoomRotate', 'touchPitch', 'doubleClickZoom', 'keyboard', 'boxZoom'].forEach((h) => map[h].enable());
    root.classList.remove('walking'); $('.fm-walk').hidden = true; $('.fm-pip').hidden = true; msg('');
    map.transform.clearNearFarZOverride();
    map.jumpTo({ center: [w.lng, w.lat], zoom: 18.5, pitch: 55, bearing: w.bearing, elevation: 0 });
    map.setCenterClampedToGround(true); map.setMaxPitch(80); map.setMaxZoom(23); setLand();
    drawPins(); bar();
  }
  const KEYS = { ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', ArrowLeft: 'left', ArrowRight: 'right', KeyA: 'stepL', KeyD: 'stepR', KeyE: 'rise', PageUp: 'rise', KeyQ: 'sink', PageDown: 'sink', ShiftLeft: 'fast', ShiftRight: 'fast' };
  function walkEvents() {
    const typing = (e) => /INPUT|TEXTAREA|SELECT/.test(e.target.tagName || '');
    addEventListener('keydown', (e) => { const k = KEYS[e.code]; if (!walk || !k || typing(e) || e.ctrlKey || e.metaKey || e.altKey) return; e.preventDefault(); press(k, true); });
    addEventListener('keyup', (e) => { const k = KEYS[e.code]; if (k) press(k, false); });
    addEventListener('blur', () => { if (walk) walk.keys.clear(); });
    root.querySelectorAll('[data-k]').forEach((b) => {
      b.addEventListener('pointerdown', (e) => { e.preventDefault(); b.setPointerCapture(e.pointerId); press(b.dataset.k, true); });
      ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((n) => b.addEventListener(n, () => press(b.dataset.k, false)));
      b.addEventListener('contextmenu', (e) => e.preventDefault());
    });
    const box = $('.fm-map'); let d = null;
    box.addEventListener('pointerdown', (e) => { if (walk) { d = { x: e.clientX, y: e.clientY, id: e.pointerId }; box.setPointerCapture(e.pointerId); } });
    box.addEventListener('pointermove', (e) => {
      if (!walk || !d || d.id !== e.pointerId) return;
      walk.bearing -= (e.clientX - d.x) * 0.18; walk.pitch += (e.clientY - d.y) * 0.18; d.x = e.clientX; d.y = e.clientY; look();
    });
    ['pointerup', 'pointercancel'].forEach((n) => box.addEventListener(n, () => { d = null; }));
    box.addEventListener('wheel', (e) => {
      if (!walk) return; e.preventDefault();
      [walk.lng, walk.lat] = local([walk.lng, walk.lat], walk.bearing, 0, clamp(-e.deltaY, -200, 200) * 0.015 * Math.max(1, walk.alt / 8)); look();
    }, { passive: false });
  }

  // ---------- Marking a project on the map ----------
  let msgT = null;
  function msg(html, ms) { const el = $('.fm-msg'); clearTimeout(msgT); el.innerHTML = html ? `<span>${html}</span>` : ''; el.hidden = !html; if (html && ms) msgT = setTimeout(() => msg(''), ms); }
  // The list of the projects, beside the map: by city or by client.
  const wide = () => innerWidth > 800;
  let by = 'city'; try { if (localStorage.getItem('femy-map-by') === 'client') by = 'client'; } catch (e) { /* private window */ }
  const folded = new Set();
  function toggleSide(open) {
    const on = open === undefined ? $('.fm-side').hidden : open;
    $('.fm-side').hidden = !on; root.classList.toggle('side', on); $('.fm-top [data-f="side"]').setAttribute('aria-expanded', on);
    if (on) drawSide(); if (map) map.resize();
  }
  // Where the cities are: a project that is not marked yet opens at its city.
  const CITIES = {
    'אופקים': [34.62, 31.314], 'אור יהודה': [34.852, 32.03], 'אילת': [34.952, 29.557], 'אלעד': [34.951, 32.052], 'אריאל': [35.172, 32.105], 'אשדוד': [34.65, 31.801], 'אשקלון': [34.571, 31.669],
    'באר שבע': [34.791, 31.252], 'באר יעקב': [34.835, 31.943], 'בית שאן': [35.499, 32.497], 'בית שמש': [34.988, 31.747], 'ביתר עילית': [35.116, 31.698], 'בני ברק': [34.834, 32.084], 'בת ים': [34.751, 32.017],
    'גבעת שמואל': [34.849, 32.078], 'גבעתיים': [34.812, 32.071], 'גדרה': [34.779, 31.814], 'דימונה': [35.033, 31.07], 'הוד השרון': [34.893, 32.156], 'הרצליה': [34.844, 32.164], 'חדרה': [34.919, 32.434], 'חולון': [34.779, 32.016],
    'חיפה': [34.989, 32.794], 'חריש': [35.044, 32.463], 'טבריה': [35.531, 32.793], 'יבנה': [34.739, 31.878], 'יהוד': [34.888, 32.033], 'יקנעם': [35.108, 32.659], 'ירושלים': [35.217, 31.777], 'כפר סבא': [34.907, 32.176], 'כרמיאל': [35.296, 32.915],
    'לוד': [34.895, 31.951], 'מגדל העמק': [35.24, 32.676], 'מודיעין עילית': [35.041, 31.931], 'מודיעין': [35.01, 31.899], 'מעלה אדומים': [35.298, 31.777], 'נהריה': [35.095, 33.006], 'נופי בן שמן': [34.915, 31.953], 'נס ציונה': [34.799, 31.93],
    'נצרת': [35.302, 32.7], 'נשר': [35.04, 32.767], 'נתיבות': [34.588, 31.421], 'נתניה': [34.857, 32.329], 'עכו': [35.078, 32.928], 'עפולה': [35.289, 32.608], 'ערד': [35.213, 31.259], 'פתח תקווה': [34.887, 32.087], 'צפת': [35.496, 32.965],
    'קריית אונו': [34.855, 32.064], 'קריית אתא': [35.106, 32.811], 'קריית ביאליק': [35.086, 32.828], 'קריית גת': [34.764, 31.61], 'קריית ים': [35.069, 32.85], 'קריית מוצקין': [35.076, 32.837], 'קריית מלאכי': [34.746, 31.73], 'קריית שמונה': [35.57, 33.207],
    'ראש העין': [34.957, 32.096], 'ראשון לציון': [34.789, 31.973], 'רחובות': [34.811, 31.894], 'רמלה': [34.863, 31.929], 'רמת גן': [34.824, 32.082], 'רמת השרון': [34.839, 32.146], 'רעננה': [34.871, 32.184], 'שדרות': [34.596, 31.525], 'תל אביב': [34.781, 32.08],
  };
  const CITY_RE = Object.keys(CITIES).sort((a, b) => b.length - a.length).map((n) => [n, new RegExp('(^|[^א-ת])[בלמ]?' + n.replace(/^קריית/, 'קריי?ת').replace('תקווה', 'תקוו?ה') + '(?![א-ת])')]);
  function cityOf(p) {
    for (const t of [p.location, p.client, p.name]) { const c = t && CITY_RE.find(([, re]) => re.test(t)); if (c) return c[0]; }
    return String(p.location || '').split(',').pop().trim();
  }
  function drawSide() {
    const el = $('.fm-side'); if (el.hidden) return;
    const q = el.querySelector('input').value.trim().toLowerCase(), none = by === 'city' ? 'ללא עיר' : 'ללא לקוח', groups = new Map();
    host.projects().forEach((p) => {
      const c = cityOf(p); if (q && ![p.name, p.client, p.location, c].join(' ').toLowerCase().includes(q)) return;
      const k = (by === 'city' ? c : String(p.client || '').trim()) || none; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(p);
    });
    const names = Array.from(groups.keys()).sort((a, b) => (a === none) - (b === none) || a.localeCompare(b, 'he'));
    const row = (p) => {
      const st = host.status(p), m = p.map || {}, has = [m.plan && '📐', m.model && '🏢', floors(p).length && '🏠'].filter(Boolean).join('');
      return `<button type="button" class="fm-pr${p.id === active || p.id === placing ? ' on' : ''}" data-go="${esc(p.id)}" title="${esc(st.label)}"><i class="${st.color}"></i><span><b>${esc(p.name)}</b><small>${at(p) ? esc((by === 'city' ? p.client : p.location) || '') : '📍 עוד לא סומן על המפה'}</small></span>${has ? `<em>${has}</em>` : ''}</button>`;
    };
    const html = names.map((n) => {
      const l = groups.get(n).sort((a, b) => a.name.localeCompare(b.name, 'he', { numeric: true })), shut = !q && folded.has(by + n);
      return `<button type="button" class="fm-g" data-fold="${esc(by + n)}" aria-expanded="${!shut}"><span>${shut ? '◂' : '▾'}</span><b>${esc(n)}</b><small>${l.length}</small></button>${shut ? '' : l.map(row).join('')}`;
    }).join('') || '<div class="fm-none">לא נמצאו פרויקטים</div>';
    el.querySelectorAll('[data-by]').forEach((b) => b.classList.toggle('on', b.dataset.by === by));
    const box = el.querySelector('.fm-items'); if (box._html === html) return; box._html = html;
    const y = box.scrollTop; box.innerHTML = html; box.scrollTop = y;
    const on = box.querySelector('.fm-pr.on'); if (on) on.scrollIntoView({ block: 'nearest' });
  }
  // A project of the list: straight to its place, or to its city to mark it there.
  function pickProject(id) {
    const p = proj(id); if (!p || !ready) return;
    if (!wide()) toggleSide(false);
    if (at(p)) { stopPlacing(); stopEdit(); go(id); return; }
    startPlacing(id); drawSide();
    const c = CITIES[cityOf(p)]; if (c) map.flyTo({ center: c, zoom: 14.5, pitch: 0, bearing: 0, animate: !calm(), speed: 1.6, maxDuration: 3000 });
  }
  function startPlacing(id) {
    const p = proj(id); if (!p) return;
    endWalk(); stopEdit(); setActive(''); placing = id; root.classList.add('placing'); bar(); overlays();
    msg(`<b>לחצו על המפה במקום של "${esc(p.name)}"</b><form class="fm-find"><input class="input" type="search" placeholder="כתובת, נ״צ או קישור מ-Google Maps" aria-label="חיפוש מקום" value="${esc(at(p) ? '' : p.location || '')}"><button type="submit" class="fm-b pri">חיפוש</button><button type="button" class="fm-b" data-f="unplace">ביטול</button></form><small class="fm-found"></small>`);
    const f = $('.fm-find'); f.addEventListener('submit', (e) => { e.preventDefault(); find(f.querySelector('input').value, id); });
  }
  function stopPlacing() { editAfter = ''; if (!placing) return; placing = ''; root.classList.remove('placing'); msg(''); drawSide(); }
  async function find(txt, id) {
    const out = $('.fm-found'), q = txt.trim(); if (!q) return;
    const c = parsePlace(q);
    if (c) { setPlace(id, c); return; } // an exact point
    if (/^https?:/i.test(q)) { out.textContent = 'בקישור הזה אין נקודה. פתחו אותו והעתיקו את הכתובת המלאה, או את הנ״צ.'; return; }
    out.textContent = 'מחפש...';
    try {
      const r = await fetch('https://nominatim.openstreetmap.org/search?' + new URLSearchParams({ q, format: 'jsonv2', limit: '1', countrycodes: 'il,ps', 'accept-language': 'he' }));
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const h = (await r.json())[0];
      if (placing !== id || !out.isConnected) return;
      if (!h) { out.textContent = 'המקום לא נמצא. נסו רק רחוב ועיר, או התקרבו במפה ולחצו.'; return; }
      const b = h.boundingbox.map(Number);
      map.fitBounds([[b[2], b[0]], [b[3], b[1]]], { maxZoom: 17.5, padding: 40, animate: !calm() });
      out.textContent = 'נמצא: ' + h.display_name.split(',').slice(0, 3).join(',') + '. עכשיו לחצו על המקום המדויק.';
    } catch (e) { console.warn('find', e); if (out.isConnected) out.textContent = 'החיפוש לא זמין כרגע. אפשר להתקרב במפה וללחוץ.'; }
  }
  function setPlace(id, c) {
    const p = proj(id); if (!p) return;
    const first = !at(p), old = at(p); p.map = Object.assign({}, p.map, { lng: round(c[0], 7), lat: round(c[1], 7) });
    // What is on the ground moves with the pin.
    if (old) [p.map.plan, p.map.model].concat(floors(p)).forEach((o) => { if (o) { const d = metersBetween(old, o.c); o.c = move(c, d[0], d[1]); } });
    const tab = editAfter; stopPlacing(); host.save(); if (tab) startEdit(id, tab); else go(id); host.toast(first ? 'הפרויקט סומן על המפה' : 'מיקום הפרויקט עודכן');
  }
  function mapClick(c) {
    if (walk) return;
    if (placing) { setPlace(placing, c); return; }
    if (align) alignClick(c);
  }

  // ---------- Setting the plan and the model ----------
  function startEdit(id, tab) {
    const p = proj(id); if (!p || !at(p)) return;
    endWalk(); stopPlacing(); if (edit) stopEdit(); setActive(id);
    edit = { pid: id, tab: tab || (edit && edit.pid === id && edit.tab) || (floors(p).some((f) => f.id === floor) ? 'inner' : p.map.plan || !p.map.model ? 'plan' : 'model'), marks: [] };
    if (edit.tab === 'inner') pickFloor(p); else floor = '';
    bar(); editPanel(); overlays(); go(id, { flat: edit.tab !== 'model' });
  }
  const pickFloor = (p) => { if (!floorOf(p)) floor = floors(p).length ? floors(p)[0].id : ''; };
  // What the open tab sets: the plan, the model, or the open floor.
  const target = () => { const p = edit && proj(edit.pid); return (p && p.map && (edit.tab === 'inner' ? floorOf(p) : p.map[edit.tab])) || null; };
  function stopEdit() {
    if (!edit) return;
    edit.marks.forEach((m) => m.remove()); edit = null; align = null; root.classList.remove('placing'); msg('');
    $('.fm-edit').hidden = true; $('.fm-edit').innerHTML = ''; drawPins(); bar(); overlays();
  }
  const num = (name, label, v, stepBy, unit) => `<label class="fm-f"><span>${label}</span><input class="input" type="number" name="${name}" step="${stepBy}" value="${v}" dir="ltr">${unit ? `<i>${unit}</i>` : ''}</label>`;
  function editPanel() {
    const p = edit && proj(edit.pid); if (!p || !p.map) return;
    const el = $('.fm-edit'), pl = p.map.plan, m = p.map.model, t = edit.tab;
    if (el.contains(document.activeElement) && document.activeElement.matches('input[type=number], input[name=name]')) { fillPanel(p); handles(); return; }
    let body;
    if (t === 'plan') {
      body = !pl ? `<p>תכנית העמדה תונח על השטח, בקנה המידה שלה. אפשר לבחור PDF או תמונה.</p><button type="button" class="fm-b pri" data-f="pickplan">📐 בחירת תכנית</button>`
        : `<div class="fm-file" title="${esc(pl.name)}">📐 ${esc(pl.name)}</div>
          <p>גררו את <b>✥</b> כדי להזיז, ואת <b>⟳</b> כדי לסובב ולהגדיל.</p>
          <button type="button" class="fm-b" data-f="align">🎯 יישור מדויק לפי 2 נקודות</button>
          ${pl.pw ? num('scale', 'קנה מידה 1:', '', 1) : ''}${num('w', 'רוחב בשטח', '', 0.5, 'מ׳')}${num('rot', 'סיבוב', '', 0.5, '°')}
          <label class="fm-f"><span>שקיפות</span><input type="range" name="op" min="0.1" max="1" step="0.05"></label>
          <label class="fm-c"><input type="checkbox" name="clear"> הרקע הלבן שקוף</label>
          <div class="fm-row"><button type="button" class="fm-b" data-f="pickplan">החלפה</button><button type="button" class="fm-b bad" data-del="plan">הסרה</button></div>`;
    } else if (t === 'inner') {
      const fl = floors(p), f = floorOf(p);
      body = `${fl.length ? `<div class="fm-fl">${fl.map((x) => `<button type="button" class="fm-ch${x === f ? ' on' : ''}" data-floor="${esc(x.id)}">${esc(x.name)}</button>`).join('')}</div>` : '<p>תכנית לכל קומה, שתונח בתוך הבניין בגובה שלה. במפה בוחרים קומה, והמודל נחתך מעליה כדי לראות את החדרים. אפשר לבחור PDF או תמונה.</p>'}
        <button type="button" class="fm-b${f ? '' : ' pri'}" data-f="addfloor">🏠 הוספת ${fl.length ? 'קומה' : 'תכנית פנים'}</button>
        ${f ? `<label class="fm-f"><span>שם</span><input class="input wide" name="name" maxlength="40"></label>${num('alt', 'גובה הרצפה מהקרקע', '', 0.1, 'מ׳')}
          <p>גררו את <b>✥</b> כדי להזיז, ואת <b>⟳</b> כדי לסובב ולהגדיל.</p>
          <button type="button" class="fm-b" data-f="align">🎯 יישור מדויק לפי 2 נקודות</button>
          ${f.pw ? num('scale', 'קנה מידה 1:', '', 1) : ''}${num('w', 'רוחב בשטח', '', 0.5, 'מ׳')}${num('rot', 'סיבוב', '', 0.5, '°')}
          <label class="fm-c"><input type="checkbox" name="clear"> הרקע הלבן שקוף</label>
          ${fl.length > 1 ? '<button type="button" class="fm-b" data-f="allfloors" title="אותו מיקום, רוחב וסיבוב לכל הקומות">להחיל את המיקום על כל הקומות</button>' : ''}
          <div class="fm-row"><button type="button" class="fm-b" data-f="swapfloor">החלפה</button><button type="button" class="fm-b bad" data-del="inner">הסרה</button></div>` : ''}`;
    } else {
      const v = m && models.get(modelKey(m));
      body = !m ? `<p>מודל תלת מימד יעמוד על השטח, ואפשר יהיה להסתובב סביבו וללכת בתוכו.</p><p>קבצים: ${MODEL_EXT.map((x) => x.toUpperCase()).join(', ')}. מ-Revit, SketchUp או ArchiCAD הכי טוב לייצא GLB.</p><button type="button" class="fm-b pri" data-f="pickmodel">🏢 בחירת מודל</button>`
        : `<div class="fm-file" title="${esc(m.name)}">🏢 ${esc(m.name)}</div>
          ${v && v.busy ? '<p>טוען את המודל...</p>' : v && v.err ? `<p class="bad">המודל לא נטען: ${esc(v.err)}</p><button type="button" class="fm-b" data-f="retry">ניסיון נוסף</button>` : ''}
          <p>גררו את <b>✥</b> כדי להזיז, ואת <b>⟳</b> כדי לסובב.</p>
          ${num('rot', 'סיבוב', '', 0.5, '°')}${num('alt', 'גובה מהקרקע', '', 0.1, 'מ׳')}${num('s', 'הגדלה פי', '', 'any')}
          <div class="fm-size"></div>
          <label class="fm-c"><input type="checkbox" name="z"> המודל שוכב על הצד (להעמיד אותו)</label>
          <div class="fm-row"><button type="button" class="fm-b" data-f="pickmodel">החלפה</button><button type="button" class="fm-b bad" data-del="model">הסרה</button></div>`;
    }
    el.hidden = false;
    el.innerHTML = `<div class="fm-eh"><b>${esc(p.name)}</b><button type="button" class="fm-b pri" data-f="done">✓ סיום</button></div>
      <div class="fm-seg wide"><button type="button" data-tab="plan" class="${t === 'plan' ? 'on' : ''}">העמדה</button><button type="button" data-tab="model" class="${t === 'model' ? 'on' : ''}">תלת מימד</button><button type="button" data-tab="inner" class="${t === 'inner' ? 'on' : ''}">תכניות פנים</button></div>
      ${body}<button type="button" class="fm-link" data-f="replace">📍 שינוי המיקום של הפרויקט</button>`;
    el.querySelectorAll('input').forEach((i) => { i.addEventListener('input', () => fromPanel(i)); i.addEventListener('change', () => { host.save(); if (edit) fillPanel(proj(edit.pid)); }); });
    fillPanel(p); handles();
  }
  // The numbers in the panel follow what is dragged on the map.
  function fillPanel(p) {
    const el = $('.fm-edit'), pl = p.map.plan, m = p.map.model;
    const set = (n, v) => { const i = el.querySelector(`[name="${n}"]`); if (i && i !== document.activeElement) { if (i.type === 'checkbox') i.checked = !!v; else i.value = v; } };
    if (edit.tab === 'plan' && pl) { set('w', round(pl.w, 2)); set('rot', round(pl.rot || 0, 2)); set('op', pl.op || 0.85); set('clear', pl.clear); if (pl.pw) set('scale', Math.round(pl.w / pl.pw)); }
    const f = edit.tab === 'inner' && floorOf(p);
    if (f) { set('name', f.name); set('alt', f.alt || 0); set('w', round(f.w, 2)); set('rot', round(f.rot || 0, 2)); set('clear', f.clear); if (f.pw) set('scale', Math.round(f.w / f.pw)); }
    if (edit.tab === 'model' && m) {
      set('rot', round(m.rot || 0, 2)); set('alt', m.alt || 0); set('s', round(m.s || 1, 5)); set('z', m.z);
      const v = models.get(modelKey(m)), s = m.s || 1;
      el.querySelector('.fm-size').textContent = v && v.size ? `מידות: ${round(v.size[0] * s, 1)} × ${round(v.size[2] * s, 1)} מ׳, גובה ${round(v.size[1] * s, 1)} מ׳` : '';
    }
  }
  function fromPanel(i) {
    const p = proj(edit.pid); if (!p) return;
    const o = target(); if (!o) return;
    const v = Number(i.value);
    if (i.name === 'name') { if (i.value.trim()) { o.name = i.value.trim(); $(`.fm-edit [data-floor="${o.id}"]`).textContent = o.name; } }
    else if (i.name === 'clear' || i.name === 'z') o[i.name] = i.checked;
    else if (i.value === '' || !isFinite(v)) return;
    else if (i.name === 'w' || i.name === 's') { if (!(v > 0)) return; o[i.name] = v; }
    else if (i.name === 'scale') { if (!(v > 0)) return; o.w = v * o.pw; }
    else if (i.name === 'rot') o.rot = norm360(v);
    else o[i.name] = v;
    fillPanel(p); overlays(); handles();
  }
  // The two handles on the map: the middle moves, the corner turns (and, for a plan, sizes).
  function handleAt(kind, o) {
    if (kind !== 'model') return corners(o)[1];
    const v = models.get(modelKey(o)), r = Math.max(8, (v && v.size ? v.size[0] / 2 : 15) * (o.s || 1) + 6);
    return local(o.c, o.rot || 0, r, 0);
  }
  function handles() {
    if (!edit) return;
    const o = target();
    if (!o || align) { edit.marks.forEach((m) => m.remove()); edit.marks = []; edit.on = ''; return; }
    if (edit.on !== edit.tab) {
      edit.marks.forEach((m) => m.remove()); edit.on = edit.tab;
      const kind = edit.tab;
      const mk = (cls, txt, title, fn) => {
        const el = document.createElement('div'); el.className = 'fm-h ' + cls; el.textContent = txt; el.title = title;
        const m = new L.Marker({ element: el, draggable: true, anchor: 'center' }).setLngLat([0, 0]).addTo(map);
        const cur = target;
        m.on('drag', () => { const x = cur(); if (!x) return; edit.drag = true; const c = m.getLngLat(); fn(x, [c.lng, c.lat]); edit.marks.forEach((k, n) => { if (k !== m) k.setLngLat(n ? handleAt(kind, x) : x.c); }); fillPanel(proj(edit.pid)); overlays(); });
        m.on('dragend', () => { if (edit) edit.drag = false; host.save(); handles(); overlays(); });
        return m;
      };
      edit.marks = [
        mk('mv', '✥', 'גרירה: הזזה', (x, c) => { x.c = c; }),
        mk('rt', '⟳', kind !== 'model' ? 'גרירה: סיבוב והגדלה' : 'גרירה: סיבוב', (x, c) => {
          const [e, n] = metersBetween(x.c, c), dir = deg(Math.atan2(e, n)); // clockwise from the north
          if (kind !== 'model') { const r = x.ih / x.iw; x.w = Math.max(1, 2 * Math.hypot(e, n) / Math.sqrt(1 + r * r)); x.rot = norm360(dir - deg(Math.atan2(1, r))); }
          else x.rot = norm360(dir - 90);
        }),
      ];
    }
    edit.marks[0].setLngLat(o.c); edit.marks[1].setLngLat(handleAt(edit.tab, o));
  }

  // Two points of the plan and their places on the ground give the exact position, turn and scale.
  const ALIGN = ['לחצו על נקודה ברורה <b>בתכנית</b> (למשל פינת מגרש)', 'עכשיו לחצו על המקום של אותה נקודה <b>בשטח</b>', 'לחצו על נקודה שנייה <b>בתכנית</b>, רחוקה מהראשונה', 'ועכשיו על המקום שלה <b>בשטח</b>'];
  function alignMsg() { msg(`<b>${align.pts.length + 1} מתוך 4:</b> ${ALIGN[align.pts.length]} <button type="button" class="fm-b" data-f="unalign">ביטול</button>`); }
  function startAlign() { align = { pts: [], marks: [] }; root.classList.add('placing'); map.easeTo({ pitch: 0, animate: !calm() }); alignMsg(); handles(); overlays(); }
  function stopAlign() { if (!align) return; align.marks.forEach((m) => m.remove()); align = null; root.classList.remove('placing'); msg(''); handles(); overlays(); }
  function alignClick(c) {
    const el = document.createElement('div'), n = align.pts.length; el.className = 'fm-dot' + (n % 2 ? ' to' : ''); el.textContent = n < 2 ? '1' : '2';
    align.marks.push(new L.Marker({ element: el, anchor: 'center' }).setLngLat(c).addTo(map));
    align.pts.push(c);
    if (align.pts.length < 4) { alignMsg(); return; }
    const [a, A, b, B] = align.pts, pl = target();
    const u = metersBetween(a, b), v = metersBetween(A, B), lu = Math.hypot(...u), lv = Math.hypot(...v);
    if (lu < 0.5 || lv < 0.5) { stopAlign(); host.toast('הנקודות קרובות מדי. בחרו שתי נקודות רחוקות זו מזו.'); return; }
    const k = lv / lu, turn = deg(Math.atan2(v[0], v[1]) - Math.atan2(u[0], u[1])), d = metersBetween(a, pl.c), r = rad(turn);
    pl.c = move(A, k * (d[0] * Math.cos(r) + d[1] * Math.sin(r)), k * (-d[0] * Math.sin(r) + d[1] * Math.cos(r)));
    pl.w *= k; pl.rot = norm360((pl.rot || 0) + turn);
    stopAlign(); host.save(); fillPanel(proj(edit.pid)); host.toast('התכנית יושרה לשטח');
  }

  async function pickPlan() {
    const id = edit.pid, r = await host.pickPlan(proj(id)); const p = proj(id);
    if (!r || !p || !at(p)) return;
    const old = p.map.plan, w = r.pw ? r.pw * (r.scale || 500) : 100;
    p.map.plan = { img: r.img, iw: r.iw, ih: r.ih, name: r.name, c: old ? old.c : at(p), w: old && !r.pw ? old.w : w, rot: old ? old.rot : 0, op: 0.85, clear: true };
    if (r.pw) p.map.plan.pw = r.pw;
    host.save(); if (edit && edit.pid === id) { edit.tab = 'plan'; editPanel(); go(id, { flat: true }); }
    host.toast(r.pw ? (r.scale ? `התכנית הונחה בקנה מידה 1:${r.scale}, כפי שכתוב בה` : 'התכנית הונחה בקנה מידה 1:500. אפשר לשנות בצד') : 'התכנית הונחה. קבעו את הרוחב שלה או יישרו לפי 2 נקודות');
  }
  // Adds a floor, or changes the image of the open one (swap).
  async function pickInner(swap) {
    const id = edit.pid, r = await host.pickPlan(proj(id), true), p = proj(id);
    if (!r || !p || !at(p)) return;
    const all = floors(p), old = swap ? floorOf(p) : null, top = all[all.length - 1], near = old || top, m = p.map.model, v = m && models.get(modelKey(m));
    const same = near && Math.abs(near.ih / near.iw - r.ih / r.iw) < 0.02; // the same sheet, so the same place
    const w = same ? near.w : r.pw ? r.pw * (r.scale || 100) : near ? near.w : v && v.size ? Math.max(1, v.size[0] * (m.s || 1)) : 30;
    const from = near || (m && { c: m.c, rot: m.rot }) || p.map.plan || { c: at(p), rot: 0 };
    const f = { id: old ? old.id : 'f' + Date.now().toString(36), name: old ? old.name : all.length ? 'קומה ' + all.length : 'קומת קרקע', img: r.img, iw: r.iw, ih: r.ih, c: from.c.slice(), w, rot: from.rot || 0, alt: old ? old.alt : top ? round((top.alt || 0) + 3.2, 2) : 0 };
    if (r.pw) f.pw = r.pw; if (old && old.clear) f.clear = true;
    p.map.inner = (p.map.inner || []).filter((x) => x.id !== f.id).concat([f]);
    host.save(); setActive(id); floor = f.id;
    if (edit && edit.pid === id) { edit.tab = 'inner'; edit.on = ''; editPanel(); go(id, { flat: true }); } else { overlays(); bar(); }
    host.toast(same ? 'התכנית הונחה באותו מקום של הקומה הקודמת' : r.scale ? `התכנית הונחה בקנה מידה 1:${r.scale}, כפי שכתוב בה` : 'התכנית הונחה. קבעו את הרוחב שלה או יישרו לפי 2 נקודות');
  }
  async function pickModel() {
    const id = edit.pid, r = await host.pickModel(proj(id), MODEL_EXT); const p = proj(id);
    if (!r || !p || !at(p)) return;
    const old = p.map.model, m = { id: r.id, name: r.name, ext: r.ext, c: old ? old.c : p.map.plan ? p.map.plan.c : at(p), rot: old ? old.rot : 0, s: 1, alt: 0 };
    if (r.ext === 'stl') m.z = true; // drawn with Z as the height
    p.map.model = m; host.save(); // saved before it is read: a sync that comes meanwhile puts back what was saved
    if (edit && edit.pid === id) { edit.tab = 'model'; edit.on = ''; editPanel(); }
    await needModel(m);
    const v = models.get(modelKey(m)), q = proj(id), now = q && q.map && q.map.model;
    if (v && v.size && now && now.id === m.id) now.s = guessScale(v.size);
    host.save(); if (edit && edit.pid === id) { editPanel(); go(id); }
    if (v && !v.err) host.toast('המודל הוצב על השטח');
  }

  // ---------- Clicks ----------
  function onClick(e) {
    const b = e.target.closest('button'); if (!b || !root.contains(b)) return;
    const d = b.dataset, p = active && proj(active);
    if (d.base) { base = d.base; setBase(); return; }
    if (d.go) { pickProject(d.go); return; }
    if (d.by) { by = d.by; try { localStorage.setItem('femy-map-by', by); } catch (x) { /* private window */ } drawSide(); return; }
    if (d.fold) { if (folded.has(d.fold)) folded.delete(d.fold); else folded.add(d.fold); drawSide(); return; }
    if (d.floor !== undefined) { if (edit) { stopAlign(); edit.on = ''; openFloor(d.floor); editPanel(); } else openFloor(d.floor); return; }
    if (d.kind && p) { kind = kind === d.kind ? '' : d.kind; if (kind) readInfo(p); bar(); return; }
    if (d.view && p) { const s = host.sheets(p.id).find((x) => x.id === d.view), i = info.get(d.view) || {}; if (s) host.openSheet(s, i); return; }
    if (d.lay !== undefined && p) { const s = d.lay && host.sheets(p.id).find((x) => x.id === d.lay); laySheet(s && s !== sheet ? s : null); return; }
    if (d.whole !== undefined) { whole = !!d.whole; overlays(); bar(); return; }
    if (d.level !== undefined) { pip.level = d.level; drawPip(); return; }
    if (d.tab && edit) { stopAlign(); edit.tab = d.tab; if (d.tab === 'inner') pickFloor(proj(edit.pid)); else floor = ''; drawPins(); editPanel(); overlays(); return; }
    if (d.show && p) { const o = p.map[d.show]; if (o.hide) delete o.hide; else o.hide = true; host.save(); bar(); overlays(); return; }
    if (d.del && edit) {
      const q = proj(edit.pid); if (!confirm(d.del === 'inner' ? 'להסיר את תכנית הקומה?' : d.del === 'plan' ? 'להסיר את התכנית מהמפה?' : 'להסיר את המודל מהמפה? הקובץ עצמו יישאר ב-Drive.')) return;
      stopAlign();
      if (d.del === 'inner') { q.map.inner = q.map.inner.filter((f) => f.id !== floor); if (!q.map.inner.length) delete q.map.inner; pickFloor(q); edit.on = ''; } else delete q.map[d.del];
      host.save(); drawSide(); editPanel(); overlays(); return;
    }
    switch (d.f) {
      case 'side': toggleSide(); break;
      case 'unplace': stopPlacing(); near(); break;
      case 'israel': endWalk(); stopEdit(); stopPlacing(); if (ready) { setActive(''); bar(); drawSide(); map.fitBounds(ISRAEL, { padding: 12, pitch: d3 ? 30 : 0, bearing: 0, animate: !calm() }); } break;
      case 'me': findMe(); break;
      case 'close': close(); break;
      case 'd3': if (ready) toggle3d(); break;
      case 'walk': startWalk(); break;
      case 'trees': toggleTrees(); break;
      case 'pipbig': pip.big = !pip.big; drawPip(); break;
      case 'pipshut': pip.shut = !pip.shut; drawPip(); break;
      case 'setfront': setFront(); break;
      case 'unwalk': endWalk(); near(); break;
      case 'edit': startEdit(active); break;
      case 'done': stopEdit(); near(); break;
      case 'open': if (p) { close(); host.open(p.id); } break;
      case 'align': startAlign(); break;
      case 'unalign': stopAlign(); break;
      case 'pickplan': stopAlign(); pickPlan(); break;
      case 'pickmodel': pickModel(); break;
      case 'addfloor': stopAlign(); pickInner(false); break;
      case 'swapfloor': stopAlign(); pickInner(true); break;
      case 'allfloors': { const o = target(); if (!o) break; floors(proj(edit.pid)).forEach((f) => { f.c = o.c.slice(); f.w = o.w; f.rot = o.rot; }); host.save(); host.toast('כל הקומות הונחו באותו מקום'); break; }
      case 'replace': startPlacing(edit.pid); break;
      case 'retry': { const q = proj(edit ? edit.pid : active); if (q && q.map.model) { models.delete(modelKey(q.map.model)); needModel(q.map.model); bar(); if (edit) editPanel(); } break; }
      default:
    }
  }

  window.FemyMap = {
    init(h) { host = h; },
    // Puts the map on the screen, or draws it again after the data changed. id: comes to this project, or starts
    // marking it when it is not on the map yet. tab: opens this part of it for editing.
    show(id, tab) {
      const first = !root; if (first) { build(); walkEvents(); }
      shown = host.projects();
      if (!root.isConnected) { document.body.appendChild(root); document.documentElement.classList.add('fm-lock'); if (map) map.resize(); host.layers(); if (first ? wide() : !wide()) toggleSide(first && wide()); }
      drawSide();
      if (!map && !libP) start();
      if (ready) {
        if (active && !proj(active)) { endWalk(); stopEdit(); setActive(''); }
        if (edit && !(proj(edit.pid) && at(proj(edit.pid)))) stopEdit();
        if (placing && !proj(placing)) stopPlacing();
        drawPins(); bar(); overlays(); if (edit) editPanel();
      }
      if (id) whenReady(() => { if (!at(proj(id))) { pickProject(id); editAfter = tab || ''; } else if (tab) startEdit(id, tab); else { stopPlacing(); stopEdit(); go(id); } });
    },
    // all: also from the middle of a walk, which otherwise only ends.
    isFull, exitFull(all) { if (walk && !all) { endWalk(); near(); return; } close(); }, el: () => root, parsePlace, fromItm,
  };
})();
