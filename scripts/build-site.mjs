// Builds dist/ for the company's hosting (docs/HOSTING-SETUP.md):
//   public/   the web root: only the gate (portal/public), which asks for a user name and a password
//   site/     what the site needs; the gate serves it after sign-in
//   private/  the sign-in page and the users (from users-auth.json); the server adds secret.key and attempts.json there
// The server code, the setup guides, the user list and the rest of the repository are never copied.
// A new file that the site loads must be added here (and to ASSETS in sw.js, to work offline).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), out = path.join(root, 'dist'), dist = path.join(out, 'site');
fs.rmSync(out, { recursive: true, force: true });
const files = [
  'index.html', 'manifest.webmanifest', 'favicon.ico',
  ...fs.readdirSync(root).filter((f) => f.endsWith('.js')),
  'accounts/consultant-accounts.json', 'projects/drive-projects.json', 'protocols/drive-protocols.json',
  'docs/logo.png', 'docs/letterhead.jpg', 'docs/blank-template.docx',
  'icons', 'vendor',
];
for (const f of files) fs.cpSync(path.join(root, f), path.join(dist, f), { recursive: true });
fs.cpSync(path.join(root, 'portal/public'), path.join(out, 'public'), { recursive: true });
fs.mkdirSync(path.join(out, 'private'));
fs.copyFileSync(path.join(root, 'portal/login.html'), path.join(out, 'private/login.html'));
// As PHP, so that even a misplaced folder shows an empty page and not the list.
const users = Buffer.from(fs.readFileSync(path.join(root, 'users-auth.json'))).toString('base64');
fs.writeFileSync(path.join(out, 'private/users.php'), `<?php return json_decode(base64_decode('${users}'), true);\n`);
// A second lock, in case these folders end up under some web root.
for (const d of ['site', 'private']) fs.writeFileSync(path.join(out, d, '.htaccess'), 'Require all denied\n');
// Every file the service worker keeps for offline use must be there: one missing file stops its installation.
const assets = /const ASSETS = \[([\s\S]*?)\];/.exec(fs.readFileSync(path.join(root, 'sw.js'), 'utf8'))[1];
const missing = [...assets.matchAll(/'\.\/([^']+)'/g)].map((m) => m[1]).filter((f) => !fs.existsSync(path.join(dist, f)));
if (missing.length) { console.error('missing in dist: ' + missing.join(', ')); process.exit(1); }
console.log('dist/ is ready');
