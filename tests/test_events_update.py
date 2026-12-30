"""Tests for events/update.py: what a live refresh saves, and when.

    uv run python3 -m unittest discover tests

Runs offline. `FakeHub` stands in for Play Hub: it plays a finished event from
events/data/ (or a made-up one) forward step by step, and update.py refreshes
after every step, the way the deploy does every 10 minutes during an event.
"""

import copy
import io
import json
import socket
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from events import build, update  # noqa: E402
from lorcana_common.playhub import ApiError  # noqa: E402

NOW = datetime.now(timezone.utc)
quiet = lambda *_: None  # noqa: E731


def setUpModule():
    """No test may go online."""
    def refuse(*_a, **_k):
        raise AssertionError("a test tried to use the network")
    for target in ("connect", "connect_ex"):
        p = mock.patch.object(socket.socket, target, refuse)
        p.start()
        unittest.addModuleCleanup(p.stop)


def saved(slug: str, i: int) -> dict:
    return json.loads((ROOT / "events" / "data" / f"{slug}.json").read_text(encoding="utf-8"))["divisions"][i]


def as_saved(data):
    """What the next refresh reads back: the data after a trip through JSON."""
    return json.loads(json.dumps(data))


class FakeHub:
    """Play Hub's API for one or more divisions in our saved format.

    `at[id] = (round, stage)`: rounds before it are over. Stages: "paired" (no
    results), "half" (half of them in), "reported" (all in, standings not posted),
    "posted" (standings up), "complete" (the whole event is over).
    """

    def __init__(self, *divs: dict):
        self.divs = {d["id"]: d for d in divs}
        self.at = {d["id"]: (0, "paired") for d in divs}
        self.fail: dict[int, ApiError] = {}
        self.calls: list[tuple] = []

    def _find(self, round_id):
        for d in self.divs.values():
            for i, r in enumerate(d["rounds"]):
                if r["id"] == round_id:
                    return d, i
        raise AssertionError(f"unknown round {round_id}")

    def event(self, eid):
        self.calls.append(("event", eid))
        if eid in self.fail:
            raise self.fail[eid]
        d, (now, stage) = self.divs[eid], self.at[eid]
        phases = []
        for p_i, p in enumerate(d["phases"]):
            rounds = [{"id": r["id"], "round_number": r["n"], "round_type": "NORMAL",
                       "status": "COMPLETE" if i < now or stage in ("posted", "complete") else "IN_PROGRESS",
                       "standings_status": "GENERATED" if i < now or stage in ("posted", "complete") else "NOT_GENERATED",
                       "pairings_status": "GENERATED"}
                      for i, r in enumerate(d["rounds"]) if r["phase"] == p_i and i <= now]
            phases.append({"order_in_phases": p_i, "phase_name": p["name"], "status": p["status"], "rounds": rounds,
                           "round_type": "SINGLE_ELIMINATION" if p["elim"] else "SWISS",
                           "number_of_rounds": p["planned"], "rank_required_to_enter_phase": p["cut"]})
        return {"id": eid, "name": d["name"], "display_status": "complete" if stage == "complete" else "inProgress",
                "tournament_phases": phases, "starting_player_count": d.get("players"), "store": {"id": 7}}

    def round_matches(self, round_id):
        self.calls.append(("matches", round_id))
        if round_id in self.fail:
            raise self.fail[round_id]
        d, i = self._find(round_id)
        now, stage = self.at[d["id"]]
        rows = [m for m in d["matches"] if m[0] == i]
        out = []
        for k, (_, table, a, b, w, gw, gl, f) in enumerate(rows):
            shown = i < now or stage not in ("paired", "half") or (stage == "half" and k < len(rows) // 2) or f & update.BYE
            out.append({
                "table_number": table, "match_is_bye": bool(f & update.BYE), "is_feature_match": bool(f & update.FEATURE),
                "match_is_intentional_draw": bool(shown and f & update.DRAW), "match_is_loss": bool(shown and f & update.DOUBLE_LOSS),
                "status": "COMPLETE" if shown else "IN_PROGRESS", "winning_player": w if shown else None,
                "games_won_by_winner": gw if shown else None, "games_won_by_loser": gl if shown else None,
                "player_match_relationships": [
                    {"player_order": o, "player": {"id": u}, "user_event_status": {"best_identifier": f"P{u}"}}
                    for o, u in reversed([(0, a), (1, b)]) if u is not None],
            })
        return out

    def points(self, d, through):
        pts = {}
        for r, _, a, b, w, _, _, f in d["matches"]:
            if r <= through:
                for u in (a, b):
                    if u is not None:
                        pts[u] = pts.get(u, 0) + (3 if u == w else 1 if f & update.DRAW else 0)
        return pts

    def round_standings(self, round_id):
        """Ranked by points; the saved seeds, then ids, break ties. The OMW% says
        which round it's from, so a test can tell which standings were kept."""
        self.calls.append(("standings", round_id))
        d, i = self._find(round_id)
        pts = self.points(d, i)
        order = sorted(pts, key=lambda u: (d["seeds"].get(str(u), 99), -pts[u], u))
        return [{"rank": n, "player": {"id": u}, "match_points": pts[u], "record": "0-0-0",
                 "opponent_match_win_percentage": i / 100, "game_win_percentage": 0.5, "opponent_game_win_percentage": 0.5}
                for n, u in enumerate(order, 1)]

    def registrations(self, _eid):
        raise AssertionError("not needed once an event has pairings")

    def search_events(self, **_params):
        self.calls.append(("search",))
        return [{"id": i, "name": d["name"], "store": {"id": 7}, "display_status": "inProgress"} for i, d in self.divs.items()]


def steps(div):
    last = len(div["rounds"]) - 1
    for r in range(last + 1):
        for stage in ("paired", "half", "reported", "posted"):
            yield r, stage
    yield last, "complete"


def expected_out(div) -> dict[str, int]:
    """Round each player went out in, from the matches alone."""
    last, res = {}, {}
    for r, _, a, b, *_ in div["matches"]:
        for u in (a, b):
            if u is not None:
                last[u] = max(r, last.get(u, 0))
    for u, r in last.items():
        phase = div["rounds"][r]["phase"]
        res[str(u)] = r if div["phases"][phase]["elim"] else max(i for i, x in enumerate(div["rounds"]) if x["phase"] == phase)
    return res


REPLAYS = {
    "a CCQ with a top 16": ("ccq-collector-store-2026-12", 0),
    "a DLC main event with a Day 2": ("dlc-tampa-2026", 1),
    "a DLC CCQ with a top 8": ("dlc-london-2026", 2),
}


class Replay(unittest.TestCase):
    """A whole event, refreshed after every step."""

    def play(self, div):
        hub, data = FakeHub(div), None
        for at in steps(div):
            hub.at[div["id"]] = at
            hub.calls.clear()
            new = as_saved(update.fetch_division(hub, div, data, quiet))
            yield at, hub, data, new
            data = new

    def test_every_refresh(self):
        for name, (slug, i) in REPLAYS.items():
            div = saved(slug, i)
            rounds = {r["id"]: k for k, r in enumerate(div["rounds"])}
            with self.subTest(name):
                for (r, stage), hub, old, new in self.play(div):
                    # Every match of the finished rounds is there, as saved.
                    done = r + 1 if stage in ("reported", "posted", "complete") else r
                    self.assertEqual([m for m in new["matches"] if m[0] < done], [m for m in div["matches"] if m[0] < done])
                    # Rounds that were over last time aren't fetched again.
                    over = {k for k, x in enumerate((old or {}).get("rounds", [])) if x["status"] == "COMPLETE"}
                    self.assertFalse(over & {rounds[c[1]] for c in hub.calls if c[0] == "matches"})
                    # Nobody is out while they can still play.
                    want = expected_out(div)
                    for uid, row in new["out"].items():
                        self.assertEqual(row[0], want[uid], f"{uid} at round {r + 1} {stage}")
                        self.assertLessEqual(row[0], r)

    def test_final_data(self):
        for name, (slug, i) in REPLAYS.items():
            div = saved(slug, i)
            with self.subTest(name):
                *_, (_, hub, _, new) = self.play(div)
                want = expected_out(div)
                # Best of Ink: everyone's standing when they went out, champion included.
                self.assertEqual({u: row[0] for u, row in new["out"].items()}, want)
                for uid, row in new["out"].items():
                    self.assertEqual(row[3], row[0] / 100, "standings from the round they went out")
                    self.assertEqual(row[2], hub.points(div, row[0])[int(uid)])
                self.assertEqual(new["seeds"], div["seeds"])
                self.assertEqual(new["status"], "complete")
                self.assertEqual(new["standings"]["round"], len(div["rounds"]) - 1)

    def test_a_refresh_with_no_news_changes_nothing(self):
        div = saved("ccq-collector-store-2026-12", 0)
        hub, data = FakeHub(div), None
        ev = {"slug": "x", "name": "X", "kind": "ccq", "divisions": [{"id": div["id"], "name": div["name"]}]}
        for n, at in enumerate(steps(div)):
            hub.at[div["id"]] = at
            data = as_saved(update.keep_stamp(update.fetch_event(hub, ev, data, quiet), data))
            data["updated"] = f"stamp {n}"
            again = update.keep_stamp(update.fetch_event(hub, ev, data, quiet), data)
            self.assertEqual(again["updated"], f"stamp {n}", at)


class Seeds(unittest.TestCase):
    def test_wait_for_the_last_swiss_standings(self):
        """The cut can be on Play Hub before the last Swiss round's standings are.
        Seeds are kept for good, so they mustn't come from an earlier round."""
        div = saved("dlc-london-2026", 2)
        hub = FakeHub(div)
        cut = next(i for i, r in enumerate(div["rounds"]) if div["phases"][r["phase"]]["elim"])
        hub.at[div["id"]] = (cut, "paired")
        real = hub.event

        def late(eid):
            ev = copy.deepcopy(real(eid))
            ev["tournament_phases"][0]["rounds"][-1]["standings_status"] = "NOT_GENERATED"
            return ev
        with mock.patch.object(hub, "event", late):
            data = as_saved(update.fetch_division(hub, div, None, quiet))
        self.assertEqual(data["seeds"], {})
        data = update.fetch_division(hub, div, data, quiet)
        self.assertEqual(data["seeds"], div["seeds"])


def tiny(eid: int, name: str = "Main") -> dict:
    """Two rounds of Swiss for four players, none of them real."""
    base = eid * 100
    a, b, c, d = (base + i for i in range(1, 5))
    return {"id": eid, "name": name, "players": 4, "seeds": {},
            "phases": [{"name": "Phase 1", "elim": False, "status": "IN_PROGRESS", "planned": 2, "cut": None}],
            "rounds": [{"id": base + 50 + i, "n": i + 1, "phase": 0} for i in range(2)],
            "matches": [[0, 1, a, b, a, 2, 0, 16], [0, 2, c, d, c, 2, 1, 16], [1, 1, a, c, a, 2, 0, 16], [1, 2, b, d, None, 1, 1, 18]]}


class FailedFetch(unittest.TestCase):
    """Play Hub not answering for one division, after the client's own retries."""

    def setUp(self):
        self.divs = [tiny(1, "Main Event 1"), tiny(2, "CCQ")]
        self.hub = FakeHub(*self.divs)
        self.hub.at = {1: (1, "half"), 2: (1, "complete")}
        self.ev = {"slug": "x", "name": "X", "kind": "dlc", "divisions": [{"id": d["id"], "name": d["name"]} for d in self.divs]}
        self.old = as_saved(update.fetch_event(self.hub, self.ev, None, quiet))
        self.assertEqual(self.old["status"], "live")

    def check(self):
        new = update.fetch_event(self.hub, self.ev, self.old, quiet)
        self.assertEqual([d["name"] for d in new["divisions"]], ["Main Event 1", "CCQ"])
        self.assertEqual(new["divisions"][0], self.old["divisions"][0])
        self.assertEqual(new["status"], "live")
        self.assertEqual(update.keep_stamp(new, self.old)["updated"], self.old["updated"])

    def test_the_division_keeps_its_last_results(self):
        self.hub.fail[1] = ApiError("busy", 503)
        self.check()

    def test_failing_partway_too(self):
        self.hub.fail[self.divs[0]["rounds"][1]["id"]] = ApiError("busy", 503)
        self.check()

    def test_a_division_taken_off_play_hub_goes(self):
        self.hub.fail[1] = ApiError("gone", 404)
        new = update.fetch_event(self.hub, self.ev, self.old, quiet)
        self.assertEqual([d["name"] for d in new["divisions"]], ["CCQ"])


class Refreshing(unittest.TestCase):
    """`update.py --ci`: which events a deploy fetches."""

    def ci(self, ev, hub, published):
        """Run --ci against published data; returns what was written, by slug."""
        wrote = {}
        with mock.patch.object(update, "load_events", return_value=[ev]), \
                mock.patch.object(update, "Client", return_value=hub), \
                mock.patch.object(update, "newest", lambda slug, strict: copy.deepcopy(published.get(slug))), \
                mock.patch.object(update, "write", lambda d: wrote.update({d["slug"]: as_saved(d)})), \
                mock.patch.object(update, "print", quiet, create=True), \
                mock.patch.object(sys, "argv", ["update.py", "--ci"]):
            update.main()
        return wrote

    def event(self, kind="ccq", start=-3, end=3, ids=(1,)):
        return {"slug": "x", "name": "X", "kind": kind, "divisions": [{"id": i, "name": f"Main {i}"} for i in ids],
                "start": (NOW + timedelta(hours=start)).isoformat(), "end": (NOW + timedelta(hours=end)).isoformat()}

    def test_a_finished_event_is_not_fetched_again(self):
        hub, ev = FakeHub(tiny(1)), self.event()
        hub.at[1] = (1, "complete")
        first = self.ci(ev, hub, {})
        self.assertEqual(first["x"]["status"], "complete")
        hub.calls.clear()
        self.assertEqual(self.ci(ev, hub, first), first)  # still published, untouched
        self.assertEqual(hub.calls, [])
        ev = self.event(start=-90, end=-80)  # long after, too
        self.assertEqual(self.ci(ev, hub, first), first)
        self.assertEqual(hub.calls, [])

    def test_a_live_event_is_fetched_and_the_stamp_moves_only_with_news(self):
        hub, ev = FakeHub(tiny(1)), self.event()
        hub.at[1] = (0, "half")
        site = self.ci(ev, hub, {})
        site["x"]["updated"] = "2026-01-01T00:00:00+00:00"
        hub.calls.clear()
        same = self.ci(ev, hub, site)
        self.assertTrue(hub.calls)
        self.assertEqual(same, site)
        hub.at[1] = (0, "reported")
        self.assertNotEqual(self.ci(ev, hub, site)["x"]["updated"], site["x"]["updated"])

    def test_finished_side_events_are_not_fetched_again(self):
        side = tiny(3, "Side")
        hub, ev = FakeHub(tiny(1), side), self.event("dlc")
        hub.at = {1: (0, "half"), 3: (1, "complete")}
        site = self.ci(ev, hub, {})
        self.assertEqual([e["id"] for e in site["x-side"]["events"]], [3])
        self.assertTrue(site["x-side"]["done"])
        site["x-side"]["updated"] = "2026-01-01T00:00:00+00:00"
        hub.calls.clear()
        again = self.ci(ev, hub, site)
        self.assertNotIn(("event", 3), hub.calls)
        self.assertEqual(again["x-side"], site["x-side"])

    def test_the_live_window(self):
        ev, done = self.event(start=0, end=10), {"status": "complete"}
        start, end = update.when(ev["start"]), update.when(ev["end"])
        for now, live in ((start - timedelta(hours=3), False), (start - timedelta(hours=1), True),
                          (end + timedelta(hours=3), True), (end + timedelta(hours=5), False)):
            self.assertEqual(update.is_live(ev, None, now), live)
        self.assertFalse(update.is_live(ev, done, start))
        self.assertFalse(update.is_live(ev, done, start, {"done": True}))
        self.assertTrue(update.is_live(ev, done, start, {"done": False}))  # side events run on


class PublishedCopy(unittest.TestCase):
    """A deploy starts from the published results, which can be newer than the committed ones."""

    def ci(self, answer):
        ev = {"slug": "x", "name": "X", "kind": "ccq", "divisions": [{"id": 1, "name": "Main event"}],
              "start": "2026-01-01T00:00:00+00:00", "end": "2026-01-02T00:00:00+00:00"}
        committed = {"slug": "x", "updated": "2026-01-01T00:00:00+00:00", "status": "live", "divisions": [{"id": 1}]}
        wrote = []
        with mock.patch.object(update, "load_events", return_value=[ev]), mock.patch.object(update, "Client"), \
                mock.patch.object(update, "read", return_value=committed), mock.patch.object(update, "write", wrote.append), \
                mock.patch.object(update.time, "sleep", quiet, create=True), \
                mock.patch.object(update.urllib.request, "urlopen", side_effect=answer), \
                mock.patch.object(sys, "argv", ["update.py", "--ci"]):
            update.main()
        return wrote

    def test_old_committed_results_never_replace_published_ones_we_could_not_read(self):
        with self.assertRaises(OSError):  # the events pages then keep their live copy
            self.ci(OSError("timed out"))

    def test_an_event_that_was_never_published_uses_the_committed_copy(self):
        self.assertEqual(len(self.ci(update.urllib.error.HTTPError("u", 404, "no", {}, io.BytesIO()))), 1)


class Stamp(unittest.TestCase):
    def test_keep_stamp(self):
        old = {"updated": "then", "divisions": [1]}
        self.assertEqual(update.keep_stamp({"updated": "now", "divisions": [1]}, old)["updated"], "then")
        self.assertEqual(update.keep_stamp({"updated": "now", "divisions": [2]}, old)["updated"], "now")
        self.assertEqual(update.keep_stamp({"updated": "now", "divisions": [1]}, None)["updated"], "now")


class Build(unittest.TestCase):
    def test_hub_counts_people_who_played(self):
        self.assertEqual(build.player_count(saved("ccq-collector-store-2026-12", 0)), 146)  # 170 signed up
        div = tiny(1)
        self.assertEqual(build.player_count({**div, "players": 9}), 4)
        self.assertEqual(build.player_count({**div, "players": 9, "matches": []}), 9)  # not started

    def test_pages_carry_the_results_logic(self):
        """The logic the Node tests cover is what's inside every built page."""
        with tempfile.TemporaryDirectory() as tmp:
            build.build(Path(tmp))
            pages = [p for p in (Path(tmp) / "events").glob("*.html") if p.name != "index.html" and not p.stem.endswith("-tickets")]
            self.assertGreaterEqual(len(pages), 3)
            model = (ROOT / "events" / "model.js").read_text(encoding="utf-8").rstrip()
            for p in pages:
                page = p.read_text(encoding="utf-8")
                self.assertIn(model, page)
                self.assertNotRegex(page, r"__[A-Z]+(_[A-Z]+)*__")

    def test_inkdecks_links_name_a_division(self):
        """Each decklist link goes with one of its event's divisions, and to a tournament page."""
        for ev in update.load_events():
            links, names = ev.get("inkdecks") or [], [d["name"] for d in ev["divisions"]]
            self.assertEqual(len({x["url"] for x in links}), len(links))
            for x in links:
                self.assertIn(x["name"], names, ev["slug"])
                self.assertRegex(x["url"], r"^https://inkdecks\.com/lorcana-tournaments/[a-z0-9-]+-\d+$")


if __name__ == "__main__":
    unittest.main()
