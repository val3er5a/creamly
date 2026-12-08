import { Router } from 'express';
import { setTimeout as delay } from 'node:timers/promises';
import { readCart } from './basket.js';
import { buyerTransaction } from './buyer-db.js';
import { isId } from './catalog.js';
import { HttpError } from './http-errors.js';

function readOrder(body) {
  const { name, phone, comment, items, lastOrderId } = body ?? {};
  const fields = {};
  const contactName = typeof name === 'string' ? name.trim() : '';
  const contactPhone = typeof phone === 'string' && phone.length <= 40 ? phone.replace(/[\s()-]/g, '') : '';
  if (!contactName || [...contactName].length > 100 || contactName.includes('\0')) fields.name = 'Укажите имя до 100 символов.';
  if (!/^\+?[0-9]{7,15}$/.test(contactPhone)) fields.phone = 'Укажите телефон из 7–15 цифр.';
  if (comment != null && (typeof comment !== 'string' || [...comment].length > 1000 || comment.includes('\0'))) {
    fields.comment = 'Комментарий должен содержать не более 1000 символов.';
  }
  if (Object.keys(fields).length) throw new HttpError(400, 'VALIDATION_ERROR', 'Проверьте контактные данные.', fields);
  if ((lastOrderId !== null && !isId(lastOrderId)) || !Array.isArray(items) || items.length < 1 || items.length > 100 ||
      !items.every((item) => isId(item?.variantId) && Number.isInteger(item.quantity) && item.quantity >= 1 && item.quantity <= 99 &&
        typeof item.price === 'string' && /^\d{1,10}\.\d{2}$/.test(item.price)) ||
      new Set(items.map(({ variantId }) => variantId)).size !== items.length) {
    throw new HttpError(400, 'INVALID_ORDER', 'Обновите состав заказа и проверьте его перед подтверждением.');
  }
  return { contactName, contactPhone, comment: comment?.trim() || null, items, lastOrderId };
}

async function latestOrder(client) {
  const { rows: [row] } = await client.query('SELECT max(order_id)::text AS id FROM creamly.buyer_orders()');
  return row.id;
}

export async function readOrderDetails(db, id, admin = false) {
  const source = admin ? 'creamly.v_order_details' : 'creamly.buyer_orders()';
  const { rows } = await db.query(
    'SELECT order_id::text AS id, created_at AS "createdAt", status, total_amount AS total, ' +
    'contact_name AS name, contact_phone AS phone, comment, order_item_id::text AS "itemId", ' +
    'product_name AS "productName", portion, unit, unit_price AS price, quantity, line_total AS "lineTotal" ' +
    'FROM ' + source + ' WHERE order_id = $1 ORDER BY order_item_id', [id],
  );
  if (!rows.length) return null;
  const { createdAt, status, total, name, phone, comment } = rows[0];
  return {
    order: { id, createdAt, status, total, name, phone, comment },
    items: rows.map(({ itemId, productName, portion, unit, price, quantity, lineTotal }) =>
      ({ itemId, productName, portion, unit, price, quantity, lineTotal })),
  };
}

async function checkout(pool, buyer, order) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await buyerTransaction(pool, buyer, async (client) => {
        if (await latestOrder(client) !== order.lastOrderId) {
          throw new HttpError(409, 'ORDER_HISTORY_CHANGED', 'С момента открытия формы появился новый заказ. Проверьте историю заказов.');
        }
        const { rows: [row] } = await client.query(
          'SELECT creamly.checkout($1, $2, $3, (' +
          "SELECT jsonb_agg(jsonb_build_object('variant_id', line.\"variantId\", 'quantity', line.quantity, 'unit_price', line.price) ORDER BY line.\"variantId\") " +
          'FROM jsonb_to_recordset($4::jsonb) AS line("variantId" bigint, quantity integer, price numeric)' +
          '))::text AS id',
          [order.contactName, order.contactPhone, order.comment, JSON.stringify(order.items)],
        );
        return row.id;
      }, { lockCart: true, serializable: true });
    } catch (error) {
      if (error.code === '23514') {
        throw new HttpError(409, 'CART_CHANGED', 'Корзина изменилась. Проверьте состав и подтвердите заказ ещё раз.');
      }
      if (error.code === '22003') {
        throw new HttpError(422, 'ORDER_LIMIT', 'Сумма заказа слишком велика. Уменьшите количество товаров.');
      }
      if (error.code !== '40001') throw error;
      if (attempt === 2) throw new HttpError(409, 'CART_CHANGED', 'Корзина обновляется. Проверьте её и попробуйте ещё раз.');
      await delay(20 * (attempt + 1));
    }
  }
}

export function createOrders(pool, requireBuyer) {
  const router = Router();

  router.get('/checkout', requireBuyer, async (request, response) => {
    const quote = await buyerTransaction(pool, request.user.id, async (client) => ({
      items: await readCart(client),
      lastOrderId: await latestOrder(client),
    }), { lockCart: true });
    response.json(quote);
  });

  router.post('/orders', requireBuyer, async (request, response) => {
    const id = await checkout(pool, request.user.id, readOrder(request.body));
    response.location('/api/orders/' + id).status(201).json({ id });
  });

  router.get('/profile', requireBuyer, async (request, response) => {
    const user = await buyerTransaction(pool, request.user.id, async (client) => {
      const { rows: [profile] } = await client.query(
        'SELECT name, email, phone, created_at AS "createdAt" FROM creamly.buyer_profile()',
      );
      return profile;
    });
    if (!user) throw new HttpError(404, 'PROFILE_NOT_FOUND', 'Профиль не найден.');
    response.json({ user });
  });

  router.get('/orders', requireBuyer, async (request, response) => {
    const orders = await buyerTransaction(pool, request.user.id, async (client) => {
      const { rows } = await client.query(
        'SELECT order_id::text AS id, created_at AS "createdAt", status, total_amount AS total, ' +
        'sum(quantity)::int AS quantity FROM creamly.buyer_orders() ' +
        'GROUP BY order_id, created_at, status, total_amount ORDER BY created_at DESC, order_id DESC',
      );
      return rows;
    });
    response.json({ orders });
  });

  router.get('/orders/:id', requireBuyer, async (request, response) => {
    const notFound = () => new HttpError(404, 'ORDER_NOT_FOUND', 'Заказ не найден.');
    if (!isId(request.params.id)) throw notFound();
    const result = await buyerTransaction(pool, request.user.id, (client) => readOrderDetails(client, request.params.id));
    if (!result) throw notFound();
    response.json(result);
  });

  return router;
}
