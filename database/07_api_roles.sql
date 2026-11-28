\set ON_ERROR_STOP on
\getenv catalog_password CREAMLY_PG_CATALOG_PASSWORD
\getenv auth_password CREAMLY_PG_AUTH_PASSWORD
\getenv buyer_password CREAMLY_PG_BUYER_PASSWORD
\getenv admin_password CREAMLY_PG_ADMIN_PASSWORD
\getenv session_password CREAMLY_PG_SESSION_PASSWORD
\getenv report_password CREAMLY_PG_REPORT_PASSWORD
BEGIN;
CREATE ROLE creamly_api_catalog LOGIN;
GRANT creamly_catalog TO creamly_api_catalog;
CREATE ROLE creamly_api_auth LOGIN;
GRANT creamly_auth TO creamly_api_auth;
CREATE ROLE creamly_api_buyer LOGIN;
GRANT creamly_buyer TO creamly_api_buyer;
CREATE ROLE creamly_api_admin LOGIN;
GRANT creamly_admin TO creamly_api_admin;
CREATE ROLE creamly_api_session LOGIN;
GRANT creamly_session TO creamly_api_session;
CREATE ROLE creamly_api_report LOGIN;
GRANT creamly_report TO creamly_api_report;
ALTER ROLE creamly_api_session SET timezone TO 'UTC';
ALTER ROLE creamly_api_catalog PASSWORD :'catalog_password';
ALTER ROLE creamly_api_auth PASSWORD :'auth_password';
ALTER ROLE creamly_api_buyer PASSWORD :'buyer_password';
ALTER ROLE creamly_api_admin PASSWORD :'admin_password';
ALTER ROLE creamly_api_session PASSWORD :'session_password';
ALTER ROLE creamly_api_report PASSWORD :'report_password';
COMMIT;
