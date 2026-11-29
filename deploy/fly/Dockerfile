# Tradeboard on Fly.io (built by Fly's own builder, not on this Mac).
# /data is the Fly volume; the encryption key comes from the TB_MASTER_KEY secret, never from the disk.
# base image pinned by digest (a re-pushed tag cannot change what is built); Dependabot proposes updates
FROM node:24-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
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
# starts as root only to hand the Fly volume (mounted as root) to "node"; entrypoint.sh then drops to node with setpriv
# nosemgrep: dockerfile.security.missing-user-entrypoint.missing-user-entrypoint
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
# nosemgrep: dockerfile.security.missing-user.missing-user
CMD ["node", "server/index.js"]
