#!/bin/sh
set -eu

mc alias set local http://minio:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null
mc mb --ignore-existing local/originals
mc mb --ignore-existing local/media
mc anonymous set none local/originals
mc anonymous set none local/media
mc admin user add local "$MINIO_APP_ACCESS_KEY" "$MINIO_APP_SECRET_KEY" >/dev/null
mc admin policy create local shortvideo-app /bootstrap/app-policy.json >/dev/null
mc admin policy attach local shortvideo-app --user "$MINIO_APP_ACCESS_KEY" >/dev/null
echo 'Private buckets and scoped application identity are ready.'
