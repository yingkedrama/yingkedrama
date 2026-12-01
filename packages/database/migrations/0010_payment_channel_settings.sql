CREATE TABLE payment_config_versions (
  id uuid PRIMARY KEY,
  provider text NOT NULL CHECK(provider IN ('stripe','wechat','alipay')),
  merchant_id varchar(200) NOT NULL,
  environment text NOT NULL CHECK(environment IN ('test','live')),
  public_config jsonb NOT NULL CHECK(jsonb_typeof(public_config)='object' AND octet_length(public_config::text)<=16384),
  encrypted_credentials jsonb NOT NULL CHECK(jsonb_typeof(encrypted_credentials)='object' AND octet_length(encrypted_credentials::text)<=65536),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE payment_channel_settings (
  provider text PRIMARY KEY CHECK(provider IN ('stripe','wechat','alipay')),
  enabled boolean NOT NULL DEFAULT false,
  configuration_id uuid NOT NULL REFERENCES payment_config_versions(id) ON DELETE RESTRICT,
  row_version bigint NOT NULL DEFAULT 1 CHECK(row_version>0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE payment_config_versions ADD CONSTRAINT payment_config_version_identity UNIQUE(id,provider);
ALTER TABLE payment_channel_settings ADD CONSTRAINT payment_channel_identity FOREIGN KEY(configuration_id,provider) REFERENCES payment_config_versions(id,provider) ON DELETE RESTRICT;
ALTER TABLE purchase_orders ADD COLUMN payment_config_id uuid REFERENCES payment_config_versions(id) ON DELETE RESTRICT;
ALTER TABLE payment_inbox ADD COLUMN payment_config_id uuid REFERENCES payment_config_versions(id) ON DELETE RESTRICT;
ALTER TABLE reconciliation_runs ADD COLUMN payment_config_id uuid REFERENCES payment_config_versions(id) ON DELETE RESTRICT;
CREATE FUNCTION preserve_payment_configuration() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME='payment_config_versions' THEN
    RAISE EXCEPTION 'Payment configuration versions are immutable';
  END IF;
  IF TG_OP='UPDATE' AND NEW.payment_config_id IS DISTINCT FROM OLD.payment_config_id THEN
    RAISE EXCEPTION 'Order payment configuration is immutable';
  END IF;
  IF NEW.payment_config_id IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM payment_config_versions v WHERE v.id=NEW.payment_config_id
      AND v.provider=NEW.provider AND v.environment=NEW.provider_environment AND v.merchant_id=NEW.merchant_id
  ) THEN
    RAISE EXCEPTION 'Order payment configuration does not match its merchant';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_config_versions_immutable BEFORE UPDATE ON payment_config_versions FOR EACH ROW EXECUTE FUNCTION preserve_payment_configuration();
CREATE TRIGGER purchase_order_configuration BEFORE INSERT OR UPDATE ON purchase_orders FOR EACH ROW EXECUTE FUNCTION preserve_payment_configuration();
