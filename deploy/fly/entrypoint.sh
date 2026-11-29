#!/bin/sh
# The volume is mounted as root: hand /data to "node", unpack a one-time import if one was uploaded, then drop root.
set -e
chown -R node:node /data
chmod 700 /data
if [ -f /data/import.tgz ]; then
  # unpacked as "node", never root, and only plain relative paths: an archive cannot write outside /data
  if tar -tzf /data/import.tgz | grep -q -E '(^/|(^|/)\.\.(/|$))'; then
    echo "import.tgz refused: it contains absolute or .. paths" >&2
  else
    setpriv --reuid=node --regid=node --init-groups tar -xzf /data/import.tgz -C /data --no-same-owner --no-same-permissions \
      && rm -f /data/import.tgz /data/master.key && echo "imported data from import.tgz"
  fi
fi
exec setpriv --reuid=node --regid=node --init-groups "$@"
