---
name: add-event
description: Add a Disney Lorcana event (DLC, CCQ, store event) to the Events hub, with live Play Hub pages and, for events with side events, the Ticket planner. Use when asked to add or set up an event page, add side events or a ticket planner for an event, or swap Play Hub placeholders for real links. Everything needed is here; there's no need to study past events such as DLC London or DLC Tampa.
---

# Add an event to the Events hub

Every event is one `[[event]]` block in `events/events.toml`. The build
(`scripts/build.py` → `events/build.py`) turns each into
`_site/events/<slug>.html` from `events/template.html`. Results come from
Play Hub through `events/update.py` into `events/data/<slug>.json`. The deploy
workflow refreshes live events every 10 minutes, so nothing has to be committed
while an event runs.

## 1. Gather facts first

Collect these before editing, with a source URL for each:

- **Name, venue, city, time zone, dates.**
- **Play Hub links** (`https://tcg.ravensburgerplay.com/events/<id>`), one per
  division. They often appear only about a week before the event, when decklist
  submission opens. If they don't exist yet, use `pending` placeholders (step 2b).
- **Streams**: usually `https://www.twitch.tv/disneylorcana` for DLCs.
- **Badge sales** (Pastimes DLCs): `https://events.leapevents.com/tickets/dlc<city><year>`. Open it
  in the built-in browser; plain fetches get stuck in its queue.
- **Side events** (only for events with them, which means most DLCs): the
  organizer's side-event page. For Pastimes-run DLCs that's
  `https://www.pastimesevents.com/dlc-<city>-<year>-side-events/`. The main event
  page `https://www.pastimesevents.com/disneys-lorcana-challenge-series-<city>-<year>/`
  has the main event times, the Day 2 prize, badge prices, On Demand hours and
  the prize wall. Many sites block plain fetches, so read them in the built-in
  browser with `get_page_text`.

### What a DLC usually looks like

Use this as a checklist, but confirm each item against the organizer's page,
because formats change between seasons:

| Division | When | Notes |
|---|---|---|
| Main Event 1 | Fri Day 1 (8 Swiss rounds), Sat Day 2 (7 rounds), Sun top 8 (Bo5) | Day 2 cut at 18 points (6-2). Day 2 pays Prize Tix (10,000 at Tampa 2026) plus a playmat |
| Main Event 2 | Sat Day 1 (8 rounds), Sun Day 2 (3 rounds), no top cut | Same Day 2 prize |
| CCQ | Sat (8 rounds Infinity, $60), Sun top 8 | 1,200 tix per win and 600 per loss, plus placement tix |
| Youth 8–12 and 13–17 | Sat Swiss (rounds depend on enrollment), Sun top 8 | Youth badge; 2,000 tix per win and 1,000 per loss at Tampa 2026 |

A Competitor badge covers one main event and includes Prize Tix (2,400 at
Tampa 2026). An Attendee badge covers side events only.

## 2. Add the event

### a. With Play Hub links

```bash
uv run python3 events/add.py <url> [<url> ...] --stream https://www.twitch.tv/disneylorcana
```

This appends a block to `events.toml` with the name, kind, location, dates and
divisions filled in from Play Hub. Then check the block by hand:

- Division names should be short: "Main Event 1", "CCQ", "Youth 13–17".
- `end` needs to cover Sunday's top cut.

Then fetch the results:

```bash
uv run python3 events/update.py <slug>
```

### b. Before Play Hub links exist

Write the block by hand with `divisions = []` and a `pending` list, then add a
stub data file so the build makes a page:

```toml
[[event]]
slug = "dlc-<city>-<year>"          # dlc-…, ccq-<store>-<yyyy-mm>
name = "DLC <City>"
kind = "dlc"                        # dlc | ccq
location = "<Venue>, <City>, <ST>"
timezone = "America/New_York"       # IANA zone of the venue
start = "<Friday 10:00 local, as UTC ISO>"
end = "<Sunday ~20:00 local, as UTC ISO>"
streams = [{ name = "Disney Lorcana on Twitch", url = "https://www.twitch.tv/disneylorcana" }]
divisions = []
pending = ["Main Event 1", "Main Event 2", "CCQ", "Youth 13–17", "Youth 8–12"]
side = "side/<slug>.toml"           # only if you add side events (step 3)
```

The stub goes in `events/data/<slug>.json`, on one line:

```json
{"updated":"<now, ISO UTC>","slug":"<slug>","name":"<name>","kind":"dlc","status":"upcoming","divisions":[],"missing":[]}
```

The page shows "Play Hub links coming: …" for `pending`. Add an `[event.info]` table
(badges, sale time and link, format notes; copy DLC Milwaukee's) for a panel that shows
until the event starts. If it has two main events, set `guide = true` there for the shared
"Main Event 1 or 2?" guide (`events/main-event-guide.toml`; check that its prizes and format still hold).
Add an `[event.watch]` table so `events/watch.py` finds the Play
Hub links by itself (see `docs/events-hub.md`). List only divisions the organizer has
announced; the checker adds a CCQ even if it isn't in `pending`.

### c. When the Play Hub links arrive

For an event with `[event.watch]`, run `uv run python3 events/watch.py --apply`: it adds
the divisions and the side file's `playhub` links. Unlisted Play Hub events (DLC Tampa's
Youth 8–12) never show in its search; add those by hand as below.

`add.py` refuses an existing slug, so edit the block by hand. For each
division, add `{ id = <id>, name = "<name>" }` to `divisions`, and remove that
name from `pending`. Then run `uv run python3 events/update.py <slug>`.

Also set `playhub = "<url>"` on the matching main-event and CCQ entries in the
side file. The planner shows "Play Hub link coming" until you do.

## 3. Side events and the Ticket planner

Use the template file `events/side/TEMPLATE.toml` (when there's no newer side
file to copy). Put the copy at `events/side/<slug>.toml`, and point the event's
`side` key at it.

The schema is documented at the top of the file:

- Top-level keys: `source`, `checked`, `main_page`, `dates`, `on_demand` hours,
  `[[badge]]` and `[[prize]]` (prize wall items for the planner's shopping cart).
- Each badge lists the main events it enters in `mains`, e.g. Competitor
  `["m1", "m2"]`, Youth `["y1", "y2"]`, Attendee `[]`. The planner allows one
  main event and picks one from the chosen badge.
- One `[[side]]` per event. Main events and youth divisions use
  `kind = "main"`, with `day2` and `day2_tix`.

The Watch tab doesn't need this file: `update.py` finds a DLC's side events on Play
Hub by itself (it uses this file's names when a `playhub` link matches).

Rules that matter:

- **ids are permanent** (events, badges and prizes): f1… for Friday, s1… for Saturday, u1… for Sunday, o1…
  for On Demand, and m1, m2, y1, y2 for the main events. Shared plan links store
  these ids, so never renumber them. Add new ids at the end. To drop an event,
  delete its block; links that used it simply skip it.
- `hours` is the midpoint of the listed duration ("4–5 hours" → 4.5).
- `cost` is the listed entry fee. For team events it's the whole team's fee,
  and `team = N` makes the planner split it per player. Prizes are per player.
- Only `part`, `win` and `loss` are Prize Tix. Promos, pins and playmats go in
  `prizes` as text.
- Use `elim = true` for single-elimination events (most On Demand events). Add
  `setup` for drafting time.
- Give On Demand events `day = "od"` and `window = "quick"` or `"long"`, matching
  the `[on_demand]` hours.
- On Demand events that often run shorter than listed (Coconut) can have
  `paces = [["Fast pod", 30], ["Listed length", 60]]`, so the planner offers
  each pace.
- Put CCQ top 8 money in `place` (label and tix pairs), and the Sunday top cut in
  `day2`.

When the organizer changes the schedule, edit the file and bump `checked`.

The planner is its own page, `/lorcana/events/<slug>-tickets`, from
`events/planner.html` and `events/planner.js`. The build inlines the code, with the side
data, into any event that has `side`. It doesn't need per-event changes.

## 4. Build and check

```bash
uv run python3 scripts/build.py --drafts
```

Start the `site` preview (`.claude/launch.json`) and open
`/lorcana/events/<slug>`. Check that:

- the header and placeholders look right;
- with side events, the event page links to the Ticket planner, that page loads, adding events updates the totals, and
  the share link rebuilds the plan in a fresh tab;
- the hub at `/lorcana/events/` lists the event as upcoming.

The domain is public (clesiemo3.com via GitHub Pages), so put only public event
information here.
