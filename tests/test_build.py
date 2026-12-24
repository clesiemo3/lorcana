"""Tests for scripts/build.py: one broken tool must not hold back the others. Offline, with made-up tools.

    uv run python3 -m unittest tests/test_build.py
"""

import contextlib
import importlib.util
import io
import json
import os
import re
import shutil
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("site_build", ROOT / "scripts" / "build.py")
site = importlib.util.module_from_spec(spec)
spec.loader.exec_module(site)


def page(name: str, text: str) -> str:
    return f"<title>{name}</title><meta name=\"description\" content=\"About {name}\"><p>{text}</p>"


class BuildTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.live = self.root / "live"  # what the site serves now
        for d in ("tools", "drafts", "live"):
            (self.root / d).mkdir()
        (self.root / "tools" / "walk.html").write_text(page("Walk", "v1"))
        self.version, self.broken = "v1", {}
        for name in ("shop", "events"):
            module = types.ModuleType(f"{name}.build")
            module.build = lambda out, name=name: self.generate(name, out)
            patch = mock.patch.dict(sys.modules, {name: types.ModuleType(name), f"{name}.build": module})
            patch.start()
            self.addCleanup(patch.stop)
        for attr, value in {"ROOT": self.root, "TOOLS": self.root / "tools", "DRAFTS": self.root / "drafts",
                            "OUT": self.root / "_site", "GENERATORS": ["events", "shop"],
                            "download": lambda name: (self.live / name).read_bytes()}.items():
            patch = mock.patch.object(site, attr, value)
            patch.start()
            self.addCleanup(patch.stop)

    def generate(self, name: str, out: Path) -> Path:
        (out / name).mkdir()
        (out / name / "data.json").write_text(json.dumps(self.version))
        if name in self.broken:  # fails with a file already written
            raise self.broken[name]
        (out / name / "index.html").write_text(page(name, self.version))
        return out / name / "index.html"

    def build(self, *args: str) -> str:
        out, github = io.StringIO(), self.root / "github-output"
        github.write_text("")
        with mock.patch.object(sys, "argv", ["build.py", *args]), contextlib.redirect_stdout(out), \
                mock.patch.dict(os.environ, {"GITHUB_OUTPUT": str(github)}):
            site.main()
        self.failed = github.read_text().strip()
        return out.getvalue()

    def publish(self):
        self.build("--keep-live")
        shutil.rmtree(self.live)
        (self.root / "_site").rename(self.live)

    def read(self, name: str) -> str:
        return (self.root / "_site" / name).read_text()

    def test_everything_works(self):
        self.build("--keep-live")
        self.assertEqual(self.failed, "failed=")
        self.assertEqual(sorted(json.loads(self.read("site-manifest.json"))["tools"]), ["events", "shop", "walk"])
        for link in ('href="events/"', 'href="shop/"', 'href="walk"'):
            self.assertIn(link, self.read("index.html"))

    def test_a_broken_tool_keeps_its_live_copy(self):
        self.publish()
        for error in (SystemExit("no prices"), RuntimeError("bug")):
            self.version, self.broken = "v2", {"shop": error}
            log = self.build("--keep-live")
            self.assertIn("v1", self.read("shop/index.html"))
            self.assertIn("v1", self.read("shop/data.json"))  # not the half-built v2
            self.assertIn("v2", self.read("events/index.html"))
            self.assertIn('href="shop/"', self.read("index.html"))
            self.assertIn(str(error), log)
            self.assertEqual(self.failed, "failed=shop")

    def test_every_page_has_one_credit_and_privacy_note(self):
        self.publish()
        self.broken = {"shop": SystemExit("no prices")}  # a live copy brings its own notes
        self.build("--keep-live")
        for name in ("index.html", "walk.html", "events/index.html", "shop/index.html"):
            for note in ("fan-credit", "privacy-note"):
                self.assertEqual(self.read(name).count(f'class="{note}"'), 1, f"{note} in {name}")

    def test_the_notes_go_at_the_end_of_the_page(self):
        page = site.add_notes("<body><script>'</body>'</script>\n</body></html>")
        self.assertEqual(page, "<body><script>'</body>'</script>\n" + site.CREDIT + site.PRIVACY + "</body></html>")

    def test_a_page_with_its_own_credit_gets_no_second_one(self):
        page = f"<body><footer>{site.CREDIT_URL}</footer></body>"
        self.assertEqual(site.add_notes(page), f"<body><footer>{site.CREDIT_URL}</footer>{site.PRIVACY}</body>")

    def test_the_credit_is_word_for_word(self):
        # From Ravensburger's Fan Content policy, with "This website" filled in. Don't reword it.
        self.assertEqual(re.sub(r"<[^>]*>", "", site.CREDIT).strip(),
                         "This website uses trademarks and/or copyrights associated with Disney Lorcana TCG, used under "
                         "Ravensburger’s Community Code Policy (https://cdn.ravensburger.com/lorcana/community-code-en). "
                         "We are expressly prohibited from charging you to use or access this content. This website is not "
                         "published, endorsed, or specifically approved by Disney or Ravensburger. For more information "
                         "about Disney Lorcana TCG, visit https://www.disneylorcana.com/en-US/.")

    def test_it_can_stay_broken_for_several_deploys(self):
        self.publish()
        first = json.loads((self.live / "site-manifest.json").read_text())["tools"]["shop"]
        self.broken = {"shop": SystemExit("no prices")}
        self.build("--keep-live")
        self.assertEqual(json.loads(self.read("site-manifest.json"))["tools"]["shop"], first)

    def test_a_tool_whose_tests_failed_is_not_rebuilt(self):
        self.publish()
        self.version = "v2"
        self.build("--keep-live", "events", "events", "some-draft")
        self.assertIn("v1", self.read("events/index.html"))
        self.assertIn("v2", self.read("shop/index.html"))
        self.assertEqual(self.failed, "failed=events some-draft")

    def test_a_tool_that_cannot_be_imported(self):
        self.publish()
        with mock.patch.dict(sys.modules, {"shop.build": None}):
            self.build("--keep-live")
        self.assertIn("v1", self.read("shop/index.html"))

    def test_a_new_tool_that_fails_is_left_out(self):
        self.publish()
        with mock.patch.object(site, "GENERATORS", ["events", "shop", "brand_new"]):
            self.build("--keep-live")
        self.assertNotIn("brand_new", self.read("index.html"))
        self.assertEqual(self.failed, "failed=brand_new")

    def test_it_stops_when_the_live_copy_is_missing_or_wrong(self):
        self.broken = {"shop": SystemExit("no prices")}
        with self.assertRaises(OSError):
            self.build("--keep-live")
        self.broken = {}
        self.publish()
        (self.live / "shop" / "data.json").write_text("something else")
        self.broken = {"shop": SystemExit("no prices")}
        with self.assertRaisesRegex(RuntimeError, "doesn't match"):
            self.build("--keep-live")

    def test_a_local_build_stops_at_a_broken_tool(self):
        self.broken = {"shop": SystemExit("no prices")}
        with self.assertRaisesRegex(SystemExit, "no prices"):
            self.build()

    def test_drafts_are_only_built_when_asked_for(self):
        (self.root / "drafts" / "secret.html").write_text(page("Secret", "draft"))
        for args in ([], ["--keep-live"], ["--keep-live", "secret"]):
            self.build(*args)
            self.assertFalse((self.root / "_site" / "secret.html").exists(), args)
            self.assertNotIn("Secret", self.read("index.html") + self.read("site-manifest.json"))
        with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
            self.build("--only", "secret")
        self.build("--drafts")
        self.assertIn('class="draft"', self.read("index.html"))

    def test_only_ignores_the_other_tools(self):
        self.broken = {"shop": SystemExit("no prices")}
        self.build("--only", "events")
        self.assertIn("v1", self.read("events/index.html"))
        with self.assertRaises(SystemExit):
            self.build("--only", "shop")


if __name__ == "__main__":
    unittest.main()
