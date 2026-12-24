# Agentic WebGPU stats

The observatory that follows a loop of AI agents writing a WebGPU engine: <https://frguthmann.github.io/agentic-webgpu-stats/>

- `site/index.html`: the stats dashboard and navigation to the three public views.
  - **Stats**: the existing metrics and roadmap at the original URL above.
  - **Workshop**: <https://frguthmann.github.io/crux-workshop/>, the live workshop of the Crux agents.
  - **Timeline**: <https://crux-timeline-public.dyeddrift4.chatgpt.site>, the interactive historical profiler.
- `site/loop.json`: the numbers. `.github/workflows/numbers.yml` computes them again every hour with
  `scripts/loop-stats.mjs` of the engine, whose repository is private.
- `site/roadmap.json`: the features of the engine and how far each one is. The same run writes it with `roadmap.mjs`,
  from the engine's build plan and tickets. The list of built features is kept by hand at the top of that script.
- `site/changes.json`: the changes made to the loop, written by hand.
- `alarm.sh`: opens an issue when the loop has written nothing for 90 minutes, and closes it when it starts again.
- `stopped.txt`: the time of the last wanted stop of the loop. The alarm ignores the silence that follows it.

The secret `ENGINE_READ_TOKEN` gives read access to the engine's repository (contents and pull requests).

Each refresh starts the next one. The repository's `hourly` environment makes it wait 60 minutes ("Wait timer" setting).
