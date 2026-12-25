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
- `events/watch.py` looks for news on events with an `[event.watch]` table: links new Play Hub
  divisions and side events (commit + push), and emails about changed organizer pages, missing divisions and
  repeated failures. Run it plain for a dry run.
- Read `docs/events-hub.md` before changing anything in `events/`, adding or refreshing an event by hand,
  or looking into the watcher or live refresh.

## Other generated tools
- The events calendar updates weekly on the Pi. Don't also install the old Mac schedule.
- Read `docs/generated-tools.md` before changing the events calendar, RoV roster, For Sale, Worlds Hub,
  `still-in` or Walk to Milwaukee.

## Play Hub client
- All Play Hub calls go through `lorcana-common`. Read `docs/playhub-client.md` before changing Play Hub code,
  that dependency, or how workflows fetch it.

## Gotchas
- Old links (`/static-lorcana/...`, `/static-lorcana/tools/...html`) work only through two Cloudflare
  redirect rules on clesiemo3.com. Keep the rules and the domain proxied.
- The build fetches TCGplayer prices over HTTPS; use `uv run` to avoid python.org cert errors.
- A bad Pages artifact has broken a deploy before; check the deploy run and the live page.
- Deploy workflow splits upload and deploy into two jobs on purpose; keep it that way.
