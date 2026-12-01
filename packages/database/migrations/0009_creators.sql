ALTER TABLE users ADD COLUMN creator_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD CONSTRAINT users_creator_registered
  CHECK (NOT creator_enabled OR account_kind = 'registered');

ALTER TABLE dramas ADD COLUMN creator_user_id uuid REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE dramas ADD COLUMN creator_bound_at timestamptz;
ALTER TABLE dramas ADD CONSTRAINT drama_creator_binding
  CHECK ((creator_user_id IS NULL) = (creator_bound_at IS NULL));

CREATE INDEX users_creator_active ON users(id) WHERE creator_enabled AND status = 'active';
CREATE INDEX dramas_creator_cursor ON dramas(creator_user_id, id DESC) WHERE creator_user_id IS NOT NULL;
CREATE INDEX playback_events_creator ON playback_events(drama_id, received_at)
  WHERE event_type = 'start';
CREATE INDEX commerce_products_drama_lookup ON commerce_products(drama_id);
CREATE INDEX purchase_orders_product_time ON purchase_orders(product_id, created_at);
