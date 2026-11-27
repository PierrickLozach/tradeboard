# Tradeboard on a Synology NAS (Container Manager builds this image on the NAS itself).
# The data folder is mounted at /data; the app runs as the unprivileged "node" user.
FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY server ./server
COPY public ./public
COPY deploy/synology/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod 755 /usr/local/bin/entrypoint.sh && mkdir -p /data
ENV PORT=8790 HOST=0.0.0.0 TB_DATA=/data TZ=Europe/Paris
EXPOSE 8790
HEALTHCHECK --interval=60s --timeout=10s --start-period=30s CMD node -e "fetch('http://127.0.0.1:8790/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
CMD ["node", "server/index.js"]
