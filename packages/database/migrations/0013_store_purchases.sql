ALTER TABLE purchase_orders DROP CONSTRAINT purchase_orders_method_check;
ALTER TABLE purchase_orders ADD CONSTRAINT purchase_orders_method_check CHECK(method IN ('wechat','alipay','stripe','apple_pay','google_pay','zpay_wechat','zpay_alipay','app_store','google_play'));
ALTER TABLE purchase_orders DROP CONSTRAINT purchase_orders_provider_check;
ALTER TABLE purchase_orders ADD CONSTRAINT purchase_orders_provider_check CHECK(provider IN ('stripe','wechat','alipay','zpay','app_store','google_play'));
ALTER TABLE payment_transactions DROP CONSTRAINT payment_transactions_provider_check;
ALTER TABLE payment_transactions ADD CONSTRAINT payment_transactions_provider_check CHECK(provider IN ('stripe','wechat','alipay','zpay','app_store','google_play'));

CREATE TABLE store_config_versions (
 id uuid PRIMARY KEY, provider text NOT NULL CHECK(provider IN ('app_store','google_play')),
 app_identifier varchar(200) NOT NULL, environment text NOT NULL CHECK(environment IN ('test','live')),
 public_config jsonb NOT NULL CHECK(jsonb_typeof(public_config)='object' AND octet_length(public_config::text)<=16384),
 encrypted_credentials jsonb NOT NULL CHECK(jsonb_typeof(encrypted_credentials)='object' AND octet_length(encrypted_credentials::text)<=65536),
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(id,provider)
);
CREATE TABLE store_settings (
 provider text PRIMARY KEY CHECK(provider IN ('app_store','google_play')),
 configuration_id uuid NOT NULL, enabled boolean NOT NULL DEFAULT false,
 row_version bigint NOT NULL DEFAULT 1 CHECK(row_version>0),
 FOREIGN KEY(configuration_id,provider) REFERENCES store_config_versions(id,provider) ON DELETE RESTRICT
);
CREATE TABLE store_skus (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), provider text NOT NULL CHECK(provider IN ('app_store','google_play')),
 app_identifier varchar(200) NOT NULL, product_id uuid NOT NULL REFERENCES commerce_products(id) ON DELETE RESTRICT,
 sku varchar(150) NOT NULL CHECK(sku ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,149}$'),
 enabled boolean NOT NULL DEFAULT false, row_version bigint NOT NULL DEFAULT 1 CHECK(row_version>0),
 UNIQUE(provider,app_identifier,sku), UNIQUE(provider,app_identifier,product_id)
);
CREATE TABLE store_accounts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE RESTRICT,
 google_account_id char(64) NOT NULL UNIQUE CHECK(google_account_id ~ '^[a-f0-9]{64}$')
);
CREATE TABLE store_intents (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 configuration_id uuid NOT NULL REFERENCES store_config_versions(id) ON DELETE RESTRICT,
 sku_id uuid NOT NULL REFERENCES store_skus(id) ON DELETE RESTRICT,
 idempotency_key uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL DEFAULT now()+interval '30 minutes', UNIQUE(user_id,idempotency_key)
);
ALTER TABLE purchase_orders ADD COLUMN store_config_id uuid REFERENCES store_config_versions(id) ON DELETE RESTRICT;
ALTER TABLE purchase_orders ADD COLUMN store_sku_id uuid REFERENCES store_skus(id) ON DELETE RESTRICT;
ALTER TABLE purchase_orders ADD CONSTRAINT store_order_configuration CHECK(
 (method IN ('app_store','google_play') AND provider=method AND store_config_id IS NOT NULL AND store_sku_id IS NOT NULL AND payment_config_id IS NULL)
 OR (method NOT IN ('app_store','google_play') AND store_config_id IS NULL AND store_sku_id IS NULL)
);
CREATE TABLE store_purchases (
 order_id uuid PRIMARY KEY REFERENCES purchase_orders(id) ON DELETE RESTRICT,
 reference_hash char(64) NOT NULL CHECK(reference_hash ~ '^[a-f0-9]{64}$'),
 encrypted_reference jsonb NOT NULL CHECK(jsonb_typeof(encrypted_reference)='object' AND octet_length(encrypted_reference::text)<=16384),
 acknowledged boolean NOT NULL DEFAULT false, check_at timestamptz NOT NULL DEFAULT now(),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0), lease_token uuid, locked_until timestamptz,
 attention boolean NOT NULL DEFAULT false, error_code varchar(80),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX store_purchases_due ON store_purchases(check_at,order_id) WHERE NOT attention;
CREATE TABLE store_inbox (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), configuration_id uuid NOT NULL REFERENCES store_config_versions(id) ON DELETE RESTRICT,
 event_id varchar(200) NOT NULL, encrypted_event jsonb NOT NULL CHECK(jsonb_typeof(encrypted_event)='object' AND octet_length(encrypted_event::text)<=32768),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','succeeded','attention')),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0), next_attempt_at timestamptz NOT NULL DEFAULT now(),
 lease_token uuid, locked_until timestamptz, error_code varchar(80),
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(configuration_id,event_id)
);
CREATE INDEX store_inbox_due ON store_inbox(next_attempt_at,id) WHERE status IN ('pending','processing');
CREATE TABLE store_revocations (
 provider text NOT NULL CHECK(provider IN ('app_store','google_play')),app_identifier varchar(200) NOT NULL,
 environment text NOT NULL CHECK(environment IN ('test','live')),reference_hash char(64) NOT NULL CHECK(reference_hash ~ '^[a-f0-9]{64}$'),
 created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(provider,app_identifier,environment,reference_hash)
);

CREATE FUNCTION guard_store_identity() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cfg store_config_versions; sku store_skus;
BEGIN
 IF TG_TABLE_NAME='store_config_versions' THEN RAISE EXCEPTION 'immutable store configuration' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME='store_skus' THEN
  IF (NEW.provider,NEW.app_identifier,NEW.product_id,NEW.sku) IS DISTINCT FROM (OLD.provider,OLD.app_identifier,OLD.product_id,OLD.sku) THEN
   RAISE EXCEPTION 'immutable store sku' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF TG_OP='UPDATE' AND (NEW.store_config_id,NEW.store_sku_id) IS DISTINCT FROM (OLD.store_config_id,OLD.store_sku_id) THEN
  RAISE EXCEPTION 'immutable store order' USING ERRCODE='23514'; END IF;
 IF NEW.store_config_id IS NOT NULL THEN
  SELECT * INTO cfg FROM store_config_versions WHERE id=NEW.store_config_id;
  SELECT * INTO sku FROM store_skus WHERE id=NEW.store_sku_id;
  IF cfg.id IS NULL OR sku.id IS NULL OR (cfg.provider,cfg.app_identifier,cfg.environment) IS DISTINCT FROM (NEW.provider,NEW.merchant_id,NEW.provider_environment)
   OR (sku.provider,sku.app_identifier,sku.product_id) IS DISTINCT FROM (cfg.provider,cfg.app_identifier,NEW.product_id) THEN
   RAISE EXCEPTION 'store order identity mismatch' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER store_versions_immutable BEFORE UPDATE ON store_config_versions FOR EACH ROW EXECUTE FUNCTION guard_store_identity();
CREATE TRIGGER store_sku_immutable BEFORE UPDATE ON store_skus FOR EACH ROW EXECUTE FUNCTION guard_store_identity();
CREATE TRIGGER store_order_guard BEFORE INSERT OR UPDATE ON purchase_orders FOR EACH ROW EXECUTE FUNCTION guard_store_identity();

CREATE FUNCTION guard_store_claim() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE oid uuid; o purchase_orders;
BEGIN
 IF TG_TABLE_NAME='store_purchases' THEN oid=COALESCE(NEW.order_id,OLD.order_id); ELSE oid=COALESCE(NEW.id,OLD.id); END IF;
 SELECT * INTO o FROM purchase_orders WHERE id=oid;
 IF FOUND AND o.store_config_id IS NOT NULL AND o.status IN ('paid','refunded') AND NOT EXISTS(SELECT 1 FROM store_purchases WHERE order_id=oid) THEN
  RAISE EXCEPTION 'missing store claim' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER store_claim_order AFTER INSERT OR UPDATE OR DELETE ON purchase_orders DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION guard_store_claim();
CREATE CONSTRAINT TRIGGER store_claim_fact AFTER INSERT OR UPDATE OR DELETE ON store_purchases DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION guard_store_claim();

CREATE FUNCTION guard_store_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='store_accounts' THEN
  IF (NEW.id,NEW.user_id,NEW.google_account_id) IS DISTINCT FROM (OLD.id,OLD.user_id,OLD.google_account_id) THEN RAISE EXCEPTION 'immutable store account' USING ERRCODE='23514'; END IF;
 ELSIF (NEW.order_id,NEW.reference_hash,NEW.encrypted_reference) IS DISTINCT FROM (OLD.order_id,OLD.reference_hash,OLD.encrypted_reference) THEN RAISE EXCEPTION 'immutable store source' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER store_account_immutable BEFORE UPDATE ON store_accounts FOR EACH ROW EXECUTE FUNCTION guard_store_source();
CREATE TRIGGER store_source_immutable BEFORE UPDATE ON store_purchases FOR EACH ROW EXECUTE FUNCTION guard_store_source();
CREATE INDEX store_reference_lookup ON store_purchases(reference_hash,order_id);
