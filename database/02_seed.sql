-- Demo data only. Execute once after 01_schema.sql.
\set ON_ERROR_STOP on
\getenv creamly_demo_buyer_password CREAMLY_DEMO_BUYER_PASSWORD
\getenv creamly_demo_admin_password CREAMLY_DEMO_ADMIN_PASSWORD
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;
INSERT INTO creamly.categories(name,description) VALUES ('Классика','Молочное мороженое'),('Сорбеты','Фруктовые и ягодные десерты'),('Эскимо','Мороженое на палочке');
INSERT INTO creamly.products(category_id,name,description,flavor,ingredients,image_key,is_natural,no_preservatives,is_vegetarian,is_new) VALUES
(1,'Ванильное мороженое','Классический ванильный вкус.','Ваниль','Молоко, сливки, сахар, ваниль','vanilla.png',true,true,true,false),
(2,'Клубничный сорбет','Ягодный десерт.','Клубника','Клубника, вода, сахар','strawberry.png',true,true,true,true),
(3,'Шоколадное эскимо','Демонстрационная позиция.','Шоколад','Молоко, сахар, какао','chocolate.png',false,false,true,false);
INSERT INTO creamly.product_variants(product_id,portion,unit,price) VALUES (1,50,'g',290),(1,100,'g',520),(1,200,'g',950),(2,50,'g',320),(2,100,'g',590),(3,80,'g',250);
INSERT INTO creamly.users(role,name,email,phone,password_hash) VALUES
('buyer','Покупатель А','buyer.a@example.test',NULL,public.crypt(:'creamly_demo_buyer_password',public.gen_salt('bf',12))),
('buyer','Покупатель Б','buyer.b@example.test',NULL,public.crypt(:'creamly_demo_buyer_password',public.gen_salt('bf',12))),
('admin','Администратор','admin@example.test',NULL,public.crypt(:'creamly_demo_admin_password',public.gen_salt('bf',12)));
SELECT set_config('creamly.user_id','1',true);
SELECT creamly.set_cart_item(1,1); SELECT creamly.set_cart_item(4,1);
SELECT creamly.checkout('Покупатель А','+79000000001',NULL,'[{"variant_id":1,"quantity":1,"unit_price":290},{"variant_id":4,"quantity":1,"unit_price":320}]');
SELECT creamly.set_favorite(1,true);
SELECT set_config('creamly.user_id','2',true);
SELECT creamly.set_cart_item(2,2);
SELECT creamly.checkout('Покупатель Б','+79000000002','Демонстрационный заказ','[{"variant_id":2,"quantity":2,"unit_price":520}]');
UPDATE creamly.orders SET status='processing' WHERE order_id=2;
UPDATE creamly.orders SET status='completed' WHERE order_id=2;
COMMIT;
ANALYZE;
