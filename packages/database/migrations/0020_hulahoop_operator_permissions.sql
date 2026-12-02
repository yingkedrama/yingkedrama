ALTER TABLE admin_user_permissions DROP CONSTRAINT admin_user_permissions_permission_check;
ALTER TABLE admin_user_permissions ADD CONSTRAINT admin_user_permissions_permission_check CHECK (
  permission IN (
    'media:upload', 'content:write', 'content:publish', 'banner:write', 'asset:write',
    'recommendation:write', 'analytics:read', 'commerce:write', 'orders:read', 'refunds:write',
    'users:write', 'finance:reconcile', 'community:moderate', 'support:write'
  )
);
