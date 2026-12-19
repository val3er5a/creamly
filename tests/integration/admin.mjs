import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import pg from 'pg';
import { access, readFile, readdir, unlink } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const root = process.env.CREAMLY_TEST_ORIGIN;
const settings = JSON.parse(await readFile(process.env.CREAMLY_TEST_CREDENTIALS, 'utf8'));
const pool = new pg.Pool({ database: 'creamly', host: '127.0.0.1', port: Number(process.env.CREAMLY_TEST_DB_PORT), user: 'creamly_owner', password: settings.creamly_owner });
const marker = 'QA6-' + Date.now();
const password = 'Test-creamly-order';
const uploaded = new Set();
let userId;
let browser;

async function request(path, { jar, method = 'GET', body, status = 200 } = {}) {
  const headers = {};
  if (jar?.cookie) headers.cookie = jar.cookie;
  if (method !== 'GET') {
    headers.origin = root;
    headers['x-csrf-token'] = jar?.token ?? '';
    if (!(body instanceof FormData)) headers['content-type'] = 'application/json';
  }
  const response = await fetch(root + '/api' + path, { method, headers, body: body instanceof FormData ? body : JSON.stringify(body), signal: AbortSignal.timeout(7000) });
  const cookie = response.headers.getSetCookie().at(-1);
  if (jar && cookie) jar.cookie = cookie.split(';')[0];
  const data = response.status === 204 ? null : await response.json();
  if (jar && data?.csrfToken) jar.token = data.csrfToken;
  assert.equal(response.status, status, path + ' ' + JSON.stringify(data?.error ?? {}));
  return data;
}

function form(data, buffer, type = 'image/png') {
  const result = new FormData();
  result.set('product', JSON.stringify(data));
  if (buffer) result.set('image', new Blob([buffer], { type }), 'photo');
  return result;
}

async function editRoute(path, jar, body, method = 'POST', status = 201) {
  return request('/admin' + path, { jar, method, body, status });
}

async function getProduct(jar, id) { return request('/admin/products/' + id, { jar }); }
async function getMedia(url) { return fetch(root + url, { signal: AbortSignal.timeout(4000) }); }

try {
  for (let n = 0; ; n++) {
    try { await request('/health'); break; } catch (issue) { if (n === 30) throw issue; await delay(250); }
  }
  await request('/admin/products', { status: 401 });
  await request('/admin/orders', { status: 401 });
  const admin = {};
  await request('/auth/csrf', { jar: admin });
  await request('/auth/login', { jar: admin, method: 'POST', body: { email: 'admin@example.test', password: settings.demo_admin } });
  await request('/admin/access', { jar: admin, status: 204 });
  const buyer = {};
  const email = marker.toLowerCase() + '@example.test';
  await request('/auth/csrf', { jar: buyer });
  userId = (await request('/auth/register', { jar: buyer, method: 'POST', status: 201,
    body: { email, password, confirmPassword: password, name: marker } })).userId;
  await request('/auth/login', { jar: buyer, method: 'POST', body: { email, password } });
  await request('/admin/products', { jar: buyer, status: 403 });
  await editRoute('/categories', buyer, { name: marker + '-denied' }, 'POST', 403);
  await editRoute('/products', buyer, form({}), 'POST', 403);
  const { id: category } = await editRoute('/categories', admin, { name: marker + '-категория' });
  const { id: removable } = await editRoute('/categories', admin, { name: marker + '-пустая' });
  await editRoute('/categories/' + removable, admin, undefined, 'DELETE', 204);
  assert.ok(!(await request('/categories')).categories.some((item) => item.id === removable));
  await editRoute('/categories', admin, { name: (marker + '-категория').toLowerCase() }, 'POST', 409);
  await editRoute('/categories/' + category, admin, { name: marker + '-категория', description: 'Проверка' }, 'PUT', 204);
  const png = await readFile('server/catalog-images/vanilla.png');
  const webp = await readFile('client/public/creamly-cone.webp');
  const product = { categoryId: category, name: marker + '-товар', description: 'Описание', flavor: 'Ваниль', ingredients: 'Молоко',
    isNatural: true, noPreservatives: true, isVegetarian: false, isNew: true };
  await editRoute('/products', admin, form(product, Buffer.from('fake image')), 'POST', 400);
  await editRoute('/products', admin, form(product, Buffer.alloc(4 * 1024 * 1024 + 1)), 'POST', 413);
  const { id } = await editRoute('/products', admin, form(product, png));
  const firstUrl = (await getProduct(admin, id)).product.imageUrl;
  uploaded.add(firstUrl.split('/').pop());
  const image = await getMedia(firstUrl);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
  await editRoute('/categories/' + category, admin, undefined, 'DELETE', 409);
  const productPath = '/products/' + id;
  const { id: variant } = await editRoute(productPath + '/variants', admin, { portion: 120, unit: 'ml', price: '155.50', available: true });
  await editRoute(productPath + '/variants', admin, { portion: 120, unit: 'ml', price: '155.50', available: true }, 'POST', 409);
  const variantPath = productPath + '/variants/' + variant;
  await editRoute('/products/1/variants/' + variant, admin, { price: '167', available: true }, 'PUT', 404);
  await editRoute(variantPath, admin, { price: '167', available: false }, 'PUT', 204);
  await request(productPath, { status: 404 });
  await editRoute(variantPath, admin, { price: '169.20', available: true }, 'PUT', 204);
  assert.equal((await request(productPath)).variants[0].price, '169.20');
  await editRoute(productPath + '/visibility', admin, { active: false }, 'PATCH', 204);
  await request(productPath, { status: 404 });
  assert.equal((await getProduct(admin, id)).product.active, false);
  await editRoute(productPath + '/visibility', admin, { active: true }, 'PATCH', 204);
  await editRoute(productPath, admin, form({ ...product, name: marker + '-новое' }, webp, 'image/webp'), 'PUT', 204);
  const nextUrl = (await getProduct(admin, id)).product.imageUrl;
  uploaded.add(nextUrl.split('/').pop());
  assert.equal((await getMedia(firstUrl)).status, 404);
  assert.equal((await getMedia(nextUrl)).headers.get('content-type'), 'image/webp');
  const beforeFailed = (await readdir('server/uploads')).sort();
  await editRoute(productPath, admin, form({ ...product, categoryId: '999999' }, png), 'PUT', 409);
  assert.deepEqual((await readdir('server/uploads')).sort(), beforeFailed);
  assert.equal((await getProduct(admin, id)).product.imageUrl, nextUrl);
  console.log('PASS API: roles, categories, uploads, replacement rollback, visibility, variant creation and edits');

  await request('/cart/items/1', { jar: buyer, method: 'PUT', body: { quantity: 1, before: 0 } });
  const quote = await request('/checkout', { jar: buyer });
  const { id: order } = await request('/orders', { jar: buyer, method: 'POST', status: 201,
    body: { name: marker, phone: '+79000000011', comment: 'Проверка заказа', lastOrderId: quote.lastOrderId,
      items: quote.items.map(({ variantId, quantity, price }) => ({ variantId, quantity, price })) } });
  const detail = await request('/admin/orders/' + order, { jar: admin });
  assert.equal(detail.order.phone, '+79000000011');
  assert.equal(detail.items[0].price, '290.00');
  await editRoute('/orders/' + order + '/status', admin, { before: 'new', status: 'completed' }, 'PATCH', 409);
  await editRoute('/orders/' + order + '/status', admin, { before: 'new', status: 'processing' }, 'PATCH', 204);
  await editRoute('/orders/' + order + '/status', admin, { before: 'new', status: 'cancelled' }, 'PATCH', 409);
  assert.equal((await request('/orders/' + order, { jar: buyer })).order.status, 'processing');
  console.log('PASS API: order contact and snapshot, invalid/stale transitions, buyer status');

  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on('pageerror', (issue) => errors.push(issue.message));
  await page.goto(root + '/admin');
  await page.getByRole('link', { name: 'Войти', exact: true }).click();
  await page.getByLabel('Электронная почта').fill('admin@example.test');
  await page.getByLabel('Пароль').fill(settings.demo_admin);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await page.getByRole('heading', { name: 'Товары', exact: true }).waitFor();
  await page.getByText('Ванильное мороженое', { exact: true }).waitFor();
  await page.screenshot({ path: process.env.CREAMLY_TEST_EVIDENCE + '/admin-products.png' });
  await page.getByRole('link', { name: 'Категории', exact: true }).click();
  await page.getByLabel('Название категории').fill(marker + '-браузер');
  await page.getByRole('button', { name: 'Добавить категорию' }).click();
  await page.getByText(marker + '-браузер', { exact: true }).waitFor();
  await page.getByRole('link', { name: 'Товары', exact: true }).click();
  await page.getByRole('link', { name: '+ Добавить товар' }).click();
  await page.getByLabel('Название', { exact: true }).fill(marker + '-UI');
  await page.getByLabel('Категория', { exact: true }).selectOption({ label: marker + '-браузер' });
  await page.getByLabel('Вкус', { exact: true }).fill('Клубника');
  await page.getByLabel('Описание', { exact: true }).fill('Проверка формы');
  await page.getByLabel('Состав', { exact: true }).fill('Молоко, клубника');
  await page.getByLabel(/Фото товара/).setInputFiles('server/catalog-images/strawberry.png');
  await page.getByRole('button', { name: 'Сохранить товар' }).click();
  await page.getByRole('heading', { name: 'Фасовки', exact: true }).waitFor();
  await page.getByLabel('Количество на фасовку').fill('125');
  await page.getByLabel('Цена, ₽', { exact: true }).fill('199,90');
  await page.getByRole('button', { name: 'Добавить фасовку' }).click();
  await page.getByText('125 г', { exact: true }).waitFor();
  await page.getByRole('link', { name: 'Товары', exact: true }).click();
  await page.getByLabel('Поиск по названию').fill(marker + '-UI');
  await page.getByRole('button', { name: 'Скрыть', exact: true }).click();
  await page.getByText('Скрыт', { exact: true }).waitFor();
  await page.getByRole('link', { name: 'Заказы', exact: true }).click();
  await page.getByLabel('Статус заказа').selectOption('processing');
  await page.getByRole('link', { name: 'Открыть заказ №' + order }).click();
  await page.getByLabel('Новый статус').selectOption('completed');
  await page.getByRole('button', { name: 'Сохранить статус' }).click();
  await page.getByText('Выполнен', { exact: true }).waitFor();
  await page.screenshot({ path: process.env.CREAMLY_TEST_EVIDENCE + '/admin-order.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByRole('heading', { name: 'Состав заказа' }).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
  await page.screenshot({ path: process.env.CREAMLY_TEST_EVIDENCE + '/admin-mobile.png' });
  assert.equal((await request('/orders/' + order, { jar: buyer })).order.status, 'completed');
  await editRoute('/orders/' + order + '/status', admin, { before: 'completed', status: 'cancelled' }, 'PATCH', 409);
  await request('/cart/items/1', { jar: buyer, method: 'PUT', body: { quantity: 1, before: 0 } });
  const secondQuote = await request('/checkout', { jar: buyer });
  const { id: cancelled } = await request('/orders', { jar: buyer, method: 'POST', status: 201,
    body: { name: marker, phone: '+79000000011', lastOrderId: secondQuote.lastOrderId,
      items: secondQuote.items.map(({ variantId, quantity, price }) => ({ variantId, quantity, price })) } });
  await editRoute('/orders/' + cancelled + '/status', admin, { before: 'new', status: 'cancelled' }, 'PATCH', 204);
  assert.equal((await request('/orders/' + cancelled, { jar: buyer })).order.status, 'cancelled');
  assert.deepEqual(errors, []);
  console.log('PASS Chrome desktop/mobile: admin sign-in and navigation, creation with photo and variant, search, hide, order filter and status');
} finally {
  if (browser) await browser.close();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (userId) {
      await client.query('DELETE FROM creamly.order_items WHERE order_id IN (SELECT order_id FROM creamly.orders WHERE user_id=$1)', [userId]);
      await client.query('DELETE FROM creamly.orders WHERE user_id=$1', [userId]);
      await client.query('DELETE FROM creamly.cart_items WHERE user_id=$1', [userId]);
      await client.query("DELETE FROM creamly.sessions WHERE sess->>'userId'=$1", [userId]);
      await client.query('DELETE FROM creamly.users WHERE user_id=$1', [userId]);
    }
    await client.query('DELETE FROM creamly.product_variants WHERE product_id IN (SELECT product_id FROM creamly.products WHERE name LIKE $1)', [marker + '%']);
    const { rows } = await client.query('DELETE FROM creamly.products WHERE name LIKE $1 RETURNING image_key', [marker + '%']);
    rows.forEach(({ image_key }) => uploaded.add(image_key));
    await client.query('DELETE FROM creamly.categories WHERE name LIKE $1', [marker + '%']);
    await client.query('COMMIT');
  } finally { client.release(); }
  for (const key of uploaded) {
    if (/^upload_[0-9a-f-]{36}\.(?:jpg|png|webp)$/.test(key)) {
      const path = 'server/uploads/' + key;
      if (await access(path).then(() => true, () => false)) await unlink(path);
    }
  }
  await pool.end();
}
