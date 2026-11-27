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
# Only these variables are substituted; nginx variables are preserved.
envsubst '${GATEWAY_AUTH_SECRET} ${GATEWAY_RATE} ${GATEWAY_BURST} ${GATEWAY_CONNECTIONS} ${ADMIN_ORIGIN}' < /etc/nginx/nginx.template > /tmp/nginx.conf
unset GATEWAY_AUTH_SECRET secret
exec nginx -c /tmp/nginx.conf -g 'daemon off;'
