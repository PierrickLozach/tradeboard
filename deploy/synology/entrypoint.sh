#!/bin/sh
# The NAS folder mounted at /data belongs to a DSM user: hand it to "node", then drop root.
set -e
chown -R node:node /data 2>/dev/null || true
chmod 700 /data 2>/dev/null || true
if command -v setpriv >/dev/null 2>&1; then
  exec setpriv --reuid=node --regid=node --init-groups "$@"
fi
exec su node -s /bin/sh -c 'exec "$0" "$@"' -- "$@"
