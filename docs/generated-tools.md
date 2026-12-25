# Other generated tools

Moved from `../CLAUDE.md`. Paths are from the repo root.

## Other generated tools
- Events calendar: `events_calendar/events.json` (one event per line, hand-editable). Weekly
  update via `scripts/update-events.sh` (Claude Code web search; refuses unverified sources or
  >6 vanished events), Mondays 9:30 on the Pi (`lorcana-job@static-lorcana-events.timer`, see `/pi`), log
  `~/logs/lorcana-jobs/static-lorcana-events.log` there. Don't also install the old Mac schedule. `../rov-team-digest` reads this file.
- RoV roster: `rov_roster/team.toml`, `uv run python3 rov_roster/update.py`, commit
  `results.json`.
  Highlight thresholds live in `rov_roster/build.py`.
  RoV style: `rov_roster/rov.css` is an unedited copy of `../rov-style/rov.css`; page-only rules go in `template.html`.
  Its footer has Ravensburger's required fan content credit (wording and rules: "Fan content" in `../CLAUDE.md`).
  Event names that don't say which event it was ("Friday Main Event 1") get a clearer one in `team.toml` `[names]`.
  Season dates (All/S2/S3 toggle, `?season=S3`) are `[[season]]` there too.
- For Sale: edit `for_sale/inventory.toml` (`qty = 0` when sold); prices from tcgcsv.com,
  refreshed by the daily deploy run. Commit `tcgplayer_lookup.json`.
- Worlds Hub: results from the core main event (1294131), decklists from the Super Sealed
  (1298647) and Infinity (1294133) events; `players.toml` holds full names.

- Can I still make it? (`draft_tools/still-in.html`, a draft; move it to `tools/` to publish, and the path in its test): the visitor's browser plays 400 whole DLC main events in a worker and
  counts finishes by points. The `<script id="engine">` block has no page code; its test runs it against London
  and Tampa. Draw, no-show and drop rates were measured from those two; re-measure when another DLC finishes, and
  update the accuracy line on the page. Last-round intentional draws move the cutoffs most.
- Walk to Milwaukee (`tools/walk.html`, Dec 23 2026 to Feb 18 2027): steps come live from the user's Google Sheet
  "Walk to Milwaukee steps", published to the web (entire document), so new steps and people need no deploy. One tab
  per person, named after them: Date, Steps, Gym, Note, Link, Daily goal (first row only; blank means `DAILY`).
  The page finds the tabs by parsing the published `pubhtml`; if walkers vanish, check whether Google changed that.
  `#Name` links to a person. Local sample data: `?demo=33`. RoV style: `rov.css` is pasted in unchanged.
