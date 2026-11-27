#!/bin/sh
set -eu
umask 077
secret="$(cat /run/secrets/gateway-secret)"
case "$secret" in *[!a-f0-9]*|'') echo 'Invalid ingress secret' >&2; exit 1;; esac
[ "${#secret}" -ge 32 ] || exit 1
export GATEWAY_AUTH_SECRET="$secret"
export GATEWAY_RATE="${GATEWAY_RATE:-20r/s}" GATEWAY_BURST="${GATEWAY_BURST:-40}" GATEWAY_CONNECTIONS="${GATEWAY_CONNECTIONS:-32}"
export ADMIN_ORIGIN="${ADMIN_ORIGIN:-https://admin.example.invalid}"
# Origin is inserted into nginx configuration; restrict characters before substitution.
case "$ADMIN_ORIGIN" in *[!a-zA-Z0-9.:/-]*|'') echo 'Invalid administrator origin' >&2; exit 1;; esac
export API_UPSTREAM_HOST="${API_UPSTREAM_HOST:-api}" API_UPSTREAM_PORT="${API_UPSTREAM_PORT:-4017}" API_UPSTREAM_SCHEME="${API_UPSTREAM_SCHEME:-http}"
export ADMIN_UPSTREAM_HOST="${ADMIN_UPSTREAM_HOST:-admin}" ADMIN_UPSTREAM_PORT="${ADMIN_UPSTREAM_PORT:-3000}" ADMIN_UPSTREAM_SCHEME="${ADMIN_UPSTREAM_SCHEME:-http}"
for host in "$API_UPSTREAM_HOST" "$ADMIN_UPSTREAM_HOST"; do
  case "$host" in *[!a-zA-Z0-9.-]*|'') echo 'Invalid upstream host' >&2; exit 1;; esac
done
for port in "$API_UPSTREAM_PORT" "$ADMIN_UPSTREAM_PORT"; do
  case "$port" in *[!0-9]*|'') echo 'Invalid upstream port' >&2; exit 1;; esac
  [ "$port" -ge 1 ] && [ "$port" -le 65535 ] || exit 1
done
for scheme in "$API_UPSTREAM_SCHEME" "$ADMIN_UPSTREAM_SCHEME"; do
  case "$scheme" in http|https) ;; *) echo 'Invalid upstream scheme' >&2; exit 1;; esac
done
# Only these variables are substituted; nginx variables are preserved.
envsubst '${GATEWAY_AUTH_SECRET} ${GATEWAY_RATE} ${GATEWAY_BURST} ${GATEWAY_CONNECTIONS} ${ADMIN_ORIGIN} ${API_UPSTREAM_HOST} ${API_UPSTREAM_PORT} ${API_UPSTREAM_SCHEME} ${ADMIN_UPSTREAM_HOST} ${ADMIN_UPSTREAM_PORT} ${ADMIN_UPSTREAM_SCHEME}' < /etc/nginx/nginx.template > /tmp/nginx.conf
envsubst '${GATEWAY_AUTH_SECRET} ${API_UPSTREAM_HOST}' < /etc/nginx/api-headers.template > /tmp/api-headers.conf
unset GATEWAY_AUTH_SECRET secret
exec nginx -c /tmp/nginx.conf -g 'daemon off;'
