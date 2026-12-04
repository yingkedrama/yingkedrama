ALTER TABLE upload_sessions
  ADD COLUMN creator_drama_id uuid REFERENCES dramas(id) ON DELETE RESTRICT,
  ADD CONSTRAINT upload_creator_scope CHECK (
    (creator_drama_id IS NOT NULL) = (created_by_actor LIKE 'creator:%')
    AND (creator_drama_id IS NULL OR (kind = 'video') = (episode_id IS NOT NULL))
  );
CREATE INDEX upload_sessions_creator_drama ON upload_sessions(creator_drama_id)
  WHERE creator_drama_id IS NOT NULL;

ALTER TABLE admin_audit_logs DROP CONSTRAINT admin_audit_logs_actor_type_check;
ALTER TABLE admin_audit_logs DROP CONSTRAINT audit_actor_consistency;
ALTER TABLE admin_audit_logs ADD COLUMN creator_user_id uuid;
ALTER TABLE admin_audit_logs ADD CONSTRAINT audit_actor_consistency CHECK (
  (actor_type = 'operator' AND admin_user_id IS NOT NULL AND creator_user_id IS NULL)
  OR (actor_type IN ('system_admin', 'system') AND admin_user_id IS NULL AND creator_user_id IS NULL)
  OR (actor_type = 'creator' AND admin_user_id IS NULL AND creator_user_id IS NOT NULL)
);
