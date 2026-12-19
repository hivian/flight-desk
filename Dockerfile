# Flight Desk in one container: the engine serving the built page. On the simulated broker by default, to try the desk
# without an IBKR account; DESK_BROKER=ibkr with IBKR_HOST pointing at an IB Gateway for the real thing.
#   docker run -d --name flight-desk -p 127.0.0.1:8650:8650 -v flight-desk-data:/app/data ghcr.io/hivian/flight-desk
# The full image: python and a compiler, for SQLite's native module when no prebuilt one matches.
FROM node:24-bookworm AS build
WORKDIR /app
COPY package.json package-lock.json ./
# No install scripts (ffmpeg's download is only for the showcase film) but SQLite's native module.
RUN npm ci --ignore-scripts && npm rebuild better-sqlite3
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production ENGINE_HOST=0.0.0.0 ENGINE_PORT=8650 DESK_BROKER=fake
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
