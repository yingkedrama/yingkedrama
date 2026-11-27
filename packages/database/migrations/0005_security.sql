-- Existing versions remain readable to operators during the explicit HLS migration.
CREATE TABLE media_hls (
  media_version_id uuid PRIMARY KEY REFERENCES media_versions(id) ON DELETE RESTRICT,
  wrapped_key jsonb NOT NULL CHECK(jsonb_typeof(wrapped_key)='object'),
  playlist text NOT NULL CHECK(octet_length(playlist)<=262144),
  segment_count integer NOT NULL CHECK(segment_count BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE playback_sessions ADD COLUMN token_hash char(64) UNIQUE;
ALTER TABLE playback_sessions ADD COLUMN identity_ref varchar(128);
ALTER TABLE playback_sessions ADD COLUMN media_version_id uuid REFERENCES media_versions(id) ON DELETE RESTRICT;
ALTER TABLE playback_sessions ADD COLUMN absolute_expires_at timestamptz;
ALTER TABLE playback_sessions ADD COLUMN revoked_at timestamptz;
CREATE INDEX playback_active_identity ON playback_sessions(user_id,identity_ref) WHERE revoked_at IS NULL;
CREATE TABLE media_preview_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash char(64) NOT NULL UNIQUE,
  media_version_id uuid NOT NULL REFERENCES media_versions(id) ON DELETE RESTRICT,
  actor_id varchar(128) NOT NULL,
  admin_token_hash char(64) NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT now()+interval '30 minutes'
);
CREATE INDEX media_preview_expiry ON media_preview_sessions(expires_at);

ALTER TABLE purchase_orders ADD COLUMN provider text CHECK(provider IN ('stripe','wechat','alipay'));
ALTER TABLE purchase_orders ADD COLUMN provider_environment text CHECK(provider_environment IN ('test','live'));
ALTER TABLE purchase_orders ADD COLUMN merchant_id varchar(200);
ALTER TABLE purchase_orders ADD COLUMN reconcile_token uuid;
ALTER TABLE refunds ADD COLUMN reconcile_token uuid;

CREATE TABLE payment_inbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK(provider IN ('stripe','wechat','alipay')),
  environment text NOT NULL CHECK(environment IN ('test','live')),
  merchant_id varchar(200) NOT NULL,
  event_id varchar(200) NOT NULL,
  notification jsonb NOT NULL CHECK(jsonb_typeof(notification)='object' AND octet_length(notification::text)<=4096),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','succeeded','attention')),
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid,
  locked_until timestamptz,
  error_code varchar(80),
  received_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(provider,environment,merchant_id,event_id)
);
CREATE INDEX payment_inbox_due ON payment_inbox(next_attempt_at,id) WHERE status IN ('pending','processing');
CREATE TABLE reconciliation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK(provider IN ('stripe','wechat','alipay')),
  environment text NOT NULL CHECK(environment IN ('test','live')),
  merchant_id varchar(200) NOT NULL,
  bill_date date NOT NULL,
  last_scheduled_on date NOT NULL DEFAULT CURRENT_DATE,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','succeeded','attention')),
  attempts integer NOT NULL DEFAULT 0,
  lease_token uuid,
  locked_until timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  row_count integer NOT NULL DEFAULT 0,
  error_code varchar(80),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(provider,environment,merchant_id,bill_date)
);
CREATE TABLE reconciliation_issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid REFERENCES reconciliation_runs(id) ON DELETE RESTRICT,
  inbox_id uuid REFERENCES payment_inbox(id) ON DELETE RESTRICT,
  reference varchar(200) NOT NULL,
  code varchar(80) NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','retrying','resolved')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK(num_nonnulls(run_id,inbox_id)=1)
);
CREATE UNIQUE INDEX reconciliation_issue_run ON reconciliation_issues(run_id,reference,code) WHERE run_id IS NOT NULL;
CREATE UNIQUE INDEX reconciliation_issue_inbox ON reconciliation_issues(inbox_id,reference,code) WHERE inbox_id IS NOT NULL;
ALTER TABLE admin_user_permissions DROP CONSTRAINT admin_user_permissions_permission_check;
ALTER TABLE admin_user_permissions ADD CONSTRAINT admin_user_permissions_permission_check CHECK(permission IN (
 'media:upload','content:write','content:publish','banner:write','asset:write','recommendation:write','analytics:read','commerce:write','orders:read','refunds:write','users:write','finance:reconcile'
));

-- Guard the critical cross-table relationships even if a caller misses a check.
CREATE FUNCTION validate_payment_fact() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o purchase_orders;
BEGIN
 SELECT * INTO o FROM purchase_orders WHERE id=NEW.order_id;
 IF o.amount_minor<>NEW.amount_minor OR o.currency<>NEW.currency OR
    (o.provider IS NOT NULL AND (o.provider<>NEW.provider OR o.provider_environment<>NEW.environment)) THEN
   RAISE EXCEPTION 'payment fact mismatch' USING ERRCODE='23514';
 END IF;
 IF TG_OP='UPDATE' AND (NEW.order_id,NEW.provider,NEW.environment,NEW.transaction_id,NEW.amount_minor,NEW.currency)
   IS DISTINCT FROM (OLD.order_id,OLD.provider,OLD.environment,OLD.transaction_id,OLD.amount_minor,OLD.currency) THEN
   RAISE EXCEPTION 'immutable payment fact' USING ERRCODE='23514';
 END IF;
 IF TG_OP='UPDATE' AND OLD.refunded AND NOT NEW.refunded THEN
   RAISE EXCEPTION 'refund cannot be reversed' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER payment_fact_guard BEFORE INSERT OR UPDATE ON payment_transactions FOR EACH ROW EXECUTE FUNCTION validate_payment_fact();
CREATE FUNCTION validate_entitlement_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM payment_transactions t JOIN purchase_orders o ON o.id=t.order_id
   WHERE t.id=NEW.transaction_id AND o.user_id=NEW.user_id AND o.product_id=NEW.product_id AND
     (NEW.revoked_at IS NOT NULL OR NOT t.refunded)) THEN
   RAISE EXCEPTION 'entitlement source mismatch' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER entitlement_source_guard BEFORE INSERT OR UPDATE ON entitlement_grants FOR EACH ROW EXECUTE FUNCTION validate_entitlement_source();

CREATE TABLE security_alerts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code varchar(80) NOT NULL, reference varchar(200) NOT NULL,
 status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved')),
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(code,reference)
);
