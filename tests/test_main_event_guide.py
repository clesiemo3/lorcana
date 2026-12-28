"""The "Main Event 1 or 2?" guide's numbers must match the Tampa and London results. Offline.

    uv run python3 -m unittest tests/test_main_event_guide.py
"""

import json
import tomllib
import unittest
from pathlib import Path

EVENTS = Path(__file__).resolve().parent.parent / "events"
BYE, DRAW = 1, 2


def load(slug: str) -> dict:
    return json.loads((EVENTS / "data" / f"{slug}.json").read_text(encoding="utf-8"))


def field(div: dict) -> tuple[set, set, list]:
    """Everyone who was paired, those who made Day 2, and Swiss points from high to low."""
    points, day2 = {}, set()
    for ri, _, a, b, winner, _, _, flags in div["matches"]:
        phase = div["rounds"][ri]["phase"]
        for p in (a, b):
            if p is None:
                continue
            points.setdefault(p, 0)
            if phase > 0:
                day2.add(p)
            if not div["phases"][phase]["elim"]:
                points[p] += 3 if flags & BYE or winner == p else 1 if flags & DRAW else 0
    return set(points), day2, sorted(points.values(), reverse=True)


def with_ties(points: list, n: int) -> int:
    return sum(p >= points[n - 1] for p in points)


class GuideTest(unittest.TestCase):
    def setUp(self):
        self.guide = tomllib.loads((EVENTS / "main-event-guide.toml").read_text(encoding="utf-8"))
        self.tampa, self.london = load("dlc-tampa-2026"), load("dlc-london-2026")

    def test_table(self):
        rows = {r[0]: r[1:] for r in self.guide["table"]["rows"]}
        for i, div in enumerate(self.tampa["divisions"][:2]):
            players, day2, points = field(div)
            n, top32 = len(players), with_ties(points, 32)
            invites = top32 if i == 0 else 8
            with self.subTest(div["name"]):
                self.assertEqual(rows["Players"][i], f"{n:,}")
                self.assertEqual(rows["Made Day 2"][i], f"{len(day2) / n:.1%}")
                self.assertEqual(rows["Championship invite"][i], f"1 in {n / invites:.0f}")
                self.assertEqual(rows["Top 32 promo"][i], f"{top32 / n:.1%}")
                self.assertEqual(rows["Top 16 playmat"][i], f"{16 / n:.1%}")

    def test_notes(self):
        me1, me2 = (field(d) for d in self.london["divisions"][:2])
        self.assertEqual(round(len(me1[0]) / with_ties(me1[2], 32)), 43)
        self.assertEqual(round(len(me2[0]) / 8), 43)
        for event in (self.tampa, self.london):  # everyone in ME2's Day 2 was in the top 64
            self.assertLessEqual(len(field(event["divisions"][1])[1]), 64)
        first, _, ccq = (field(d) for d in self.tampa["divisions"][:3])
        self.assertEqual((len(ccq[0] & (first[0] - first[1])), len(ccq[0])), (207, 216))


if __name__ == "__main__":
    unittest.main()
