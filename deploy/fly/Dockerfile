# Tradeboard on Fly.io (built by Fly's own builder, not on this Mac).
# /data is the Fly volume; the encryption key comes from the TB_MASTER_KEY secret, never from the disk.
FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY server ./server
COPY public ./public
COPY deploy/fly/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod 755 /usr/local/bin/entrypoint.sh && mkdir -p /data
ENV PORT=8790 HOST=0.0.0.0 TB_DATA=/data TZ=Europe/Paris
EXPOSE 8790
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
CMD ["node", "server/index.js"]
