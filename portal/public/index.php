<?php
// The portal's gate: nothing but the sign-in page (and the logo, icons and manifest it needs) is served without a session.
// ../site holds the site's files and ../private the user list and the session key; neither is under the web root.
declare(strict_types=1);
ini_set('display_errors', '0');

const COOKIE = '__Host-femy';
const DAYS = 30;
const MAX_FAILS = 10;      // wrong passwords from one address
const FAIL_WINDOW = 600;   // seconds
const OPEN = '~^/(favicon\.ico|manifest\.webmanifest|docs/logo\.png|icons/[\w-]+\.(png|svg))$~D';
const TYPES = ['html' => 'text/html; charset=utf-8', 'js' => 'text/javascript; charset=utf-8', 'mjs' => 'text/javascript; charset=utf-8', 'css' => 'text/css; charset=utf-8',
    'json' => 'application/json', 'webmanifest' => 'application/manifest+json', 'svg' => 'image/svg+xml', 'txt' => 'text/plain; charset=utf-8', 'png' => 'image/png', 'jpg' => 'image/jpeg',
    'ico' => 'image/x-icon', 'wasm' => 'application/wasm', 'ttf' => 'font/ttf', 'woff' => 'font/woff', 'woff2' => 'font/woff2', 'pdf' => 'application/pdf',
    'docx' => 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'];
$SITE = realpath(__DIR__ . '/../site');
$PRIVATE = __DIR__ . '/../private';

function heads(string $cache): void {
    header('Cache-Control: ' . $cache);
    header('X-LiteSpeed-Cache-Control: no-cache');
    header('X-Robots-Tag: noindex');
    header('X-Content-Type-Options: nosniff');
    header('Referrer-Policy: same-origin');
    header('Strict-Transport-Security: max-age=31536000');
}
function json(int $status, array $body): never {
    http_response_code($status);
    heads('no-store');
    header('Content-Type: application/json');
    echo json_encode($body, JSON_UNESCAPED_UNICODE);
    exit;
}
function users(string $private): array {
    $list = is_file("$private/users.php") ? require "$private/users.php" : [];
    $out = [];
    foreach (is_array($list) ? $list : [] as $u) $out[strtolower((string) $u['username'])] = $u;
    return $out;
}
function secret(string $private): string {
    $f = "$private/secret.key";
    if (!is_file($f)) {
        $tmp = $f . '.' . bin2hex(random_bytes(6));
        if (@file_put_contents($tmp, bin2hex(random_bytes(32))) !== 64) json(500, ['error' => 'private_not_writable']);
        chmod($tmp, 0600);
        @link($tmp, $f) || is_file($f) || rename($tmp, $f); // two first requests at once: the first key stays
        @unlink($tmp);
    }
    $k = (string) file_get_contents($f);
    if (strlen($k) !== 64) json(500, ['error' => 'secret']);
    return $k;
}
// The user's own hash is part of the signature, so a changed password or a removed user ends the open sessions.
function sign(string $body, array $u, string $private): string {
    return hash_hmac('sha256', $body . '|' . $u['hash'], secret($private));
}
function session(string $private): ?array {
    $p = explode('.', (string) ($_COOKIE[COOKIE] ?? ''));
    if (count($p) !== 3 || !ctype_digit($p[1]) || (int) $p[1] < time()) return null;
    $u = users($private)[(string) base64_decode(strtr($p[0], '-_', '+/'))] ?? null;
    return $u && hash_equals(sign("$p[0].$p[1]", $u, $private), $p[2]) ? $u : null;
}
function setSession(string $value, int $expires): void {
    setcookie(COOKIE, $value, ['expires' => $expires, 'path' => '/', 'secure' => true, 'httponly' => true, 'samesite' => 'Lax']);
}
function pub(array $u): array {
    return ['username' => strtolower($u['username']), 'name' => $u['name'] ?? $u['username'], 'role' => $u['role'] ?? 'user'];
}
// Counts the attempt before the password is checked, so parallel guesses are counted too. A right password clears the count.
function attempts(string $private, bool $clear = false): bool {
    $f = fopen("$private/attempts.json", 'c+');
    if (!$f || !flock($f, LOCK_EX)) json(500, ['error' => 'private_not_writable']);
    $all = json_decode((string) stream_get_contents($f), true) ?: [];
    $all = array_filter($all, fn($a) => $a[1] > time() - FAIL_WINDOW);
    $ip = hash('sha256', $_SERVER['REMOTE_ADDR'] ?? '-');
    if ($clear) unset($all[$ip]);
    else $all[$ip] = [($all[$ip][0] ?? 0) + 1, $all[$ip][1] ?? time()];
    $ok = $clear || $all[$ip][0] <= MAX_FAILS;
    ftruncate($f, 0); rewind($f); fwrite($f, (string) json_encode($all)); fclose($f);
    return $ok;
}
function login(string $private): never {
    if (($_SERVER['HTTP_ORIGIN'] ?? '') !== (secure() ? 'https://' : 'http://') . ($_SERVER['HTTP_HOST'] ?? '')) json(403, ['error' => 'origin']);
    $d = json_decode((string) file_get_contents('php://input', false, null, 0, 4096), true);
    $name = strtolower(trim(is_string($d['username'] ?? null) ? $d['username'] : ''));
    $pw = is_string($d['password'] ?? null) ? $d['password'] : '';
    if ($name === '' || $pw === '') json(400, ['error' => 'bad_request']);
    if (!attempts($private)) json(429, ['error' => 'too_many']);
    $u = users($private)[$name] ?? null;
    // An unknown user takes the same time as a wrong password.
    $h = hash_pbkdf2('sha256', $pw, base64_decode($u['salt'] ?? 'AAAAAAAAAAAAAAAAAAAAAA=='), (int) ($u['iterations'] ?? 210000), 32, true);
    if (!$u || !hash_equals((string) base64_decode($u['hash']), $h)) json(401, ['error' => 'wrong']);
    attempts($private, true);
    $body = rtrim(strtr(base64_encode($name), '+/', '-_'), '=') . '.' . (time() + DAYS * 86400);
    setSession($body . '.' . sign($body, $u, $private), time() + DAYS * 86400);
    json(200, pub($u));
}
function secure(): bool {
    return (($_SERVER['HTTPS'] ?? '') !== '' && $_SERVER['HTTPS'] !== 'off') || ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https';
}

$path = rawurldecode(explode('?', $_SERVER['REQUEST_URI'] ?? '/', 2)[0]);
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if (!secure() && !preg_match('~^localhost(:\d+)?$~D', $_SERVER['HTTP_HOST'] ?? '')) {
    header('Location: https://' . preg_replace('~[^\w.:-]~', '', $_SERVER['HTTP_HOST'] ?? '') . '/', true, 301);
    exit;
}
if ($path === '/auth/login') $method === 'POST' ? login($PRIVATE) : json(405, ['error' => 'method']);
if ($path === '/auth/logout') {
    if ($method !== 'POST') json(405, ['error' => 'method']);
    setSession('', 1);
    json(200, ['ok' => true]);
}
if ($method !== 'GET' && $method !== 'HEAD') json(405, ['error' => 'method']);
$me = session($PRIVATE);
if ($path === '/auth/me') $me ? json(200, pub($me)) : json(401, ['error' => 'signed_out']);
if (!$me && !preg_match(OPEN, $path)) {
    // The service worker (sw.js) asks for the page with a plain fetch, so "/" always gets the sign-in page.
    $nav = $path === '/' || $path === '/index.html' || ($_SERVER['HTTP_SEC_FETCH_MODE'] ?? '') === 'navigate' || str_contains($_SERVER['HTTP_ACCEPT'] ?? '', 'text/html');
    if (!$nav) json(401, ['error' => 'signed_out']);
    http_response_code(401);
    heads('no-store');
    header('Content-Type: text/html; charset=utf-8');
    header('X-Frame-Options: DENY');
    header("Content-Security-Policy: default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    readfile(__DIR__ . '/../private/login.html');
    exit;
}

// A file of the site. The real path must stay inside ../site.
$file = $SITE && !str_contains($path, "\0") ? realpath($SITE . ($path === '/' ? '/index.html' : $path)) : false;
$ext = $file ? strtolower(pathinfo($file, PATHINFO_EXTENSION)) : '';
if (!$file || !str_starts_with($file, $SITE . DIRECTORY_SEPARATOR) || !is_file($file) || str_contains($path, '/.')) {
    http_response_code(404);
    heads('no-store');
    header('Content-Type: text/html; charset=utf-8');
    echo '<!DOCTYPE html><html lang="he" dir="rtl"><meta charset="utf-8"><title>404</title><p>הדף לא נמצא. <a href="/">לכניסה לפורטל</a></p></html>';
    exit;
}
heads('private, no-cache');
header('X-Frame-Options: SAMEORIGIN');
header('Content-Type: ' . (TYPES[$ext] ?? 'application/octet-stream'));
header('Vary: Accept-Encoding, Cookie');
$etag = 'W/"' . dechex((int) filemtime($file)) . '-' . dechex((int) filesize($file)) . '"';
header('ETag: ' . $etag);
if (str_contains($_SERVER['HTTP_IF_NONE_MATCH'] ?? '', trim($etag, 'W/'))) { http_response_code(304); exit; }
$text = in_array($ext, ['html', 'js', 'mjs', 'css', 'json', 'svg', 'txt', 'webmanifest'], true);
if ($text && !ini_get('zlib.output_compression') && str_contains($_SERVER['HTTP_ACCEPT_ENCODING'] ?? '', 'gzip')) {
    $gz = gzencode((string) file_get_contents($file), 5);
    header('Content-Encoding: gzip');
    header('Content-Length: ' . strlen($gz));
    if ($method === 'GET') echo $gz;
    exit;
}
if (!ini_get('zlib.output_compression')) header('Content-Length: ' . filesize($file));
if ($method === 'GET') readfile($file);
