CREATE TABLE app_release_notifications (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 release_id uuid NOT NULL REFERENCES app_releases(id) ON DELETE CASCADE,
 release_revision bigint NOT NULL CHECK(release_revision > 0),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','sent','failed','skipped')),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 8),
 next_attempt_at timestamptz NOT NULL DEFAULT now(),
 lease_token uuid,
 lease_until timestamptz,
 provider_task_id text CHECK(length(provider_task_id) <= 128),
 last_error text CHECK(last_error IN ('not_configured','delivery_failed','release_inactive','expired')),
 created_at timestamptz NOT NULL DEFAULT now(),
 sent_at timestamptz,
 UNIQUE(release_id, release_revision),
 CHECK((status = 'sending') = (lease_token IS NOT NULL AND lease_until IS NOT NULL)),
 CHECK((status = 'sent') = (sent_at IS NOT NULL))
);
CREATE INDEX app_release_notifications_due ON app_release_notifications(next_attempt_at, id)
 WHERE status IN ('pending','failed');
CREATE INDEX app_release_notifications_lease ON app_release_notifications(lease_until, id)
 WHERE status = 'sending';
