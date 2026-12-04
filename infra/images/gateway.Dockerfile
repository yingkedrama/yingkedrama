FROM nginx:1.30.2-alpine@sha256:5f979dcfed4ce6461873f087e8c980d6e29b084b9e8776d9704a7e989b5f4898
COPY infra/images/gateway/nginx.conf /etc/nginx/nginx.template
COPY infra/images/gateway/api-headers.conf /etc/nginx/api-headers.template
COPY infra/images/gateway/media-lease.mjs /etc/nginx/media-lease.mjs
COPY --chmod=755 infra/images/gateway/entrypoint.sh /entrypoint.sh
USER nginx
EXPOSE 8080
ENTRYPOINT ["/entrypoint.sh"]
