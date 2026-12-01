ALTER TABLE purchase_orders DROP CONSTRAINT purchase_orders_method_check;
ALTER TABLE purchase_orders ADD CONSTRAINT purchase_orders_method_check CHECK(method IN ('wechat','alipay','stripe','apple_pay','google_pay','zpay_wechat','zpay_alipay'));
ALTER TABLE purchase_orders DROP CONSTRAINT purchase_orders_provider_check;
ALTER TABLE purchase_orders ADD CONSTRAINT purchase_orders_provider_check CHECK(provider IN ('stripe','wechat','alipay','zpay'));
ALTER TABLE payment_transactions DROP CONSTRAINT payment_transactions_provider_check;
ALTER TABLE payment_transactions ADD CONSTRAINT payment_transactions_provider_check CHECK(provider IN ('stripe','wechat','alipay','zpay'));
ALTER TABLE payment_inbox DROP CONSTRAINT payment_inbox_provider_check;
ALTER TABLE payment_inbox ADD CONSTRAINT payment_inbox_provider_check CHECK(provider IN ('stripe','wechat','alipay','zpay'));

-- Retain former merchants so switching the active account cannot redirect old orders.
CREATE TABLE zpay_accounts (
  pid varchar(64) PRIMARY KEY CHECK(pid ~ '^[A-Za-z0-9]+$'),
  encrypted_key jsonb NOT NULL CHECK(jsonb_typeof(encrypted_key)='object'),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE zpay_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  pid varchar(64) NOT NULL REFERENCES zpay_accounts(pid) ON DELETE RESTRICT,
  enabled boolean NOT NULL DEFAULT false,
  public_base_url varchar(2048) NOT NULL CHECK(public_base_url ~ '^https://'),
  alipay_enabled boolean NOT NULL,
  wechat_enabled boolean NOT NULL,
  alipay_cid varchar(200) NOT NULL DEFAULT '' CHECK(alipay_cid ~ '^(\d{1,20}(,\d{1,20})*)?$'),
  wechat_cid varchar(200) NOT NULL DEFAULT '' CHECK(wechat_cid ~ '^(\d{1,20}(,\d{1,20})*)?$'),
  row_version bigint NOT NULL DEFAULT 1 CHECK(row_version>0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK(NOT enabled OR alipay_enabled OR wechat_enabled)
);
-- The documented refund API has no idempotency key or refund lookup.
-- Claim once before the network request; uncertain outcomes require manual verification.
CREATE TABLE zpay_refund_attempts (
  refund_id uuid PRIMARY KEY REFERENCES refunds(id) ON DELETE RESTRICT,
  status text NOT NULL CHECK(status IN ('submitting','succeeded','attention')),
  updated_at timestamptz NOT NULL DEFAULT now()
);
