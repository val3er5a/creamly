-- PostgreSQL 16+, new database creamly, run as owner with CREATEROLE.
BEGIN;
CREATE SCHEMA creamly;
REVOKE ALL ON SCHEMA creamly FROM PUBLIC;
CREATE TYPE creamly.user_role AS ENUM ('buyer','admin');
CREATE TYPE creamly.portion_unit AS ENUM ('g','ml');
CREATE TYPE creamly.order_status AS ENUM ('new','processing','completed','cancelled');
CREATE TABLE creamly.users (
 user_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 role creamly.user_role NOT NULL DEFAULT 'buyer',
 name varchar(100) NOT NULL CHECK(btrim(name)<>''),
 email varchar(254) NOT NULL UNIQUE CHECK(email=lower(btrim(email)) AND email ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'),
 phone varchar(20) CHECK(phone ~ '^\+?[0-9]{7,15}$'),
 password_hash text NOT NULL CHECK(password_hash ~ '^[$]2[aby][$][0-9]{2}[$][./A-Za-z0-9]{53}$'),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE creamly.categories (
 category_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 name varchar(100) NOT NULL CHECK(name=btrim(name) AND name<>''),
 description text
);
CREATE UNIQUE INDEX uq_categories_name ON creamly.categories(lower(name));
CREATE TABLE creamly.products (
 product_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 category_id bigint NOT NULL REFERENCES creamly.categories ON DELETE RESTRICT ON UPDATE RESTRICT,
 name varchar(150) NOT NULL CHECK(btrim(name)<>''),
 description text NOT NULL CHECK(btrim(description)<>''),
 flavor varchar(100) NOT NULL CHECK(btrim(flavor)<>''),
 ingredients text NOT NULL CHECK(btrim(ingredients)<>''),
 image_key varchar(160) NOT NULL CHECK(image_key ~ '^[A-Za-z0-9_-]+[.](jpg|jpeg|png|webp)$'),
 is_natural boolean NOT NULL DEFAULT false,
 no_preservatives boolean NOT NULL DEFAULT false,
 is_vegetarian boolean NOT NULL DEFAULT false,
 is_new boolean NOT NULL DEFAULT false,
 is_active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE creamly.product_variants (
 variant_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 product_id bigint NOT NULL REFERENCES creamly.products ON DELETE RESTRICT ON UPDATE RESTRICT,
 portion integer NOT NULL CHECK(portion>0 AND portion<=10000),
 unit creamly.portion_unit NOT NULL DEFAULT 'g',
 price numeric(12,2) NOT NULL CHECK(price>0 AND price<'NaN'::numeric),
 is_available boolean NOT NULL DEFAULT true,
 UNIQUE(product_id,portion,unit)
);
CREATE TABLE creamly.cart_items (
 user_id bigint NOT NULL REFERENCES creamly.users ON DELETE RESTRICT ON UPDATE RESTRICT,
 variant_id bigint NOT NULL REFERENCES creamly.product_variants ON DELETE RESTRICT ON UPDATE RESTRICT,
 quantity integer NOT NULL CHECK(quantity BETWEEN 1 AND 99),
 PRIMARY KEY(user_id,variant_id)
);
CREATE TABLE creamly.favorites (
 user_id bigint NOT NULL REFERENCES creamly.users ON DELETE RESTRICT ON UPDATE RESTRICT,
 product_id bigint NOT NULL REFERENCES creamly.products ON DELETE RESTRICT ON UPDATE RESTRICT,
 PRIMARY KEY(user_id,product_id)
);
CREATE TABLE creamly.orders (
 order_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 user_id bigint NOT NULL REFERENCES creamly.users ON DELETE RESTRICT ON UPDATE RESTRICT,
 contact_name varchar(100) NOT NULL CHECK(btrim(contact_name)<>''),
 contact_phone varchar(20) NOT NULL CHECK(contact_phone ~ '^\+?[0-9]{7,15}$'),
 comment text CHECK(char_length(comment)<=1000),
 status creamly.order_status NOT NULL DEFAULT 'new',
 total_amount numeric(14,2) NOT NULL CHECK(total_amount>0 AND total_amount<'NaN'::numeric),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(updated_at>=created_at)
);
CREATE TABLE creamly.order_items (
 order_item_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 order_id bigint NOT NULL REFERENCES creamly.orders ON DELETE RESTRICT ON UPDATE RESTRICT,
 variant_id bigint NOT NULL REFERENCES creamly.product_variants ON DELETE RESTRICT ON UPDATE RESTRICT,
 product_name varchar(150) NOT NULL CHECK(btrim(product_name)<>''),
 portion integer NOT NULL CHECK(portion BETWEEN 1 AND 10000),
 unit creamly.portion_unit NOT NULL,
 unit_price numeric(12,2) NOT NULL CHECK(unit_price>0 AND unit_price<'NaN'::numeric),
 quantity integer NOT NULL CHECK(quantity BETWEEN 1 AND 99),
 UNIQUE(order_id,variant_id)
);
-- Standard connect-pg-simple storage; identity is verified by server on every request.
CREATE TABLE creamly.sessions (sid varchar PRIMARY KEY,sess json NOT NULL,expire timestamp(6) NOT NULL);
CREATE INDEX idx_products_category ON creamly.products(category_id);
CREATE INDEX idx_products_name ON creamly.products(lower(name) text_pattern_ops) WHERE is_active;
CREATE INDEX idx_products_new ON creamly.products(created_at DESC) WHERE is_active AND is_new;
CREATE INDEX idx_variants_price ON creamly.product_variants(price,product_id) WHERE is_available;
CREATE INDEX idx_cart_variant ON creamly.cart_items(variant_id);
CREATE INDEX idx_favorites_product ON creamly.favorites(product_id);
CREATE INDEX idx_orders_user_date ON creamly.orders(user_id,created_at DESC);
CREATE INDEX idx_orders_status_date ON creamly.orders(status,created_at DESC);
CREATE INDEX idx_order_items_variant ON creamly.order_items(variant_id);
CREATE INDEX idx_sessions_expire ON creamly.sessions(expire);
-- UNIQUE(product_id,portion,unit) and UNIQUE(order_id,variant_id) cover leading FK.
CREATE FUNCTION creamly.order_status_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,creamly,pg_temp AS $$
BEGIN
 IF OLD.status IS DISTINCT FROM NEW.status THEN
   IF NOT ((OLD.status='new' AND NEW.status IN ('processing','cancelled')) OR
           (OLD.status='processing' AND NEW.status IN ('completed','cancelled'))) THEN
      RAISE EXCEPTION 'Invalid status transition' USING ERRCODE='23514';
   END IF;
   NEW.updated_at:=greatest(clock_timestamp(),OLD.updated_at);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER trg_order_status BEFORE UPDATE OF status ON creamly.orders
FOR EACH ROW EXECUTE FUNCTION creamly.order_status_guard();
-- Deferred consistency check: order contains items and stored total equals snapshots.
CREATE FUNCTION creamly.check_order_total() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,creamly,pg_temp AS $$
DECLARE oid bigint; oid2 bigint;
BEGIN
 IF TG_TABLE_NAME='orders' THEN oid:=NEW.order_id;
 ELSIF TG_OP='DELETE' THEN oid:=OLD.order_id;
 ELSE oid:=NEW.order_id; IF TG_OP='UPDATE' THEN oid2:=OLD.order_id; END IF; END IF;
 IF EXISTS(SELECT FROM creamly.orders o WHERE o.order_id IN (oid,oid2) AND
   (o.total_amount IS DISTINCT FROM (SELECT sum(i.unit_price*i.quantity) FROM creamly.order_items i WHERE i.order_id=o.order_id))) THEN
    RAISE EXCEPTION 'Empty order or inconsistent total' USING ERRCODE='23514';
 END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER trg_order_total AFTER INSERT OR UPDATE ON creamly.orders
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION creamly.check_order_total();
CREATE CONSTRAINT TRIGGER trg_item_total AFTER INSERT OR UPDATE OR DELETE ON creamly.order_items
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION creamly.check_order_total();
CREATE VIEW creamly.v_catalog AS
SELECT p.*,c.name AS category_name,v.variant_id,v.portion,v.unit,v.price,
 coalesce(s.units,0) AS popularity
FROM creamly.products p JOIN creamly.categories c USING(category_id)
JOIN creamly.product_variants v USING(product_id)
LEFT JOIN (SELECT vv.product_id,sum(i.quantity) AS units FROM creamly.order_items i
 JOIN creamly.product_variants vv USING(variant_id) JOIN creamly.orders o USING(order_id)
 WHERE o.status<>'cancelled' GROUP BY vv.product_id) s USING(product_id)
WHERE p.is_active AND v.is_available;
CREATE VIEW creamly.v_order_details AS
SELECT o.*,i.order_item_id,i.variant_id,v.product_id,i.product_name,i.portion,i.unit,i.unit_price,i.quantity,
 i.unit_price*i.quantity AS line_total
FROM creamly.orders o JOIN creamly.order_items i USING(order_id) JOIN creamly.product_variants v USING(variant_id);
CREATE VIEW creamly.v_daily_orders AS
SELECT (created_at AT TIME ZONE 'Europe/Moscow')::date AS report_date,
 count(*) AS orders_count, count(*) FILTER(WHERE status='cancelled') AS cancelled_count,
 coalesce(sum(total_amount) FILTER(WHERE status<>'cancelled'),0) AS order_value,
 coalesce(sum(total_amount) FILTER(WHERE status='completed'),0) AS completed_value
FROM creamly.orders GROUP BY 1;
CREATE FUNCTION creamly.current_buyer_id() RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,creamly,pg_temp AS $$
 SELECT user_id FROM creamly.users WHERE role='buyer' AND user_id=nullif(current_setting('creamly.user_id',true),'')::bigint;
$$;
CREATE FUNCTION creamly.register_buyer(p_name text,p_email text,p_hash text) RETURNS bigint LANGUAGE sql SECURITY DEFINER
SET search_path=pg_catalog,creamly,pg_temp AS $$
 INSERT INTO creamly.users(name,email,password_hash) VALUES(btrim(p_name),lower(btrim(p_email)),p_hash) RETURNING user_id;
$$;
CREATE FUNCTION creamly.buyer_profile() RETURNS TABLE(user_id bigint,name varchar,email varchar,phone varchar,created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,creamly,pg_temp AS $$
 SELECT u.user_id,u.name,u.email,u.phone,u.created_at FROM creamly.users u WHERE u.user_id=creamly.current_buyer_id();
$$;
-- All cart writes and checkout lock the same buyer row; direct writes denied to API roles.
CREATE FUNCTION creamly.set_cart_item(p_variant bigint,p_quantity integer) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,creamly,pg_temp AS $$
DECLARE uid bigint:=creamly.current_buyer_id();
BEGIN
 IF uid IS NULL OR p_variant IS NULL OR p_quantity IS NULL OR p_quantity NOT BETWEEN 0 AND 99 THEN RAISE EXCEPTION 'Invalid buyer or quantity' USING ERRCODE='23514'; END IF;
 PERFORM 1 FROM creamly.users WHERE user_id=uid FOR UPDATE;
 IF p_quantity=0 THEN DELETE FROM creamly.cart_items WHERE user_id=uid AND variant_id=p_variant; RETURN; END IF;
 IF NOT EXISTS(SELECT FROM creamly.v_catalog WHERE variant_id=p_variant) THEN RAISE EXCEPTION 'Unavailable variant' USING ERRCODE='23514'; END IF;
 INSERT INTO creamly.cart_items VALUES(uid,p_variant,p_quantity) ON CONFLICT(user_id,variant_id) DO UPDATE SET quantity=excluded.quantity;
END $$;
CREATE FUNCTION creamly.buyer_cart() RETURNS TABLE(variant_id bigint,product_id bigint,product_name varchar,portion integer,unit creamly.portion_unit,unit_price numeric,quantity integer,available boolean,image_key varchar)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,creamly,pg_temp AS $$
 SELECT v.variant_id,p.product_id,p.name,v.portion,v.unit,v.price,c.quantity,p.is_active AND v.is_available,p.image_key
 FROM creamly.cart_items c JOIN creamly.product_variants v USING(variant_id) JOIN creamly.products p USING(product_id)
 WHERE c.user_id=creamly.current_buyer_id();
$$;
CREATE FUNCTION creamly.set_favorite(p_product bigint,p_selected boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,creamly,pg_temp AS $$
DECLARE uid bigint:=creamly.current_buyer_id();
BEGIN
 IF uid IS NULL OR p_product IS NULL OR p_selected IS NULL THEN RAISE EXCEPTION 'Invalid favorite operation' USING ERRCODE='23514'; END IF;
 IF p_selected THEN
   IF NOT EXISTS(SELECT FROM creamly.products WHERE product_id=p_product AND is_active) THEN RAISE EXCEPTION 'Product unavailable' USING ERRCODE='23514'; END IF;
   INSERT INTO creamly.favorites VALUES(uid,p_product) ON CONFLICT DO NOTHING;
 ELSE DELETE FROM creamly.favorites WHERE user_id=uid AND product_id=p_product; END IF;
END $$;
CREATE FUNCTION creamly.buyer_favorites() RETURNS SETOF creamly.v_catalog LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,creamly,pg_temp AS $$
 SELECT c.* FROM creamly.v_catalog c JOIN creamly.favorites f USING(product_id) WHERE f.user_id=creamly.current_buyer_id();
$$;
CREATE FUNCTION creamly.buyer_orders() RETURNS SETOF creamly.v_order_details LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,creamly,pg_temp AS $$
 SELECT d.* FROM creamly.v_order_details d WHERE d.user_id=creamly.current_buyer_id();
$$;
-- p_expected: array [{variant_id,quantity,unit_price}] sorted by variant_id, from reviewed cart.
-- It is only a comparison; stored prices always come from locked database rows.
CREATE FUNCTION creamly.checkout(p_name text,p_phone text,p_comment text,p_expected jsonb) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,creamly,pg_temp AS $$
DECLARE uid bigint:=creamly.current_buyer_id(); oid bigint; actual jsonb; total numeric; n bigint; all_available boolean;
BEGIN
 IF uid IS NULL OR p_expected IS NULL OR jsonb_typeof(p_expected)<>'array' THEN RAISE EXCEPTION 'Invalid checkout' USING ERRCODE='23514'; END IF;
 PERFORM 1 FROM creamly.users WHERE user_id=uid FOR UPDATE;
 -- Lock current variants and products before reading price and availability.
 PERFORM 1 FROM creamly.cart_items c JOIN creamly.product_variants v USING(variant_id)
 JOIN creamly.products p USING(product_id) WHERE c.user_id=uid ORDER BY v.variant_id FOR SHARE OF v,p;
 SELECT count(*),sum(c.quantity*v.price),bool_and(p.is_active AND v.is_available),
 jsonb_agg(jsonb_build_object('variant_id',v.variant_id,'quantity',c.quantity,'unit_price',v.price) ORDER BY v.variant_id)
 INTO n,total,all_available,actual
 FROM creamly.cart_items c JOIN creamly.product_variants v USING(variant_id) JOIN creamly.products p USING(product_id) WHERE c.user_id=uid;
 IF n=0 OR n>100 OR NOT all_available OR actual IS DISTINCT FROM p_expected THEN
   RAISE EXCEPTION 'Cart empty, changed, unavailable or too large; refresh before confirming' USING ERRCODE='23514'; END IF;
 INSERT INTO creamly.orders(user_id,contact_name,contact_phone,comment,total_amount)
 VALUES(uid,btrim(p_name),btrim(p_phone),nullif(btrim(p_comment),''),total) RETURNING order_id INTO oid;
 INSERT INTO creamly.order_items(order_id,variant_id,product_name,portion,unit,unit_price,quantity)
 SELECT oid,v.variant_id,p.name,v.portion,v.unit,v.price,c.quantity
 FROM creamly.cart_items c JOIN creamly.product_variants v USING(variant_id) JOIN creamly.products p USING(product_id) WHERE c.user_id=uid;
 DELETE FROM creamly.cart_items WHERE user_id=uid;
 RETURN oid;
END $$;
CREATE FUNCTION creamly.order_total(p_order bigint) RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,creamly,pg_temp AS $$
 SELECT sum(unit_price*quantity) FROM creamly.order_items WHERE order_id=p_order;
$$;
-- Technical roles are not the two application roles. Use distinct login accounts/pools.
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['creamly_catalog','creamly_auth','creamly_buyer','creamly_admin','creamly_session','creamly_report'] LOOP
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname=r) THEN EXECUTE format('CREATE ROLE %I NOLOGIN',r); END IF;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname=r AND (rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)) THEN RAISE EXCEPTION 'Unsafe existing role: %',r; END IF;
 END LOOP;
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA creamly FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA creamly FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA creamly FROM PUBLIC;
REVOKE ALL ON TYPE creamly.user_role,creamly.portion_unit,creamly.order_status FROM PUBLIC;
GRANT USAGE ON SCHEMA creamly TO creamly_catalog,creamly_auth,creamly_buyer,creamly_admin,creamly_session,creamly_report;
GRANT USAGE ON TYPE creamly.portion_unit TO creamly_catalog,creamly_buyer,creamly_admin;
GRANT USAGE ON TYPE creamly.user_role TO creamly_auth;
GRANT USAGE ON TYPE creamly.order_status TO creamly_buyer,creamly_admin;
GRANT SELECT ON creamly.v_catalog,creamly.categories TO creamly_catalog,creamly_buyer,creamly_admin;
GRANT SELECT ON creamly.users TO creamly_auth;
GRANT EXECUTE ON FUNCTION creamly.register_buyer(text,text,text) TO creamly_auth;
GRANT EXECUTE ON FUNCTION creamly.buyer_profile(),creamly.buyer_cart(),creamly.buyer_favorites(),creamly.buyer_orders(),creamly.set_cart_item(bigint,integer),creamly.set_favorite(bigint,boolean),creamly.checkout(text,text,text,jsonb) TO creamly_buyer;
GRANT SELECT ON creamly.products,creamly.product_variants,creamly.orders,creamly.order_items,creamly.v_order_details,creamly.v_daily_orders TO creamly_admin;
GRANT INSERT(name,description),UPDATE(name,description),DELETE ON creamly.categories TO creamly_admin;
GRANT INSERT(category_id,name,description,flavor,ingredients,image_key,is_natural,no_preservatives,is_vegetarian,is_new,is_active),UPDATE(category_id,name,description,flavor,ingredients,image_key,is_natural,no_preservatives,is_vegetarian,is_new,is_active) ON creamly.products TO creamly_admin;
GRANT INSERT(product_id,portion,unit,price,is_available),UPDATE(price,is_available) ON creamly.product_variants TO creamly_admin;
GRANT USAGE ON SEQUENCE creamly.categories_category_id_seq,creamly.products_product_id_seq,creamly.product_variants_variant_id_seq TO creamly_admin;
GRANT UPDATE(status) ON creamly.orders TO creamly_admin;
GRANT EXECUTE ON FUNCTION creamly.order_total(bigint) TO creamly_admin;
-- Trigger functions run with invoker rights; admin has SELECT on orders and items.
GRANT SELECT,INSERT,UPDATE,DELETE ON creamly.sessions TO creamly_session;
GRANT SELECT ON creamly.v_daily_orders TO creamly_report;
COMMIT;
