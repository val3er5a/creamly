import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const credentials = JSON.parse(await readFile(process.env.CREAMLY_TEST_CREDENTIALS, 'utf8'));
const pool = new pg.Pool({
  host: '127.0.0.1', port: Number(process.env.CREAMLY_TEST_DB_PORT), database: 'creamly',
  user: 'creamly_owner', password: credentials.creamly_owner,
});
const email = `stage2-${Date.now()}@example.test`;
const pass = 'Мороженое-2026!';
let child;
let origin;
let port;

async function request(path, { jar, method = 'GET', body, token, cookie, requestOrigin } = {}) {
  const headers = {};
  if (cookie ?? jar?.cookie) headers.cookie = cookie ?? jar.cookie;
  if (method !== 'GET' && requestOrigin !== null) headers.origin = requestOrigin ?? origin;
  if (token ?? jar?.token) headers['x-csrf-token'] = token ?? jar.token;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`http://127.0.0.1:${port}/api/${path}`, {
    method, headers, body: typeof body === 'string' ? body : body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(3000),
  });
  const setCookie = response.headers.getSetCookie().at(-1);
  if (setCookie && jar) jar.cookie = setCookie.split(';')[0];
  const data = response.status === 204 ? null : await response.json();
  if (data?.csrfToken && jar) jar.token = data.csrfToken;
  return { status: response.status, data, setCookie, headers: response.headers };
}

async function post(path, jar, body, options = {}) {
  return request(path, { method: 'POST', jar, body, ...options });
}

async function stop() {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }
}

async function start({ https = false } = {}) {
  port = Number(process.env.CREAMLY_TEST_AUTH_PORT);
  origin = https ? 'https://creamly.example.test' : 'http://127.0.0.1:5173';
  child = spawn(process.execPath, ['src/index.js'], {
    cwd: 'server', windowsHide: true, stdio: 'inherit',
    env: { ...process.env, PORT: String(port), APP_ORIGIN: origin, SESSION_TTL_SECONDS: '3600' },
  });
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      if ((await request('health')).status === 200) return;
    } catch { }
    if (child.exitCode !== null) throw new Error('Express terminated during startup.');
    await delay(250);
  }
  throw new Error('Express failed to return HTTP 200.');
}

async function registerAndCheck(jar) {
  assert.equal((await request('auth/me')).status, 401);
  assert.equal((await request('admin/access')).status, 401);
  const issued = await request('auth/csrf', { jar });
  assert.equal(issued.status, 200);
  assert.equal(issued.headers.get('cache-control'), 'no-store');
  assert.ok(/HttpOnly/i.test(issued.setCookie) && /SameSite=Lax/i.test(issued.setCookie));
  assert.ok(!/; Secure/i.test(issued.setCookie));
  const registration = { name: ' Покупатель проверки ', email: ` ${email.toUpperCase()} `, password: pass, confirmPassword: pass, role: 'admin' };
  for (const [options, code] of [
    [{ token: 'bad' }, 'CSRF_INVALID'],
    [{ requestOrigin: null }, 'ORIGIN_FORBIDDEN'],
    [{ requestOrigin: 'http://another.example.test' }, 'ORIGIN_FORBIDDEN'],
    [{ cookie: '' }, 'CSRF_INVALID'],
  ]) {
    const rejected = await post('auth/register', jar, registration, options);
    assert.equal(rejected.status, 403);
    assert.equal(rejected.data.error.code, code);
  }
  const badJson = await post('auth/register', jar, '{bad');
  assert.equal(badJson.status, 400);
  assert.equal(badJson.data.error.code, 'INVALID_JSON');
  assert.equal((await post('auth/register', jar, { ...registration, name: 'a'.repeat(17000) })).status, 413);
  const mismatch = await post('auth/register', jar, { ...registration, confirmPassword: 'different' });
  assert.equal(mismatch.status, 400);
  assert.ok(mismatch.data.error.fields.confirmPassword);
  const longPassword = 'я'.repeat(37);
  const overflow = await post('auth/register', jar, { ...registration, password: longPassword, confirmPassword: longPassword });
  assert.equal(overflow.status, 400);
  assert.ok(overflow.data.error.fields.password);

  const contenders = await Promise.all([
    post('auth/register', jar, registration), post('auth/register', jar, registration),
  ]);
  assert.deepEqual(contenders.map((value) => value.status).sort(), [201, 409]);
  assert.equal(contenders.find((value) => value.status === 409).data.error.code, 'EMAIL_TAKEN');
  const { rows: [user] } = await pool.query(
    "SELECT user_id::text AS id, name, role, email, password_hash LIKE '$2b$12$%' AS hashed FROM creamly.users WHERE email = $1", [email],
  );
  assert.equal(user.name, 'Покупатель проверки');
  assert.equal(user.role, 'buyer');
  assert.equal(user.email, email);
  assert.equal(user.hashed, true);
  console.log('PASS guest, CSRF, Origin, validation, concurrent duplicate registration and buyer role');
  return user.id;
}

async function loginAndCheck(jar, userId) {
  const priorCookie = jar.cookie;
  const priorToken = jar.token;
  const bad = await post('auth/login', jar, { email, password: 'bad-password' });
  const unknown = await post('auth/login', jar, { email: 'unknown@example.test', password: 'bad-password' });
  assert.equal(bad.status, 401);
  assert.deepEqual(bad.data, unknown.data);
  const result = await post('auth/login', jar, { email: email.toUpperCase(), password: pass });
  assert.equal(result.status, 200);
  assert.deepEqual(Object.keys(result.data.user).sort(), ['email', 'id', 'name', 'role']);
  assert.equal(result.data.user.id, userId);
  assert.equal(result.data.user.role, 'buyer');
  assert.ok(jar.cookie !== priorCookie && jar.token !== priorToken);
  assert.equal((await request('auth/me', { cookie: priorCookie })).status, 401);
  assert.equal((await post('auth/logout', jar, undefined, { token: priorToken })).status, 403);
  assert.equal((await request('auth/me', { jar })).status, 200);
  assert.equal((await request('admin/access', { jar })).status, 403);
  const { rowCount } = await pool.query(
    "SELECT 1 FROM creamly.sessions WHERE sess->>'userId' = $1 AND expire > (now() AT TIME ZONE 'UTC')", [userId],
  );
  assert.equal(rowCount, 1);
  console.log('PASS credentials, session regeneration, PostgreSQL persistence and buyer access');
}

async function expireAndDelete(jar, userId) {
  await pool.query("UPDATE creamly.sessions SET expire = (now() AT TIME ZONE 'UTC') - interval '1 second' WHERE sess->>'userId' = $1", [userId]);
  assert.equal((await request('auth/me', { jar })).status, 401);
  await request('auth/csrf', { jar });
  assert.equal((await post('auth/login', jar, { email, password: pass })).status, 200);
  await pool.query('DELETE FROM creamly.users WHERE user_id = $1', [userId]);
  assert.equal((await request('auth/me', { jar })).status, 401);
  const { rowCount } = await pool.query(
    "SELECT 1 FROM creamly.sessions WHERE sess->>'userId' = $1 AND expire > (now() AT TIME ZONE 'UTC')", [userId],
  );
  assert.equal(rowCount, 0);
  console.log('PASS expiry and removed account');
}

try {
  await start();
  const jar = {};
  const userId = await registerAndCheck(jar);
  await loginAndCheck(jar, userId);
  await stop();
  await start();
  assert.equal((await request('auth/me', { jar })).status, 200);
  await pool.query("UPDATE creamly.users SET role = 'admin' WHERE user_id = $1", [userId]);
  assert.equal((await request('admin/access', { jar })).status, 204);
  await pool.query("UPDATE creamly.users SET role = 'buyer' WHERE user_id = $1", [userId]);
  assert.equal((await request('admin/access', { jar })).status, 403);
  await expireAndDelete(jar, userId);
  console.log('PASS Express restart and role recheck');

  const admin = {};
  await request('auth/csrf', { jar: admin });
  assert.equal((await post('auth/login', admin, { email: 'admin@example.test', password: credentials.demo_admin })).status, 200);
  assert.equal((await request('admin/access', { jar: admin })).status, 204);
  const activeCookie = admin.cookie;
  const loggedOut = await post('auth/logout', admin);
  assert.equal(loggedOut.status, 204);
  assert.ok(loggedOut.setCookie.startsWith('creamly.sid=;'));
  assert.equal((await request('auth/me', { cookie: activeCookie })).status, 401);
  assert.equal((await request('auth/me', { jar: admin })).status, 401);
  const { rowCount } = await pool.query(
    "SELECT 1 FROM creamly.sessions WHERE sess->>'userId' = (SELECT user_id::text FROM creamly.users WHERE role = 'admin')",
  );
  assert.equal(rowCount, 0);
  console.log('PASS demo admin and logout invalidation');

  await stop();
  await start({ https: true });
  const secure = await fetch(`http://127.0.0.1:${port}/api/auth/csrf`, { headers: { 'x-forwarded-proto': 'https' } });
  assert.ok(secure.headers.getSetCookie().some((cookie) => /; Secure[;\s]/.test(cookie)));
  console.log('PASS Secure cookie behind a loopback HTTPS proxy');
} finally {
  await stop();
  await pool.query('DELETE FROM creamly.users WHERE email = $1', [email]);
  await pool.end();
}
