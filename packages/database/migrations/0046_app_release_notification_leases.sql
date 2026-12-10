ALTER TABLE app_release_notifications
  ADD CONSTRAINT app_release_notification_lease_pair
  CHECK ((lease_token IS NULL) = (lease_until IS NULL));
