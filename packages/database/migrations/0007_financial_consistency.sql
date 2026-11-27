-- Validate the committed financial state, allowing atomic fact/order/grant updates in any order.
CREATE FUNCTION guard_order_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (NEW.user_id,NEW.product_id,NEW.price_id,NEW.method,NEW.amount_minor,NEW.currency,NEW.snapshot)
   IS DISTINCT FROM (OLD.user_id,OLD.product_id,OLD.price_id,OLD.method,OLD.amount_minor,OLD.currency,OLD.snapshot)
   OR (OLD.provider IS NOT NULL AND (NEW.provider,NEW.provider_environment,NEW.merchant_id)
     IS DISTINCT FROM (OLD.provider,OLD.provider_environment,OLD.merchant_id)) THEN
   RAISE EXCEPTION 'immutable order snapshot' USING ERRCODE='23514';
 END IF;
 IF num_nonnulls(NEW.provider,NEW.provider_environment,NEW.merchant_id) NOT IN (0,3) THEN
   RAISE EXCEPTION 'incomplete merchant snapshot' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER order_snapshot_guard BEFORE UPDATE ON purchase_orders FOR EACH ROW EXECUTE FUNCTION guard_order_snapshot();

CREATE FUNCTION validate_financial_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE oid uuid; o purchase_orders; fact payment_transactions;
BEGIN
 IF TG_TABLE_NAME='purchase_orders' THEN
   oid=COALESCE(NEW.id,OLD.id);
 ELSIF TG_TABLE_NAME='payment_transactions' THEN
   oid=COALESCE(NEW.order_id,OLD.order_id);
 ELSE
   SELECT order_id INTO oid FROM payment_transactions WHERE id=COALESCE(NEW.transaction_id,OLD.transaction_id);
 END IF;
 SELECT * INTO o FROM purchase_orders WHERE id=oid;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO fact FROM payment_transactions WHERE order_id=oid;
 IF o.status IN ('paid','refunded') THEN
   IF fact.id IS NULL OR fact.amount_minor<>o.amount_minor OR fact.currency<>o.currency
     OR (o.provider IS NOT NULL AND (o.provider<>fact.provider OR o.provider_environment<>fact.environment))
     OR fact.refunded<>(o.status='refunded') THEN
     RAISE EXCEPTION 'inconsistent financial state' USING ERRCODE='23514';
   END IF;
   IF o.status='paid' AND NOT EXISTS(SELECT 1 FROM entitlement_grants WHERE transaction_id=fact.id
       AND user_id=o.user_id AND product_id=o.product_id AND revoked_at IS NULL) THEN
     RAISE EXCEPTION 'missing paid entitlement' USING ERRCODE='23514';
   END IF;
   IF EXISTS(SELECT 1 FROM entitlement_grants WHERE transaction_id=fact.id
      AND (user_id<>o.user_id OR product_id<>o.product_id OR (o.status='refunded' AND revoked_at IS NULL))) THEN
     RAISE EXCEPTION 'inconsistent financial entitlement' USING ERRCODE='23514';
   END IF;
 ELSIF fact.id IS NOT NULL THEN
   RAISE EXCEPTION 'uncommitted payment state' USING ERRCODE='23514';
 END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER order_financial_state AFTER INSERT OR UPDATE OR DELETE ON purchase_orders DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_financial_state();
CREATE CONSTRAINT TRIGGER transaction_financial_state AFTER INSERT OR UPDATE OR DELETE ON payment_transactions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_financial_state();
CREATE CONSTRAINT TRIGGER grant_financial_state AFTER INSERT OR UPDATE OR DELETE ON entitlement_grants DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_financial_state();
