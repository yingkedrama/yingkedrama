ALTER TABLE dramas
  ADD COLUMN archived_at timestamptz,
  ADD CONSTRAINT dramas_archive_only_drafts CHECK (
    archived_at IS NULL OR (status='draft' AND published_at IS NULL)
  );
CREATE INDEX dramas_recycle_cursor ON dramas(id DESC) WHERE archived_at IS NOT NULL;

-- Preserve the pre-archive state only for episodes removed with their parent.
ALTER TABLE episodes
  ADD COLUMN status_before_drama_archive text,
  ADD CONSTRAINT episode_drama_archive_state CHECK (
    status_before_drama_archive IS NULL OR (
      status_before_drama_archive IN ('draft','review','offline')
      AND deleted_at IS NOT NULL AND published_at IS NULL AND approved_version_id IS NULL
    )
  );
CREATE INDEX cp_scores_by_drama ON cp_month_scores(drama_id);
