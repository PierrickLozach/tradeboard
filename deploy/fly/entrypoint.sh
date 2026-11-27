#!/bin/sh
# The volume is mounted as root: hand /data to "node", unpack a one-time import if one was uploaded, then drop root.
set -e
if [ -f /data/import.tgz ]; then
  tar -xzf /data/import.tgz -C /data && rm -f /data/import.tgz /data/master.key
  echo "imported data from import.tgz"
fi
chown -R node:node /data
chmod 700 /data
exec setpriv --reuid=node --regid=node --init-groups "$@"
