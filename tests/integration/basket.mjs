import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import pg from 'pg';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';

const root = process.env.CREAMLY_TEST_ORIGIN;
const fixture = JSON.parse(await readFile(process.env.CREAMLY_TEST_CREDENTIALS, 'utf8'));
const pool = new pg.Pool({ database: 'creamly', host: '127.0.0.1', port: Number(process.env.CREAMLY_TEST_DB_PORT), user: 'creamly_owner', password: fixture.creamly_owner });
const tag = 'basket-check-' + Date.now();
const emailA = tag + '-a@example.test';
const emailB = tag + '-b@example.test';
const password = 'Test-creamly-basket';
let browser;
const ids = [];

async function request(path, { jar, method = 'GET', body, status = 200 } = {}) {
  const headers = {};
  if (jar?.cookie) headers.cookie = jar.cookie;
  if (method !== 'GET') {
    headers.origin = root;
    headers['x-csrf-token'] = jar?.token ?? '';
    headers['content-type'] = 'application/json';
  }
  const response = await fetch(root + '/api' + path, { method, headers, body: JSON.stringify(body), signal: AbortSignal.timeout(6000) });
  const cookie = response.headers.getSetCookie().at(-1);
  if (jar && cookie) jar.cookie = cookie.split(';')[0];
  const data = response.status === 204 ? null : await response.json();
  if (jar && data?.csrfToken) jar.token = data.csrfToken;
  assert.equal(response.status, status, path + ' ' + JSON.stringify(data?.error ?? {}));
  return data;
}

async function register(email, name) {
  const jar = {};
  await request('/auth/csrf', { jar });
  const result = await request('/auth/register', { jar, method: 'POST', status: 201,
    body: { name, email, password, confirmPassword: password } });
  ids.push(result.userId);
  await request('/auth/login', { jar, method: 'POST', body: { email, password } });
  return jar;
}

const put = (jar, id, quantity, before, status = 200) =>
  request('/cart/items/' + id, { jar, method: 'PUT', body: { quantity, before }, status });
const merge = (jar, items, status = 200) => request('/cart/merge', { jar, method: 'POST', body: { items }, status });
const quantities = (items) => items.map(({ variantId, quantity }) => [variantId, quantity]);

try {
  for (let attempt = 0; ; attempt++) {
    try { await request('/health'); break; } catch (error) {
      if (attempt === 30) throw error;
      await delay(250);
    }
  }
  await request('/cart', { status: 401 });
  await request('/favorites', { status: 401 });
  const admin = {};
  await request('/auth/csrf', { jar: admin });
  await request('/auth/login', { jar: admin, method: 'POST', body: { email: 'admin@example.test', password: fixture.demo_admin } });
  await request('/cart', { jar: admin, status: 403 });
  await request('/favorites', { jar: admin, status: 403 });
  assert.equal((await request('/cart/preview?variant=1&variant=2')).items.length, 2);
  await request('/cart/preview?variant=oops', { status: 400 });

  const a = await register(emailA, 'Проверка корзины');
  const b = await register(emailB, 'Второй покупатель');
  await put(a, '1', 2, 0);
  assert.deepEqual((await request('/cart', { jar: b })).items, []);
  await put(a, '1', 100, 2, 400);
  await put(a, '1', 7, 0, 409);

  await put(b, '1', 98, 0);
  const batch = [{ variantId: '1', quantity: 3, before: 98 }, { variantId: '2', quantity: 1, before: 0 },
    { variantId: '999999', quantity: 1, before: 0 }];
  const result = await Promise.all([merge(b, batch), merge(b, batch)]);
  for (const data of result) {
    assert.deepEqual(quantities(data.items), [['1', 99], ['2', 1]]);
    assert.equal(data.capped, 1);
    assert.equal(data.skipped, 1);
  }
  await merge(b, [{ variantId: '4', quantity: 1, before: 0 }, { variantId: '1', quantity: 1, before: 0 }], 409);
  assert.deepEqual(quantities((await request('/cart', { jar: b })).items), [['1', 99], ['2', 1]]);
  await request('/favorites/2', { jar: b, method: 'PUT', body: { selected: true }, status: 204 });
  assert.deepEqual((await request('/favorites', { jar: b })).products.map(({ id }) => id), ['2']);
  assert.deepEqual((await request('/favorites', { jar: a })).products, []);
  try {
    await pool.query('UPDATE creamly.product_variants SET price=301.23,is_available=false WHERE variant_id=1');
    assert.equal((await request('/cart/preview?variant=1')).items.length, 0);
    const [hidden] = (await request('/cart', { jar: a })).items;
    assert.equal(hidden.available, false);
    assert.equal(hidden.price, '301.23');
    await put(a, '1', 3, 2, 409);
    await put(b, '1', 0, 99);
  } finally {
    await pool.query('UPDATE creamly.product_variants SET price=290,is_available=true WHERE variant_id=1');
  }
  console.log('PASS API: buyer isolation, available prices, stale update, repeatable atomic merge, limit and favorites');

  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const line = (screen, portion) => screen.locator('.cart-line').filter({ hasText: portion });
  const quantity = (screen, portion) => line(screen, portion).locator('.quantity span');

  await page.goto(root + '/products/1');
  await page.getByRole('button', { name: 'Добавить в корзину' }).click();
  await page.getByRole('button', { name: 'Добавить в корзину' }).click();
  await page.locator('.variant-option').filter({ hasText: '100 г' }).click();
  await page.getByRole('button', { name: 'Добавить в корзину' }).click();
  await page.locator('.site-header .cart-button').click();
  await quantity(page, '50 г').filter({ hasText: /^2$/ }).waitFor();
  await quantity(page, '100 г').filter({ hasText: /^1$/ }).waitFor();
  await page.reload();
  await quantity(page, '50 г').filter({ hasText: /^2$/ }).waitFor();
  await line(page, '100 г').getByRole('button', { name: /Увеличить/ }).click();
  await quantity(page, '100 г').filter({ hasText: /^2$/ }).waitFor();
  await line(page, '100 г').getByRole('button', { name: /Уменьшить/ }).click();
  await quantity(page, '100 г').filter({ hasText: /^1$/ }).waitFor();
  assert.match(await page.locator('.cart-total').innerText(), /1\s?100/);
  await page.screenshot({ path: process.env.CREAMLY_TEST_EVIDENCE + '/desktop-cart.png' });
  await page.getByRole('link', { name: 'Войти в аккаунт' }).click();
  let intercepted = false;
  await page.route('**/api/cart/merge', async (route) => {
    if (intercepted) return route.continue();
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    intercepted = true;
    await route.abort();
  });
  await page.getByLabel('Электронная почта').fill(emailA);
  await page.getByLabel('Пароль', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await page.getByRole('button', { name: 'Повторить перенос' }).waitFor();
  assert.equal(intercepted, true);
  await page.getByRole('button', { name: 'Повторить перенос' }).click();
  await page.getByText('Гостевая корзина объединена с корзиной аккаунта.').waitFor();
  await quantity(page, '50 г').filter({ hasText: /^4$/ }).waitFor();
  assert.equal((await page.evaluate(() => JSON.parse(localStorage.getItem('creamly.cart')).items)).length, 0);
  await page.reload();
  await quantity(page, '50 г').filter({ hasText: /^4$/ }).waitFor();
  await line(page, '100 г').getByRole('button', { name: /Удалить/ }).click();
  await line(page, '100 г').waitFor({ state: 'detached' });
  assert.deepEqual(quantities((await request('/cart', { jar: a })).items), [['1', 4]]);

  await page.goto(root + '/products/1');
  await page.getByRole('button', { name: 'Добавить в избранное: Ванильное мороженое' }).click();
  await page.getByRole('button', { name: 'Убрать из избранного: Ванильное мороженое' }).waitFor();
  await page.locator('.favorites-nav').click();
  await page.getByRole('heading', { name: 'Избранное' }).waitFor();
  await page.getByRole('heading', { name: 'Ванильное мороженое' }).waitFor();
  await page.reload();
  await page.getByRole('button', { name: 'Убрать из избранного: Ванильное мороженое' }).click();
  await page.getByText('В избранном пока пусто.').waitFor();
  await page.getByRole('button', { name: 'Выйти' }).click();
  await page.getByRole('link', { name: 'Войти', exact: true }).waitFor();
  await page.goto(root + '/cart');
  await page.getByText('В корзине пока пусто.').waitFor();
  console.log('PASS Chrome desktop: local storage, quantities, prices, lost merge response and favorites');

  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  mobile.on('pageerror', (error) => errors.push(error.message));
  await mobile.goto(root + '/catalog');
  await mobile.getByRole('button', { name: /Добавить в корзину: Клубничный/ }).tap();
  await mobile.getByRole('navigation', { name: 'Мобильная навигация' }).getByRole('link', { name: /Корзина/ }).tap();
  await mobile.getByRole('heading', { name: 'Клубничный сорбет' }).waitFor();
  assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
  await mobile.screenshot({ path: process.env.CREAMLY_TEST_EVIDENCE + '/mobile-cart.png' });
  await mobile.getByRole('navigation', { name: 'Мобильная навигация' }).getByRole('link', { name: 'Избранное' }).tap();
  await mobile.getByRole('link', { name: 'Войти в аккаунт' }).waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS Chrome mobile: cart, favorites navigation, guest sign-in and no horizontal overflow');
} finally {
  if (browser) await browser.close();
  if (ids.length) {
    await pool.query('DELETE FROM creamly.cart_items WHERE user_id = ANY ($1::bigint[])', [ids]);
    await pool.query('DELETE FROM creamly.favorites WHERE user_id = ANY ($1::bigint[])', [ids]);
    await pool.query("DELETE FROM creamly.sessions WHERE sess->>'userId' = ANY ($1::text[])", [ids]);
    await pool.query('DELETE FROM creamly.users WHERE user_id = ANY ($1::bigint[])', [ids]);
  }
  await pool.end();
}

