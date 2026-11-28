\set ON_ERROR_STOP on
-- Run as owner/superuser on seeded test database. All changes roll back.
BEGIN ISOLATION LEVEL SERIALIZABLE;
SET LOCAL ROLE creamly_auth;
DO $$ DECLARE h text; uid bigint; BEGIN
 SELECT password_hash INTO h FROM creamly.users WHERE user_id=1;
 uid:=creamly.register_buyer('Тест',' TEST@example.test ',h);
 IF NOT EXISTS(SELECT FROM creamly.users WHERE user_id=uid AND role='buyer' AND email='test@example.test') THEN RAISE EXCEPTION 'T1 registration failed'; END IF;
 BEGIN PERFORM creamly.register_buyer('Тест','TEST@example.test',h); RAISE EXCEPTION 'Duplicate email accepted'; EXCEPTION WHEN unique_violation THEN NULL; END;
END $$;
SET LOCAL ROLE creamly_session;
INSERT INTO creamly.sessions VALUES('test-session','{"userId":1}',(now() AT TIME ZONE 'UTC')+interval '1 hour');
DELETE FROM creamly.sessions WHERE sid='test-session';
RESET ROLE;
\echo T01 PASS
SET LOCAL ROLE creamly_admin;
DO $$ BEGIN
 BEGIN UPDATE creamly.product_variants SET price=0 WHERE variant_id=1; RAISE EXCEPTION 'Zero price accepted'; EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN INSERT INTO creamly.product_variants(product_id,portion,price) VALUES(1,50,290); RAISE EXCEPTION 'Duplicate portion accepted'; EXCEPTION WHEN unique_violation THEN NULL; END;
 -- PostgreSQL 18 reports ON DELETE RESTRICT as restrict_violation.
 BEGIN DELETE FROM creamly.categories WHERE category_id=1; RAISE EXCEPTION 'Referenced category deleted'; EXCEPTION WHEN foreign_key_violation OR restrict_violation THEN NULL; END;
END $$;
RESET ROLE;
\echo T02 PASS
SET LOCAL ROLE creamly_buyer;
SELECT set_config('creamly.user_id','1',true);
DO $$ BEGIN
 PERFORM creamly.set_cart_item(1,1); PERFORM creamly.set_cart_item(2,2); PERFORM creamly.set_cart_item(1,3);
 IF (SELECT count(*) FROM creamly.buyer_cart())<>2 OR (SELECT sum(quantity*unit_price) FROM creamly.buyer_cart())<>1910 THEN RAISE EXCEPTION 'Cart total failed'; END IF;
 BEGIN PERFORM creamly.set_cart_item(1,100); RAISE EXCEPTION 'Invalid quantity accepted'; EXCEPTION WHEN check_violation THEN NULL; END;
 PERFORM creamly.set_cart_item(1,0); PERFORM creamly.set_cart_item(2,0);
 IF EXISTS(SELECT FROM creamly.buyer_cart()) THEN RAISE EXCEPTION 'Cart deletion failed'; END IF;
 PERFORM creamly.set_favorite(2,true); PERFORM creamly.set_favorite(2,true);
 IF (SELECT count(DISTINCT product_id) FROM creamly.buyer_favorites())<>2 THEN RAISE EXCEPTION 'Favorites failed'; END IF;
 PERFORM creamly.set_favorite(2,false);
 BEGIN PERFORM creamly.checkout('Тест','+79000000001',NULL,'[]'); RAISE EXCEPTION 'Empty order accepted'; EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
RESET ROLE;
\echo T03 PASS
SET LOCAL ROLE creamly_buyer;
SELECT set_config('creamly.user_id','1',true);
DO $$ DECLARE oid bigint; BEGIN
 PERFORM creamly.set_cart_item(1,1); PERFORM creamly.set_cart_item(4,1);
 oid:=creamly.checkout('Тест','+79000000001',NULL,'[{"variant_id":1,"quantity":1,"unit_price":290},{"variant_id":4,"quantity":1,"unit_price":320}]');
 IF (SELECT count(*) FROM creamly.buyer_orders() WHERE order_id=oid AND total_amount=610 AND status='new')<>2 OR EXISTS(SELECT FROM creamly.buyer_cart()) THEN RAISE EXCEPTION 'Checkout failed'; END IF;
 BEGIN PERFORM creamly.checkout('Тест','+79000000001',NULL,'[{"variant_id":1,"quantity":1,"unit_price":290}]'); RAISE EXCEPTION 'Duplicate checkout accepted'; EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
RESET ROLE;
\echo T04 PASS
SET LOCAL ROLE creamly_buyer;
SELECT set_config('creamly.user_id','1',true);
SELECT creamly.set_cart_item(1,1);
SET LOCAL ROLE creamly_admin;
UPDATE creamly.product_variants SET price=310 WHERE variant_id=1;
SET LOCAL ROLE creamly_buyer;
DO $$ BEGIN
 BEGIN PERFORM creamly.checkout('Тест','+79000000001',NULL,'[{"variant_id":1,"quantity":1,"unit_price":290}]'); RAISE EXCEPTION 'Stale price accepted'; EXCEPTION WHEN check_violation THEN NULL; END;
 IF NOT EXISTS(SELECT FROM creamly.buyer_cart() WHERE variant_id=1 AND unit_price=310) OR NOT EXISTS(SELECT FROM creamly.buyer_orders() WHERE order_id=1 AND variant_id=1 AND unit_price=290) THEN RAISE EXCEPTION 'Price snapshot failed'; END IF;
END $$;
SET LOCAL ROLE creamly_admin;
UPDATE creamly.products SET is_active=false WHERE product_id=1;
SET LOCAL ROLE creamly_buyer;
DO $$ BEGIN
 BEGIN PERFORM creamly.checkout('Тест','+79000000001',NULL,'[{"variant_id":1,"quantity":1,"unit_price":310}]'); RAISE EXCEPTION 'Hidden product accepted'; EXCEPTION WHEN check_violation THEN NULL; END;
 IF NOT EXISTS(SELECT FROM creamly.buyer_cart() WHERE variant_id=1 AND NOT available) OR NOT EXISTS(SELECT FROM creamly.buyer_orders() WHERE order_id=1) THEN RAISE EXCEPTION 'History lost'; END IF;
END $$;
RESET ROLE;
\echo T05 PASS
SET LOCAL ROLE creamly_buyer;
SELECT set_config('creamly.user_id','2',true);
DO $$ BEGIN
 IF EXISTS(SELECT FROM creamly.buyer_orders() WHERE user_id<>2) OR EXISTS(SELECT FROM creamly.buyer_profile() WHERE user_id<>2) THEN RAISE EXCEPTION 'Foreign records exposed'; END IF;
 BEGIN PERFORM 1 FROM creamly.users; RAISE EXCEPTION 'Users exposed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN UPDATE creamly.orders SET status='cancelled'; RAISE EXCEPTION 'Buyer status write allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SET LOCAL ROLE creamly_catalog;
DO $$ BEGIN
 BEGIN PERFORM 1 FROM creamly.orders; RAISE EXCEPTION 'Guest sees orders'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
\echo T06 PASS
SET LOCAL ROLE creamly_admin;
UPDATE creamly.orders SET status='processing' WHERE order_id=1;
UPDATE creamly.orders SET status='completed' WHERE order_id=1;
DO $$ BEGIN
 BEGIN UPDATE creamly.orders SET status='new' WHERE order_id=1; RAISE EXCEPTION 'Invalid status accepted'; EXCEPTION WHEN check_violation THEN NULL; END;
 IF creamly.order_total(1)<>610 THEN RAISE EXCEPTION 'Total changed'; END IF;
END $$;
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
-- Owner-level consistency guard, test incorrect total in isolated subtransaction.
DO $$ BEGIN
 BEGIN UPDATE creamly.orders SET total_amount=1 WHERE order_id=1; RAISE EXCEPTION 'Wrong total accepted'; EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
ROLLBACK;
DO $$ BEGIN
 IF (SELECT price FROM creamly.product_variants WHERE variant_id=1)<>290 OR (SELECT status FROM creamly.orders WHERE order_id=1)<>'new' OR (SELECT count(*) FROM creamly.orders)<>2 THEN RAISE EXCEPTION 'Rollback failed'; END IF;
END $$;
\echo T07 PASS
\echo ALL SEVEN TEST GROUPS PASSED
