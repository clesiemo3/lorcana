"""Look for news about upcoming events: Play Hub links and organizer page changes.

For each event in events.toml with an [event.watch] table:

- Play Hub: finds the organizer's events that weekend by store, date and city, adds the
  main events, CCQ and youth divisions to `divisions`, and fills in the side file's
  `playhub` links. Only events.toml and side/<slug>.toml change; the deploy
  (update.py --ci) then fetches the results.
- Organizer's pages: reports changed text (tickets, schedule, side events). Someone
  has to read those, so nothing is edited.
- Cancelled side events that the planner still links to: emails them, since someone has to pick what replaces them.
- The evening before: emails which divisions are still missing. Play Hub search leaves out
  unlisted events (DLC Tampa's Youth 8–12 was one), so those need a link from a person.
- After any event on the hub (no [event.watch] needed): from its last day until a week after, emails the
  decklist pages on inkDecks' RSS feed that look like its divisions. Someone confirms them; nothing is edited.
- While the event is live: starts events-refresh.yml if it isn't running, because
  GitHub's own schedule is often hours late.

    uv run python3 events/watch.py                 # show what it would do, for every watched event
    uv run python3 events/watch.py --apply         # edit the files too
    uv run python3 events/watch.py --decks SLUG    # look for an event's decklists on inkDecks now
    uv run python3 events/watch.py --job           # for a timer: check what's due, build, commit,
                                                   # push, and email about page changes

--job is meant to start every 10 minutes and decides itself what's due (see `every`).
Its memory (last checks, page text) is a file outside the repo: EVENTS_WATCH_STATE,
default ~/.local/state/static-lorcana/events-watch.json.
"""

from __future__ import annotations

import argparse
import difflib
import html
import json
import os
import re
import subprocess
import sys
import tomllib
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT))

from events.update import AFTER, BEFORE, CANCELED, CONFIG, has_side, is_live, load_events, newest, side_name, when  # noqa: E402
from lorcana_common.playhub import BROWSER_UA, ApiError, Client, event_url  # noqa: E402

STATE = Path(os.environ.get("EVENTS_WATCH_STATE") or Path.home() / ".local/state/static-lorcana/events-watch.json")
ALERT_REPO = "clesiemo3/lorcana-workspace"  # its pi-backup-alert.yml emails by failing on purpose
ORDER = ["Main Event 1", "Main Event 2", "CCQ", "Youth 13–17", "Youth 8–12"]
DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
FAILS_LIVE, FAILS = 3, 36  # failed runs in a row before an email: about 30 minutes, or 6 hours before the event


def every(ev: dict, now: datetime) -> timedelta | None:
    """How often to check: weekly, hourly in the last week, every run during the event."""
    start, end = when(ev["start"]), when(ev["end"])
    if now > end + AFTER:
        return None
    if now >= start - timedelta(hours=12):
        return timedelta(0)
    return timedelta(hours=1) if now >= start - timedelta(days=7) else timedelta(days=7)


# ---- Play Hub -----------------------------------------------------------------

# Side events named after a main one ("CCQ Trial", "Main Event 1 Warm-Up").
NOT_MAIN = re.compile(r"warm[ -]?up|\btrials?\b|\bmini\b|grinder|on[ -]?demand|side[ -]?event|last chance|\blcq\b")


def division(title: str) -> str | None:
    """The main division a Play Hub title (or side file name) is, if any."""
    t = re.sub(r"\b\d{1,2}:\d{2}", " ", title.lower())  # a start time isn't an age or a number: "13:00 - Youth 8-12"
    if NOT_MAIN.search(t):
        return None
    if m := re.search(r"main event\s*([12])\b", t):
        return f"Main Event {m[1]}"
    if re.search(r"\bccq\b|championship qualifier", t):
        return "CCQ"
    if "youth" in t:
        return "Youth 13–17" if re.search(r"\b13\b", t) else "Youth 8–12" if re.search(r"\b8\b", t) else None
    return None


def slot(e: dict, tz: ZoneInfo) -> tuple[str, int]:
    """(day, minutes) an event is scheduled for. The title goes first: Play Hub's
    start time moves when an event is started late."""
    m = re.search(r"\b(fri|sat|sun)[a-z]*[\s-]+(\d{1,2}?):?(\d{2})?\s*(am|pm)\b", e["name"], re.I)
    if m:
        return m[1].lower(), (int(m[2]) % 12 + 12 * (m[4].lower() == "pm")) * 60 + int(m[3] or 0)
    t = datetime.fromisoformat(e["start_datetime"]).astimezone(tz)
    return DAYS[t.weekday()], t.hour * 60 + t.minute


def words(name: str) -> set[str]:
    return set(re.findall(r"[a-z0-9]+", re.sub(r"\(.*?\)", "", side_name(name)).lower()))


def match_sides(sides: list[dict], found: list[dict], tz: ZoneInfo) -> dict[str, dict]:
    """{side id: Play Hub event} for side entries without a link: same day and time
    (within 15 minutes), most similar name, and only when one is clearly best."""
    linked = {int(s["playhub"].rstrip("/").rsplit("/", 1)[1]) for s in sides if s.get("playhub")}
    free = [e for e in found if e["id"] not in linked]
    res = {}
    for s in sides:
        if s.get("playhub") or s["day"] == "od":
            continue
        if kind := division(s["name"]):
            hits = [e for e in free if division(e["name"]) == kind]
            if len(hits) == 1:
                res[s["id"]] = hits[0]
            continue
        h, m = map(int, s["time"].split(":"))
        scored = []
        for e in free:
            day, mins = slot(e, tz)
            if division(e["name"]) or day != s["day"] or abs(mins - (h * 60 + m)) > 15:
                continue
            a, b = words(s["name"]), words(e["name"])
            scored.append((len(a & b) / len(a | b), e["id"], e))
        scored.sort(reverse=True, key=lambda x: x[:2])
        if scored and scored[0][0] >= .5 and (len(scored) == 1 or scored[0][0] > scored[1][0]):
            res[s["id"]] = scored[0][2]
    # One Play Hub event can't be two entries: leave those for a person.
    ids = [e["id"] for e in res.values()]
    return {k: e for k, e in res.items() if ids.count(e["id"]) == 1}


def search(client: Client, ev: dict) -> list[dict]:
    """The organizer's events that weekend, cancelled ones included."""
    w = ev["watch"]
    return [e for e in client.search_events(
        store_id=w["store"], start_date_after=(when(ev["start"]) - timedelta(hours=12)).isoformat(),
        start_date_before=when(ev["end"]).isoformat())
        if (e.get("store") or {}).get("id") == w["store"] and not e.get("is_test_event")
        and w["city"].lower() in (e.get("full_address") or "").lower()]


def cancelled_sides(client: Client, sides: list[dict], listed: list[dict]) -> list[str]:
    """Side entries whose linked Play Hub event is cancelled or gone."""
    status, res = {e["id"]: e.get("display_status") for e in listed}, []
    for s in sides:
        if not s.get("playhub"):
            continue
        eid = int(s["playhub"].rstrip("/").rsplit("/", 1)[1])
        if eid not in status:  # unlisted events aren't in the search, so ask for this one
            try:
                status[eid] = client.event(eid).get("display_status")
            except ApiError as e:
                if e.status != 404:
                    print(f"{s['name']} ({eid}): {e}", file=sys.stderr)
                    continue
                status[eid] = CANCELED
        if status[eid] == CANCELED:
            res.append(f"{s['name']} ({s['day']} {s['time']}) was cancelled on Play Hub, but the planner still links to {s['playhub']}")
    return res


def link_divisions(text: str, ev: dict, new: dict[str, int]) -> str:
    """events.toml with `new` ({division: id}) added to this event and dropped from `pending`."""
    a = text.index(f'slug = "{ev["slug"]}"')
    b = text.find("\n[[event]]", a)
    b = len(text) if b < 0 else b
    block = text[a:b]
    divs = ev["divisions"] + [{"id": i, "name": n} for n, i in new.items()]
    divs.sort(key=lambda d: ORDER.index(d["name"]) if d["name"] in ORDER else len(ORDER))
    lines = "".join(f'  {{ id = {d["id"]}, name = "{d["name"]}" }},\n' for d in divs)
    block, n = re.subn(r"^divisions = \[[^\]]*\]", lambda _: f"divisions = [\n{lines}]", block, count=1, flags=re.M)
    if n != 1:
        raise ValueError(f"{ev['slug']}: no divisions list in events.toml")
    left = ", ".join(f'"{p}"' for p in ev.get("pending", []) if p not in new)
    block = re.sub(r"^pending = \[[^\]]*\]", lambda _: f"pending = [{left}]", block, count=1, flags=re.M)
    return text[:a] + block + text[b:]


def link_sides(text: str, links: dict[str, dict]) -> str:
    """The side file with `playhub` set on these entries."""
    parts = re.split(r"(?m)^(?=\[\[side\]\]\s*$)", text)
    for i, p in enumerate(parts):
        m = re.search(r'^id = "([^"]+)"', p, re.M)
        if not p.startswith("[[side]]") or not m or m[1] not in links:
            continue
        line = f'playhub = "{event_url(links[m[1]]["id"])}"'
        if re.search(r'^playhub = ""', p, re.M):
            parts[i] = re.sub(r'^playhub = ""', line, p, count=1, flags=re.M)
        else:  # after the entry's last key, before any comment that introduces the next section
            keys = list(re.finditer(r"^[a-z_0-9]+ = .*$", p, re.M))
            parts[i] = p[:keys[-1].end()] + "\n" + line + p[keys[-1].end():]
    return "".join(parts)


def check_playhub(client: Client, ev: dict, apply: bool) -> tuple[list[str], list[str]]:
    """Link what's new. Returns (what was linked, what needs a person)."""
    listed = search(client, ev)
    found = [e for e in listed if e.get("display_status") != CANCELED]
    have, ids = {d["name"]: d["id"] for d in ev["divisions"]}, {e["id"] for e in found}
    news, unsure, new = [], [], {}
    for name in ORDER:
        hits = sorted((e for e in found if division(e["name"]) == name), key=lambda e: e["id"])
        if name in have and hits and have[name] not in ids:
            unsure.append(f"{name} is linked to {event_url(have[name])}, which Play Hub no longer lists (cancelled?), but it has "
                          + " and ".join(event_url(e["id"]) for e in hits))
        if name in have or not hits:
            continue
        if len(hits) > 1:
            unsure.append(f"{name} could be " + " or ".join(event_url(e["id"]) for e in hits))
            continue
        new[name] = hits[0]["id"]
        news.append(f"{name}: {hits[0]['name']} ({hits[0]['id']})")
    print(f"{ev['name']}: {len(found)} events on Play Hub")
    edits: dict[Path, str] = {}  # written together at the end, so an error can't leave half of them behind
    if new:
        edits[CONFIG] = link_divisions(CONFIG.read_text(encoding="utf-8"), ev, new)
        tomllib.loads(edits[CONFIG])
    if ev.get("side"):
        path = HERE / ev["side"]
        text = path.read_text(encoding="utf-8")
        sides = tomllib.loads(text)["side"]
        unsure += cancelled_sides(client, sides, listed)
        links = match_sides(sides, found, ZoneInfo(ev["timezone"]))
        news += [f"{k}: {e['name']} ({e['id']})" for k, e in links.items()]
        if links:
            text = link_sides(text, links)
            got = {s["id"]: s.get("playhub") for s in tomllib.loads(text)["side"]}
            if any(got[k] != event_url(e["id"]) for k, e in links.items()):
                raise ValueError(f"{path.name}: links didn't land on the right entries")
            edits[path] = text
    if apply:
        for path, text in edits.items():
            path.write_text(text, encoding="utf-8")
    return news, unsure


# ---- organizer's pages --------------------------------------------------------

def page_lines(content: str) -> list[str]:
    s = re.sub(r"(?s)<(script|style).*?</\1>", "", content)
    s = html.unescape(re.sub(r"<[^>]+>", "\n", s))
    return [t for line in s.splitlines() if (t := " ".join(line.split()))]


def check_pages(ev: dict, seen: dict, first: bool) -> list[str]:
    """What changed on the organizer's pages since `seen` ({link: lines}), which is updated once every
    page has been read. The first check only remembers them; finding none then is fine, and the first to appear is news."""
    req = urllib.request.Request(ev["watch"]["pages"] + "&per_page=20&_fields=link,title,content",
                                 headers={"User-Agent": "static-lorcana events"})  # Pastimes answers 502 to BROWSER_UA
    with urllib.request.urlopen(req, timeout=60) as resp:
        pages = json.load(resp)
    fresh, news = {}, []
    for p in pages:
        if ev["watch"]["city"].lower() not in p["title"]["rendered"].lower():
            continue  # the search also finds pages that only mention it
        lines, old = page_lines(p["content"]["rendered"]), seen.get(p["link"])
        fresh[p["link"]] = lines
        if first or lines == old:
            continue
        if old is None:
            news.append(f"new page {p['link']}")
            continue
        diff = [d for d in difflib.unified_diff(old, lines, lineterm="", n=0) if d[0] in "+-" and d[:3] not in ("+++", "---")]
        news.append(f"{p['link']} changed: " + "; ".join(diff[:8])[:500] + (f"; and {len(diff) - 8} more lines" if len(diff) > 8 else ""))
    seen.update(fresh)
    return news


# ---- decklists on inkDecks ------------------------------------------------------

# They don't allow scraping, so read only this feed (the newest 50 or so tournaments), never their pages.
DECK_FEED = "https://inkdecks.com/lorcana-tournaments/feed.rss"
DECK_PAGE = "https://inkdecks.com/lorcana-tournaments/"
DECK_EVERY, DECK_DAYS = timedelta(hours=4), timedelta(days=7)
DECK_FAILS = 6  # failed checks in a row before an email: about a day


def read_decks() -> list[dict]:
    """The feed's tournaments: title, url, date and player count."""
    req = urllib.request.Request(DECK_FEED, headers={"User-Agent": BROWSER_UA})
    with urllib.request.urlopen(req, timeout=60) as resp:
        items = list(ET.fromstring(resp.read()).iter("item"))
    res = []
    for i in items:
        url = i.findtext("link") or ""
        m = re.search(r"took place on (\w+ \d+, \d{4}) featuring ([\d,]+) players", i.findtext("description") or "")
        if m and url.startswith(DECK_PAGE):
            res.append({"title": i.findtext("title") or "", "url": url, "date": datetime.strptime(m[1], "%B %d, %Y").date(),
                        "players": int(m[2].replace(",", ""))})
    if not res:
        raise ValueError("no tournaments in the feed; has its format changed?")
    return res


def deck_window(ev: dict, now: datetime) -> bool:
    """From the start of the event's last day (its own time zone) until a week after it."""
    if ev.get("link") or not ev.get("divisions") or {d["name"] for d in ev["divisions"]} <= {x["name"] for x in ev.get("inkdecks") or []}:
        return False
    last = when(ev["end"]).astimezone(ZoneInfo(ev.get("timezone") or "UTC")).replace(hour=0, minute=0, second=0, microsecond=0)
    return last <= now <= when(ev["end"]) + DECK_DAYS


def match_decks(ev: dict, data: dict | None, decks: list[dict]) -> list[tuple[dict, str | None]]:
    """(tournament, division it looks like) for each one that could be this event's and isn't linked yet: held on its
    dates, and either named after it or the size of one of its bigger divisions. Titles vary too much to go by alone
    ("Friday Main Event" at one DLC, "Main Event 1" at another)."""
    tz = ZoneInfo(ev.get("timezone") or "UTC")
    first, last = (when(ev[k]).astimezone(tz).date() for k in ("start", "end"))
    place = (ev.get("watch") or {}).get("city") or " ".join(re.sub(r"\b(DLC|CCQ)\b|\$\S+", " ", ev["name"]).split())
    linked, sizes = {x["url"] for x in ev.get("inkdecks") or []}, {d["name"]: d.get("players") or 0 for d in (data or {}).get("divisions", [])}
    res = []
    for t in decks:
        if t["url"] in linked or not first <= t["date"] <= last:
            continue
        close = sorted((abs(n - t["players"]), name) for name, n in sizes.items() if n and abs(n - t["players"]) <= max(2, n * .02))
        named = bool(re.search(rf"\b{re.escape(place)}\b", t["title"], re.I))
        if named or (close and sizes[close[0][1]] >= 100):
            res.append((t, close[0][1] if close else division(t["title"])))
    return res


def deck_line(t: dict, name: str | None) -> str:
    return f"{name or 'not sure which division'}: {t['title']}, {t['date']:%b} {t['date'].day}, {t['players']} players {t['url']}"


def check_decks(state: dict, now: datetime) -> None:
    """Email new decklist pages, each once. Never touches the repo, and never stops the other checks."""
    st = state.setdefault("decks", {})
    if not st.get("last") or now - when(st["last"]) >= DECK_EVERY - timedelta(minutes=2):
        if evs := [ev for ev in load_events() if deck_window(ev, now)]:
            st["last"] = now.isoformat()
            try:
                decks = read_decks()
                for ev in evs:
                    new = [(t, n) for t, n in match_decks(ev, newest(ev["slug"]), decks) if t["url"] not in st.get("told", [])]
                    if new:
                        st["told"] = st.get("told", []) + [t["url"] for t, _ in new]
                        st["mail"] = st.get("mail", []) + [f"{ev['name']} decklists on inkDecks: " + " | ".join(deck_line(t, n) for t, n in new)
                                                           + " | To link them, tell Claude in static-lorcana which are right."]
                st["fails"] = 0
            except Exception as e:
                print(f"inkDecks: {e}", file=sys.stderr)
                st["fails"] = st.get("fails", 0) + 1
                if st["fails"] == DECK_FAILS:
                    st["mail"] = st.get("mail", []) + [f"The inkDecks feed check failed {DECK_FAILS} times in a row. {e}"]
            save(state)
    while st.get("mail") and try_email(st["mail"][0]):  # kept until it's sent
        st["mail"] = st["mail"][1:]
        save(state)


# ---- scheduled job --------------------------------------------------------------

def run(*cmd: str, timeout: int = 120) -> str:
    r = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, timeout=timeout)
    if r.returncode:
        raise RuntimeError(f"{' '.join(cmd[:4])} failed: {(r.stderr or r.stdout).strip()[-400:]}")
    return r.stdout.strip()


def email(message: str) -> None:
    print(f"email: {message}")
    run("gh", "workflow", "run", "pi-backup-alert.yml", "-R", ALERT_REPO, "-f", f"message={message}")


def kick_refresh() -> None:
    runs = json.loads(run("gh", "run", "list", "--workflow", "events-refresh.yml", "-L", "10", "--json", "status"))
    if all(r["status"] == "completed" for r in runs):
        run("gh", "workflow", "run", "events-refresh.yml", "--ref", "main")
        print("started events-refresh.yml")


def publish(ev: dict, news: list[str], before: dict[Path, str]) -> None:
    """Build, commit and push the edits. If the build or commit fails, put the files back."""
    files = [str(p.relative_to(ROOT)) for p, text in before.items() if p.read_text(encoding="utf-8") != text]
    try:
        # Only the events pages: a shop price outage mustn't hold up links, and the deploy checks the rest.
        run(sys.executable, "scripts/build.py", "--only", "events", timeout=300)
        run("git", "commit", "--quiet", "-m", f"{ev['name']}: add {len(news)} Play Hub link{'s' * (len(news) != 1)}",
            "-m", "\n".join(f"- {n}" for n in news), "--", *files)
    except Exception:
        for p, text in before.items():
            p.write_text(text, encoding="utf-8")
        raise
    run("git", "push", "--quiet")
    print("pushed")


def keep_live(ev: dict, now: datetime) -> str | None:
    """Start the live results refresh if this event is on. Returns what went wrong, if anything."""
    if when(ev["start"]) - BEFORE <= now <= when(ev["end"]) + AFTER:
        try:
            if is_live(ev, newest(ev["slug"]), now, newest(f"{ev['slug']}-side") if has_side(ev) else None):
                kick_refresh()
        except Exception as e:
            return f"starting the live refresh: {e}"
    return None


def keep_all_live(now: datetime, due: list[str]) -> None:
    """The refresh runs on GitHub, so trouble with this copy of the repo mustn't stop it."""
    for ev in load_events():
        if ev["slug"] in due and (error := keep_live(ev, now)):
            print(error, file=sys.stderr)


def save(state: dict) -> None:
    """Written next to the real file, then swapped in: a power cut can't leave half a file."""
    STATE.parent.mkdir(parents=True, exist_ok=True)
    tmp = STATE.with_name(STATE.name + ".tmp")
    tmp.write_text(json.dumps(state, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, STATE)


def load_state() -> dict:
    try:
        return json.loads(STATE.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    except ValueError as e:  # starting over beats never checking again
        print(f"{STATE} is unreadable ({e}); starting over.", file=sys.stderr)
        return {}


def rebasing() -> bool:
    return any((ROOT / run("git", "rev-parse", "--git-path", d)).exists() for d in ("rebase-merge", "rebase-apply"))


def sync() -> None:
    """Pull, and push whatever an earlier run couldn't."""
    if rebasing():
        raise RuntimeError("a rebase is in progress")
    try:
        run("git", "pull", "--rebase", "--quiet")
    except Exception:
        if rebasing():  # a conflict: put the repo back, so it isn't left on no branch
            run("git", "rebase", "--abort")
        raise
    if run("git", "rev-list", "@{upstream}..HEAD"):
        run("git", "push", "--quiet")


def try_email(message: str) -> bool:
    try:
        email(message)
        return True
    except Exception as e:
        print(f"email failed, will try again: {e}", file=sys.stderr)
        return False


def job() -> int:
    now = datetime.now(timezone.utc)
    state = load_state()
    try:
        check_decks(state, now)
    except Exception as e:
        print(f"inkDecks: {e}", file=sys.stderr)
    due = []
    for ev in load_events():
        gap = every(ev, now) if ev.get("watch") else None
        st = state.get(ev["slug"], {})
        last = None if st.get("mail") else st.get("last")  # an email that didn't go out is due now
        # Two minutes' grace, so a timer that starts a little early doesn't skip an hour.
        if gap is not None and (not last or now - when(last) >= gap - timedelta(minutes=2)):
            due.append(ev["slug"])
    if not due:
        return 0
    if run("git", "status", "--porcelain"):
        # The weekly calendar job edits this repo for up to 50 minutes; longer needs a person.
        print("The repo has uncommitted changes; trying again next time.")
        state["dirty"] = state.get("dirty", 0) + 1
        save(state)
        keep_all_live(now, due)
        if state["dirty"] >= 9 and not state.get("dirty_told"):
            state["dirty_told"] = try_email("Event checks are on hold: static-lorcana on the Pi has had uncommitted changes for 90 minutes.")
            save(state)
        return 0
    state["dirty"], state["dirty_told"] = 0, False
    try:
        sync()
        state["sync_fails"] = 0
    except Exception as e:
        print(f"git: {e}", file=sys.stderr)
        state["sync_fails"] = state.get("sync_fails", 0) + 1
        save(state)
        keep_all_live(now, due)
        live = any(every(ev, now) == timedelta(0) for ev in load_events() if ev["slug"] in due)
        if state["sync_fails"] >= (FAILS_LIVE if live else FAILS) and state.get("sync_mail") != now.date().isoformat():
            if try_email(f"Event checks are on hold: static-lorcana on the Pi couldn't pull or push {state['sync_fails']} times in a row. {e}"):
                state["sync_mail"] = now.date().isoformat()
                save(state)
        return 1
    client, failed = Client(), False
    for ev in load_events():
        if ev["slug"] not in due or not ev.get("watch"):
            continue
        st = state.setdefault(ev["slug"], {})
        files = [CONFIG] + ([HERE / ev["side"]] if ev.get("side") else [])
        before = {p: p.read_text(encoding="utf-8") for p in files}
        errors, mail = [], []
        try:
            news, unsure = check_playhub(client, ev, apply=True)
            if news:
                print("\n".join(news))
                publish(ev, news, before)
            mail += [u for u in unsure if u not in st.get("told", [])]
            st["told"] = unsure
        except Exception as e:
            errors.append(f"Play Hub check: {e}")
        # Pages don't need reading every 10 minutes, so hourly at most.
        if not st.get("pages_at") or now - when(st["pages_at"]) >= timedelta(minutes=58):
            try:
                mail += check_pages(ev, st.setdefault("pages", {}), first=not st.get("pages_at"))
                st["pages_at"] = now.isoformat()
            except Exception as e:
                errors.append(f"organizer's pages: {e}")
        ev = next(e for e in load_events() if e["slug"] == ev["slug"])  # with new links
        live = every(ev, now) == timedelta(0)
        if live and ev.get("pending") and not st.get("missing_told"):
            mail.append("still not found on Play Hub: " + ", ".join(ev["pending"]) + ". They may be unlisted, so send Claude the links if you have them")
            st["missing_told"] = True
        if error := keep_live(ev, now):
            errors.append(error)
        st["fails"] = st.get("fails", 0) + 1 if errors else 0
        if errors:
            failed = True
            print("\n".join(errors), file=sys.stderr)
            if st["fails"] >= (FAILS_LIVE if live else FAILS) and st.get("failed_mail") != now.date().isoformat():
                mail.append(f"{st['fails']} checks in a row failed. " + "; ".join(errors))
                st["failed_mail"] = now.date().isoformat()
        else:
            st["last"] = now.isoformat()
        mail = st["mail"] = st.get("mail", []) + mail  # kept until it's sent
        save(state)
        if mail:
            if try_email(f"{ev['name']}: " + " | ".join(mail) + " | To update the site, ask Claude in static-lorcana."):
                st["mail"] = []
                save(state)
            else:
                failed = True
    return int(failed)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--job", action="store_true")
    ap.add_argument("--decks", metavar="SLUG")
    a = ap.parse_args()
    if a.job:
        sys.exit(job())
    if a.decks:
        ev = next((e for e in load_events() if e["slug"] == a.decks), None) or sys.exit(f"no event called {a.decks}")
        print("\n".join(deck_line(*m) for m in match_decks(ev, newest(ev["slug"]), read_decks())) or "nothing new on inkDecks")
        return
    client = Client()
    for ev in load_events():
        if ev.get("watch") and every(ev, datetime.now(timezone.utc)) is not None:
            news, unsure = check_playhub(client, ev, a.apply)
            print("\n".join([f"  {'linked' if a.apply else 'would link'} {n}" for n in news]
                            + [f"  unsure: {u}" for u in unsure]) or "  nothing new")


if __name__ == "__main__":
    main()
