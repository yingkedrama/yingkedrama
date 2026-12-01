CREATE TABLE verification_channels (
  channel text PRIMARY KEY,
  provider text NOT NULL,
  fields jsonb NOT NULL CHECK (jsonb_typeof(fields) = 'object'),
  encrypted_secret jsonb CHECK (jsonb_typeof(encrypted_secret) = 'object'),
  enabled boolean NOT NULL DEFAULT false,
  row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT verification_channels_provider CHECK (
    (channel = 'email' AND provider = 'resend')
    OR (channel = 'china-sms' AND provider IN ('aliyun', 'twilio-verify'))
    OR (channel = 'international-sms' AND provider IN ('twilio-messaging', 'twilio-verify'))
  ),
  CONSTRAINT verification_channels_enabled_secret CHECK (NOT enabled OR encrypted_secret IS NOT NULL)
);

ALTER TABLE identity_challenges ADD COLUMN delivery_receipt jsonb
  CONSTRAINT identity_challenge_delivery_receipt CHECK (
    delivery_receipt IS NULL OR (
      kind = 'phone'
      AND jsonb_typeof(delivery_receipt) = 'object'
      AND coalesce(delivery_receipt->>'channel', '') IN ('china-sms', 'international-sms')
      AND coalesce(delivery_receipt->>'rowVersion', '') ~ '^[1-9][0-9]{0,17}$'
      AND coalesce(delivery_receipt->>'sid', '') ~ '^VE[0-9a-fA-F]{32}$'
    )
  );
