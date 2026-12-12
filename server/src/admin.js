import { Router } from 'express';
import { imageUrl, isId } from './catalog.js';
import { HttpError } from './http-errors.js';
import { readOrderDetails } from './orders.js';
import { readReports } from './reports.js';
import { discardImage, imageForm, saveImage } from './product-images.js';

const transitions = { new: ['processing', 'cancelled'], processing: ['completed', 'cancelled'], completed: [], cancelled: [] };
const invalid = (fields) => new HttpError(400, 'VALIDATION_ERROR', 'Проверьте поля формы.', fields);
const missing = () => new HttpError(404, 'NOT_FOUND', 'Запись не найдена.');

function getId(value) {
  if (!isId(value)) throw missing();
  return value;
}

function field(body, name, limit, errors, message, required = true) {
  const raw = body?.[name];
  const value = typeof raw === 'string' ? raw.trim() : '';
  if ((required && !value) || (raw != null && typeof raw !== 'string') ||
      [...value].length > limit || value.includes('\0')) errors[name] = message;
  return value;
}

function categoryFields(body) {
  const errors = {};
  const name = field(body, 'name', 100, errors, 'Укажите название до 100 символов.');
  const description = field(body, 'description', 2000, errors, 'Сократите описание до 2000 символов.', false);
  if (Object.keys(errors).length) throw invalid(errors);
  return [name, description || null];
}

function productFields(raw) {
  let body;
  try { body = JSON.parse(raw); } catch { throw invalid(); }
  const errors = {};
  if (!isId(body?.categoryId)) errors.categoryId = 'Выберите категорию товара.';
  const name = field(body, 'name', 150, errors, 'Укажите название до 150 символов.');
  const description = field(body, 'description', 2000, errors, 'Укажите описание до 2000 символов.');
  const flavor = field(body, 'flavor', 100, errors, 'Укажите вкус до 100 символов.');
  const ingredients = field(body, 'ingredients', 2000, errors, 'Укажите состав до 2000 символов.');
  const flags = ['isNatural', 'noPreservatives', 'isVegetarian', 'isNew'].map((key) => body?.[key]);
  if (flags.some((value) => typeof value !== 'boolean')) errors.flags = 'Некорректные характеристики товара.';
  if (Object.keys(errors).length) throw invalid(errors);
  return [body.categoryId, name, description, flavor, ingredients, ...flags];
}

function variantFields(body, create) {
  const { price, available, portion, unit } = body ?? {};
  const errors = {};
  if (typeof price !== 'string' || !/^\d{1,10}(?:\.\d{1,2})?$/.test(price) || !/[1-9]/.test(price)) {
    errors.price = 'Укажите положительную цену с точностью до копеек.';
  }
  if (typeof available !== 'boolean') errors.available = 'Укажите доступность фасовки.';
  if (create && (!Number.isInteger(portion) || portion < 1 || portion > 10000)) errors.portion = 'Укажите целое число от 1 до 10 000.';
  if (create && unit !== 'g' && unit !== 'ml') errors.unit = 'Выберите граммы или миллилитры.';
  if (Object.keys(errors).length) throw invalid(errors);
  return create ? [portion, unit, price, available] : [price, available];
}

function photo({ image_key, ...product }) {
  return { ...product, imageUrl: imageUrl(image_key) };
}

const productColumns = 'p.product_id::text AS id, p.name, p.category_id::text AS "categoryId", c.name AS category, ' +
  'p.description, p.flavor, p.ingredients, p.image_key, p.is_active AS active, ' +
  'p.is_natural AS "isNatural", p.no_preservatives AS "noPreservatives", p.is_vegetarian AS "isVegetarian", p.is_new AS "isNew"';

async function saveProduct(pool, values, file, id) {
  const key = await saveImage(file);
  let client;
  let releaseError;
  let commitSent = false;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    let oldKey;
    if (id) {
      const { rows: [previous] } = await client.query('SELECT image_key FROM creamly.products WHERE product_id=$1 FOR UPDATE', [id]);
      if (!previous) throw missing();
      oldKey = previous.image_key;
      await client.query(
        'UPDATE creamly.products SET category_id=$1,name=$2,description=$3,flavor=$4,ingredients=$5,' +
        'is_natural=$6,no_preservatives=$7,is_vegetarian=$8,is_new=$9,image_key=coalesce($10,image_key) WHERE product_id=$11',
        [...values, key, id],
      );
    } else {
      const { rows: [created] } = await client.query(
        'INSERT INTO creamly.products(category_id,name,description,flavor,ingredients,is_natural,no_preservatives,is_vegetarian,is_new,image_key) ' +
        'VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING product_id::text AS id',
        [...values, key ?? 'placeholder.png'],
      );
      id = created.id;
    }
    commitSent = true;
    await client.query('COMMIT');
    if (key) await discardImage(oldKey);
    return id;
  } catch (error) {
    if (client) {
      try { await client.query('ROLLBACK'); } catch (rollbackError) { releaseError = rollbackError; }
    }
    // Keep the new photo if PostgreSQL may have committed before the connection failed.
    if (!commitSent || error.code === '40001' || /^23/.test(error.code ?? '')) await discardImage(key);
    throw error;
  } finally {
    client?.release(releaseError);
  }
}

export function createAdmin(pool, requireAdmin) {
  const router = Router();
  router.use(requireAdmin);
  router.get('/access', (_request, response) => response.sendStatus(204));
  router.get('/reports', async (request, response) => {
    response.json(await readReports(pool, request.query));
  });
  router.get('/reports/daily.csv', async (request, response) => {
    const { period, daily } = await readReports(pool, request.query, true);
    const lines = daily.map(({ date, orders, cancelled, value, completed }) => [date, orders, cancelled, value, completed].join(','));
    response.attachment('orders_' + period.from + '_' + period.to + '.csv').type('text/csv')
      .send('\ufeff' + ['report_date,orders_count,cancelled_count,order_value,completed_value', ...lines].join('\r\n') + '\r\n');
  });

  router.post('/categories', async (request, response) => {
    const { rows: [category] } = await pool.query(
      'INSERT INTO creamly.categories(name,description) VALUES ($1,$2) RETURNING category_id::text AS id',
      categoryFields(request.body),
    );
    response.status(201).json(category);
  });
  router.put('/categories/:id', async (request, response) => {
    const { rowCount } = await pool.query('UPDATE creamly.categories SET name=$1,description=$2 WHERE category_id=$3',
      [...categoryFields(request.body), getId(request.params.id)]);
    if (!rowCount) throw missing();
    response.sendStatus(204);
  });
  router.delete('/categories/:id', async (request, response) => {
    const { rowCount } = await pool.query('DELETE FROM creamly.categories WHERE category_id=$1', [getId(request.params.id)]);
    if (!rowCount) throw missing();
    response.sendStatus(204);
  });

  router.get('/products', async (_request, response) => {
    const { rows } = await pool.query(
      'SELECT p.product_id::text AS id, p.name, p.image_key, p.is_active AS active, c.name AS category, ' +
      'variants.count AS "variantCount", variants.price FROM creamly.products p JOIN creamly.categories c USING(category_id) ' +
      'CROSS JOIN LATERAL (SELECT count(*)::int AS count, min(price) FILTER (WHERE is_available) AS price ' +
      'FROM creamly.product_variants v WHERE v.product_id=p.product_id) variants ORDER BY lower(p.name), p.product_id',
    );
    response.json({ products: rows.map(photo) });
  });
  router.get('/products/:id', async (request, response) => {
    const id = getId(request.params.id);
    const { rows: [product] } = await pool.query(
      'SELECT ' + productColumns + ' FROM creamly.products p JOIN creamly.categories c USING(category_id) WHERE p.product_id=$1', [id],
    );
    if (!product) throw missing();
    const { rows: variants } = await pool.query(
      'SELECT variant_id::text AS id, portion, unit, price, is_available AS available FROM creamly.product_variants WHERE product_id=$1 ORDER BY unit,portion,variant_id', [id],
    );
    response.json({ product: photo(product), variants });
  });
  router.post('/products', imageForm, async (request, response) => {
    const id = await saveProduct(pool, productFields(request.body?.product), request.file);
    response.status(201).json({ id });
  });
  router.put('/products/:id', imageForm, async (request, response) => {
    await saveProduct(pool, productFields(request.body?.product), request.file, getId(request.params.id));
    response.sendStatus(204);
  });
  router.patch('/products/:id/visibility', async (request, response) => {
    const active = request.body?.active;
    if (typeof active !== 'boolean') throw invalid();
    const { rowCount } = await pool.query('UPDATE creamly.products SET is_active=$1 WHERE product_id=$2', [active, getId(request.params.id)]);
    if (!rowCount) throw missing();
    response.sendStatus(204);
  });
  router.post('/products/:id/variants', async (request, response) => {
    const { rows: [variant] } = await pool.query(
      'INSERT INTO creamly.product_variants(product_id,portion,unit,price,is_available) ' +
      'SELECT product_id,$2,$3,$4,$5 FROM creamly.products WHERE product_id=$1 RETURNING variant_id::text AS id',
      [getId(request.params.id), ...variantFields(request.body, true)],
    );
    if (!variant) throw missing();
    response.status(201).json(variant);
  });
  router.put('/products/:id/variants/:variantId', async (request, response) => {
    const { rowCount } = await pool.query(
      'UPDATE creamly.product_variants SET price=$1,is_available=$2 WHERE product_id=$3 AND variant_id=$4',
      [...variantFields(request.body, false), getId(request.params.id), getId(request.params.variantId)],
    );
    if (!rowCount) throw missing();
    response.sendStatus(204);
  });

  router.get('/orders', async (_request, response) => {
    const { rows: orders } = await pool.query(
      'SELECT order_id::text AS id, created_at AS "createdAt", contact_name AS name, status, total_amount AS total ' +
      'FROM creamly.orders ORDER BY created_at DESC, order_id DESC',
    );
    response.json({ orders });
  });
  router.get('/orders/:id', async (request, response) => {
    const details = await readOrderDetails(pool, getId(request.params.id), true);
    if (!details) throw missing();
    response.json({ ...details, nextStatuses: transitions[details.order.status] });
  });
  router.patch('/orders/:id/status', async (request, response) => {
    const id = getId(request.params.id);
    const { status, before } = request.body ?? {};
    if (typeof status !== 'string' || typeof before !== 'string' ||
        !Object.hasOwn(transitions, status) || !Object.hasOwn(transitions, before)) throw invalid();
    if (!transitions[before].includes(status)) {
      throw new HttpError(409, 'STATUS_TRANSITION', 'Из этого статуса такой переход недоступен.');
    }
    const { rowCount } = await pool.query('UPDATE creamly.orders SET status=$1 WHERE order_id=$2 AND status=$3', [status, id, before]);
    if (!rowCount) {
      const exists = await pool.query('SELECT 1 FROM creamly.orders WHERE order_id=$1', [id]);
      if (!exists.rowCount) throw missing();
      throw new HttpError(409, 'ORDER_CHANGED', 'Статус уже изменился. Проверьте заказ ещё раз.');
    }
    response.sendStatus(204);
  });

  router.use((error, _request, _response, next) => {
    const conflicts = {
      uq_categories_name: 'Категория с таким названием уже существует.',
      product_variants_product_id_portion_unit_key: 'Такая фасовка уже добавлена.',
      products_category_id_fkey: 'Категория используется товарами или уже удалена.',
    };
    if (['23001', '23503', '23505'].includes(error.code) && Object.hasOwn(conflicts, error.constraint)) {
      return next(new HttpError(409, 'CATALOG_CONFLICT', conflicts[error.constraint]));
    }
    return next(error);
  });
  return router;
}
