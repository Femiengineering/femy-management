// Service worker: lets the app open without a network connection.
const CACHE = 'femy-v171';
const ASSETS = [
  './',
  './firebase-config.js',
  './users-auth.json',
  './cloud.js',
  './google-config.js',
  './google.js',
  './mail-search.js',
  './sheet-sync.js',
  './task-share.js',
  './client-doc.js',
  './live-edit.js',
  './drive-protocols.js',
  './ledger-xlsx.js',
  './gantt-file.js',
  './photo-markup.js',
  './file-text.js',
  './file-fill.js',
  './proj-map.js',
  './accounts/consultant-accounts.json',
  './protocols/drive-protocols.json',
  './projects/drive-projects.json',
  './manifest.webmanifest',
  './docs/logo.png',
  './docs/letterhead.jpg',
  './docs/blank-template.docx',
  './vendor/jszip.min.js',
  './vendor/pdf-lib/pdf-lib.min.js',
  './favicon.ico',
  './icons/favicon-32.png',
  './icons/favicon-64.png',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== 'femy-doc-pictures').map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Network first, so updates show up right away; fall back to the cache offline.
// Besides the site itself, only the Firebase library files are cached. Everything
// else (sign-in, database, Drive, Claude) goes straight to the network.
const FIREBASE_SDK = 'https://www.gstatic.com/firebasejs/';
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = e.request.url;
  const own = new URL(url).origin === location.origin;
  if (!own && !url.startsWith(FIREBASE_SDK)) return;
  // The site's own files skip the browser's HTTP cache, so a new
  // version shows on the next load.
  e.respondWith(
    (own ? fetch(url, { cache: 'no-cache', credentials: 'same-origin' }) : fetch(e.request))
      .then((got) => {
        // The host sends /index.html to /, and a browser refuses a redirected answer to a page load: keep and return a plain copy.
        const res = own && got.redirected ? new Response(got.body, { status: got.status, statusText: got.statusText, headers: got.headers }) : got;
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || (own && e.request.mode === 'navigate' ? caches.match('./') : Response.error())))
  );
});
