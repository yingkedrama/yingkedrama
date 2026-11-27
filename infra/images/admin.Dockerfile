FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS build
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm install --global pnpm@10.28.0
WORKDIR /workspace
COPY . .
RUN pnpm install --frozen-lockfile && pnpm --filter @shortvideo/admin build
RUN node infra/images/trim.mjs apps/admin/.next/standalone
FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS runtime
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /opt/yarn* /usr/local/bin/yarn* /usr/local/bin/corepack
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
COPY --from=build /workspace/apps/admin/.next/standalone ./
COPY --from=build /workspace/apps/admin/.next/static ./apps/admin/.next/static
COPY --from=build /workspace/apps/admin/public ./apps/admin/public
USER node
EXPOSE 3000
CMD ["node","apps/admin/server.js"]
