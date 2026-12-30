"""Tests for events/watch.py --job: links, commits, emails and what happens when something fails.

    uv run python3 -m unittest tests/test_watch.py

Runs offline, with made-up events, in a throwaway git repo with its own "GitHub" next to it.
Play Hub, the organizer's website, the site build and gh are stand-ins; git is real.
"""

import contextlib
import io
import json
import subprocess
import sys
import tempfile
import tomllib
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from events import update, watch  # noqa: E402

STORE, CITY = 7, "Villainville"
REAL_RUN = watch.run


def hub(id: int, name: str, start: str = "2027-03-05T14:00:00+00:00", **more) -> dict:
    return {"id": id, "name": name, "start_datetime": start, "display_status": "upcoming", "store": {"id": STORE},
            "full_address": f"1 Main St, {CITY}", **more}


def page(link: str, *lines: str) -> dict:
    return {"link": link, "title": {"rendered": f"DLC {CITY}"}, "content": {"rendered": "".join(f"<p>{x}</p>" for x in lines)}}


class JobTest(unittest.TestCase):
    """One watched event that starts in six hours, so every run checks it."""

    side = ""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.repo, self.state = self.tmp / "repo", self.tmp / "state" / "watch.json"
        self.found, self.pages = [], []        # what Play Hub and the organizer's site have now
        self.broken = {}                         # command words -> error, e.g. {"gh": "no network"}
        self.emails, self.commands = [], []
        (self.repo / "events" / "side").mkdir(parents=True)
        self.config = self.repo / "events" / "events.toml"
        start = datetime.now(timezone.utc) + timedelta(hours=6)
        self.config.write_text(
            f'[[event]]\nslug = "dlc-test"\nname = "DLC Test"\nkind = "dlc"\ntimezone = "UTC"\nstart = "{start.isoformat()}"\n'
            f'end = "{(start + timedelta(days=2)).isoformat()}"\ndivisions = []\npending = ["Main Event 1", "Youth 8–12"]\n'
            + ('side = "side/dlc-test.toml"\n' if self.side else "")
            + f'\n[event.watch]\nstore = {STORE}\ncity = "{CITY}"\npages = "https://organizer.example/pages?search=x"\n', encoding="utf-8")
        if self.side:
            (self.repo / "events" / "side" / "dlc-test.toml").write_text(self.side, encoding="utf-8")
        self.git("init", "-q", "-b", "main")
        for k, v in {"user.name": "Test", "user.email": "test@example.com", "commit.gpgsign": "false"}.items():
            self.git("config", k, v)
        self.git("add", ".")
        self.git("commit", "-q", "-m", "start")
        self.git("clone", "-q", "--bare", ".", str(self.tmp / "github.git"))
        self.git("remote", "add", "origin", str(self.tmp / "github.git"))
        self.git("fetch", "-q")
        self.git("branch", "-q", "-u", "origin/main")

        client = self.client = mock.Mock()
        client.search_events.side_effect = lambda **_: iter(self.found)
        for target, name, value in [
                (watch, "ROOT", self.repo), (watch, "HERE", self.repo / "events"), (watch, "CONFIG", self.config),
                (update, "CONFIG", self.config), (watch, "STATE", self.state), (watch, "Client", lambda: client),
                (watch, "run", self.run_command),
                (watch.urllib.request, "urlopen", lambda *_a, **_k: io.BytesIO(json.dumps(self.pages).encode()))]:
            p = mock.patch.object(target, name, value)
            p.start()
            self.addCleanup(p.stop)

    def git(self, *args: str, cwd: Path | None = None) -> str:
        return subprocess.run(["git", *args], cwd=cwd or self.repo, check=True, capture_output=True, text=True).stdout.strip()

    def run_command(self, *cmd: str, timeout: int = 120) -> str:
        self.commands.append(cmd)
        for words, error in self.broken.items():
            if " ".join(cmd).startswith(words):
                raise RuntimeError(error)
        if cmd[0] == "gh":
            self.emails.append(cmd[-1].removeprefix("message="))
            return ""
        return "" if cmd[0] == sys.executable else REAL_RUN(*cmd, timeout=timeout)

    def job(self, times: int = 1) -> int:
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            for _ in range(times):
                code = watch.job()
        self.log = out.getvalue()
        return code

    def saved(self) -> dict:
        return json.loads(self.state.read_text())

    def event(self) -> dict:
        return tomllib.loads(self.config.read_text(encoding="utf-8"))["event"][0]

    def pushed(self) -> list[str]:
        """Commit titles on "GitHub", newest first, without the first one."""
        return self.git("log", "--format=%s", "main", cwd=self.tmp / "github.git").splitlines()[:-1]


SIDE = """
[[side]]
id = "f1"
day = "fri"
time = "14:00"
name = "Core Constructed"
"""


class LinkTest(JobTest):
    side = SIDE

    def test_new_links_are_committed_and_pushed_once(self):
        self.found = [hub(11, "DLC Test: Main Event 1"), hub(12, "DLC - Fri 2pm - Core Constructed")]
        self.assertEqual(self.job(3), 0)
        self.assertEqual(self.event()["divisions"], [{"id": 11, "name": "Main Event 1"}])
        self.assertEqual(self.event()["pending"], ["Youth 8–12"])
        side = tomllib.loads((self.repo / "events" / "side" / "dlc-test.toml").read_text(encoding="utf-8"))["side"][0]
        self.assertTrue(side["playhub"].endswith("/events/12"))
        self.assertEqual(self.pushed(), ["DLC Test: add 2 Play Hub links"])
        self.assertEqual(self.git("status", "--porcelain"), "")

    def test_a_push_that_failed_goes_out_with_the_next_run(self):
        self.found = [hub(11, "DLC Test: Main Event 1")]
        self.broken = {"git push": "no network"}
        self.assertEqual(self.job(), 1)
        self.broken = {}
        self.assertEqual(self.job(), 0)
        self.assertEqual(self.pushed(), ["DLC Test: add 1 Play Hub link"])

    def test_a_failed_build_puts_the_files_back(self):
        self.found = [hub(11, "DLC Test: Main Event 1")]
        self.broken = {sys.executable: "broken page"}
        self.assertEqual(self.job(), 1)
        self.assertEqual(self.git("status", "--porcelain"), "")
        self.assertEqual(self.pushed(), [])


class HalfEditTest(JobTest):
    # A list over several lines: the link would land inside it, which link_sides can't handle.
    side = SIDE + 'prizes = [\n  "Pin",\n]\n'

    def test_an_error_in_the_side_file_leaves_no_edits_behind(self):
        self.found = [hub(11, "DLC Test: Main Event 1"), hub(12, "DLC - Fri 2pm - Core Constructed")]
        self.assertEqual(self.job(), 1)
        self.assertEqual(self.git("status", "--porcelain"), "")  # else every later run waits for a person


class EmailTest(JobTest):
    def test_an_email_that_failed_is_sent_by_the_next_run(self):
        self.broken = {"gh": "no network"}
        self.assertEqual(self.job(), 1)
        self.broken = {}
        self.job(2)
        self.assertEqual(len(self.emails), 1)
        self.assertIn("still not found on Play Hub: Main Event 1, Youth 8–12", self.emails[0])

    def test_uncommitted_changes_are_reported_once_even_if_the_first_email_fails(self):
        (self.repo / "notes.txt").write_text("someone was working here")
        self.broken = {"gh": "no network"}
        self.job(9)
        self.broken = {}
        self.job(3)
        self.assertEqual(len(self.emails), 1)
        self.assertIn("uncommitted changes", self.emails[0])


class SyncTest(JobTest):
    def test_a_pull_that_keeps_failing_is_emailed_once_a_day(self):
        self.broken = {"git pull": "Permission denied"}
        self.assertEqual(self.job(watch.FAILS_LIVE - 1), 1)
        self.assertEqual(self.emails, [])
        self.job(3)
        self.assertEqual(len(self.emails), 1)
        self.assertIn("Permission denied", self.emails[0])

    def test_a_conflict_leaves_the_repo_on_its_branch(self):
        other = self.tmp / "other"
        self.git("clone", "-q", str(self.tmp / "github.git"), str(other))
        for repo, text in ((other, "theirs"), (self.repo, "ours")):
            (repo / "events" / "events.toml").write_text(self.config.read_text(encoding="utf-8").replace('"DLC Test"', f'"{text}"'), encoding="utf-8")
            self.git("-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-qam", text, cwd=repo)
        self.git("push", "-q", cwd=other)
        self.assertEqual(self.job(watch.FAILS_LIVE), 1)
        self.assertEqual(self.git("branch", "--show-current"), "main")
        self.assertEqual(self.git("status", "--porcelain"), "")
        self.assertEqual(len(self.emails), 1)


class PagesTest(JobTest):
    def later(self):
        """An hour goes by, so the pages are due again."""
        state = self.saved()
        state["dlc-test"]["pages_at"] = "2020-01-01T00:00:00+00:00"
        self.state.write_text(json.dumps(state))

    def news(self) -> str:
        return "\n".join(e for e in self.emails if "organizer.example" in e)

    def test_pages_that_were_there_from_the_start_are_not_news(self):
        self.pages = [page("https://organizer.example/a", "Badges soon")]
        self.job()
        self.later()
        self.job()
        self.assertEqual(self.news(), "")

    def test_a_changed_line_is_reported(self):
        self.pages = [page("https://organizer.example/a", "Badges soon")]
        self.job()
        self.later()
        self.pages = [page("https://organizer.example/a", "Badges on sale")]
        self.job()
        self.assertIn("-Badges soon; +Badges on sale", self.news())

    def test_the_first_page_to_appear_is_reported(self):
        self.job()  # the organizer has no page yet
        self.later()
        self.pages = [page("https://organizer.example/a", "Badges on sale")]
        self.job()
        self.assertIn("new page https://organizer.example/a", self.news())

    def test_a_change_is_not_lost_when_another_page_is_broken(self):
        a, b = page("https://organizer.example/a", "Badges soon"), page("https://organizer.example/b", "Hotels")
        self.pages = [a, b]
        self.job()
        self.later()
        self.pages = [page("https://organizer.example/a", "Badges on sale"), {**b, "content": {"rendered": None}}]
        self.assertEqual(self.job(), 1)
        self.pages[1] = b
        self.job()
        self.assertIn("+Badges on sale", self.news())


class StateTest(JobTest):
    def test_a_damaged_memory_file_does_not_stop_the_checks(self):
        self.state.parent.mkdir()
        self.state.write_text('{"dlc-test": {"la')  # the power went while it was being written
        self.assertEqual(self.job(), 0)
        self.assertIn("last", self.saved()["dlc-test"])

    def test_a_failure_while_saving_keeps_the_old_file(self):
        watch.save({"dirty": 1})

        def half(path, text, **_):
            with open(path, "w") as f:
                f.write(text[:5])
            raise OSError("disk full")
        with mock.patch.object(Path, "write_text", half), self.assertRaises(OSError):
            watch.save({"dirty": 2})
        self.assertEqual(self.saved(), {"dirty": 1})


class DivisionTest(unittest.TestCase):
    def test_real_title_styles(self):
        for title, want in {
            "Disney Lorcana Challenge - Friday Main Event 1": "Main Event 1",
            "Disney Lorcana Challenge - Saturday - Main Event 2": "Main Event 2",
            "Disney Lorcana Challenge Championship Qualifier (CCQ) - Infinity Constructed": "CCQ",
            "DLC London: Challenge Championship Qualifier": "CCQ",
            "DLC - Sat 11am - Youth Division 13-17 Core Constructed": "Youth 13–17",
            "DLC - Sat 1030am - Youth Division 8-12 Core Constructed": "Youth 8–12",
            "DLC London: Youth Division (Ages 13-17)": "Youth 13–17",
            "Friday 14:00 - Core Constructed": None,
        }.items():
            self.assertEqual(watch.division(title), want, title)

    def test_a_start_time_is_not_an_age_or_a_number(self):
        self.assertEqual(watch.division("Saturday 13:00 - Youth Division 8-12"), "Youth 8–12")
        self.assertIsNone(watch.division("Friday Main Event 1:00 PM check-in"))

    def test_side_events_named_after_a_main_event(self):
        for title in ("DLC - Fri 6pm - Main Event 1 Warm-Up", "DLC - Fri 5pm - CCQ Trial", "Mini CCQ", "Last Chance Championship Qualifier"):
            self.assertIsNone(watch.division(title), title)


class WrongLinkTest(JobTest):
    def test_only_the_real_thing_is_linked(self):
        for other in (hub(21, "DLC Test: Main Event 1 Warm-Up"), hub(22, "TEST Main Event 1", is_test_event=True),
                      hub(23, "Main Event 1", display_status="canceled"), hub(24, "Main Event 1", store={"id": 99}),
                      hub(25, "Main Event 1", full_address="1 Main St, Elsewhere")):
            self.found = [other]
            self.job()
            self.assertEqual(self.event()["divisions"], [], other)


class ReplacedTest(JobTest):
    def test_two_candidates_are_asked_about_once_whatever_their_order(self):
        self.found = [hub(31, "Main Event 1"), hub(32, "Main Event 1 (new)")]
        self.job()
        self.found.reverse()
        self.job()
        self.assertEqual(sum("could be" in e for e in self.emails), 1)

    def test_a_division_that_was_cancelled_and_listed_again_is_reported(self):
        self.found = [hub(31, "Main Event 1")]
        self.job()
        self.found = [hub(31, "Main Event 1", display_status="canceled"), hub(32, "Main Event 1")]
        self.job(2)
        told = [e for e in self.emails if "/events/31" in e and "/events/32" in e]
        self.assertEqual(len(told), 1)
        self.assertEqual(self.event()["divisions"], [{"id": 31, "name": "Main Event 1"}])  # a person decides


class BuildTest(JobTest):
    def test_only_the_events_pages_have_to_build(self):
        self.found = [hub(11, "DLC Test: Main Event 1")]
        self.job()
        self.assertIn((sys.executable, "scripts/build.py", "--only", "events"), self.commands)


class CancelledSideTest(JobTest):
    side = SIDE + 'playhub = "https://tcg.ravensburgerplay.com/events/12"\n'

    def test_a_cancelled_side_event_is_emailed_once(self):
        self.found = [hub(12, "DLC - Fri 2pm - Core Constructed")]
        self.job()
        self.found[0]["display_status"] = "canceled"
        self.job(3)
        told = [e for e in self.emails if "Core Constructed (fri 14:00) was cancelled" in e and "/events/12" in e]
        self.assertEqual(len(told), 1)

    def test_an_event_missing_from_the_search_is_looked_up(self):
        look = self.client.event
        look.return_value = {"display_status": "complete"}  # unlisted, but fine
        self.job()
        look.side_effect = watch.ApiError("server error", status=503)  # says nothing about the event
        self.assertEqual(self.job(), 0)
        self.assertFalse(any("was cancelled" in e for e in self.emails))
        look.side_effect = watch.ApiError("gone", status=404)
        self.job(2)
        self.assertEqual(sum("was cancelled" in e for e in self.emails), 1)


def feed(*items: tuple[str, int, str, int]) -> bytes:
    """inkDecks' RSS: (title, id, date, players)."""
    return ("<rss><channel>" + "".join(
        f"<item><title>{t}</title><link>https://inkdecks.com/lorcana-tournaments/x-tournament-decks-{i}</link>"
        f"<description>{t} (US) took place on {d} featuring {n} players. Winner of the event: A with B.</description></item>"
        for t, i, d, n in items) + "</channel></rss>").encode()


class DecksTest(JobTest):
    """The same event, over since this morning, with its results in."""

    def setUp(self):
        super().setUp()
        now = datetime.now(timezone.utc)
        self.day = f"{now - timedelta(days=1):%B %d, %Y}"
        self.write(now - timedelta(days=3), now - timedelta(hours=6))
        self.xml = feed(("DLC Villainville Friday Main Event @ Org", 1, self.day, 1515), ("Infinity Open @ Org", 2, self.day, 216),
                        ("Win a Box @ Elsewhere", 3, self.day, 64), ("DLC Villainville 2025", 4, "March 1, 2025", 1516))
        data = {"divisions": [{"name": "Main Event 1", "players": 1516}, {"name": "CCQ", "players": 216}, {"name": "Youth 13–17", "players": 64}]}
        for target, name, value in [(watch, "newest", lambda _slug: data), (watch.urllib.request, "urlopen", lambda *_a, **_k: io.BytesIO(self.xml))]:
            p = mock.patch.object(target, name, value)
            p.start()
            self.addCleanup(p.stop)

    def write(self, start: datetime, end: datetime, more: str = ""):
        self.config.write_text(
            f'[[event]]\nslug = "dlc-test"\nname = "DLC Villainville"\nkind = "dlc"\ntimezone = "UTC"\nstart = "{start.isoformat()}"\n'
            f'end = "{end.isoformat()}"\ndivisions = [{{ id = 1, name = "Main Event 1" }}, {{ id = 2, name = "CCQ" }}]\n{more}', encoding="utf-8")

    def later(self):
        state = self.saved()
        state["decks"]["last"] = "2020-01-01T00:00:00+00:00"
        self.state.write_text(json.dumps(state))

    def test_matches_are_emailed_once_and_nothing_is_edited(self):
        before = self.config.read_text(encoding="utf-8")
        self.job(2)
        self.later()
        self.job()
        self.assertEqual(len(self.emails), 1)
        self.assertIn("Main Event 1: DLC Villainville Friday", self.emails[0])
        self.assertIn("CCQ: Infinity Open", self.emails[0])
        self.assertNotIn("decks-3", self.emails[0])  # same size as a small division, but nothing else fits
        self.assertNotIn("decks-4", self.emails[0])  # last year's
        self.assertEqual(self.config.read_text(encoding="utf-8"), before)
        self.assertEqual(self.pushed(), [])

    def test_a_later_page_gets_its_own_email(self):
        self.job()
        self.later()
        self.xml = feed(("DLC Villainville Youth", 5, self.day, 40))
        self.job()
        self.assertEqual(len(self.emails), 2)
        self.assertIn("not sure which division: DLC Villainville Youth", self.emails[1])

    def test_an_email_that_failed_is_sent_by_the_next_run(self):
        self.broken = {"gh": "no network"}
        self.job()
        self.broken = {}
        self.job(2)
        self.assertEqual(len(self.emails), 1)

    def test_a_broken_feed_is_reported_once(self):
        self.xml = b"<rss/>"
        for _ in range(watch.DECK_FAILS + 2):
            self.job()
            self.later()
        self.assertEqual(len(self.emails), 1)
        self.assertIn("inkDecks feed check failed", self.emails[0])

    def test_only_from_the_last_day_until_a_week_after_and_until_all_are_linked(self):
        ev = {**self.event(), "start": "2027-02-19T16:00:00+00:00", "end": "2027-02-22T02:00:00+00:00", "timezone": "America/Chicago"}
        at = lambda s: watch.deck_window(ev, datetime.fromisoformat(s))  # noqa: E731
        self.assertFalse(at("2027-02-20T23:59:00-06:00"))  # Saturday
        self.assertTrue(at("2027-02-21T00:01:00-06:00"))   # Sunday, its last day
        self.assertTrue(at("2027-02-28T12:00:00-06:00"))
        self.assertFalse(at("2027-03-01T12:00:00-06:00"))
        ev["inkdecks"] = [{"name": n, "url": ""} for n in ("Main Event 1", "CCQ")]
        self.assertFalse(at("2027-02-22T12:00:00-06:00"))

    def test_the_other_checks_go_on_when_this_one_breaks(self):
        with mock.patch.object(watch, "check_decks", side_effect=RuntimeError("boom")):
            self.assertEqual(self.job(), 0)


class LiveTest(JobTest):
    """The event is on now, with one division linked."""

    def setUp(self):
        super().setUp()
        start = datetime.now(timezone.utc) - timedelta(hours=1)
        text = self.config.read_text(encoding="utf-8").replace("divisions = []", 'divisions = [{ id = 11, name = "Main Event 1" }]')
        text = watch.re.sub(r'(?m)^start = .*', f'start = "{start.isoformat()}"', text)
        self.config.write_text(text, encoding="utf-8")
        self.git("commit", "-qam", "live")
        self.git("push", "-q")
        self.refreshes = 0
        for name, value in (("newest", lambda *_: None), ("kick_refresh", self.kick)):
            p = mock.patch.object(watch, name, value)
            p.start()
            self.addCleanup(p.stop)

    def kick(self):
        self.refreshes += 1

    def test_the_refresh_keeps_going_whatever_state_the_repo_is_in(self):
        self.job()
        self.assertEqual(self.refreshes, 1)
        (self.repo / "notes.txt").write_text("someone was working here")
        self.job(2)
        self.assertEqual(self.refreshes, 3)
        (self.repo / "notes.txt").unlink()
        self.broken = {"git pull": "Permission denied"}
        self.job(2)
        self.assertEqual(self.refreshes, 5)


if __name__ == "__main__":
    unittest.main()
