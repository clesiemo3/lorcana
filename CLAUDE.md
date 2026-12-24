# Static Lorcana

Small standalone public Lorcana tools on GitHub Pages: `https://clesiemo3.com/lorcana/`
(repo `clesiemo3/lorcana`; the local folder is still `static-lorcana`).
Public only; team-only pages go to `rov.jcm3.dev` instead. Every push to `main` deploys.

## Layout
- `tools/`: hand-written single-file HTML tools (inline CSS/JS, public CORS APIs only), each
  with a `<title>`, `<meta name="description">` and a `← All tools` link to `./`. They publish at the top
  level without `.html`: `/lorcana/yalca`, `/lorcana/events/<slug>`.
- `draft_tools/`: committed, never deployed (Lore Watcher, waiting on LoreBot's OK; `still-in`,
  which the user is getting feedback on).
- Generated tools: `for_sale/`, `events_calendar/`, `rov_roster/`, `events/` (Events hub),
  `worlds_hub/` (Worlds 2026, finished; `data.json` is final).
- `scripts/build.py` adds Ravensburger's required credit and the privacy note to the end of every page, so new tools get both
  automatically. A page that already has the credit (RoV roster) doesn't get a second one.
- `promo/`: promo images. Use only real cards and no real player names in simulated content.

## Commands
- Build: `uv run python3 scripts/build.py` (`--drafts` to include drafts). Output `_site/`.
- Preview: `.claude/launch.json` → `scripts/preview.py`, which serves `/lorcana/` with `.html` optional, like Pages.
- Test (Events hub, event checker, Ticket planner, `still-in` and walk; offline, a few seconds): `uv run python3 -m unittest discover tests`
  and `node --test tests/*.test.mjs`. The deploy runs them first, except `test_watch.py`, which no page depends on.
  The other tools have no tests; the build's own data checks are their gate. Build clean before pushing.
- One broken tool doesn't block the site: if its tests, update or build fail in the deploy, `build.py --keep-live`
  publishes its live copy again (found and checked through `/lorcana/site-manifest.json`), the rest go out, and the
  run ends red in the `broken-tools` job. So a red run may still have deployed: look at which job failed. A local build
  still stops at the first failure.

## Skills
- `/add-event` (`.claude/skills/add-event/`): add a DLC/CCQ/store event to the Events hub,
  including side events and the Ticket planner. Follow it instead of studying past events.
- `/deploy`: commit, push, watch the Pages run, check the live page.

## Events hub
- `events/events.toml` lists events; `uv run python3 events/add.py <url>... --stream <url>`,
  then `uv run python3 events/update.py <slug>` and commit `events/data/`.
- While an event is live, `.github/workflows/events-refresh.yml` starts the deploy every
  10 minutes (`events/update.py --ci`); nothing is committed mid-event.
  `gh workflow run events-refresh.yml` starts it sooner. GitHub's own cron is often late.
- `events/watch.py` looks for news on events with an `[event.watch]` table: links new Play Hub
  divisions and side events (commit + push), and emails about changed organizer pages, missing divisions and
  repeated failures. Run it plain for a dry run. `scripts/events-watch.{service,timer}` run `--job` on the Pi
  every 10 minutes; it checks weekly, then hourly in the last 7 days, then every run from the evening before.
  Unlisted Play Hub events aren't in its search: a person has to add those.
  On since 2026-12-22. Log on the Pi: `~/logs/lorcana-jobs/events-watch.log`.
- Brackets seed from final Swiss ranks (1v8, 4v5, 3v6, 2v7). Standings use Play Hub tiebreakers.
- Records and points include top cut (only the Worlds hub keeps Swiss-only records).
- Best of Ink: a pair's best player is its highest rank at the end of the round its last player was
  eliminated (Day 1 cut, end of Day 2, or top cut round), not the final standings. Play Hub
  freezes eliminated players' ranks but keeps moving their OMW%, so `update.py` saves both (`out`).
- `events/style.css` and `events/scroll.js` are inlined into the event and planner pages.
- `events/model.js` works out records, ranks, Best of Ink, Day 2 and the bracket, and is inlined into each event
  page. Keep browser code out of it: `tests/model.test.mjs` runs it in Node and checks it against the match results.
  Finished events in `events/data/` are the test fixtures.
- Player counts are people paired at least once, not Play Hub's sign-ups (170 vs 146 at a CCQ).
- `update.py` keeps the old `updated` stamp when nothing else changed, so pages don't show
  "New results are in" for nothing. Keep that.
- Watch tab: `update.py` finds a DLC's side events by its first division's Play Hub store and dates
  (`data/<slug>-side.json`), not from the planner's file, which can miss some. Finished ones are
  never fetched again. `--ci` also refreshes a DLC in its last 7 days before the start, for registrations.
  People are matched by name, then followed by Play Hub id (names can differ per event).
- Share my run: Play Hub avatars can't be drawn on the canvas (cross-origin), hence ink discs.
  The preview pane has no share sheet, so Share… needs a real phone. To view the image in the
  pane, show its blob URL in an overlay; navigating to the blob starts a download.
- A `#`-only URL change doesn't reload the page in the preview pane; reload after a rebuild.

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

## Play Hub client
- All Play Hub calls go through `lorcana-common` (`lorcana_common.playhub`, `../lorcana-common`,
  git dependency in `pyproject.toml`; `uv run` installs it). `rov_roster/update.py` also takes its event cache and
  per-player results from there (`lorcana_common.event_results`, shared with standings-aggregator).
- Actions fetch the private repo with a read-only deploy key: secret `LORCANA_COMMON_DEPLOY_KEY`
  here, public half on `clesiemo3/lorcana-common`. Workflows run scripts with `uv run`.

## Gotchas
- Old links (`/static-lorcana/...`, `/static-lorcana/tools/...html`) work only through two Cloudflare
  redirect rules on clesiemo3.com. Keep the rules and the domain proxied.
- The build fetches TCGplayer prices over HTTPS; use `uv run` to avoid python.org cert errors.
- A bad Pages artifact has broken a deploy before; check the deploy run and the live page.
- Deploy workflow splits upload and deploy into two jobs on purpose; keep it that way.
