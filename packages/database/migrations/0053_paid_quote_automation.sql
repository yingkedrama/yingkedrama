ALTER TABLE paid_media_transitions
  ADD COLUMN quote_id uuid REFERENCES creator_product_quotes(id),
  ADD COLUMN completion_token uuid,
  ADD COLUMN next_check_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN completion_attempts integer NOT NULL DEFAULT 0 CHECK (completion_attempts BETWEEN 0 AND 10),
  ADD COLUMN failure_note text,
  ADD CHECK ((quote_id IS NULL) = (completion_token IS NULL)),
  ADD CHECK (failure_note IS NULL OR (quote_id IS NOT NULL AND state='cancelled'));

CREATE INDEX paid_media_transition_quote_history
  ON paid_media_transitions(quote_id,created_at DESC,id DESC) WHERE quote_id IS NOT NULL;

CREATE INDEX paid_media_transition_automatic_due
  ON paid_media_transitions(next_check_at,id) WHERE state='pending' AND quote_id IS NOT NULL;
