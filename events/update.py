"""Fetch the events in events.toml from Play Hub into events/data/<slug>.json.

Each event's divisions (Play Hub events) are saved with their rounds, every
match, the latest standings (rank, record, OMW%, GW%, OGW%) and, where Play Hub
shows them, each player's ink colours. Matches of completed rounds never
change, so they're reused from the previous data and only open rounds are
fetched again: a live refresh is a few requests per division.

    python3 events/update.py                 # refresh every event
    python3 events/update.py <slug> ...      # refresh these events
    python3 events/update.py --ci            # deploy: refresh live events only
    python3 events/update.py --any-live      # exit 0 if an event is live now

--ci starts from the published data (the deployed site is the cache between
runs, so nothing needs committing during an event) and fetches an event only
when it's live, when it has no data yet, or when its divisions changed.

A DLC's other events (every event its organizer runs on Play Hub that weekend)
go into data/<slug>-side.json for the Watch tab, which follows people across
all of them. Finished ones are never fetched again. --ci also refreshes a DLC in
the week before it starts, so the tab shows who's registered for what.
Needs lorcana-common: run with `uv run` (CI sets it up with a deploy key).
"""

from __future__ import annotations

import json
import re
import sys
import time
import tomllib
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from lorcana_common.playhub import ApiError, Client, Registration, event_url  # noqa: E402

CONFIG = HERE / "events.toml"
DATA_DIR = HERE / "data"
PUBLISHED = "https://clesiemo3.com/lorcana/events/"
BEFORE, AFTER = timedelta(hours=2), timedelta(hours=4)
SOON = timedelta(days=7)  # how long before a DLC --ci keeps its registrations current
PIC_PREFIX = "/profile/"

# Match flags (a bitmask in each match row).
BYE, DRAW, DOUBLE_LOSS, FEATURE, DONE = 1, 2, 4, 8, 16


def load_events() -> list[dict]:
    with open(CONFIG, "rb") as f:
        return tomllib.load(f).get("event", [])


def when(s: str) -> datetime:
    return datetime.fromisoformat(s)


def is_live(ev: dict, data: dict | None, now: datetime, side: dict | None = None) -> bool:
    """In the event's refresh window and not finished on Play Hub. Side events
    can run on after the main events are over, so they count too."""
    if ev.get("link") or not ev.get("divisions"):
        return False
    if not when(ev["start"]) - BEFORE <= now <= when(ev["end"]) + AFTER:
        return False
    return not (data and data.get("status") == "complete" and (side is None or side.get("done")))


def is_soon(ev: dict, now: datetime) -> bool:
    return has_side(ev) and when(ev["start"]) - SOON <= now < when(ev["start"])


def has_side(ev: dict) -> bool:
    return ev.get("kind") == "dlc" and bool(ev.get("divisions"))


def pic_of(url: str | None) -> str | None:
    """Play Hub avatars are stock images; keep just the file name."""
    return url.split(PIC_PREFIX, 1)[1] if url and PIC_PREFIX in url else None


def inks_of(ues: dict) -> str | None:
    label = ues.get("deck_descriptor_label") or {}
    for part in label.get("parts") or []:
        syms = [s.get("name") for s in part.get("symbols") or [] if s.get("name")]
        if syms:
            return "/".join(syms)
    return None


def standing_uid(s: dict):
    return (s.get("player") or {}).get("id") or ((s.get("user_event_status") or {}).get("user") or {}).get("id")


def eliminated(client: Client, old: dict | None, phases: list, rounds: list, matches: list, complete: bool) -> dict:
    """Each eliminated player's standing at the end of the round that put them
    out: {uid: [round index, rank, points, OMW%, GW%, OGW%]}.

    Best of Ink goes by these. Play Hub keeps recalculating an eliminated
    player's tiebreakers as their opponents play on, so later standings can
    put two players on the same points in a different order. Swiss puts players
    out at the end of a phase (the Day 2 or top cut), the top cut when they lose.
    """
    if not matches:
        return {}
    last: dict[int, int] = {}
    for m in matches:
        for uid in m[2:4]:
            if uid is not None:
                last[uid] = max(last.get(uid, 0), m[0])
    lost = {(m[0], uid) for m in matches if m[4] is not None for uid in m[2:4] if uid not in (None, m[4])}
    phase_end = {r["phase"]: i for i, r in enumerate(rounds)}
    newest_phase = max(rounds[m[0]]["phase"] for m in matches)
    ends: dict[int, list] = {}
    for uid, r in last.items():
        p = rounds[r]["phase"]
        if phases[p]["elim"]:
            out, end = complete or (r, uid) in lost, r
        else:
            out, end = complete or p < newest_phase, phase_end[p]
        if out and rounds[end]["standings"]:
            ends.setdefault(end, []).append(uid)

    # Standings of a finished round are fetched once, then kept.
    same = {i for i, r in enumerate((old or {}).get("rounds", [])) if i < len(rounds) and r["id"] == rounds[i]["id"]}
    kept: dict[int, dict] = {}
    for uid, row in ((old or {}).get("out") or {}).items():
        if row[0] in same:
            kept.setdefault(row[0], {})[uid] = row
    res = {}
    for end in sorted(ends):
        rows = kept.get(end, {})
        # The final's loser is out before its winner is: the event has to end first.
        if any(str(uid) not in rows for uid in ends[end]):
            rows = {str(standing_uid(s)): [end, s.get("rank"), s.get("match_points"), s.get("opponent_match_win_percentage"),
                                   s.get("game_win_percentage"), s.get("opponent_game_win_percentage")]
                    for s in client.round_standings(rounds[end]["id"])} | rows
        res.update({str(uid): rows[str(uid)] for uid in ends[end] if str(uid) in rows})
    return res


def fetch_division(client: Client, div: dict, old: dict | None, log, side: bool = False) -> dict | None:
    """One Play Hub event. Side events skip the standings that only the
    bracket (seeds) and Best of Ink (out) need."""
    try:
        ev = client.event(div["id"])
    except ApiError as e:
        if old and e.status != 404:
            raise  # a hiccup, not a removed event: the caller keeps the old data
        log(f"  {div['name']} ({div['id']}): not available on Play Hub ({e}); skipped")
        return None
    log(f"  {div['name']}: {ev.get('name')} ({ev.get('display_status')})")

    # Old matches by round id, for rounds that were already complete.
    cached: dict[int, list] = {}
    if old:
        for i, rd in enumerate(old.get("rounds", [])):
            if rd.get("status") == "COMPLETE":
                cached[rd["id"]] = [m for m in old["matches"] if m[0] == i]

    people: dict[str, list] = dict(old.get("people", {})) if old else {}
    inks: dict[str, str] = dict(old.get("inks", {})) if old else {}

    def person(uid, ues: dict, player: dict | None = None):
        if uid is None:
            return
        name = ues.get("best_identifier") or (player or {}).get("best_identifier") or f"Player {uid}"
        pic = pic_of(ues.get("full_profile_picture_url") or (player or {}).get("game_user_profile_picture_url"))
        people[str(uid)] = [name, pic]
        ink = inks_of(ues)
        if ink:
            inks[str(uid)] = ink

    phases, rounds, matches, latest = [], [], [], None
    for p_i, ph in enumerate(sorted(ev.get("tournament_phases", []), key=lambda p: p["order_in_phases"])):
        elim = "ELIMINATION" in (ph.get("round_type") or "")
        phases.append({"name": ph.get("phase_name"), "elim": elim, "status": ph.get("status"),
                       "planned": ph.get("number_of_rounds"), "cut": ph.get("rank_required_to_enter_phase"),
                       "best_of": 2 * (ph.get("effective_maximum_number_of_game_wins_per_match") or 2) - 1})
        for rd in sorted(ph.get("rounds", []), key=lambda r: r.get("round_number") or 0):
            if rd.get("round_type") == "DECKBUILDING":
                continue
            r_i = len(rounds)
            rounds.append({"id": rd["id"], "n": rd.get("round_number"), "phase": p_i, "status": rd.get("status"),
                           "standings": rd.get("standings_status") == "GENERATED"})
            if rd["id"] in cached and rd.get("status") == "COMPLETE":
                matches += [[r_i, *m[1:]] for m in cached[rd["id"]]]
            elif rd.get("status") in ("COMPLETE", "IN_PROGRESS") or rd.get("pairings_status") == "GENERATED":
                for m in client.round_matches(rd["id"]):
                    rel = sorted(m.get("player_match_relationships") or [], key=lambda r: r.get("player_order") or 0)
                    for r in rel:
                        person((r.get("player") or {}).get("id"), r.get("user_event_status") or {}, r.get("player"))
                    uids = [(r.get("player") or {}).get("id") for r in rel] or m.get("players") or []
                    flags = ((BYE if m.get("match_is_bye") else 0)
                             | (DRAW if m.get("match_is_intentional_draw") or m.get("match_is_unintentional_draw") else 0)
                             | (DOUBLE_LOSS if m.get("match_is_loss") else 0)
                             | (FEATURE if m.get("is_feature_match") else 0)
                             | (DONE if m.get("status") == "COMPLETE" else 0))
                    matches.append([r_i, m.get("table_number"), uids[0] if uids else None,
                                    uids[1] if len(uids) > 1 else None, m.get("winning_player"),
                                    m.get("games_won_by_winner") or 0, m.get("games_won_by_loser") or 0, flags])
            if rd.get("standings_status") == "GENERATED":
                latest = (r_i, rd)

    # Top cut seeds: Swiss ranks at the end of Swiss. Later standings re-rank
    # the top cut by how far each player got, so the bracket keeps these.
    seeds = (old or {}).get("seeds") or {}
    first_elim = next((i for i, p in enumerate(phases) if p["elim"]), None)
    if not side and not seeds and first_elim is not None and any(r["phase"] == first_elim for r in rounds):
        swiss = [r for r in rounds if r["phase"] < first_elim]
        if swiss and swiss[-1]["standings"]:  # kept for good, so not from an earlier round
            cut = phases[first_elim]["cut"] or 8
            for s in client.round_standings(swiss[-1]["id"]):
                uid = standing_uid(s)
                if s.get("rank") and s["rank"] <= cut:
                    seeds[str(uid)] = s["rank"]

    standings = None
    if latest:
        r_i, rd = latest
        rows = []
        for s in client.round_standings(rd["id"]):
            ues = s.get("user_event_status") or {}
            uid = (s.get("player") or {}).get("id") or (ues.get("user") or {}).get("id")
            person(uid, ues, s.get("player"))
            w, l, d = (int(x) for x in (s.get("record") or "0-0-0").split("-")[:3])
            rows.append([uid, s.get("rank"), w, l, d, s.get("match_points"),
                         s.get("opponent_match_win_percentage"), s.get("game_win_percentage"),
                         s.get("opponent_game_win_percentage"), 1 if ues.get("registration_status") == "DROPPED" else 0])
        rows.sort(key=lambda r: r[1] or 1e9)
        standings = {"round": r_i, "rows": rows}
    elif not matches:
        # Before round 1: the registered players, so people can find theirs.
        # Start over each time, so anyone who withdrew drops off the list.
        people = {}
        for r in client.registrations(div["id"]):
            if not Registration.from_api(r).is_active:
                continue
            u = r.get("user") or {}
            people[str(u.get("id"))] = [r.get("best_identifier") or u.get("best_identifier"),
                                        pic_of(r.get("full_profile_picture_url") or u.get("game_user_profile_picture_url"))]

    return {
        "id": div["id"], "name": div["name"], "title": ev.get("name"), "url": event_url(div["id"]),
        "status": ev.get("display_status"), "start": ev.get("start_datetime"), "end": ev.get("end_datetime"),
        "players": ev.get("starting_player_count") or ev.get("registered_user_count"),
        "capacity": ev.get("capacity"), "timezone": ev.get("timezone"),
        "phases": phases, "rounds": rounds, "matches": matches, "standings": standings, "seeds": seeds,
        "out": {} if side else eliminated(client, old, phases, rounds, matches, ev.get("display_status") == "complete"),
        "people": people, "inks": inks,
    }


def fetch_event(client: Client, ev: dict, old: dict | None, log) -> dict:
    log(f"{ev['name']} ({ev['slug']})")
    olds = {d["id"]: d for d in (old or {}).get("divisions", [])}
    divs = []
    for div in ev["divisions"]:
        was = olds.get(div["id"])
        try:
            got = fetch_division(client, div, was, log)
        except ApiError as e:
            if not was:
                raise
            log(f"  {div['name']} ({div['id']}): {e}; keeping the old data")
            got = was
        if got:
            divs.append(got)
    done = bool(divs) and all(d["status"] == "complete" for d in divs)
    started = any(d["matches"] for d in divs)
    return {
        "updated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "slug": ev["slug"], "name": ev["name"], "kind": ev.get("kind"),
        "status": "complete" if done else "live" if started else "upcoming",
        "divisions": divs,
    }


# "DLC - Fri 2pm - Core Constructed", "Friday 14:00 - Core Constructed" -> "Core Constructed"
TITLE_RE = re.compile(r"^(?:DLC\b[\s:-]*)?(?:(?:fri|sat|sun|mon|tue|wed|thu)[a-z]*\s+\d{1,2}:?(?:\d{2})?\s*(?:am|pm)?[\s-]+)?", re.I)


# Cancelled events keep their registrations (one at Tampa had 954), so they're left out.
CANCELED = "canceled"


def side_name(title: str) -> str:
    return TITLE_RE.sub("", title or "").strip() or title


def fetch_side(client: Client, ev: dict, old: dict | None, log) -> dict | None:
    """Every other Play Hub event the DLC's organizer runs that weekend, found
    by store and date, so events missing from the Ticket planner's file count
    too. The planner's names are used where it has them."""
    olds = {d["id"]: d for d in (old or {}).get("events", [])}
    names: dict[int, str] = {}
    if ev.get("side"):
        with open(HERE / ev["side"], "rb") as f:
            for s in tomllib.load(f).get("side", []):
                if s.get("playhub"):
                    names[int(s["playhub"].rstrip("/").rsplit("/", 1)[1])] = s["name"]
    mains = {d["id"] for d in ev["divisions"]}
    try:
        store = (client.event(ev["divisions"][0]["id"]).get("store") or {}).get("id")
        found = {e["id"]: e for e in client.search_events(
            store_id=store,
            start_date_after=(when(ev["start"]) - timedelta(hours=12)).isoformat(),
            start_date_before=when(ev["end"]).isoformat(),
        ) if (e.get("store") or {}).get("id") == store} if store else {}
    except ApiError as e:
        log(f"  side events: search failed ({e}); keeping the old data")
        return old
    events = []
    for eid in sorted((set(found) | set(names)) - mains):
        was = olds.get(eid)
        if was and was["status"] == "complete":
            events.append(was)
            continue
        if found.get(eid, {}).get("display_status") == CANCELED:
            continue
        div = {"id": eid, "name": names.get(eid) or side_name(found[eid].get("name"))}
        try:
            got = fetch_division(client, div, was, log, side=True)
        except ApiError as e:
            log(f"  {div['name']} ({eid}): {e}; keeping the old data")
            got = was
        if got and got["status"] != CANCELED:
            events.append(got)
    events.sort(key=lambda d: (d["start"] or "", d["id"]))
    return {
        "updated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "slug": f"{ev['slug']}-side", "done": all(d["status"] == "complete" for d in events), "events": events,
    }


def keep_stamp(new: dict, old: dict | None) -> dict:
    """Keep the old `updated` when nothing else changed. Pages compare it to
    offer fresh results, so a refresh with no news mustn't look like one."""
    if old and old.get("updated") and {**new, "updated": None} == {**old, "updated": None}:
        new["updated"] = old["updated"]
    return new


def data_path(slug: str) -> Path:
    return DATA_DIR / f"{slug}.json"


def read(slug: str) -> dict | None:
    p = data_path(slug)
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else None


def download(slug: str, strict: bool = False) -> dict | None:
    """The published copy of an event's data, if the site has one. With `strict`, a copy that
    can't be fetched is an error, not the same as there being none (404)."""
    url = f"{PUBLISHED}{slug}-data.json?t={int(datetime.now().timestamp())}"
    for wait in (2, 5, None):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "static-lorcana events"})
            with urllib.request.urlopen(req, timeout=60) as resp:
                return json.load(resp)
        except Exception as e:
            if isinstance(e, urllib.error.HTTPError) and e.code == 404 or not strict:
                return None
            if wait is None:
                raise
            time.sleep(wait)


def newest(slug: str, strict: bool = False) -> dict | None:
    """The newer of the local and the published data: during an event the
    site has fresher results than the repo, and afterwards a commit may."""
    copies = [d for d in (read(slug), download(slug, strict)) if d]
    return max(copies, key=lambda d: d.get("updated", "")) if copies else None


def write(data: dict) -> None:
    DATA_DIR.mkdir(exist_ok=True)
    data_path(data["slug"]).write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n",
                                       encoding="utf-8")


def main() -> None:
    log = print
    args = sys.argv[1:]
    now = datetime.now(timezone.utc)
    events = [e for e in load_events() if not e.get("link")]

    if "--any-live" in args:
        live = [e["slug"] for e in events if is_live(e, None, now)
                and is_live(e, newest(e["slug"]), now, newest(f"{e['slug']}-side") if has_side(e) else None)]
        log("Live: " + (", ".join(live) or "none"))
        sys.exit(0 if live else 1)

    client = Client()
    if "--ci" in args:
        for ev in events:
            # Strict: publishing the repo's older copy because the site didn't answer would undo results that
            # were never committed. Failing here keeps the live pages instead (build.py --keep-live).
            data = newest(ev["slug"], strict=True)
            ids = [d["id"] for d in (data or {}).get("divisions", [])]
            changed = data is not None and set(ids) != {d["id"] for d in ev["divisions"]} - set(data.get("missing", []))
            side = newest(f"{ev['slug']}-side", strict=True) if has_side(ev) else None
            refresh = is_live(ev, data, now, side) or is_soon(ev, now)
            if has_side(ev) and (side is None or refresh):
                fresh = fetch_side(client, ev, side, log)
                side = fresh and keep_stamp(fresh, side)
            if side:
                write(side)
            if data is None or changed or refresh:
                old = data
                data = fetch_event(client, ev, data, log)
                data["missing"] = sorted({d["id"] for d in ev["divisions"]} - {d["id"] for d in data["divisions"]})
                data = keep_stamp(data, old)
                log(f"  {'unchanged' if old and data['updated'] == old.get('updated') else 'changed'}")
            if data:
                write(data)
        return

    wanted = [a for a in args if not a.startswith("-")]
    for ev in events:
        if wanted and ev["slug"] not in wanted:
            continue
        old = read(ev["slug"])
        data = fetch_event(client, ev, old, log)
        data["missing"] = sorted({d["id"] for d in ev["divisions"]} - {d["id"] for d in data["divisions"]})
        write(keep_stamp(data, old))
        log(f"  wrote {data_path(ev['slug']).relative_to(HERE.parent)}")
        if has_side(ev):
            was = read(f"{ev['slug']}-side")
            side = fetch_side(client, ev, was, log)
            if side:
                write(keep_stamp(side, was))
                log(f"  wrote {data_path(side['slug']).relative_to(HERE.parent)}")


if __name__ == "__main__":
    main()
