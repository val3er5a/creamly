-- Demonstration only; rollback preserves seed. Real API commits on success.
BEGIN ISOLATION LEVEL SERIALIZABLE;
SET LOCAL ROLE creamly_buyer;
SELECT set_config('creamly.user_id','1',true);
SELECT creamly.set_cart_item(1,1);
SELECT creamly.checkout('Покупатель А','+79000000001',NULL,'[{"variant_id":1,"quantity":1,"unit_price":290}]');
SET CONSTRAINTS ALL IMMEDIATE;
SELECT * FROM creamly.buyer_orders() ORDER BY order_id DESC;
ROLLBACK;
