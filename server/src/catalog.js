import { Router } from 'express';
import { HttpError } from './http-errors.js';

const orderBy = new Map([
  ['popular', 'popularity DESC, product_id'],
  ['price-asc', 'price, product_id'],
  ['price-desc', 'price DESC, product_id'],
]);

export function isId(value) {
  return typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n;
}

function readFilters(query) {
  const { q = '', category, minPrice, maxPrice, natural, new: isNew, hits, sort = 'popular' } = query;
  const categoryIds = category === undefined ? [] : [].concat(category);
  const fields = {};
  const pricePattern = /^(?:\d{1,10}(?:\.\d{1,2})?|\.\d{1,2})$/;

  if (typeof q !== 'string' || [...q.trim()].length > 100 || q.includes('\0')) {
    fields.q = 'Введите запрос длиной до 100 символов.';
  }
  if (categoryIds.length > 50 || !categoryIds.every(isId)) {
    fields.category = 'Выберите категории из списка.';
  }
  for (const [key, value] of [['minPrice', minPrice], ['maxPrice', maxPrice]]) {
    if (value !== undefined && (typeof value !== 'string' || !pricePattern.test(value))) {
      fields[key] = 'Укажите цену в рублях с точностью до двух знаков.';
    }
  }
  if (!fields.minPrice && !fields.maxPrice && Number(minPrice) > Number(maxPrice)) {
    fields.maxPrice = 'Максимальная цена должна быть не ниже минимальной.';
  }
  if ([natural, isNew, hits].some((value) => value !== undefined && value !== '1')) {
    fields.filters = 'Укажите допустимые значения фильтров.';
  }
  if (!orderBy.has(sort)) {
    fields.sort = 'Выберите порядок сортировки из списка.';
  }
  if (Object.keys(fields).length) {
    throw new HttpError(400, 'INVALID_FILTERS', 'Проверьте параметры каталога.', fields);
  }

  return [q.trim(), categoryIds, minPrice ?? null, maxPrice ?? null, natural === '1', isNew === '1', hits === '1', sort];
}

export function imageUrl(key) {
  return key === 'placeholder.png' ? null : '/media/products/' + encodeURIComponent(key);
}

export function createCatalog(pool) {
  const router = Router();

  router.get('/categories', async (_request, response) => {
    const { rows } = await pool.query(
      'SELECT category_id::text AS id, name, description FROM creamly.categories ORDER BY name, category_id',
    );
    response.json({ categories: rows });
  });

  router.get('/products', async (request, response) => {
    const [search, categoryIds, minPrice, maxPrice, natural, isNew, hits, sort] = readFilters(request.query);
    const order = orderBy.get(sort);
    const { rows } = await pool.query(
      'WITH matching AS (' +
      ' SELECT DISTINCT ON (product_id) product_id, name, category_name, image_key, is_new, variant_id, portion, unit, price, popularity' +
      ' FROM creamly.v_catalog' +
      ' WHERE strpos(lower(name), lower($1)) > 0' +
      ' AND (cardinality($2::bigint[]) = 0 OR category_id = ANY ($2))' +
      ' AND ($3::numeric IS NULL OR price >= $3) AND ($4::numeric IS NULL OR price <= $4)' +
      ' AND (NOT $5::boolean OR is_natural) AND (NOT $6::boolean OR is_new)' +
      ' AND (NOT $7::boolean OR popularity > 0)' +
      ' ORDER BY product_id, price, variant_id' +
      ') SELECT product_id::text AS id, name, category_name AS category, image_key, is_new AS "isNew",' +
      ' variant_id::text AS "variantId", portion, unit, price, popularity FROM matching ORDER BY ' + order,
      [search, categoryIds, minPrice, maxPrice, natural, isNew, hits],
    );
    response.json({
      products: rows.map(({ image_key, ...product }) => ({ ...product, imageUrl: imageUrl(image_key) })),
    });
  });

  router.get('/products/:id', async (request, response) => {
    const notFound = () => new HttpError(404, 'PRODUCT_NOT_FOUND', 'Товар не найден или недоступен.');
    if (!isId(request.params.id)) throw notFound();

    const { rows } = await pool.query(
      'SELECT product_id::text AS id, name, description, flavor, ingredients, category_id::text AS "categoryId",' +
      ' category_name AS category, image_key, is_new AS "isNew", is_natural AS "isNatural",' +
      ' no_preservatives AS "noPreservatives", is_vegetarian AS "isVegetarian",' +
      ' variant_id::text AS "variantId", portion, unit, price' +
      ' FROM creamly.v_catalog WHERE product_id = $1 ORDER BY unit, portion, variant_id',
      [request.params.id],
    );
    if (!rows.length) throw notFound();

    const { image_key, variantId, portion, unit, price, ...product } = rows[0];
    response.json({
      product: { ...product, imageUrl: imageUrl(image_key) },
      variants: rows.map((row) => ({ id: row.variantId, portion: row.portion, unit: row.unit, price: row.price })),
    });
  });

  return router;
}
