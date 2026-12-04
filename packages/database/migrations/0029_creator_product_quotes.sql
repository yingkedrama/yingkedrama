CREATE TABLE creator_product_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drama_id uuid NOT NULL REFERENCES dramas(id) ON DELETE RESTRICT,
  episode_id uuid,
  creator_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('price','sale')),
  sale_status text NOT NULL CHECK (sale_status IN ('active','disabled')),
  amount_minor integer CHECK (amount_minor BETWEEN 1 AND 100000000),
  currency char(3) CHECK (currency IN ('CNY','USD','EUR','GBP','HKD','JPY')),
  access_policy text CHECK (access_policy IN ('free','paid')),
  base_access_policy text CHECK (base_access_policy IN ('free','paid')),
  base_product_id uuid REFERENCES commerce_products(id) ON DELETE RESTRICT,
  base_product_version bigint CHECK (base_product_version>0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','withdrawn')),
  resolution_note varchar(500),
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (episode_id,drama_id) REFERENCES episodes(id,drama_id) ON DELETE RESTRICT,
  CHECK (
    (action='price' AND amount_minor IS NOT NULL AND currency IS NOT NULL)
    OR (action='sale' AND base_product_id IS NOT NULL AND amount_minor IS NULL AND currency IS NULL AND access_policy IS NULL)
  ),
  CHECK ((base_product_id IS NULL) = (base_product_version IS NULL)),
  CHECK ((access_policy IS NULL) = (base_access_policy IS NULL)),
  CHECK (access_policy IS NULL OR episode_id IS NOT NULL),
  CHECK ((status='pending') = (resolved_at IS NULL)),
  CHECK ((status='rejected') = (resolution_note IS NOT NULL)),
  CHECK (resolution_note IS NULL OR length(btrim(resolution_note))>0)
);
CREATE UNIQUE INDEX creator_product_quotes_pending_target ON creator_product_quotes
  (creator_user_id,drama_id,(COALESCE(episode_id, '00000000-0000-0000-0000-000000000000'::uuid))) WHERE status='pending';
CREATE INDEX creator_product_quotes_history ON creator_product_quotes
  (creator_user_id,drama_id,created_at DESC,id DESC);
CREATE INDEX creator_product_quotes_review ON creator_product_quotes (status,created_at DESC,id DESC);
CREATE INDEX creator_product_quotes_timeline ON creator_product_quotes (created_at DESC,id DESC);
