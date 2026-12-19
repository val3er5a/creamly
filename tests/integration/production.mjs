import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import pg from 'pg';
import { setTimeout as delay } from 'node:timers/promises';

const [apiPort, dbPort, credentialsPath, evidencePath] = process.argv.slice(2);
const root = 'http://127.0.0.1:' + apiPort;
const credentials = JSON.parse(await readFile(credentialsPath, 'utf8'));
const pool = new pg.Pool({ database: 'creamly', host: '127.0.0.1', port: Number(dbPort), user: 'creamly_owner', password: credentials.creamly_owner });
const get = (path) => fetch(root + path, { signal: AbortSignal.timeout(3000) });
let browser;
try {
  for (let n = 0; ; n++) {
    try { if ((await get('/api/health')).ok) break; } catch (error) { if (n === 30) throw error; }
    if (n === 30) throw new Error('Production server not ready.');
    await delay(250);
  }
  assert.equal((await get('/admin/reports')).status, 200);
  assert.equal((await get('/media/products/nonexistent.png')).status, 404);
  assert.equal((await get('/api/admin/reports')).status, 401);
  assert.equal((await get('/api/admin/reports/daily.csv')).status, 401);
  console.log('PASS production entry, deep links, missing image and guest access');

  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const buyer = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const admin = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const errors = [];
  for (const page of [buyer, admin]) {
    page.setDefaultTimeout(9000);
    page.on('pageerror', (issue) => errors.push(issue.message));
  }
  const login = async (page, email, password, target = '') => {
    await page.goto(root + (target || '/login'));
    if (target) await page.getByRole('link', { name: 'Войти', exact: true }).click();
    await page.getByLabel('Электронная почта').fill(email);
    await page.getByLabel('Пароль').fill(password);
    const [response] = await Promise.all([
      page.waitForResponse((response) => response.url() === root + '/api/auth/login' && response.request().method() === 'POST'),
      page.getByRole('button', { name: 'Войти', exact: true }).click(),
    ]);
    assert.equal(response.status(), 200, 'Вход ' + email);
    await page.waitForURL(root + (target || '/'));
  };
  await login(buyer, 'buyer.a@example.test', credentials.demo_buyer);
  for (const path of ['/api/admin/reports', '/api/admin/reports/daily.csv']) {
    assert.equal((await buyer.request.get(root + path)).status(), 403);
  }
  await buyer.goto(root + '/catalog?q=' + encodeURIComponent('клубнич'));
  await buyer.getByRole('heading', { name: 'Клубничный сорбет' }).waitFor();
  await buyer.getByRole('button', { name: /Добавить в избранное: Клубничный/ }).click();
  await buyer.getByRole('button', { name: /Убрать из избранного: Клубничный/ }).waitFor();
  await buyer.getByRole('button', { name: /Добавить в корзину: Клубничный/ }).click();
  await buyer.locator('.site-header .cart-button').click();
  await buyer.getByRole('link', { name: 'Оформить заказ' }).click();
  await buyer.getByLabel('Телефон').fill('+7 901 234 56 78');
  await buyer.getByRole('button', { name: 'Подтвердить заказ' }).click();
  await buyer.getByText('Заказ оформлен.').waitFor();
  const orderUrl = buyer.url();
  const id = orderUrl.split('/').pop();

  await login(admin, 'admin@example.test', credentials.demo_admin, '/admin/orders/' + id);
  await admin.getByLabel('Новый статус').selectOption('cancelled');
  await admin.getByRole('button', { name: 'Сохранить статус' }).click();
  await admin.getByText('Отменён', { exact: true }).waitFor();
  await buyer.reload();
  await buyer.getByText('Отменён', { exact: true }).waitFor();
  console.log('PASS Chrome production buyer and admin end to end');

  const { rows: [clock] } = await pool.query(`
    SELECT (now() AT TIME ZONE 'Europe/Moscow')::date::text AS today,
      (date_trunc('month',now() AT TIME ZONE 'Europe/Moscow')-interval '1 day')::date::text AS previous
  `);
  const currentQuery = '?from=' + clock.today + '&to=' + clock.today;
  const response = await admin.request.get(root + '/api/admin/reports' + currentQuery);
  assert.equal(response.status(), 200);
  const result = await response.json();
  assert.deepEqual(result.daily, [{ date: clock.today, orders: '3', cancelled: '1', value: '1650.00', completed: '1040.00' }]);
  assert.deepEqual(result.categories.map(({ units, value }) => [units,value]), [['3','1330.00'],['1','320.00']]);
  const invalid = await admin.request.get(root + '/api/admin/reports?from=2026-02-31&to=2026-03-01');
  assert.equal(invalid.status(), 400);
  assert.equal((await admin.request.get(root + '/api/admin/reports?from=2024-01-01&to=2026-01-01')).status(), 400);

  await pool.query("UPDATE creamly.orders SET created_at=($1::date::timestamp AT TIME ZONE 'Europe/Moscow'), updated_at=($1::date::timestamp AT TIME ZONE 'Europe/Moscow') WHERE order_id=2", [clock.previous]);
  const previous = await admin.request.get(root + '/api/admin/reports?from=' + clock.previous + '&to=' + clock.previous);
  assert.deepEqual((await previous.json()).top, [{ name: 'Ванильное мороженое', units: '2', value: '1040.00' }]);
  await admin.goto(root + '/admin/reports');
  await admin.getByRole('heading', { name: 'Отчёты' }).waitFor();
  await admin.getByLabel('С даты').fill(clock.today);
  await admin.getByLabel('По дату').fill(clock.today);
  await admin.getByRole('button', { name: 'Показать', exact: true }).click();
  await admin.getByRole('table', { name: 'Заказы по дням' }).waitFor();
  const [download] = await Promise.all([admin.waitForEvent('download'), admin.getByRole('link', { name: 'Скачать CSV' }).click()]);
  assert.ok(download.suggestedFilename().endsWith('.csv'));
  const csv = await readFile(await download.path(), 'utf8');
  assert.ok(csv.includes(clock.today + ',2,1,610.00,0'));
  await admin.screenshot({ path: evidencePath });
  await admin.setViewportSize({ width: 390, height: 844 });
  assert.ok(await admin.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
  assert.deepEqual(errors, []);
  console.log('PASS reports dates, totals, categories, previous month ranking, CSV and mobile layout');
} finally {
  if (browser) await browser.close();
  await pool.end();
}
