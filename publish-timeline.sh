#!/usr/bin/env bash
# The timeline-live branch is an intentionally rolling, data-only snapshot.
# Never touch main or the Pages artifact, never commit the private checkout.
set -euo pipefail
out=${1:?Usage: publish-timeline.sh validated-timeline.json validated-insights.json}
insights=${2:?Missing insights projection}
ref=refs/heads/timeline-live
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT

# Check the exact allowlisted schema again at the publication boundary.
# This uses no engine checkout and never emits JSON or private error content.
node --input-type=module - "$out" "$insights" <<'JS'
import { readFileSync } from 'node:fs';
import { validate } from './timeline.mjs';
import { validateInsights } from './validate-insights.mjs';
const d=validate(JSON.parse(readFileSync(process.argv[2], 'utf8')));
validateInsights(JSON.parse(readFileSync(process.argv[3], 'utf8')), d);
JS

# An existing branch is only replaceable if it already is our single-file
# feed, with validated previous data. A stale generation/observation cannot win.
remote=$(git ls-remote --heads origin "$ref")
old=${remote%%$'\t'*}
if [ -n "$old" ]; then
  git fetch --quiet --depth=1 origin "$ref"
  [ "$(git rev-parse FETCH_HEAD)" = "$old" ] || { echo "Timeline branch moved; retry next refresh."; exit 1; }
  names=$(git ls-tree --name-only -r "$old")
  { [ "$names" = timeline.json ] || [ "$names" = $'insights.json\ntimeline.json' ]; } || { echo "Refusing to overwrite an unrelated timeline branch."; exit 1; }
  git show "$old:timeline.json" > "$tmp"
  code=0
  node --input-type=module - "$out" "$tmp" <<'JS' || code=$?
import { readFileSync } from 'node:fs';
import { validate } from './timeline.mjs';
const read=p=>validate(JSON.parse(readFileSync(p,'utf8')));
const next=read(process.argv[2]),previous=read(process.argv[3]);
if(next.end<=previous.end || (next.observedThrough??-1)<(previous.observedThrough??-1))process.exit(10);
JS
  if [ "$code" = 10 ]; then echo "Existing public timeline is at least as current; keeping it."; exit 0; fi
  [ "$code" = 0 ] || exit "$code"
fi

# Construct a root commit whose entire tree is only the sanitized projection.
# A compare-and-swap lease makes rolling replacement safe even if a separate
# publisher changes the ref after our read. No old journal history is copied.
blob=$(git hash-object -w -- "$out")
insight_blob=$(git hash-object -w -- "$insights")
tree=$(printf '100644 blob %s\tinsights.json\n100644 blob %s\ttimeline.json\n' "$insight_blob" "$blob" | git mktree)
commit=$(git -c user.name='github-actions[bot]' \
  -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
  commit-tree "$tree" -m 'Refresh public timeline snapshot')
git push --quiet --force-with-lease="$ref:$old" origin "$commit:$ref"
echo "Public timeline snapshot refreshed."
