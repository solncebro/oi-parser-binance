# syntax=docker/dockerfile:1

FROM node:24.22.3-trixie-slim AS base
WORKDIR /app
ENV YARN_ENABLE_TELEMETRY=0

FROM base AS dependencies
COPY package.json yarn.lock .yarnrc.yml ./
COPY .yarn/releases .yarn/releases
RUN --mount=type=cache,target=/root/.yarn/berry/cache \
    node .yarn/releases/*.cjs install --immutable

FROM dependencies AS build
COPY tsconfig.json tsconfig.build.json ./
COPY src src
RUN node .yarn/releases/*.cjs build

FROM base AS production-dependencies
COPY package.json yarn.lock .yarnrc.yml ./
COPY .yarn/releases .yarn/releases
RUN --mount=type=cache,target=/root/.yarn/berry/cache \
    node .yarn/releases/*.cjs workspaces focus --production

FROM base AS runtime
ARG APP_VERSION=dev
ENV NODE_ENV=production
ENV APP_VERSION=${APP_VERSION}
COPY --chown=node:node --from=production-dependencies /app/node_modules node_modules
COPY --chown=node:node --from=build /app/dist dist
COPY --chown=node:node package.json ./
COPY --chown=node:node database/migrations database/migrations
USER node
HEALTHCHECK --interval=10s --timeout=5s --start-period=60s --retries=3 CMD ["node", "dist/healthcheck.js"]
CMD ["node", "dist/main.js"]
