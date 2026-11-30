FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS base
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates=20250419~deb12u2 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production

FROM base AS build
ENV NODE_ENV=development NEXT_TELEMETRY_DISABLED=1
RUN npm install --global pnpm@10.28.0
WORKDIR /workspace
COPY . .
RUN pnpm install --frozen-lockfile
# The context generator writes this file with a fixed service; no credentials as build arguments.
RUN node infra/images/build.mjs api && pnpm --filter @shortvideo/api deploy --legacy --prod /prod && node infra/images/flatten.mjs && node infra/images/trim.mjs /prod/node_modules
RUN pnpm --filter @shortvideo/database deploy --legacy --prod /migration && node infra/images/flatten.mjs /migration pg && node infra/images/trim.mjs /migration/node_modules

FROM base AS migration
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /opt/yarn* /usr/local/bin/yarn* /usr/local/bin/corepack
COPY --from=build /migration/node_modules ./node_modules
COPY packages/database/migrations ./packages/database/migrations
COPY packages/database/scripts ./packages/database/scripts
USER node
CMD ["node","packages/database/scripts/migrate.mjs"]

FROM base AS runtime
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /opt/yarn* /usr/local/bin/yarn* /usr/local/bin/corepack
COPY --from=build /prod/node_modules ./node_modules
COPY --from=build /artifacts/ ./
USER node
EXPOSE 4017
CMD ["node","api.mjs"]
