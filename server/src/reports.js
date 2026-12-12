import { HttpError } from './http-errors.js';

const invalidRange = () => new HttpError(400, 'INVALID_REPORT_RANGE', 'Укажите период до 366 дней включительно.');

function day(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) throw invalidRange();
  const parsed = new Date(value + 'T00:00:00Z');
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw invalidRange();
  return parsed.getTime();
}

async function reportPeriod(client, { from, to }) {
  if (from !== undefined || to !== undefined) {
    const days = (day(to) - day(from)) / 86400000;
    if (days < 0 || days >= 366) throw invalidRange();
    return { from, to };
  }
  const { rows: [period] } = await client.query(`
    SELECT (day - 29)::text AS "from", day::text AS "to"
    FROM (SELECT (now() AT TIME ZONE 'Europe/Moscow')::date AS day) today
  `);
  return period;
}

async function dailyOrders(client, period) {
  const { rows } = await client.query(`
    SELECT days.day::text AS date, coalesce(v.orders_count,0)::text AS orders,
      coalesce(v.cancelled_count,0)::text AS cancelled, coalesce(v.order_value,0)::text AS value,
      coalesce(v.completed_value,0)::text AS completed
    FROM (SELECT $1::date + offset_day AS day FROM generate_series(0,$2::date-$1::date) offset_day) days
    LEFT JOIN creamly.v_daily_orders v ON v.report_date=days.day
    ORDER BY days.day DESC
  `, [period.from, period.to]);
  return rows;
}

export async function readReports(pool, query, csvOnly = false) {
  const client = await pool.connect();
  let releaseError;
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const period = await reportPeriod(client, query);
    const daily = await dailyOrders(client, period);
    const result = { period, daily };
    if (!csvOnly) {
      const { rows: categories } = await client.query(`
        SELECT c.name, count(DISTINCT o.order_id)::text AS orders, sum(i.quantity)::text AS units,
          sum(i.quantity*i.unit_price)::text AS value
        FROM creamly.order_items i JOIN creamly.orders o USING(order_id)
        JOIN creamly.product_variants v USING(variant_id) JOIN creamly.products p USING(product_id)
        JOIN creamly.categories c USING(category_id)
        WHERE o.status<>'cancelled' AND o.created_at >= ($1::date::timestamp AT TIME ZONE 'Europe/Moscow')
          AND o.created_at < (($2::date+1)::timestamp AT TIME ZONE 'Europe/Moscow')
        GROUP BY c.category_id,c.name ORDER BY sum(i.quantity*i.unit_price) DESC,c.category_id
      `, [period.from, period.to]);
      const { rows: top } = await client.query(`
        WITH bounds AS (SELECT date_trunc('month',now() AT TIME ZONE 'Europe/Moscow') AS end_local)
        SELECT p.name, sum(i.quantity)::text AS units, sum(i.quantity*i.unit_price)::text AS value
        FROM creamly.order_items i JOIN creamly.orders o USING(order_id)
        JOIN creamly.product_variants v USING(variant_id) JOIN creamly.products p USING(product_id) CROSS JOIN bounds b
        WHERE o.status<>'cancelled' AND o.created_at >= ((b.end_local-interval '1 month') AT TIME ZONE 'Europe/Moscow')
          AND o.created_at < (b.end_local AT TIME ZONE 'Europe/Moscow')
        GROUP BY p.product_id,p.name ORDER BY sum(i.quantity) DESC,p.product_id LIMIT 5
      `);
      Object.assign(result, { categories, top });
    }
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (rollbackError) { releaseError = rollbackError; }
    throw error;
  } finally {
    client.release(releaseError);
  }
}
