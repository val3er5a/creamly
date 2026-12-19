import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import pg from 'pg';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';

const root = process.env.CREAMLY_TEST_ORIGIN;
const fixture = JSON.parse(await readFile(process.env.CREAMLY_TEST_CREDENTIALS, 'utf8'));
const pool = new pg.Pool({ database: 'creamly', host: '127.0.0.1', port: Number(process.env.CREAMLY_TEST_DB_PORT), user: 'creamly_owner', password: fixture.creamly_owner });
const userEmail = `catalog-check-${Date.now()}@example.test`;
const pass = 'ОченьТестовыйПароль!2026';
const captures = process.env.CREAMLY_TEST_EVIDENCE;

async function get(path, status = 200) {
  const response = await fetch(root + path, { signal: AbortSignal.timeout(3000) });
  assert.equal(response.status, status);
  return response.json();
}

for (let i = 0; i < 30; i++) {
  try {
    if ((await get('/api/health')).status === 'ok') break;
  } catch (error) {
    if (i === 29) throw error;
    await delay(250);
  }
}

const { categories } = await get('/api/categories');
const classic = categories.find((category) => category.name === 'Классика');
const { products } = await get('/api/products');
assert.equal(products.length, 3);
assert.deepEqual(products.map(({ price }) => price), ['290.00', '320.00', '250.00']);
assert.equal((await get('/api/products?q=%25')).products.length, 0);
assert.equal((await get('/api/products?q=' + encodeURIComponent('НИЛЬНО'))).products.length, 1);
assert.deepEqual((await get('/api/products?minPrice=500&maxPrice=600&sort=price-asc')).products.map(({ price }) => price), ['520.00', '590.00']);
assert.equal((await get('/api/products?category=' + classic.id + '&minPrice=500&maxPrice=600&natural=1')).products.length, 1);
assert.equal((await get('/api/products?new=1')).products.length, 1);
assert.equal((await get('/api/products?hits=1')).products.length, 2);
assert.equal((await get('/api/products?minPrice=600&maxPrice=500', 400)).error.code, 'INVALID_FILTERS');
assert.equal((await get('/api/products?sort=created_at', 400)).error.code, 'INVALID_FILTERS');
assert.equal((await get('/api/products/100000', 404)).error.code, 'PRODUCT_NOT_FOUND');
const vanilla = products.find((product) => product.name === 'Ванильное мороженое');
const itemPath = '/api/products/' + vanilla.id;
const { product, variants } = await get(itemPath);
assert.ok(product.ingredients.includes('ваниль'));
assert.deepEqual(variants.map(({ price }) => price), ['290.00', '520.00', '950.00']);
assert.ok((await fetch(root + product.imageUrl)).headers.get('content-type').includes('image/png'));

try {
  await pool.query('UPDATE creamly.product_variants SET is_available=false WHERE variant_id=$1', [variants[0].id]);
  assert.equal((await get(itemPath)).variants.length, 2);
  assert.equal((await get('/api/products?q=' + encodeURIComponent('НИЛЬНО'))).products[0].price, '520.00');
  await pool.query('UPDATE creamly.products SET is_active=false WHERE product_id=$1', [vanilla.id]);
  assert.equal((await get(itemPath, 404)).error.code, 'PRODUCT_NOT_FOUND');
} finally {
  await pool.query('UPDATE creamly.products SET is_active=true WHERE product_id=$1', [vanilla.id]);
  await pool.query('UPDATE creamly.product_variants SET is_available=true WHERE variant_id=$1', [variants[0].id]);
}
console.log('PASS API search, sorting, filters, exact variants, visibility and media');

let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  async function screen(currentPage, file, fullPage = false) {
    await currentPage.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].map((image) => image.decode().catch(() => null)));
    });
    const geometry = await currentPage.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      width: document.documentElement.scrollWidth,
      images: [...document.images].filter((image) => !image.complete || !image.naturalWidth).map((image) => image.getAttribute('src')),
      font: document.fonts.check('16px "Nunito Variable"'),
    }));
    assert.ok(geometry.width <= geometry.viewport, `Horizontal overflow in ${file}: ${JSON.stringify(geometry)}`);
    assert.deepEqual(geometry.images, []);
    assert.equal(geometry.font, true);
    await currentPage.screenshot({ path: captures + '/' + file + '.png', fullPage });
  }

  await page.goto(root);
  await page.getByRole('heading', { name: 'Лето в каждом шарике' }).waitFor();
  await page.getByRole('heading', { name: 'Клубничный сорбет' }).waitFor();
  await screen(page, 'desktop-home');
  await page.getByRole('link', { name: 'Смотреть каталог', exact: false }).click();
  await page.getByText('Найдено: 3').waitFor();
  await screen(page, 'desktop-catalog', true);
  await page.getByLabel('Сортировка', { exact: true }).selectOption('price-desc');
  await page.waitForFunction(() => document.querySelector('.catalog-grid h3')?.textContent === 'Клубничный сорбет');
  await page.getByRole('searchbox', { name: 'Поиск по магазину' }).fill('НИЛЬНО');
  await page.getByRole('searchbox', { name: 'Поиск по магазину' }).press('Enter');
  await page.getByText('Найдено: 1').waitFor();
  await page.getByRole('searchbox', { name: 'Поиск по каталогу' }).fill('неттакоговкуса');
  await page.getByRole('searchbox', { name: 'Поиск по каталогу' }).press('Enter');
  await page.getByText('Товары не найдены.', { exact: false }).waitFor();
  await page.getByRole('link', { name: 'Показать весь каталог' }).click();
  await page.getByText('Найдено: 3').waitFor();
  await page.getByLabel('Максимальная цена').fill('201');
  await page.getByRole('button', { name: 'Сбросить фильтры' }).click();
  assert.equal(await page.getByLabel('Максимальная цена').inputValue(), '');
  await page.getByLabel('Минимальная цена').fill('500');
  await page.getByLabel('Максимальная цена').fill('600');
  await page.getByLabel('Классика', { exact: true }).check();
  await page.getByRole('button', { name: 'Применить' }).click();
  await page.getByText('Найдено: 1').waitFor();
  await page.getByRole('link', { name: 'Ванильное мороженое', exact: true }).click();
  await page.getByRole('heading', { name: 'Ванильное мороженое', exact: true }).waitFor();
  assert.equal(await page.locator('.detail-price strong').innerText().then((text) => text.replace(/\s/gu, ' ')), '520 ₽');
  await page.locator('.variant-option').filter({ hasText: '200 г' }).click();
  assert.match(await page.locator('.detail-price strong').innerText(), /950/);
  await screen(page, 'desktop-product');
  assert.equal(await page.getByRole('button', { name: 'Добавить в корзину' }).isDisabled(), false);

  await page.route('**/media/products/vanilla.png', (request) => request.abort());
  await page.reload();
  const placeholder = page.getByText('Нет фотографии');
  await placeholder.waitFor();
  const placeholderImage = await placeholder.evaluate((element) => getComputedStyle(element, '::before').backgroundImage);
  assert.match(placeholderImage, /creamly-cone\.webp/);
  await page.screenshot({ path: captures + '/image-absent.png' });
  await page.unroute('**/media/products/vanilla.png');
  await page.route('**/api/products?*', (route) => route.fulfill({ status: 503, json: { error: { message: 'База данных временно недоступна.' } } }));
  await page.goto(root + '/catalog');
  await page.getByRole('alert').getByText('База данных временно недоступна.').waitFor();
  await page.unroute('**/api/products?*');
  const retry = page.getByRole('button', { name: 'Повторить' });
  const recovered = page.getByText('Найдено: 3');
  await retry.or(recovered).first().waitFor();
  if (await retry.isVisible()) await retry.click({ timeout: 1500 }).catch(() => {});
  await recovered.waitFor();
  await page.goto(root + '/products/100000');
  await page.getByText('Товар не найден или недоступен.').waitFor();

  await page.getByRole('link', { name: 'Войти', exact: true }).click();
  await page.getByRole('heading', { name: 'Вход в аккаунт' }).waitFor();
  await screen(page, 'desktop-login');
  await page.getByRole('link', { name: 'Зарегистрироваться' }).click();
  await page.getByRole('heading', { name: 'Регистрация' }).waitFor();
  await screen(page, 'desktop-register', true);
  await page.getByLabel('Имя', { exact: true }).fill('Покупатель Каталога');
  await page.getByLabel('Электронная почта').fill(userEmail);
  await page.getByLabel('Пароль', { exact: true }).fill(pass);
  await page.getByLabel('Повторите пароль').fill('ДругойПароль');
  await page.getByRole('button', { name: 'Зарегистрироваться' }).click();
  await page.getByText('Пароли должны совпадать.').waitFor();
  await page.getByLabel('Повторите пароль').fill(pass);
  await page.getByRole('button', { name: 'Зарегистрироваться' }).click();
  await page.getByText('Аккаунт создан. Теперь можно войти.').waitFor();
  assert.equal(await page.getByLabel('Электронная почта').inputValue(), userEmail);
  await page.getByLabel('Пароль', { exact: true }).fill(pass);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await page.getByText('Покупатель Каталога', { exact: true }).waitFor();
  await page.reload();
  await page.getByRole('button', { name: 'Выйти' }).waitFor();
  await page.getByRole('button', { name: 'Выйти' }).click();
  await page.getByRole('link', { name: 'Войти', exact: true }).waitFor();
  await page.getByRole('link', { name: 'О магазине', exact: true }).first().click();
  await page.getByRole('heading', { name: 'О магазине' }).waitFor();
  console.log('PASS desktop navigation, filters, variants, error states, registration, login and logout');

  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, deviceScaleFactor: 1, hasTouch: true });
  mobile.on('pageerror', (error) => errors.push(error.message));
  await mobile.goto(root);
  await mobile.getByRole('heading', { name: 'Ванильное мороженое' }).waitFor();
  await screen(mobile, 'mobile-home');
  await mobile.getByRole('navigation', { name: 'Мобильная навигация' }).getByRole('link', { name: 'Каталог' }).tap();
  await mobile.getByText('Найдено: 3').waitFor();
  assert.equal(await mobile.getByRole('button', { name: 'Фильтры' }).getAttribute('aria-expanded'), 'false');
  await screen(mobile, 'mobile-catalog');
  await mobile.getByRole('button', { name: 'Фильтры' }).tap();
  await mobile.getByLabel('Классика', { exact: true }).check();
  await mobile.getByRole('button', { name: 'Применить' }).tap();
  await mobile.getByText('Найдено: 1').waitFor();
  await mobile.getByRole('link', { name: 'Ванильное мороженое', exact: true }).tap();
  await mobile.getByRole('heading', { name: 'Ванильное мороженое', exact: true }).waitFor();
  await screen(mobile, 'mobile-product', true);
  await mobile.getByRole('navigation', { name: 'Мобильная навигация' }).getByRole('link', { name: 'Профиль' }).tap();
  await mobile.getByRole('heading', { name: 'Вход в аккаунт' }).waitFor();
  await screen(mobile, 'mobile-login', true);
  await mobile.getByRole('link', { name: 'Зарегистрироваться' }).tap();
  await mobile.getByRole('heading', { name: 'Регистрация' }).waitFor();
  await screen(mobile, 'mobile-register', true);
  await mobile.setViewportSize({ width: 320, height: 720 });
  await mobile.goto(root + '/products/' + vanilla.id);
  await mobile.getByRole('heading', { name: 'Ванильное мороженое' }).waitFor();
  await screen(mobile, 'small-mobile-product');
  assert.deepEqual(errors, []);
  console.log('PASS mobile navigation, image loading, Nunito and no horizontal overflow');
} finally {
  if (browser) await browser.close();
  await pool.query('DELETE FROM creamly.users WHERE email=$1', [userEmail]);
  await pool.end();
}

