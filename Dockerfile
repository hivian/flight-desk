# Flight Desk in one container: the engine serving the built page. To try the desk without an IBKR account, the page
# takes Alpaca's free keys for the Simulation; IBKR_HOST pointing at an IB Gateway for the real thing.
#   docker run -d --name flight-desk -p 127.0.0.1:8650:8650 -v flight-desk-data:/app/data ghcr.io/hivian/flight-desk
# The full image: python and a compiler, for SQLite's native module when no prebuilt one matches.
# Built once, on the machine's own processor, for amd64 and arm64 alike: of what the engine keeps, SQLite's native module
# alone depends on the processor, and its package brings a prebuilt one for each. A version without them stops the build.
FROM --platform=$BUILDPLATFORM node:24-bookworm AS build
WORKDIR /app
COPY package.json package-lock.json ./
# No install scripts (ffmpeg's download is only for the showcase film) but SQLite's native module.
RUN npm ci --ignore-scripts && npm rebuild better-sqlite3 && cd node_modules/better-sqlite3/prebuilds && ls linux-x64.node linux-arm64.node
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production ENGINE_HOST=0.0.0.0 ENGINE_PORT=8650
COPY --from=build --chown=node:node /app/package.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/shared ./shared
COPY --from=build --chown=node:node /app/engine ./engine
COPY --from=build --chown=node:node /app/dist/web ./dist/web
# secrets: what the desk makes for the other containers under docker-compose.yml; its volume takes this owner.
RUN mkdir -p data secrets && chown node:node data secrets
USER node
VOLUME /app/data
EXPOSE 8650
CMD ["node", "engine/src/main.ts"]
