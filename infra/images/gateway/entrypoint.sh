#!/bin/sh
set -eu
umask 077
if [ -r "${GATEWAY_AUTH_SECRET_FILE:-/run/secrets/gateway-secret}" ]; then
  secret="$(cat "${GATEWAY_AUTH_SECRET_FILE:-/run/secrets/gateway-secret}")"
elif [ "${RUNTIME_SECRETS_FROM_ENV:-}" = vercel ] && [ "${VERCEL:-}" = 1 ]; then
  secret="${GATEWAY_AUTH_SECRET:-}"
else
  echo 'Missing ingress secret file' >&2; exit 1
fi
case "$secret" in *[!a-f0-9]*|'') echo 'Invalid ingress secret' >&2; exit 1;; esac
[ "${#secret}" -ge 32 ] || exit 1
export GATEWAY_AUTH_SECRET="$secret"
export GATEWAY_RATE="${GATEWAY_RATE:-20r/s}" GATEWAY_BURST="${GATEWAY_BURST:-40}" GATEWAY_CONNECTIONS="${GATEWAY_CONNECTIONS:-32}"
printf '%s' "$GATEWAY_RATE" | grep -Eq '^[1-9][0-9]{0,5}r/[sm]$' || exit 1
for budget in "$GATEWAY_BURST" "$GATEWAY_CONNECTIONS"; do
  printf '%s' "$budget" | grep -Eq '^[1-9][0-9]{0,5}$' || exit 1
done
# Only Vercel's ingress overwrites this header. Never enable this mode on an untrusted proxy.
case "${GATEWAY_PLATFORM:-docker}" in
  docker)
    printf '%s\n' 'map $remote_addr $gateway_client_ip { default $remote_addr; }' 'map $scheme $gateway_forwarded_proto { default $scheme; }' > /tmp/client-ip.conf
    ;;
  vercel)
    [ "${VERCEL:-}" = 1 ] || { echo 'Missing platform ingress' >&2; exit 1; }
    # geo parses IPv4/IPv6 and treats invalid input as 255.255.255.255.
    printf '%s\n' 'geo $http_x_vercel_forwarded_for $gateway_valid_platform_ip { default 1; 255.255.255.255 0; }' 'map $gateway_valid_platform_ip $gateway_client_ip { default ""; 1 $http_x_vercel_forwarded_for; }' 'map $scheme $gateway_forwarded_proto { default https; }' > /tmp/client-ip.conf
    ;;
  *) echo 'Invalid ingress platform' >&2; exit 1;;
esac
# Container Services do not use Docker's fixed resolver address.
resolver="$(awk '$1 == "nameserver" { print $2; exit }' /etc/resolv.conf)"
case "$resolver" in *[!a-fA-F0-9.:]*|'') echo 'Invalid DNS resolver' >&2; exit 1;; esac
case "$resolver" in *:*) resolver="[$resolver]";; esac
export GATEWAY_DNS_RESOLVER="$resolver"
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
envsubst '${GATEWAY_AUTH_SECRET} ${GATEWAY_RATE} ${GATEWAY_BURST} ${GATEWAY_CONNECTIONS} ${GATEWAY_DNS_RESOLVER} ${ADMIN_ORIGIN} ${API_UPSTREAM_HOST} ${API_UPSTREAM_PORT} ${API_UPSTREAM_SCHEME} ${ADMIN_UPSTREAM_HOST} ${ADMIN_UPSTREAM_PORT} ${ADMIN_UPSTREAM_SCHEME}' < /etc/nginx/nginx.template > /tmp/nginx.conf
envsubst '${GATEWAY_AUTH_SECRET} ${API_UPSTREAM_HOST}' < /etc/nginx/api-headers.template > /tmp/api-headers.conf
unset GATEWAY_AUTH_SECRET secret
exec nginx -c /tmp/nginx.conf -g 'daemon off;'
