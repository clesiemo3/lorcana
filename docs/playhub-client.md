# Play Hub client

Moved from `../CLAUDE.md`. Paths are from the repo root.

## Play Hub client
- All Play Hub calls go through `lorcana-common` (`lorcana_common.playhub`, `../lorcana-common`,
  git dependency in `pyproject.toml`; `uv run` installs it). `rov_roster/update.py` also takes its event cache and
  per-player results from there (`lorcana_common.event_results`, shared with standings-aggregator).
- Actions fetch the private repo with a read-only deploy key: secret `LORCANA_COMMON_DEPLOY_KEY`
  here, public half on `clesiemo3/lorcana-common`. Workflows run scripts with `uv run`.
