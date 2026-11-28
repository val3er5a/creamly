-- Catalog: one card per product, lowest available price; use variant list on product page.
SELECT DISTINCT ON (product_id) product_id,name,category_name,variant_id,portion,unit,price,image_key,popularity
FROM creamly.v_catalog WHERE lower(name) LIKE 'ваниль%' AND price BETWEEN 100 AND 1000
ORDER BY product_id,price,variant_id;
-- Popularity ranking (one card per product), new and natural filters use is_new/is_natural.
SELECT * FROM (SELECT DISTINCT ON(product_id) product_id,name,price,popularity FROM creamly.v_catalog ORDER BY product_id,price,variant_id) c
ORDER BY popularity DESC,product_id;
SELECT * FROM creamly.v_order_details ORDER BY order_id,order_item_id;
SELECT * FROM creamly.v_daily_orders ORDER BY report_date;
-- Audit: returns no rows on a consistent database.
SELECT o.order_id,o.total_amount,creamly.order_total(o.order_id) AS calculated
FROM creamly.orders o WHERE o.total_amount IS DISTINCT FROM creamly.order_total(o.order_id);
SELECT o.order_id FROM creamly.orders o JOIN creamly.users u USING(user_id) WHERE u.role<>'buyer';
-- Aggregate by category and status; value is order amount, not confirmed payment.
SELECT c.name,count(DISTINCT o.order_id) AS orders_count,sum(i.quantity) AS units,sum(i.quantity*i.unit_price) AS order_value
FROM creamly.order_items i JOIN creamly.orders o USING(order_id) JOIN creamly.product_variants v USING(variant_id)
JOIN creamly.products p USING(product_id) JOIN creamly.categories c USING(category_id)
WHERE o.status<>'cancelled' GROUP BY c.category_id,c.name ORDER BY order_value DESC;
-- Top 5 products by booked units in previous calendar month, Moscow time.
WITH bounds AS (SELECT date_trunc('month',now() AT TIME ZONE 'Europe/Moscow') AS end_local)
SELECT p.product_id,p.name,sum(i.quantity) AS units,sum(i.quantity*i.unit_price) AS order_value
FROM creamly.order_items i JOIN creamly.orders o USING(order_id) JOIN creamly.product_variants v USING(variant_id)
JOIN creamly.products p USING(product_id) CROSS JOIN bounds b
WHERE o.status<>'cancelled' AND o.created_at >= ((b.end_local-interval '1 month') AT TIME ZONE 'Europe/Moscow')
AND o.created_at < (b.end_local AT TIME ZONE 'Europe/Moscow') GROUP BY p.product_id,p.name ORDER BY units DESC,p.product_id LIMIT 5;
EXPLAIN (ANALYZE,BUFFERS) SELECT * FROM creamly.products WHERE is_active AND lower(name) LIKE 'ваниль%';
EXPLAIN (ANALYZE,BUFFERS) SELECT * FROM creamly.product_variants WHERE is_available AND price BETWEEN 200 AND 600;
EXPLAIN (ANALYZE,BUFFERS) SELECT * FROM creamly.orders WHERE user_id=1 ORDER BY created_at DESC;
