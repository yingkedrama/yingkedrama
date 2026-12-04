-- NULL marks existing images eligible for the bounded image backfill.
ALTER TABLE operation_assets ADD COLUMN has_card_image boolean;
