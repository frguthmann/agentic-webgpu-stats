#!/usr/bin/env bash
# Opens an issue that mentions the owner when the loop has been silent for 90 minutes: one issue
# for each silence. Closes it when the loop writes again. A failed run would not be enough: GitHub
# mails only the person who started it, and here each run is started by the one before.
# This repository is public: say only the time.
set -euo pipefail

# A loop that works writes to its journal at least every 30 minutes. An entry that starts with
# "pause" says that the silence after it is wanted.
read -r at subject < <(git -C engine log -1 --format='%ct %s' origin/agent-loop)
issues=$(gh issue list --state all --limit 100 --json number,state,title)
silent='La boucle ne donne plus de nouvelles'

if [[ $subject == pause* ]] || (($(date +%s) - at <= 90 * 60)); then
  jq -r --arg silent "$silent" \
    '.[] | select(.state == "OPEN" and (.title | startswith($silent))) | .number' <<< "$issues" |
    xargs -r -n 1 gh issue close
  exit
fi

title="$silent depuis le $(TZ=Europe/Paris date -d "@$at" '+%d/%m à %H h %M')"
if ! jq -e --arg title "$title" 'any(.title == $title)' <<< "$issues" > /dev/null; then
  gh issue create --title "$title" --body "@$GITHUB_REPOSITORY_OWNER, c'est à vérifier."
fi
