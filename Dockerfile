# Tradeboard, ready to run in a container (Cloudflare Containers, or any Docker host).
# The data folder is /data; on Cloudflare it is restored from, and saved to, the Durable Object (TB_SYNC_URL).
# base image pinned by digest (a re-pushed tag cannot change what is built); Dependabot proposes updates
FROM node:24-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY server ./server
COPY public ./public
ENV PORT=8080 HOST=0.0.0.0 TB_DATA=/data
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8080
CMD ["node", "server/index.js"]
