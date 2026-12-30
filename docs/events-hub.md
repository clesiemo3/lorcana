# Events hub

Moved from `../CLAUDE.md`. Paths are from the repo root.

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
- Decklist links (`inkdecks` in `events.toml`) are added by hand after the event, from links the user pastes or inkDecks' RSS feed
  (`https://inkdecks.com/lorcana-tournaments/feed.rss`). Never scrape their pages: they don't allow it. The feed holds
  about 50 tournaments, roughly a month, so add them within a couple of weeks. Match on date, format and player count.
  `watch.py --job` reads the feed every 4 hours from an event's last day until a week after, for every event with
  divisions, and emails likely matches (each once). It never adds them: the user says which are right.
  `uv run python3 events/watch.py --decks <slug>` looks right now, any time.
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
