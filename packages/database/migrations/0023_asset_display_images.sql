-- NULL means pending, false means the original is preferred, true means the derivative exists.
ALTER TABLE operation_assets ADD COLUMN has_display_image boolean;
