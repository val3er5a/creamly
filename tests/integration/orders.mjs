import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import pg from 'pg';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const root = process.env.CREAMLY_TEST_ORIGIN;
const settings = JSON.parse(await readFile(process.env.CREAMLY_TEST_CREDENTIALS, 'utf8'));
const pool = new pg.Pool({ database: 'creamly', host: '127.0.0.1', port: Number(process.env.CREAMLY_TEST_DB_PORT), user: 'creamly_owner', password: settings.creamly_owner });
const ids = [];
const password = 'Test-creamly-order';
const email = 'checkout-check-' + Date.now();
let original;
let browser;

async function request(path, { jar, method = 'GET', body, status } = {}) {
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
  const data = await response.json();
  if (jar && data?.csrfToken) jar.token = data.csrfToken;
  if (status !== undefined) assert.equal(response.status, status, path + ' ' + JSON.stringify(data.error ?? {}));
  return { status: response.status, ...data };
}

async function account(suffix) {
  const address = email + suffix + '@example.test';
  const jar = {};
  await request('/auth/csrf', { jar, status: 200 });
  const reg = await request('/auth/register', { jar, method: 'POST', status: 201,
    body: { name: 'Покупатель ' + suffix, email: address, password, confirmPassword: password } });
  ids.push(reg.userId);
  await request('/auth/login', { jar, method: 'POST', status: 200, body: { email: address, password } });
  return { jar, address };
}

const cart = (jar, quantity, before = 0) => request('/cart/items/1', { jar, method: 'PUT', status: 200, body: { quantity, before } });
const quote = (jar) => request('/checkout', { jar, status: 200 });
const body = (snapshot) => ({
  name: 'Получатель', phone: '+7 (999) 123-45-67', comment: 'Тест заказа', lastOrderId: snapshot.lastOrderId,
  items: snapshot.items.map(({ variantId, quantity, price }) => ({ variantId, quantity, price })),
});
const order = (jar, payload, status) => request('/orders', { jar, method: 'POST', body: payload, status });
const countOrders = async (id) => Number((await pool.query('SELECT count(*) FROM creamly.orders WHERE user_id=$1', [id])).rows[0].count);

try {
  for (let n = 0; ; n++) {
    try { await request('/health', { status: 200 }); break; } catch (issue) { if (n === 30) throw issue; await delay(250); }
  }
  const { rows } = await pool.query('SELECT price, is_available FROM creamly.product_variants WHERE variant_id=1');
  original = rows[0];
  assert.equal(original.price, '290.00');
  for (const route of ['/profile', '/orders', '/checkout']) await request(route, { status: 401 });
  const admin = {};
  await request('/auth/csrf', { jar: admin, status: 200 });
  await request('/auth/login', { jar: admin, method: 'POST', status: 200, body: { email: 'admin@example.test', password: settings.demo_admin } });
  await request('/checkout', { jar: admin, status: 403 });

  const { jar: a } = await account('a');
  const { jar: b, address } = await account('b');
  assert.equal((await request('/profile', { jar: a, status: 200 })).user.name, 'Покупатель a');
  assert.deepEqual((await request('/orders', { jar: b, status: 200 })).orders, []);
  await order(a, { ...body(await quote(a)), phone: '42' }, 400);
  await order(a, body(await quote(a)), 400);
  await cart(a, 2);
  let observed = await quote(a);
  let stale = body(observed);
  await putPrice('301.23');
  assert.equal((await order(a, stale, 409)).error.code, 'CART_CHANGED');
  assert.equal(await countOrders(ids[0]), 0);
  assert.equal((await request('/cart', { jar: a, status: 200 })).items[0].quantity, 2);
  observed = await quote(a);
  await pool.query('UPDATE creamly.product_variants SET is_available=false WHERE variant_id=1');
  assert.equal((await order(a, body(observed), 409)).error.code, 'CART_CHANGED');
  await pool.query('UPDATE creamly.product_variants SET is_available=true WHERE variant_id=1');
  observed = await quote(a);
  await cart(a, 3, 2);
  assert.equal((await order(a, body(observed), 409)).error.code, 'CART_CHANGED');
  const submitted = body(await quote(a));
  const results = await Promise.all([order(a, submitted), order(a, submitted)]);
  assert.deepEqual(results.map(({ status }) => status).sort(), [201, 409]);
  const saved = results.find(({ status }) => status === 201);
  assert.equal(await countOrders(ids[0]), 1);
  assert.deepEqual((await request('/cart', { jar: a, status: 200 })).items, []);
  await cart(a, 3);
  assert.equal((await order(a, submitted, 409)).error.code, 'ORDER_HISTORY_CHANGED');
  await request('/orders/' + saved.id, { jar: b, status: 404 });
  await pool.query("UPDATE creamly.orders SET status='processing' WHERE order_id=$1", [saved.id]);
  await putPrice('290');
  const detail = await request('/orders/' + saved.id, { jar: a, status: 200 });
  assert.equal(detail.order.status, 'processing');
  assert.equal(detail.order.phone, '+79991234567');
  assert.equal(detail.order.total, '903.69');
  assert.equal(detail.items[0].price, '301.23');
  assert.equal((await request('/orders', { jar: a, status: 200 })).orders[0].id, saved.id);
  console.log('PASS API: cart/price/availability conflicts, atomic order, concurrent submit, snapshot, status and buyer isolation');

  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (issue) => errors.push(issue.message));
  await page.goto(root + '/checkout');
  await page.getByRole('link', { name: 'Войти в аккаунт' }).click();
  await page.getByLabel('Электронная почта').fill(address);
  await page.getByLabel('Пароль').fill(password);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await page.getByText('Корзина пуста.').waitFor();
  await page.goto(root + '/products/1');
  await page.getByRole('button', { name: 'Добавить в корзину' }).click();
  await page.locator('.site-header .cart-button').click();
  await page.getByRole('link', { name: 'Оформить заказ' }).click();
  await page.getByRole('heading', { name: 'Оформление заказа' }).waitFor();
  await page.getByLabel('Телефон').fill('+7 900 000 00 01');
  await page.getByLabel('Комментарий к заказу').fill('Сохранить при обновлении');
  await page.getByRole('button', { name: 'Подтвердить заказ' }).waitFor();
  await page.getByText('290 ₽').first().waitFor();
  await page.screenshot({ path: process.env.CREAMLY_TEST_EVIDENCE + '/checkout.png' });
  await putPrice('305.50');
  await page.getByRole('button', { name: 'Подтвердить заказ' }).click();
  await page.getByRole('alert').getByText(/Корзина изменилась/).waitFor();
  await page.getByText('305,50 ₽').first().waitFor();
  assert.equal(await page.getByLabel('Комментарий к заказу').inputValue(), 'Сохранить при обновлении');
  assert.equal(await countOrders(ids[1]), 0);
  await page.getByRole('button', { name: 'Подтвердить заказ' }).click();
  await page.getByText('Заказ оформлен.').waitFor();
  const orderUrl = page.url();
  await page.getByRole('link', { name: /История заказов/ }).click();
  await page.getByRole('heading', { name: 'Профиль' }).waitFor();
  await page.getByRole('link', { name: /Заказ №/ }).first().waitFor();
  await page.screenshot({ path: process.env.CREAMLY_TEST_EVIDENCE + '/account.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(orderUrl);
  await page.getByRole('heading', { name: 'Состав заказа' }).waitFor();
  await page.screenshot({ path: process.env.CREAMLY_TEST_EVIDENCE + '/mobile-order.png' });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
  await page.goto(root + '/cart');
  await page.getByText('В корзине пока пусто.').waitFor();
  await page.goto(root + '/products/1');
  await page.getByRole('button', { name: 'Добавить в корзину' }).click();
  await page.locator('.site-header .cart-button').click();
  await page.getByRole('link', { name: 'Оформить заказ' }).click();
  await page.getByLabel('Телефон').fill('+7 900 000 00 01');
  await page.route('**/api/orders', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    assert.equal(response.status(), 201);
    await route.abort();
  });
  await page.getByRole('button', { name: 'Подтвердить заказ' }).click();
  await page.getByRole('link', { name: 'Открыть историю заказов' }).click();
  await page.getByRole('heading', { name: 'История заказов' }).waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.orders-list li').length === 2);
  assert.equal(await countOrders(ids[1]), 2);
  assert.deepEqual(errors, []);
  console.log('PASS Chrome: sign-in, empty cart, checkout, reconfirmation, profile, history, mobile detail and lost response');
} finally {
  if (browser) await browser.close();
  if (original) await pool.query('UPDATE creamly.product_variants SET price=$1, is_available=$2 WHERE variant_id=1', [original.price, original.is_available]);
  if (ids.length) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM creamly.order_items WHERE order_id IN (SELECT order_id FROM creamly.orders WHERE user_id=ANY ($1::bigint[]))', [ids]);
      await client.query('DELETE FROM creamly.orders WHERE user_id=ANY ($1::bigint[])', [ids]);
      await client.query('DELETE FROM creamly.cart_items WHERE user_id=ANY ($1::bigint[])', [ids]);
      await client.query("DELETE FROM creamly.sessions WHERE sess->>'userId'=ANY ($1::text[])", [ids]);
      await client.query('DELETE FROM creamly.users WHERE user_id=ANY ($1::bigint[])', [ids]);
      await client.query('COMMIT');
    } finally { client.release(); }
  }
  await pool.end();
}

function putPrice(price) {
  return pool.query('UPDATE creamly.product_variants SET price=$1 WHERE variant_id=1', [price]);
}
