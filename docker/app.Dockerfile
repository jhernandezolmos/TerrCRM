# Multi-arch (arm64 target) image for api / worker / omy. Non-root, no dev deps.
# TODO(A): pin base image by digest; verify with `docker buildx build --platform linux/arm64`.
ARG NODE_IMAGE=node:26-bookworm-slim

FROM ${NODE_IMAGE} AS build
ARG APP=api
WORKDIR /repo
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile \
 && pnpm --filter "@terr/${APP}..." build \
 && pnpm --filter "@terr/${APP}" deploy --prod /out \
 && cp -r "apps/${APP}/dist" /out/dist

FROM ${NODE_IMAGE}
ARG APP=api
ENV NODE_ENV=production
WORKDIR /srv/terr/apps/${APP}
COPY --from=build --chown=node:node /out ./
USER node
