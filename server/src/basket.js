import { Router } from 'express';
import { imageUrl, isId } from './catalog.js';
import { HttpError } from './http-errors.js';
import { buyerTransaction } from './buyer-db.js';

const maxLines = 100;
const maxQuantity = 99;

const invalid = () => new HttpError(400, 'INVALID_BASKET', 'Проверьте товар и количество.');
const unavailable = () => new HttpError(409, 'ITEM_UNAVAILABLE', 'Этот товар или фасовка сейчас недоступны.');
const conflict = () => new HttpError(409, 'CART_CHANGED', 'Корзина изменилась. Проверьте её и повторите действие.');
const cartFull = () => new HttpError(409, 'CART_FULL', 'В корзине может быть до 100 разных фасовок.');

function validQuantity(value, min = 0) {
  return Number.isInteger(value) && value >= min && value <= maxQuantity;
}

function withImage({ image_key, ...item }) {
  return { ...item, imageUrl: imageUrl(image_key) };
}

async function transaction(pool, buyer, run, lockCart = false) {
  try {
    return await buyerTransaction(pool, buyer, run, { lockCart });
  } catch (error) {
    if (error.code === '23514') throw unavailable();
    throw error;
  }
}

export async function readCart(client) {
  const { rows } = await client.query(
    'SELECT variant_id::text AS "variantId", product_id::text AS id, product_name AS name, ' +
    'portion, unit, unit_price AS price, quantity, available, image_key FROM creamly.buyer_cart() ORDER BY variant_id',
  );
  return rows.map(withImage);
}

async function updateItem(client, variantId, quantity) {
  await client.query('SELECT creamly.set_cart_item($1, $2)', [variantId, quantity]);
}

function mergeLines(body) {
  const items = body?.items;
  if (!Array.isArray(items) || items.length === 0 || items.length > maxLines ||
      !items.every((item) => isId(item?.variantId) && validQuantity(item.quantity, 1) && validQuantity(item.before)) ||
      new Set(items.map((item) => item.variantId)).size !== items.length) throw invalid();
  return items;
}

export function createBasket(catalogPool, buyerPool, requireBuyer) {
  const router = Router();

  router.get('/cart/preview', async (request, response) => {
    const ids = request.query.variant === undefined ? [] : [].concat(request.query.variant);
    if (ids.length > maxLines || !ids.every(isId)) throw invalid();
    const { rows } = await catalogPool.query(
      'SELECT variant_id::text AS "variantId", product_id::text AS id, name, portion, unit, price, image_key ' +
      'FROM creamly.v_catalog WHERE variant_id = ANY ($1::bigint[])',
      [ids],
    );
    response.json({ items: rows.map(withImage) });
  });

  router.get('/cart', requireBuyer, async (request, response) => {
    response.json({ items: await transaction(buyerPool, request.user.id, readCart) });
  });

  router.put('/cart/items/:id', requireBuyer, async (request, response) => {
    const variantId = request.params.id;
    const { quantity, before } = request.body ?? {};
    if (!isId(variantId) || !validQuantity(quantity) || !validQuantity(before)) throw invalid();
    const items = await transaction(buyerPool, request.user.id, async (client) => {
      const current = await readCart(client);
      const existing = current.find((item) => item.variantId === variantId);
      if ((existing?.quantity ?? 0) !== before) throw conflict();
      if (!existing && quantity && current.length >= maxLines) throw cartFull();
      await updateItem(client, variantId, quantity);
      return readCart(client);
    }, true);
    response.json({ items });
  });

  router.post('/cart/merge', requireBuyer, async (request, response) => {
    const incoming = mergeLines(request.body);
    const result = await transaction(buyerPool, request.user.id, async (client) => {
      const items = await readCart(client);
      const quantities = new Map(items.map((item) => [item.variantId, item.quantity]));
      const { rows } = await client.query(
        'SELECT variant_id::text AS id FROM creamly.v_catalog WHERE variant_id = ANY ($1::bigint[])',
        [incoming.map((item) => item.variantId)],
      );
      const available = new Set(rows.map(({ id }) => id));
      const selected = incoming.filter((item) => available.has(item.variantId)).map((item) => ({
        ...item, target: Math.min(maxQuantity, item.before + item.quantity), current: quantities.get(item.variantId) ?? 0,
      }));
      const skipped = incoming.length - selected.length;
      const capped = selected.filter((item) => item.before + item.quantity > maxQuantity).length;
      if (selected.every((item) => item.current === item.target)) return { items, skipped, capped };
      if (!selected.every((item) => item.current === item.before)) throw conflict();
      if (items.length + selected.filter((item) => item.current === 0).length > maxLines) throw cartFull();
      for (const item of selected) {
        await updateItem(client, item.variantId, item.target);
      }
      return { items: await readCart(client), skipped, capped };
    }, true);
    response.json(result);
  });

  router.get('/favorites', requireBuyer, async (request, response) => {
    const products = await transaction(buyerPool, request.user.id, async (client) => {
      const { rows } = await client.query(
        'SELECT DISTINCT ON (product_id) product_id::text AS id, name, image_key, variant_id::text AS "variantId", ' +
        'portion, unit, price FROM creamly.buyer_favorites() ORDER BY product_id, price, variant_id',
      );
      return rows.map(withImage);
    });
    response.json({ products });
  });

  router.put('/favorites/:id', requireBuyer, async (request, response) => {
    const id = request.params.id;
    const selected = request.body?.selected;
    if (!isId(id) || typeof selected !== 'boolean') throw invalid();
    await transaction(buyerPool, request.user.id, (client) =>
      client.query('SELECT creamly.set_favorite($1, $2)', [id, selected]));
    response.sendStatus(204);
  });

  return router;
}
