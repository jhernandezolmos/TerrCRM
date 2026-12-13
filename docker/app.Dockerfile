# Multi-arch image (linux/arm64 = the t4g host, linux/amd64) for api / worker / omy:
#   docker build -f docker/app.Dockerfile --build-arg APP=api -t terr-api .
#   docker buildx build --platform linux/arm64,linux/amd64 -f docker/app.Dockerfile --build-arg APP=api .
# Base pinned by the multi-arch index digest (HANDOVER-aws §4 hardening). To update: pull the tag, then
# `docker inspect --format '{{index .RepoDigests 0}}' node:26-bookworm-slim`, and rebuild + rerun CI.
# Runtime: non-root `node`, no dev dependencies, no package manager, read-only rootfs in Compose.
ARG NODE_IMAGE=node:26-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c

FROM ${NODE_IMAGE} AS build
ARG APP=api
WORKDIR /repo
# Node >= 25 ships without corepack: install the pnpm version pinned in package.json ("packageManager").
COPY package.json ./
RUN npm install -g "$(node -p "require('./package.json').packageManager")" --no-fund --no-audit
COPY . .
RUN pnpm install --frozen-lockfile \
 && pnpm --filter "@terr/${APP}..." build \
 && pnpm --filter "@terr/${APP}" deploy --prod --legacy /out \
 && if [ "$APP" = api ]; then pnpm --filter @terr/web build && cp -r apps/web/dist /out/web; fi
# Each package's "files" list decides what ships: dist/ (and @terr/db's migrations/), never src/ or tests.
# The api image also carries the built web app in web/ (D41); compose points TERR_WEB_DIR at it.

FROM ${NODE_IMAGE}
ARG APP=api
ENV NODE_ENV=production
WORKDIR /srv/terr
COPY --from=build --chown=root:root /out ./
# Files stay root-owned and read-only for the process; it runs as `node`.
USER node
CMD ["node", "dist/main.js"]
