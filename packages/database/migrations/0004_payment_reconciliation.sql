ALTER TABLE purchase_orders ADD COLUMN reconcile_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE purchase_orders ADD COLUMN reconcile_attempts integer NOT NULL DEFAULT 0 CHECK(reconcile_attempts>=0);
CREATE INDEX orders_reconcile_due ON purchase_orders(reconcile_at,id) WHERE status IN ('pending','expired','cancelled');
ALTER TABLE refunds ADD COLUMN reconcile_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE refunds ADD COLUMN reconcile_attempts integer NOT NULL DEFAULT 0 CHECK(reconcile_attempts>=0);
CREATE INDEX refunds_reconcile_due ON refunds(reconcile_at,id) WHERE status='pending';
