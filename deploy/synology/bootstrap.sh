#!/bin/sh
# What the DSM scheduled task runs (Control Panel → Task Scheduler → "Tradeboard update", root, every 5 min).
# The real task has the deploy key pasted in place of KEY_HERE; this copy has no secret.
export PATH=/usr/local/bin:/usr/bin:/bin:$PATH
D=/volume1/docker/tradeboard
umask 077
cat > "$D/.deploy_key" <<'KEY'
KEY_HERE
KEY
if [ ! -d "$D/app/.git" ]; then
  docker run --rm -v "$D:/w" -e "GIT_SSH_COMMAND=ssh -i /w/.deploy_key -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/w/.known_hosts" \
    alpine/git clone -q -b release ssh://git@ssh.github.com:443/PierrickLozach/tradeboard.git /w/app >> "$D/deploy.log" 2>&1 \
    || { echo "$(date '+%F %T') first clone failed" >> "$D/deploy.log"; exit 1; }
fi
sh "$D/app/deploy/synology/update.sh"
