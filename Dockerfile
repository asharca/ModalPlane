FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN npm install --global pnpm@10.32.1
COPY . .
RUN node scripts/install.mjs
RUN pnpm build

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=development
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
RUN npm install --global pnpm@10.32.1
COPY --from=build --chown=node:node /app /app
RUN mkdir -p /app/.data/assets && chown -R node:node /app/.data
USER node
EXPOSE 3001
CMD ["pnpm", "start:api"]
