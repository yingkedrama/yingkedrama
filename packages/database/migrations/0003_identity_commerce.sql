ALTER TABLE users ADD COLUMN account_kind text NOT NULL DEFAULT 'guest' CHECK(account_kind IN ('guest','registered'));
ALTER TABLE users ADD COLUMN password_hash text CHECK(password_hash IS NULL OR password_hash LIKE '$argon2id$%');
ALTER TABLE users ADD COLUMN closed_at timestamptz;
CREATE TABLE user_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('email','phone')),
  identifier varchar(254) NOT NULL,
  verified_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(kind,identifier), UNIQUE(user_id,kind)
);
CREATE TABLE user_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  access_hash char(64) NOT NULL UNIQUE,
  refresh_hash char(64) NOT NULL UNIQUE,
  label varchar(80) NOT NULL,
  access_expires_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX user_sessions_user ON user_sessions(user_id,created_at DESC);
CREATE INDEX user_sessions_expiry ON user_sessions(expires_at);
CREATE TABLE user_refresh_uses (
  token_hash char(64) PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES user_sessions(id) ON DELETE CASCADE,
  used_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE identity_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK(kind IN ('email','phone')),
  identifier varchar(254) NOT NULL,
  purpose text NOT NULL CHECK(purpose IN ('register','reset','login','bind','close')),
  actor_id uuid REFERENCES users(id) ON DELETE CASCADE,
  code_hash char(64) NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
  state text NOT NULL DEFAULT 'sending' CHECK(state IN ('sending','ready','used','failed')),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '10 minutes',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX identity_challenges_expiry ON identity_challenges(expires_at);
ALTER TABLE episodes ADD COLUMN access_policy text NOT NULL DEFAULT 'free' CHECK(access_policy IN ('free','paid'));
ALTER TABLE episodes ADD CONSTRAINT episodes_identity_drama UNIQUE(id,drama_id);
CREATE TABLE commerce_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK(kind IN ('episode','drama')),
  drama_id uuid NOT NULL REFERENCES dramas(id) ON DELETE RESTRICT,
  episode_id uuid,
  status text NOT NULL DEFAULT 'disabled' CHECK(status IN ('active','disabled')),
  row_version bigint NOT NULL DEFAULT 1 CHECK(row_version>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(episode_id,drama_id) REFERENCES episodes(id,drama_id) ON DELETE RESTRICT,
  CHECK((kind='drama' AND episode_id IS NULL) OR (kind='episode' AND episode_id IS NOT NULL))
);
CREATE UNIQUE INDEX commerce_product_episode ON commerce_products(episode_id) WHERE kind='episode';
CREATE UNIQUE INDEX commerce_product_drama ON commerce_products(drama_id) WHERE kind='drama';
CREATE TABLE product_prices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES commerce_products(id) ON DELETE RESTRICT,
  amount_minor integer NOT NULL CHECK(amount_minor BETWEEN 1 AND 100000000),
  currency char(3) NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX product_active_currency ON product_prices(product_id,currency) WHERE active;
CREATE TABLE purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES commerce_products(id) ON DELETE RESTRICT,
  price_id uuid NOT NULL REFERENCES product_prices(id) ON DELETE RESTRICT,
  method text NOT NULL CHECK(method IN ('wechat','alipay','stripe','apple_pay','google_pay')),
  amount_minor integer NOT NULL CHECK(amount_minor>0),
  currency char(3) NOT NULL,
  snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='object'),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','expired','cancelled','refunded')),
  checkout jsonb,
  idempotency_key uuid NOT NULL,
  request_hash char(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '30 minutes',
  UNIQUE(user_id,idempotency_key)
);
CREATE INDEX orders_user_cursor ON purchase_orders(user_id,id DESC);
CREATE INDEX orders_reconcile ON purchase_orders(created_at,id) WHERE status IN ('pending','expired');
CREATE TABLE payment_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL UNIQUE REFERENCES purchase_orders(id) ON DELETE RESTRICT,
  provider text NOT NULL CHECK(provider IN ('wechat','alipay','stripe')),
  environment text NOT NULL CHECK(environment IN ('test','live')),
  transaction_id varchar(200) NOT NULL,
  amount_minor integer NOT NULL CHECK(amount_minor>0),
  currency char(3) NOT NULL,
  refunded boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(provider,environment,transaction_id)
);
CREATE TABLE entitlement_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES commerce_products(id) ON DELETE RESTRICT,
  transaction_id uuid NOT NULL REFERENCES payment_transactions(id) ON DELETE RESTRICT,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(transaction_id,product_id)
);
CREATE INDEX entitlement_user_active ON entitlement_grants(user_id,product_id) WHERE revoked_at IS NULL;
CREATE TABLE payment_events (
  provider text NOT NULL,
  event_id varchar(200) NOT NULL,
  order_id uuid NOT NULL REFERENCES purchase_orders(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(provider,event_id)
);
CREATE TABLE refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL UNIQUE REFERENCES purchase_orders(id) ON DELETE RESTRICT,
  amount_minor integer NOT NULL CHECK(amount_minor>0),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','succeeded')),
  provider_refund_id varchar(200),
  requested_by varchar(128) NOT NULL,
  reason varchar(500) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE admin_user_permissions DROP CONSTRAINT admin_user_permissions_permission_check;
ALTER TABLE admin_user_permissions ADD CONSTRAINT admin_user_permissions_permission_check CHECK(permission IN (
  'media:upload','content:write','content:publish','banner:write','asset:write',
  'recommendation:write','analytics:read','commerce:write','orders:read','refunds:write','users:write'
));
