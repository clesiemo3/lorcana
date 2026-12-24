# Static Lorcana

Small standalone Disney Lorcana tools and ideas, published to GitHub Pages.
Each tool is a single self-contained HTML file in `tools/`, and the site's
index is a table of contents built from those files.

## Adding a tool

1. Drop an HTML file into `tools/`. Keep it self-contained: inline CSS and JS,
   and only fetch from public APIs that allow cross-origin requests.
2. Give it a `<title>` and a `<meta name="description" content="…">`. The
   index uses these for the tool's card.
3. Link back to the index with `<a href="./">← All tools</a>`.
4. Push to `main`. The workflow builds and deploys the site.

Tools that aren't ready to publish (for example, ones waiting on permission
from a site they read from) go in `draft_tools/` instead. They're committed
but never deployed. To publish one, move it into `tools/`.

## Building locally

The build fetches TCGplayer prices over HTTPS. If your Python is a python.org
install on macOS that hasn't run its "Install Certificates" step, use `uv run`:

```bash
uv run python3 scripts/build.py
```

To include drafts in a local build (marked "Draft" on the index):

```bash
python3 scripts/build.py --drafts
```

A tool that fails stops a local build. In the deploy, that tool keeps its last
published copy, the others go out as usual, and the run is marked as failed.

```bash
python3 scripts/preview.py  # http://localhost:8765/lorcana/
```

## GitHub Pages setup

Create the repository on GitHub, then in **Settings → Pages** set **Source** to
**GitHub Actions**. Every push to `main` runs `.github/workflows/deploy.yml`.

## Tools

Published tools are in `tools/`; drafts are in `draft_tools/`.

- **For Sale** (`for_sale/`, generated): the cards, sealed product and
  playmats I'm selling locally. Visitors add items to a list (saved in their
  browser), copy it as a message, and send it to me on Discord; payment is in
  person with cash or Venmo, with a QR code for my Venmo profile.
  - Edit `for_sale/inventory.toml`: usually just a TCGplayer link and a
    quantity per item. Set `qty = 0` when something sells. The file's comments
    cover asking prices, printings, conditions and non-TCGplayer items.
  - The build fills in names, images, sets and market prices from
    [tcgcsv.com](https://tcgcsv.com), a free daily mirror of TCGplayer's
    data. Images are loaded from TCGplayer's CDN. `tcgplayer_lookup.json`
    caches which TCGplayer set each product is in; commit it.
  - The deploy workflow runs daily as well as on push, so prices stay current.
  - `venmo-qr.svg` is generated from the Venmo handle and committed. After
    changing the handle, regenerate it with
    `uv run --with segno python3 scripts/build.py`.

- **Lorcana Events Calendar** (`events_calendar/`, generated): Challenges,
  CCQs, championships and set releases for the next 12 months, plus US
  holidays (calculated in the page). Events are marked official, reported, or
  a window ("Q2 2027", shaded across every day it could fall on).
  - The events live in `events_calendar/events.json`, one per line. Edit it by
    hand any time; the build refuses to publish data that fails its checks.
  - **Weekly update:** `scripts/update-events.sh` runs
    `events_calendar/update.py`, which asks Claude Code (web search and fetch
    only, billed to your Claude subscription) for the updated list. It's only
    written if it passes the checks, every source URL came up in that run's
    searches (or was already in the file), and no more than 6 upcoming events
    vanish at once. The script then checks the site builds, commits with a
    summary of the changes, and pushes. `NO_PUSH=1` commits without pushing.
  - Since December 2026 the weekly run is a systemd timer on a Raspberry Pi. The macOS
    schedule below still works, but use it on one machine only.
  - Install the Monday 9:30 schedule (after the Illumineers Digest's 9:00 run)
    with `scripts/install-schedule.sh`, remove it with
    `scripts/install-schedule.sh --uninstall`. The log is
    `~/Library/Logs/static-lorcana-events.log`. If the Mac is asleep at 9:30,
    it runs on wake.
  - launchd starts it through `../skills/pi/scripts/run-job.sh` (shared by all the
    Lorcana jobs, in the private workspace repo), which first checks that the
    Claude token works (it loads the keychain token the digests use) and that
    Lorcana Player, disneylorcana.com and GitHub answer. You get a macOS
    notification when it finishes or fails; a failure retries Tuesday 9:30. The
    log tail and a one-line-per-run `status.log` are in
    `~/Library/Logs/lorcana-jobs/`.

- **Rules of Villainy Roster** (`rov_roster/`, generated): the competitive
  team's results, with team totals, a highlight reel and a tab per player.
  Uses the RoV style: `rov_roster/rov.css` is pasted in unedited at build, and the
  page's own rules follow it in `template.html`.
  - The team is listed in `rov_roster/team.toml` (Play Hub user id and
    eLorcana id per player), along with where and how widely to search.
  - Play Hub can't be searched by player, so `uv run python3
    rov_roster/update.py` searches events and checks each one's registrations:
    every DLC, LCQ and continental championship worldwide, CCQs with 30+
    players, and, within 200 miles of St. Louis, every set championship plus
    other events with 30+ players. It writes `rov_roster/results.json`
    (commit it) and caches event downloads in `rov_roster/cache/`
    (gitignored). Events are only checked once, so reruns are quick.
  - Play Hub calls, the event cache and each player's result come from the shared
    `lorcana-common` package. The standings-aggregator project uses the same cache
    files, so they can be copied into `rov_roster/cache/events/`.
  - Which finishes are highlighted (set championship 1st and 2nd at any size,
    top 4 with 12+ players, top 8 with 24+; CCQ
    top 32; DLC 6+ wins; LCQ 4+ wins; continental top 64; top 8 at other big
    local events) is set in `rov_roster/build.py`, so it can be changed
    without refetching.
  - "Best finish" and the highlight reel are ordered by highlighted finishes
    first, then a size-weighted score: log2(field size ÷ rank), plus 1 for
    DLCs and continentals and 0.5 for CCQs and LCQs. So a top 32 at a
    1,700-player DLC outranks 1st at a 40-player event.
  - Profiles (title, fun facts, favorite inks and cards, what they do outside
    Lorcana) are in `team.toml`, transcribed from the team announcement
    cards; editing them only needs a rebuild. Tournament results stay out of
    the bios, since the page's own stats keep those current.
  - Photos: `rov_roster/photos/<id>.jpg` is the portrait (the ids in
    `team.toml`, e.g. `jimmy.jpg`) and `<id>-card1.jpg`, `<id>-card2.jpg` the
    favorite card images: the official pictures (`images.full` in LorcanaJSON) at
    520px wide, in the printing the player picked. The page rounds their corners;
    the files stay unaltered. Players without a portrait show
    their initials.

- **Events** (`events/`, generated into `_site/events/`): a hub of event
  pages for CCQs and DLCs. Each page has standings with Play Hub's
  tiebreakers (OMW%, GW%, OGW%), round-by-round pairings with feature
  matches, a top cut bracket seeded from final Swiss ranks, a link to the stream, and
  a search that finds a name or team tag (`[RoV]`, any case) across every
  division. Where Play Hub shows deck ink colours (DLCs), players show them
  and a Meta tab adds the field by ink pair, non-mirror win rates, Day 2 and
  top cut conversion and a matchup matrix.
  - **Best of Ink** (the Meta tab's Best column, and Standings filtered by ink
    pair) goes to the pair's highest-ranked player at the end of the round its
    last player was eliminated, as organizers ruled at DLC Tampa 2026. Play
    Hub keeps recalculating eliminated players' OMW% as their opponents play
    on, so `events/update.py` saves each player's rank and tiebreakers from
    the round they went out (`out` in the data).
  - **Watch** (a tab on each event page) follows a list of players and team
    tags across every main and side event of the weekend: playing now, upcoming
    and completed, by event or by player. The list is kept in the browser and
    shared by every event page. `events/update.py` finds a DLC's side events by
    its organizer's Play Hub store and dates, and saves them to
    `events/data/<slug>-side.json`, which the page loads only for this tab.
  - `events/events.toml` lists the events. Add one from its Play Hub
    link(s) with `uv run python3 events/add.py <url> [<url> ...] --stream <url>`
    (several links make one page with a division each), then fetch it with
    `uv run python3 events/update.py <slug>` and commit `events/data/`.
    The `add-event` skill (`.claude/skills/add-event/`) walks through the
    whole thing, including events that aren't on Play Hub yet.
  - Events with side events (`side = "side/<slug>.toml"`) get a **Ticket
    planner** on its own page, `<slug>-tickets.html` (`events/planner.html` and
    `events/planner.js`), linked from the event page and, until the event is
    over, the hub. Old `#tab=plan` links redirect to it. It lets a player build a weekend from
    side events, On Demand runs and their main event, and see the cost, Prize
    Tix, tix per dollar and per hour, with "make Day 2" and "don't" scenarios.
    Picking a badge picks its main event (one at most). A prize wall cart
    spends the planned tix. Plans export to Google Sheets with live formulas
    and save into their link. `events/side/TEMPLATE.toml` documents the schema.
  - While an event is live (its dates from `events.toml`, minus 2 hours,
    plus 4, until Play Hub marks every division and side event complete),
    `.github/workflows/events-refresh.yml` starts the deploy every 10 minutes
    and `events/update.py --ci` refreshes it. The cron checks every half
    hour, so nothing needs starting by hand; `gh workflow run
    events-refresh.yml` starts it sooner. The published data is the cache
    between runs: completed rounds aren't fetched again, and nothing is
    committed during the event.

- **Worlds 2026 Hub** (`worlds_hub/`, generated): the Disney Lorcana World
  Championship (Aulani, Dec 4–6, 2026). Standings with a photo per player;
  pick a player to see their record by format, every round, and all three
  decklists (Super Sealed, Core, Infinity) as card images or a list, with cost
  curve and copy-to-clipboard. Clicking a card shows who else plays it. Also a
  Top 8 bracket and a Meta tab (ink pairs/trios with non-mirror records, most
  played cards).
  - `uv run python3 worlds_hub/update.py` writes `worlds_hub/data.json` (commit
    it) from three Play Hub events: the main event
    ([1294131](https://tcg.ravensburgerplay.com/events/1294131), Core lists,
    rounds and standings) and the Super Sealed
    ([1298647](https://tcg.ravensburgerplay.com/events/1298647)) and Infinity
    ([1294133](https://tcg.ravensburgerplay.com/events/1294133)) decklist
    events. Decks come from Play Hub's deckbuilder API; cards are matched to
    [lorcanaJSON](https://lorcanajson.org) for images. Decks and cards already
    in `data.json` are kept, so reruns only refresh rounds and standings.
  - While the event runs, `.github/workflows/worlds-refresh.yml` starts the
    deploy workflow every 10 minutes (`update.py --if-live`), so standings stay
    current without commits. Start it once with
    `gh workflow run worlds-refresh.yml`; it keeps itself going and stops after
    the event. GitHub's own scheduled runs were too late to rely on.
  - Which main-event phase is which format is `PHASE_FORMATS` in `update.py`.
  - `players.toml` holds full names (Play Hub only shows "First L") and the
    photo ids. Photos in `worlds_hub/photos/` are cut from
    [onemorelore.au's announcement](https://www.instagram.com/p/DgXlYyoGQp0/)
    by `crop_photos.py`. Zhuzhao and Zhen Ji go by nicknames there, so their
    Play Hub accounts are matched by surname initial only (`guess = true`).

- **Lore Watcher** (`draft_tools/lore-watcher.html`, draft until LoreBot's
  maintainer OKs it): a read-only view of a
  [LoreBot](https://lorebot.ink/lore_tracker) lore tracker room, for watching
  teammates' games without being able to change the score. Accepts a room link
  or name, and puts the room in the page URL (`?room=…`) so the link can be
  shared. It polls LoreBot's public room API
  (`https://lorebot.ink/api/lore_tracker/<room>`), which allows cross-origin
  requests. As of October 2026 that API returns player names and colors but not
  lore, and returns "room not found" for named rooms; the page will show lore as
  soon as the API includes a `lore` (or `score`) field per player. LoreBot's
  live page can't be used instead: it refuses connections from other sites and
  can't be embedded in a frame.
