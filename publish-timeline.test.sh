#!/usr/bin/env bash
# Local integration: no network or private data required.
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git init -q --bare "$tmp/remote"
git init -q "$tmp/client"
git -C "$tmp/client" remote add origin "$tmp/remote"
cp timeline.mjs validate-insights.mjs publish-timeline.sh "$tmp/client/"
cd "$tmp/client"
node --input-type=module - <<'JS'
import { project } from './timeline.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
const now=1798000000000;
const make=(name,end,at)=>writeFileSync(name,JSON.stringify(project([{at,state:{runs:{}},subject:''}],end)));
make('first.json',now,now-1000);
writeFileSync('later.json',JSON.stringify(project([{at:now+59000,state:{runs:{third:{role:'write',bench:7,takenAt:now+58000,ticket:'T-0001'}}},subject:''}],now+60000)));
make('stale.json',now+120000,now-2000);
for(const p of ['first','later','stale']){
 const d=JSON.parse(readFileSync(p+'.json'));
 writeFileSync(p+'-insights.json',JSON.stringify({version:d.bench7Since===undefined?1:2,generatedAt:new Date(d.end).toISOString(),from:d.start,to:d.observedThrough??d.start,causesKnown:false,runs:{},edges:[],waits:[],empty:[],silences:[],pipelines:[]}));
}

JS
bash publish-timeline.sh first.json first-insights.json
ref=refs/heads/timeline-live
first=$(git --git-dir="$tmp/remote" rev-parse "$ref")
[ "$(git --git-dir="$tmp/remote" ls-tree --name-only -r "$ref")" = $'insights.json\ntimeline.json' ]
[ "$(git --git-dir="$tmp/remote" rev-list --count "$ref")" = 1 ]
bash publish-timeline.sh first.json first-insights.json
[ "$(git --git-dir="$tmp/remote" rev-parse "$ref")" = "$first" ]
bash publish-timeline.sh later.json later-insights.json
later=$(git --git-dir="$tmp/remote" rev-parse "$ref")
[ "$later" != "$first" ]
[ "$(git --git-dir="$tmp/remote" rev-list --count "$ref")" = 1 ]
bash publish-timeline.sh stale.json stale-insights.json
[ "$(git --git-dir="$tmp/remote" rev-parse "$ref")" = "$later" ]
# A mismatched generation cannot replace the pair.
if bash publish-timeline.sh later.json first-insights.json; then echo 'Expected mismatch refusal'; exit 1; fi
[ "$(git --git-dir="$tmp/remote" rev-parse "$ref")" = "$later" ]
# Fake an unrelated branch occupying the target; publisher must refuse.
blob=$(printf 'unrelated' | git hash-object -w --stdin)
tree=$(printf '100644 blob %s\tother.txt\n' "$blob" | git mktree)
unrelated=$(git -c user.name=Fixture -c user.email=fixture@example.invalid commit-tree "$tree" -m 'Unrelated')
git push -q --force-with-lease="$ref:$later" origin "$unrelated:$ref"
if bash publish-timeline.sh later.json later-insights.json; then echo 'Expected refusal'; exit 1; fi
[ "$(git --git-dir="$tmp/remote" rev-parse "$ref")" = "$unrelated" ]
# No main/Pages ref was created.
[ "$(git --git-dir="$tmp/remote" for-each-ref --format='%(refname)')" = "$ref" ]
echo 'Rolling data-only branch fixtures passed (single root, stale observation rejected, unrelated ref protected).'
