#!/bin/sh
set -eu
umask 077
temporary="$(mktemp /run/hulaquan-origins.XXXXXX)"
trap 'rm -f "$temporary"' EXIT
for target in \
  425c77406dde10b4.vercel-dns-017.com \
  fe0dcbf27c51ac44.vercel-dns-017.com \
  a8d9b0ddd8a79148.vercel-dns-017.com \
  f97eb7291cb44d57.vercel-dns-017.com \
  ac33aa0d1bea58d1.vercel-dns-016.com
do
  addresses="$(dig +time=3 +tries=1 +short A "$target" | sort)"
  [ -n "$addresses" ] || exit 1
  printf '%s\n%s\n' "$target" "$addresses" >> "$temporary"
done
if ! cmp -s "$temporary" /run/hulaquan-origin-addresses; then
  /usr/sbin/nginx -t
  /bin/systemctl reload nginx
  mv "$temporary" /run/hulaquan-origin-addresses
fi
