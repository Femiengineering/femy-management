/* The projects map (window.FemyMap): a map of Israel over the whole screen, opened by a button.
 *
 * Every project can be marked on the map (p.map.lng / lat), and can have its siting plan laid on the ground
 * (p.map.plan) and a 3D model standing on it (p.map.model). Both show when the map comes close to the project.
 * The map moves, tilts and turns freely; "walk" puts the camera at eye height, to move inside the project.
 *
 *   p.map = { lng, lat,
 *     plan:  { img (photo id), iw, ih (pixels), name, c: [lng, lat] (its center), w (width on the ground, meters),
 *              rot (degrees, clockwise), op (0..1), clear (white is see-through), pw (width on paper, meters), hide },
 *     model: { id (Drive file, or "local-..."), name, ext, c: [lng, lat], rot, s (scale), alt (meters), z (Z is up), hide } }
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
  function dropModel(m) {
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
  let base = 'auto';          // 'auto' (a map from afar, a satellite photo from near), 'map', 'sat'
  let d3 = true;              // the shape of the land and the buildings stand up
  let placing = '';           // the project that is being marked
  let edit = null;            // { pid, tab, marks: [] }
  let align = null;           // the two-point alignment: { pid, step, a, A, b }
  let walk = null;            // { lng, lat, alt, bearing, pitch, keys }
  const plans = new Map();    // project id -> { sig, url, busy }
  const models = new Map();   // model key -> { obj, base, size, busy, err }
  const $ = (s) => root.querySelector(s);
  const esc = (s) => host.esc(s);
  const proj = (id) => host.project(id);
  const at = (p) => (p && p.map && isFinite(p.map.lng) && isFinite(p.map.lat) && p.map.lng != null ? [p.map.lng, p.map.lat] : null);
  const modelKey = (m) => m.id + (m.z ? '|z' : '');
  const isFull = () => !!root && root.isConnected;

  function build() {
    root = document.createElement('section');
    root.className = 'fmap'; root.setAttribute('aria-label', 'מפת הפרויקטים');
    root.innerHTML = `<div class="fm-map" dir="ltr"></div>
      <div class="fm-top"><button type="button" class="fm-b pri" data-f="place">📍 סימון פרויקט</button><span class="fm-seg"><button type="button" data-base="map">מפה</button><button type="button" data-base="sat">לוויין</button></span><button type="button" class="fm-b tg on" data-f="d3" aria-pressed="true" title="תבליט השטח והבניינים בתלת מימד">3D</button><span class="fm-sp"></span><button type="button" class="fm-b" data-f="israel" title="חזרה למפת כל הארץ">🇮🇱 כל הארץ</button><button type="button" class="fm-b" data-f="close">✕ סגירה</button></div>
      <div class="fm-list" hidden></div>
      <div class="fm-msg" hidden></div>
      <div class="fm-edit" hidden></div>
      <div class="fm-bar" hidden></div>
      <div class="fm-walk" hidden>
        <div class="fm-pad" dir="ltr"><button type="button" data-k="up" aria-label="קדימה">▲</button><button type="button" data-k="left" aria-label="שמאלה">◀</button><button type="button" data-k="down" aria-label="אחורה">▼</button><button type="button" data-k="right" aria-label="ימינה">▶</button></div>
        <div class="fm-alt"><button type="button" data-k="rise" aria-label="עלייה">⬆</button><output></output><button type="button" data-k="sink" aria-label="ירידה">⬇</button></div>
        <button type="button" class="fm-b pri" data-f="unwalk">✕ סיום הליכה</button></div>
      <div class="fm-load">טוען את המפה...</div>`;
    root.addEventListener('click', onClick);
  }
  // Takes the map off the screen. It keeps its place for the next time.
  function close() {
    if (!isFull()) return;
    goLater = null; endWalk(); stopPlacing(); stopEdit(); toggleList(false);
    root.remove(); document.documentElement.classList.remove('fm-lock');
    host.layers();
  }

  async function start() {
    try {
      await loadLib();
      map = new L.Map({
        container: $('.fm-map'), bounds: ISRAEL, fitBoundsOptions: { padding: 12 }, pitch: 30,
        minZoom: 5.5, maxZoom: 23, maxPitch: 80, maxBounds: [[28, 26.5], [42, 36.5]], renderWorldCopies: false, attributionControl: false,
        canvasContextAttributes: { antialias: true },
        locale: {
          'NavigationControl.ZoomIn': 'התקרבות', 'NavigationControl.ZoomOut': 'התרחקות', 'NavigationControl.ResetBearing': 'גרירה: סיבוב והטיה. לחיצה: חזרה לצפון', 'AttributionControl.ToggleAttribution': 'מקורות המפה', 'Map.Title': 'מפת הפרויקטים',
        },
        style: {
          version: 8,
          sky: { 'sky-color': '#8dbbe4', 'horizon-color': '#dce8f1', 'sky-horizon-blend': 0.7 },
          sources: {
            osm: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>' },
            // blankTile=false: where there is no closer photo, the last one there is stays (and not a grey "no data" tile).
            sat: { type: 'raster', tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?blankTile=false'], tileSize: 256, maxzoom: 19, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics' },
            dem: { type: 'raster-dem', tiles: [DEM], encoding: 'terrarium', tileSize: 256, maxzoom: 14, attribution: '<a href="https://registry.opendata.aws/terrain-tiles/" target="_blank" rel="noopener">Terrain Tiles</a>' },
            shade: { type: 'raster-dem', tiles: [DEM], encoding: 'terrarium', tileSize: 256, maxzoom: 14 },
            bld: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
          },
          terrain: { source: 'dem', exaggeration: 1 },
          layers: [
            { id: 'bg', type: 'background', paint: { 'background-color': '#dfe6ea' } },
            { id: 'osm', type: 'raster', source: 'osm' },
            { id: 'shade', type: 'hillshade', source: 'shade', paint: { 'hillshade-exaggeration': 0.35 } },
            { id: 'sat', type: 'raster', source: 'sat', layout: { visibility: 'none' } },
            { id: 'bld', type: 'fill-extrusion', source: 'bld', 'source-layer': 'building', minzoom: 14.5, filter: BLD, paint: { 'fill-extrusion-color': '#e9e4da', 'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 5], 'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0], 'fill-extrusion-opacity': 0.88 } },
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
    map.on('moveend', () => { map._elevationFreeze = false; map.triggerRepaint(); if (!walk) near(); drawPins(); });
    map.on('zoom', setBase);
    map.on('click', (e) => mapClick([e.lngLat.lng, e.lngLat.lat]));
    map.once('style.load', () => {
      ready = true; $('.fm-load').hidden = true; setBase();
      map.addLayer(modelLayer());
      drawPins(); near();
      if (goLater) { const g = goLater; goLater = null; g(); }
    });
  }
  const DEM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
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
  // Where a plan or a model lies, the buildings that stand there today are not drawn.
  let bldSig = '', bldT = null;
  function clearSite(list) {
    const boxes = [];
    list.forEach((p) => {
      const m = p.map, v = m.model && !m.model.hide && models.get(modelKey(m.model));
      if (m.plan && !m.plan.hide) boxes.push(corners(m.plan));
      if (v && v.size) { const s = m.model.s || 1, w = v.size[0] * s / 2, h = v.size[2] * s / 2; boxes.push([[-w, h], [w, h], [w, -h], [-w, -h]].map(([x, y]) => local(m.model.c, m.model.rot || 0, x, y))); }
    });
    const sig = JSON.stringify(boxes); if (sig === bldSig) return; bldSig = sig;
    clearTimeout(bldT);
    bldT = setTimeout(() => map.setFilter('bld', ['all', BLD].concat(boxes.map((b) => ['>', ['distance', { type: 'Polygon', coordinates: [b.concat([b[0]])] }], 0]))), 250);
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
  // Pins that would cover each other from afar become one circle with their number; clicking it comes closer.
  function drawPins() {
    if (!ready) return;
    markers.forEach((m) => m.remove()); markers = [];
    if (walk) return;
    const list = shown.filter(at).map((p) => ({ p, c: at(p), xy: map.project(at(p)) }));
    const act = active && proj(active);
    if (act && at(act) && !list.some((x) => x.p === act)) list.push({ p: act, c: at(act), xy: map.project(at(act)) });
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

  // ---------- Coming to a project ----------
  // What of the project is on the ground: the corners of its plan, the reach of its model, and the pin.
  function reach(p) {
    const b = new L.LngLatBounds(), m = p.map; b.extend(at(p));
    if (m.plan && !m.plan.hide) corners(m.plan).forEach((c) => b.extend(c));
    if (m.model && !m.model.hide) {
      const o = models.get(modelKey(m.model)), r = (o && o.size ? Math.hypot(o.size[0], o.size[2]) / 2 : 30) * (m.model.s || 1);
      [[-r, -r], [r, r]].forEach(([x, y]) => b.extend(move(m.model.c, x, y)));
    }
    return b;
  }
  function go(id, opts) {
    const p = proj(id), c = at(p); if (!c) return;
    endWalk(); active = id;
    const has3 = p.map.model && !p.map.model.hide, any = has3 || (p.map.plan && !p.map.plan.hide);
    const flat = opts && opts.flat;
    const pad = { top: 80, bottom: 110, left: 40, right: edit && root.clientWidth > 700 ? 340 : 40 };
    const cam = any && map.cameraForBounds(reach(p), { padding: pad, maxZoom: 19.5 });
    map.flyTo(Object.assign({ center: c, zoom: 17 }, cam ? { center: cam.center, zoom: cam.zoom } : {}, { pitch: flat || !d3 && !has3 ? 0 : has3 ? 60 : 50, bearing: flat ? 0 : has3 ? -20 : 0, animate: !calm(), speed: 1.6, maxDuration: 3500 }));
    drawPins(); bar(); overlays();
  }
  // The project the map came close to becomes the active one.
  function near() {
    if (!ready || edit || placing) { overlays(); return; }
    if (map.getZoom() < NEAR) active = '';
    else {
      const c = map.getCenter(); let best = '', bd = 1200;
      const act = active && proj(active);
      (act && !shown.includes(act) ? shown.concat([act]) : shown).filter(at).forEach((p) => { const d = Math.hypot(...metersBetween([c.lng, c.lat], at(p))); if (d < bd) { bd = d; best = p.id; } });
      active = best;
    }
    bar(); overlays();
  }

  // The strip of the project the map is at.
  function bar() {
    const el = $('.fm-bar'), p = active && proj(active);
    if (!p || !at(p) || walk || placing || edit) { el.hidden = true; return; }
    const m = p.map, st = host.status(p);
    const mo = m.model && models.get(modelKey(m.model));
    const tgl = (k, label) => (m[k] ? `<button type="button" class="fm-b tg${m[k].hide ? '' : ' on'}" data-show="${k}" aria-pressed="${!m[k].hide}">${label}</button>` : '');
    const html = `<div class="fm-name"><b>${esc(p.name)}</b><small>${esc([p.client, st.label].filter(Boolean).join(' · '))}</small></div>
      <div class="fm-acts">${tgl('plan', '📐 תכנית')}${tgl('model', '🏢 תלת מימד')}
        ${m.plan && !m.plan.hide ? `<label class="fm-op" title="שקיפות התכנית">שקיפות<input type="range" min="0.1" max="1" step="0.05" value="${m.plan.op || 0.85}" data-op></label>` : ''}
        <button type="button" class="fm-b" data-f="walk" title="הליכה בגובה העיניים בתוך הפרויקט">🚶 הליכה</button>
        <button type="button" class="fm-b" data-f="edit">✏️ ${m.plan || m.model ? 'עריכה' : 'הוספת תכנית / מודל'}</button>
        <button type="button" class="fm-b pri" data-f="open">לדף הפרויקט</button></div>
      ${mo && mo.busy ? '<div class="fm-note">טוען את המודל...</div>' : mo && mo.err ? `<div class="fm-note bad">המודל לא נטען: ${esc(mo.err)} <button type="button" class="fm-link" data-f="retry">ניסיון נוסף</button></div>` : ''}`;
    el.hidden = false;
    if (el.contains(document.activeElement) && document.activeElement.matches('[data-op]')) return; // its slider is being moved
    if (el._html === html) return; el._html = html; el.innerHTML = html;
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
      if (!at(p) || !(p.map.plan || p.map.model) || want.has(p)) return;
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
    clearSite(want);
    standing = Array.from(want).filter((p) => p.map.model && !p.map.model.hide).map((p) => p.map.model);
    // A model that is not in view stays a while; beyond four, the memory is freed.
    if (models.size > 4) models.forEach((v, k) => { if (!v.busy && !standing.some((m) => modelKey(m) === k)) { dropModel(v); models.delete(k); } });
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
  let standing = []; // the models drawn now
  function needModel(m) {
    const k = modelKey(m); let v = models.get(k);
    if (v) return v.promise;
    v = { busy: true }; models.set(k, v);
    v.promise = (async () => {
      const buf = await host.modelFile(m);
      v.obj = await readModel(buf, m.ext); Object.assign(v, standModel(v.obj, m.z));
    })().then(() => { v.busy = false; }, (e) => { console.warn('model', e); v.busy = false; v.err = (e && e.message) || 'שגיאה'; })
      .then(() => { overlays(); bar(); if (edit) editPanel(); });
    return v.promise;
  }
  function modelLayer() {
    let ren = null, scene = null, cam = null;
    return {
      id: 'models', type: 'custom', renderingMode: '3d',
      render(gl, args) {
        const list = standing.map((m) => [m, models.get(modelKey(m))]).filter(([, v]) => v && v.base);
        if (!list.length || !T3) return;
        const t = T3;
        if (!ren) {
          ren = new t.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true }); ren.autoClear = false;
          scene = new t.Scene(); cam = new t.Camera();
          scene.add(new t.HemisphereLight(0xffffff, 0x9a9488, 1.7));
          const sun = new t.DirectionalLight(0xffffff, 1.6); sun.position.set(-60, 100, 70); scene.add(sun); // the sun is in the south
        }
        const view = new t.Matrix4().fromArray(args.defaultProjectionData.mainMatrix);
        ren.resetState();
        list.forEach(([m, v]) => {
          const o = L.MercatorCoordinate.fromLngLat(m.c, land(m.c) + (m.alt || 0)), s = o.meterInMercatorCoordinateUnits() * (m.s || 1);
          cam.projectionMatrix = view.clone().multiply(new t.Matrix4().makeTranslation(o.x, o.y, o.z)).multiply(new t.Matrix4().makeScale(s, -s, s))
            .multiply(new t.Matrix4().makeRotationX(Math.PI / 2)).multiply(new t.Matrix4().makeRotationY(-rad(m.rot || 0)));
          cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
          scene.add(v.base); ren.render(scene, cam); scene.remove(v.base);
        });
        ren.resetState();
      },
    };
  }

  // ---------- Walking inside the project ----------
  function startWalk() {
    const p = proj(active); if (!p || !at(p)) return;
    stopEdit();
    // It starts a little south of the project, looking at it.
    const m = p.map, mo = m.model && !m.model.hide && models.get(modelKey(m.model)), c = mo && mo.size ? m.model.c : m.plan && !m.plan.hide ? m.plan.c : at(p);
    const back = mo && mo.size ? Math.hypot(mo.size[0], mo.size[2]) / 2 * (m.model.s || 1) + clamp(mo.size[1] * (m.model.s || 1) * 1.2, 8, 60) : 25;
    map.stop();
    const s = local(c, 0, 0, -back);
    walk = { lng: s[0], lat: s[1], alt: 1.7, ground: (mo && mo.size && m.model.alt) || 0, bearing: 0, pitch: 88, keys: new Set(), last: 0 };
    ['dragPan', 'dragRotate', 'scrollZoom', 'touchZoomRotate', 'touchPitch', 'doubleClickZoom', 'keyboard', 'boxZoom'].forEach((h) => map[h].disable());
    map.setMaxPitch(130); map.setMaxZoom(26); map.setCenterClampedToGround(false);
    setLand(); root.classList.add('walking'); $('.fm-walk').hidden = false;
    drawPins(); bar(); look();
    msg(matchMedia('(pointer: coarse)').matches ? 'החצים להליכה, גרירה על המסך להסתכלות, ⬆ ⬇ לשינוי גובה' : 'חצים או WASD להליכה, גרירה בעכבר להסתכלות, גלגלת לקדימה ואחורה, Q / E לשינוי גובה', 6000);
  }
  const AHEAD = 20;
  function look() {
    walk.pitch = clamp(walk.pitch, 20, 125); walk.alt = clamp(walk.alt, 0.5, 300);
    // The map is set by the point it looks at: here, always AHEAD meters in front of the eyes (also above the ground).
    const t = map.transform, up = -Math.cos(rad(walk.pitch)) * AHEAD, h = walk.alt + walk.ground;
    const c = local([walk.lng, walk.lat], walk.bearing, 0, Math.sin(rad(walk.pitch)) * AHEAD), px = t.cameraToCenterDistance / AHEAD; // pixels in a meter
    map.jumpTo({ center: c, elevation: h + up, zoom: Math.log2(px * 40075016.686 * Math.cos(rad(c[1])) / 512), bearing: walk.bearing, pitch: walk.pitch });
    map.transform.overrideNearFarZ(0.25 * px, 2500 * px); // walls right in front of the eyes are not cut
    map.triggerRepaint();
    $('.fm-walk output').textContent = 'גובה ' + round(walk.alt, 1) + ' מ׳';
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
    root.classList.remove('walking'); $('.fm-walk').hidden = true; msg('');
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
  function toggleList(open) {
    const el = $('.fm-list'); el.hidden = open === undefined ? !el.hidden : !open; if (el.hidden) return;
    const draw = (q) => {
      const all = host.projects().filter((p) => !q || [p.name, p.client, p.location].join(' ').toLowerCase().includes(q));
      const row = (p) => `<button type="button" data-pick="${esc(p.id)}"><b>${esc(p.name)}</b><small>${esc([p.client, p.location].filter(Boolean).join(' · '))}</small></button>`;
      const no = all.filter((p) => !at(p)), yes = all.filter(at);
      el.querySelector('.fm-items').innerHTML = (no.length ? `<h4>עוד לא על המפה (${no.length})</h4>${no.map(row).join('')}` : '') + (yes.length ? `<h4>על המפה (${yes.length})</h4>${yes.map(row).join('')}` : '') || '<div class="fm-none">לא נמצאו פרויקטים</div>';
    };
    el.innerHTML = '<input type="search" class="input" placeholder="איזה פרויקט?" aria-label="חיפוש פרויקט"><div class="fm-items"></div>'; draw('');
    const q = el.querySelector('input'); q.addEventListener('input', () => draw(q.value.trim().toLowerCase()));
    if (matchMedia('(pointer: fine)').matches) q.focus();
  }
  function startPlacing(id) {
    const p = proj(id); if (!p) return;
    endWalk(); stopEdit(); toggleList(false); placing = id; root.classList.add('placing'); bar();
    msg(`<b>לחצו על המפה במקום של "${esc(p.name)}"</b><form class="fm-find"><input class="input" type="search" placeholder="כתובת, נ״צ או קישור מ-Google Maps" aria-label="חיפוש מקום" value="${esc(at(p) ? '' : p.location || '')}"><button type="submit" class="fm-b pri">חיפוש</button><button type="button" class="fm-b" data-f="unplace">ביטול</button></form><small class="fm-found"></small>`);
    const f = $('.fm-find'); f.addEventListener('submit', (e) => { e.preventDefault(); find(f.querySelector('input').value, id); });
  }
  function stopPlacing() { if (!placing) return; placing = ''; root.classList.remove('placing'); msg(''); }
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
    if (old) ['plan', 'model'].forEach((k) => { const o = p.map[k]; if (o) { const d = metersBetween(old, o.c); o.c = move(c, d[0], d[1]); } });
    stopPlacing(); host.save(); go(id); host.toast(first ? 'הפרויקט סומן על המפה' : 'מיקום הפרויקט עודכן');
  }
  function mapClick(c) {
    if (walk) return;
    if (placing) { setPlace(placing, c); return; }
    if (align) alignClick(c);
  }

  // ---------- Setting the plan and the model ----------
  function startEdit(id, tab) {
    const p = proj(id); if (!p || !at(p)) return;
    endWalk(); stopPlacing(); active = id;
    edit = { pid: id, tab: tab || (edit && edit.pid === id && edit.tab) || (p.map.plan || !p.map.model ? 'plan' : 'model'), marks: [] };
    bar(); editPanel(); overlays(); go(id, { flat: edit.tab === 'plan' });
  }
  function stopEdit() {
    if (!edit) return;
    edit.marks.forEach((m) => m.remove()); edit = null; align = null; root.classList.remove('placing'); msg('');
    $('.fm-edit').hidden = true; $('.fm-edit').innerHTML = ''; bar(); overlays();
  }
  const num = (name, label, v, stepBy, unit) => `<label class="fm-f"><span>${label}</span><input class="input" type="number" name="${name}" step="${stepBy}" value="${v}" dir="ltr">${unit ? `<i>${unit}</i>` : ''}</label>`;
  function editPanel() {
    const p = edit && proj(edit.pid); if (!p || !p.map) return;
    const el = $('.fm-edit'), pl = p.map.plan, m = p.map.model, t = edit.tab;
    if (el.contains(document.activeElement) && document.activeElement.matches('input[type=number]')) { fillPanel(p); handles(); return; }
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
      <div class="fm-seg wide"><button type="button" data-tab="plan" class="${t === 'plan' ? 'on' : ''}">תכנית העמדה</button><button type="button" data-tab="model" class="${t === 'model' ? 'on' : ''}">מודל תלת מימד</button></div>
      ${body}<button type="button" class="fm-link" data-f="replace">📍 שינוי המיקום של הפרויקט</button>`;
    el.querySelectorAll('input').forEach((i) => { i.addEventListener('input', () => fromPanel(i)); i.addEventListener('change', () => { host.save(); fillPanel(proj(edit.pid)); }); });
    fillPanel(p); handles();
  }
  // The numbers in the panel follow what is dragged on the map.
  function fillPanel(p) {
    const el = $('.fm-edit'), pl = p.map.plan, m = p.map.model;
    const set = (n, v) => { const i = el.querySelector(`[name="${n}"]`); if (i && i !== document.activeElement) { if (i.type === 'checkbox') i.checked = !!v; else i.value = v; } };
    if (edit.tab === 'plan' && pl) { set('w', round(pl.w, 2)); set('rot', round(pl.rot || 0, 2)); set('op', pl.op || 0.85); set('clear', pl.clear); if (pl.pw) set('scale', Math.round(pl.w / pl.pw)); }
    if (edit.tab === 'model' && m) {
      set('rot', round(m.rot || 0, 2)); set('alt', m.alt || 0); set('s', round(m.s || 1, 5)); set('z', m.z);
      const v = models.get(modelKey(m)), s = m.s || 1;
      el.querySelector('.fm-size').textContent = v && v.size ? `מידות: ${round(v.size[0] * s, 1)} × ${round(v.size[2] * s, 1)} מ׳, גובה ${round(v.size[1] * s, 1)} מ׳` : '';
    }
  }
  function fromPanel(i) {
    const p = proj(edit.pid); if (!p) return;
    const o = p.map[edit.tab]; if (!o) return;
    const v = Number(i.value);
    if (i.name === 'clear' || i.name === 'z') o[i.name] = i.checked;
    else if (i.value === '' || !isFinite(v)) return;
    else if (i.name === 'w' || i.name === 's') { if (!(v > 0)) return; o[i.name] = v; }
    else if (i.name === 'scale') { if (!(v > 0)) return; o.w = v * o.pw; }
    else if (i.name === 'rot') o.rot = norm360(v);
    else o[i.name] = v;
    fillPanel(p); overlays(); handles();
  }
  // The two handles on the map: the middle moves, the corner turns (and, for a plan, sizes).
  function handleAt(kind, o) {
    if (kind === 'plan') return corners(o)[1];
    const v = models.get(modelKey(o)), r = Math.max(8, (v && v.size ? v.size[0] / 2 : 15) * (o.s || 1) + 6);
    return local(o.c, o.rot || 0, r, 0);
  }
  function handles() {
    if (!edit) return;
    const p = proj(edit.pid), o = p && p.map[edit.tab];
    if (!o || align) { edit.marks.forEach((m) => m.remove()); edit.marks = []; edit.on = ''; return; }
    if (edit.on !== edit.tab) {
      edit.marks.forEach((m) => m.remove()); edit.on = edit.tab;
      const kind = edit.tab;
      const mk = (cls, txt, title, fn) => {
        const el = document.createElement('div'); el.className = 'fm-h ' + cls; el.textContent = txt; el.title = title;
        const m = new L.Marker({ element: el, draggable: true, anchor: 'center' }).setLngLat([0, 0]).addTo(map);
        const cur = () => { const q = edit && proj(edit.pid); return q && q.map[kind]; };
        m.on('drag', () => { const x = cur(); if (!x) return; const c = m.getLngLat(); fn(x, [c.lng, c.lat]); edit.marks.forEach((k, n) => { if (k !== m) k.setLngLat(n ? handleAt(kind, x) : x.c); }); fillPanel(proj(edit.pid)); overlays(); });
        m.on('dragend', () => { host.save(); handles(); });
        return m;
      };
      edit.marks = [
        mk('mv', '✥', 'גרירה: הזזה', (x, c) => { x.c = c; }),
        mk('rt', '⟳', kind === 'plan' ? 'גרירה: סיבוב והגדלה' : 'גרירה: סיבוב', (x, c) => {
          const [e, n] = metersBetween(x.c, c), dir = deg(Math.atan2(e, n)); // clockwise from the north
          if (kind === 'plan') { const r = x.ih / x.iw; x.w = Math.max(1, 2 * Math.hypot(e, n) / Math.sqrt(1 + r * r)); x.rot = norm360(dir - deg(Math.atan2(1, r))); }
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
    const [a, A, b, B] = align.pts, pl = proj(edit.pid).map.plan;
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
  async function pickModel() {
    const id = edit.pid, r = await host.pickModel(proj(id), MODEL_EXT); const p = proj(id);
    if (!r || !p || !at(p)) return;
    const old = p.map.model, m = { id: r.id, name: r.name, ext: r.ext, c: old ? old.c : p.map.plan ? p.map.plan.c : at(p), rot: old ? old.rot : 0, s: 1, alt: 0 };
    if (r.ext === 'stl') m.z = true; // drawn with Z as the height
    p.map.model = m;
    if (edit && edit.pid === id) { edit.tab = 'model'; edit.on = ''; editPanel(); }
    await needModel(m);
    const v = models.get(modelKey(m)); if (v && v.size) m.s = guessScale(v.size);
    host.save(); if (edit && edit.pid === id) { editPanel(); go(id); }
    if (v && !v.err) host.toast('המודל הוצב על השטח');
  }

  // ---------- Clicks ----------
  function onClick(e) {
    const b = e.target.closest('button'); if (!b || !root.contains(b)) return;
    const d = b.dataset, p = active && proj(active);
    if (d.base) { base = d.base; setBase(); return; }
    if (d.pick) { startPlacing(d.pick); return; }
    if (d.tab && edit) { stopAlign(); edit.tab = d.tab; editPanel(); overlays(); return; }
    if (d.show && p) { const o = p.map[d.show]; if (o.hide) delete o.hide; else o.hide = true; host.save(); bar(); overlays(); return; }
    if (d.del && edit) {
      const q = proj(edit.pid); if (!confirm(d.del === 'plan' ? 'להסיר את התכנית מהמפה?' : 'להסיר את המודל מהמפה? הקובץ עצמו יישאר ב-Drive.')) return;
      stopAlign(); delete q.map[d.del]; host.save(); editPanel(); overlays(); return;
    }
    switch (d.f) {
      case 'place': if (ready) { stopPlacing(); toggleList(); } break;
      case 'unplace': stopPlacing(); near(); break;
      case 'israel': endWalk(); stopEdit(); stopPlacing(); if (ready) { active = ''; bar(); map.fitBounds(ISRAEL, { padding: 12, pitch: d3 ? 30 : 0, bearing: 0, animate: !calm() }); } break;
      case 'close': close(); break;
      case 'd3': if (ready) toggle3d(); break;
      case 'walk': startWalk(); break;
      case 'unwalk': endWalk(); near(); break;
      case 'edit': startEdit(active); break;
      case 'done': stopEdit(); near(); break;
      case 'open': if (p) { close(); host.open(p.id); } break;
      case 'align': startAlign(); break;
      case 'unalign': stopAlign(); break;
      case 'pickplan': stopAlign(); pickPlan(); break;
      case 'pickmodel': pickModel(); break;
      case 'replace': startPlacing(edit.pid); break;
      case 'retry': { const q = proj(edit ? edit.pid : active); if (q && q.map.model) { models.delete(modelKey(q.map.model)); needModel(q.map.model); bar(); if (edit) editPanel(); } break; }
      default:
    }
  }

  window.FemyMap = {
    init(h) { host = h; },
    // Puts the map on the screen, or draws it again after the data changed. id: comes to this project, or starts
    // marking it when it is not on the map yet.
    show(id) {
      if (!root) { build(); walkEvents(); }
      shown = host.projects();
      if (!root.isConnected) { document.body.appendChild(root); document.documentElement.classList.add('fm-lock'); if (map) map.resize(); host.layers(); }
      if (!map && !libP) start();
      if (ready) {
        if (active && !proj(active)) { endWalk(); stopEdit(); active = ''; }
        if (edit && !(proj(edit.pid) && at(proj(edit.pid)))) stopEdit();
        if (placing && !proj(placing)) stopPlacing();
        drawPins(); bar(); overlays(); if (edit) editPanel();
      }
      if (id) whenReady(() => { if (at(proj(id))) go(id); else startPlacing(id); });
    },
    // all: also from the middle of a walk, which otherwise only ends.
    isFull, exitFull(all) { if (walk && !all) { endWalk(); near(); return; } close(); }, el: () => root, parsePlace, fromItm,
  };
})();
