# Tradeboard, ready to run in a container (Cloudflare Containers, or any Docker host).
# The data folder is /data; on Cloudflare it is restored from, and saved to, the Durable Object (TB_SYNC_URL).
FROM node:24-slim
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
