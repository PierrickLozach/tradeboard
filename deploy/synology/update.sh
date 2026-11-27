#!/bin/sh
# Run every 5 minutes by DSM Task Scheduler (as root). Pulls the "release" branch (moved by GitHub
# only after the tests pass); when it changed, or the container is not running, rebuilds and restarts.
# Lives in the repository, so changes to it arrive with the next update.
export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH
D=/volume1/docker/tradeboard
cd "$D" || exit 1
log() { echo "$(date '+%F %T') $*" >> "$D/deploy.log"; }
SSHCMD="ssh -i /w/.deploy_key -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/w/.known_hosts"
git() { docker run --rm -v "$D:/w" -w /w/app -e "GIT_SSH_COMMAND=$SSHCMD" alpine/git "$@"; }
if docker compose version >/dev/null 2>&1; then COMPOSE="docker compose"; else COMPOSE="docker-compose"; fi

# one run at a time (when flock exists; DSM 7 has it)
if command -v flock >/dev/null 2>&1; then exec 9>"$D/.update.lock"; flock -n 9 || exit 0; fi

git fetch -q origin release 2>>"$D/deploy.log" || { log "fetch failed (network or deploy key)"; exit 0; }
OLD=$(git rev-parse HEAD 2>/dev/null)
NEW=$(git rev-parse origin/release 2>/dev/null)
RUNNING=$(docker inspect -f '{{.State.Running}}' tradeboard 2>/dev/null || echo false)
[ "$OLD" = "$NEW" ] && [ "$RUNNING" = "true" ] && exit 0

log "updating ${OLD:-none} -> $NEW (container running: $RUNNING)"
git reset -q --hard origin/release >>"$D/deploy.log" 2>&1
cp app/deploy/synology/docker-compose.yml docker-compose.yml
if $COMPOSE -p tradeboard up -d --build --remove-orphans >>"$D/deploy.log" 2>&1; then
  log "running $(git log -1 --format='%h %s' 2>/dev/null)"
  docker image prune -f >/dev/null 2>&1
else
  log "build or start FAILED: the previous container keeps running if it was"
fi
# keep the log small
tail -n 2000 "$D/deploy.log" > "$D/deploy.log.tmp" && mv "$D/deploy.log.tmp" "$D/deploy.log"
