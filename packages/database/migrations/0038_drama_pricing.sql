CREATE TABLE drama_pricing (
  drama_id uuid PRIMARY KEY REFERENCES dramas(id) ON DELETE CASCADE,
  paid_from_episode integer CHECK (paid_from_episode BETWEEN 1 AND 10000),
  currency char(3) CHECK (currency IN ('CNY','USD','EUR','GBP','HKD','JPY')),
  episode_amount_minor integer CHECK (episode_amount_minor BETWEEN 1 AND 100000000),
  drama_amount_minor integer CHECK (drama_amount_minor BETWEEN 1 AND 100000000),
  row_version bigint NOT NULL DEFAULT 1 CHECK (row_version>0),
  CHECK (
    (paid_from_episode IS NULL AND currency IS NULL AND episode_amount_minor IS NULL AND drama_amount_minor IS NULL)
    OR (paid_from_episode IS NOT NULL AND currency IS NOT NULL AND episode_amount_minor IS NOT NULL AND drama_amount_minor IS NOT NULL)
  )
);

ALTER TABLE creator_product_quotes
  ADD COLUMN paid_from_episode integer CHECK (paid_from_episode BETWEEN 1 AND 10000),
  ADD COLUMN drama_amount_minor integer CHECK (drama_amount_minor BETWEEN 1 AND 100000000),
  ADD COLUMN base_pricing_version bigint CHECK (base_pricing_version>0),
  DROP CONSTRAINT creator_product_quotes_action_check,
  DROP CONSTRAINT creator_product_quotes_check,
  ADD CHECK (action IN ('price','sale','schedule')),
  ADD CONSTRAINT creator_product_quotes_proposal_shape CHECK (
    (action='price' AND amount_minor IS NOT NULL AND currency IS NOT NULL)
    OR (action='sale' AND base_product_id IS NOT NULL AND amount_minor IS NULL AND currency IS NULL AND access_policy IS NULL)
    OR (action='schedule' AND episode_id IS NULL AND base_product_id IS NULL AND access_policy IS NULL AND (
      (sale_status='disabled' AND paid_from_episode IS NULL AND currency IS NULL AND amount_minor IS NULL AND drama_amount_minor IS NULL)
      OR (sale_status='active' AND paid_from_episode IS NOT NULL AND currency IS NOT NULL AND amount_minor IS NOT NULL AND drama_amount_minor IS NOT NULL)
    ))
  ),
  ADD CHECK (action='schedule' OR (paid_from_episode IS NULL AND drama_amount_minor IS NULL AND base_pricing_version IS NULL));
