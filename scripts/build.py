"""Build the site: copy every page in tools/ to the top of _site/ and write the index.

Each tool is one standalone HTML file. The index lists them using each page's
<title> and <meta name="description">, so adding a tool means dropping a file
into tools/ and nothing else. Standard library only, so CI needs no installs.

Pages in draft_tools/ are kept out of the deployed site. Pass --drafts to
include them in a local build for previewing; CI never does.

Some tools are generated from data instead (see GENERATORS): each has a
build(out_dir) function that writes its page and returns the path.

A tool that fails stops a local build, so problems show up before a push. The
deploy passes --keep-live instead: a tool that fails keeps the copy that's on the
live site now, and the rest still go out. Names after --keep-live are tools whose
tests or update already failed. site-manifest.json lists every tool's files and
their hashes, which is how the next build finds and checks that live copy.

    python3 scripts/build.py [--drafts] [--only TOOL] [--keep-live [TOOL ...]]
"""

import argparse
import hashlib
import html
import importlib
import json
import os
import re
import shutil
import sys
import tempfile
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

# Folders with a build.py. Each is imported only when it builds, so a broken one can't stop the others.
GENERATORS = ["events", "events_calendar", "for_sale", "rov_roster", "worlds_hub"]
LIVE = "https://clesiemo3.com/lorcana/"
MANIFEST = "site-manifest.json"
# Cloudflare adds its visitor counter to HTML on the way out, unless the request accepts anything (*/*).
BEACON = re.compile(rb'<script [^>]*src="https://static\.cloudflareinsights\.com/[^>]*></script>\n?')
TOOLS = ROOT / "tools"
DRAFTS = ROOT / "draft_tools"
OUT = ROOT / "_site"
# Added to the bottom of every page. Colors come from the page's own variables, whichever it has.
PRIVACY = ('<p class="privacy-note" style="margin:0;padding:20px 16px;text-align:center;font-size:.8rem;line-height:1.5;'
           'color:var(--muted,var(--text-secondary,inherit))">'
           "Visits are counted with Cloudflare Web Analytics, which doesn't use cookies.</p>\n")
# Ravensburger's Fan Content policy requires this credit, word for word ("Fan content" in ../CLAUDE.md).
# Added above the privacy note, unless the page's own footer already has it.
CREDIT_URL = "https://cdn.ravensburger.com/lorcana/community-code-en"
LINK = '<a href="{0}" target="_blank" rel="noopener" style="color:inherit">{0}</a>'
CREDIT = ('<p class="fan-credit" style="margin:0 auto;max-width:760px;padding:20px 16px 0;text-align:center;font-size:.8rem;'
          'line-height:1.5;overflow-wrap:anywhere;color:var(--muted,var(--text-secondary,inherit))">'
          "This website uses trademarks and/or copyrights associated with Disney Lorcana TCG, used under Ravensburger’s "
          f"Community Code Policy ({LINK.format(CREDIT_URL)}). We are expressly prohibited from charging you to use or "
          "access this content. This website is not published, endorsed, or specifically approved by Disney or Ravensburger. "
          f"For more information about Disney Lorcana TCG, visit {LINK.format('https://www.disneylorcana.com/en-US/')}.</p>\n")
DRAFT_TAG = ' <span class="draft">Draft</span>'


def meta(page: str, name: str) -> str:
    m = re.search(rf'<meta\s+name="{name}"\s+content="([^"]*)"', page, re.I)
    return html.unescape(m.group(1)) if m else ""


def title(page: str) -> str:
    m = re.search(r"<title>(.*?)</title>", page, re.I | re.S)
    return html.unescape(m.group(1).strip()) if m else ""


def download(name: str) -> bytes:
    """A file from the live site as we published it, past its cache."""
    req = urllib.request.Request(f"{LIVE}{urllib.parse.quote(name)}?t={time.time_ns()}",
                                 headers={"User-Agent": "Mozilla/5.0 (compatible; static-lorcana build)", "Accept": "*/*"})
    for wait in (2, 5, None):
        try:
            with urllib.request.urlopen(req, timeout=60) as res:
                return BEACON.sub(b"", res.read())
        except OSError:
            if wait is None:
                raise
            time.sleep(wait)


def make(name: str, out: Path) -> Path:
    """Build one tool into `out` and return its page."""
    for folder in (TOOLS, DRAFTS):
        if (folder / f"{name}.html").exists():
            return Path(shutil.copy2(folder / f"{name}.html", out))
    return importlib.import_module(f"{name}.build").build(out)


def add_notes(page: str) -> str:
    """Put the credit and privacy note at the end of the page's body (the last </body>, as scripts may contain one)."""
    notes = PRIVACY if CREDIT_URL in page else CREDIT + PRIVACY
    head, end, tail = page.rpartition("</body>")
    return head + notes + end + tail if end else page + notes


def live_copy(name: str, manifest: dict, out: Path) -> Path | None:
    """Fetch the published copy of a tool into `out`. None if it was never published."""
    entry = manifest["tools"].get(name)
    if not entry:
        return None
    for file, digest in entry["files"].items():
        data = download(file)
        if hashlib.sha256(data).hexdigest() != digest:
            raise RuntimeError(f"the live copy of {file} doesn't match {MANIFEST}")
        path = out / file
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    return out / entry["page"]


def problem(name: str, what: str) -> None:
    print(f"{'::error title=' + name + '::' if os.environ.get('GITHUB_ACTIONS') else 'PROBLEM: ' + name + ': '}"
          + what.replace("\n", " "), flush=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--drafts", action="store_true", help="include draft_tools/")
    parser.add_argument("--only", metavar="TOOL", help="build just this tool, as a check")
    parser.add_argument("--keep-live", nargs="*", metavar="TOOL",
                        help="keep the live copy of tools that fail, and of the ones named here")
    args = parser.parse_args()

    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir()

    drafts = {p.stem for p in DRAFTS.glob("*.html")} if args.drafts else set()
    names = sorted({p.stem for p in TOOLS.glob("*.html")} | drafts | set(GENERATORS))
    if args.only:
        if args.only not in names:
            parser.error(f"no tool called {args.only} (have {', '.join(names)})")
        names = [args.only]

    sources, files, live = [], {}, None
    failed = dict.fromkeys(args.keep_live or [], "its tests or update failed")
    for name in sorted(set(failed) - set(names)):  # a draft's tests: nothing published depends on them
        problem(name, failed[name])
    for name in names:
        # Each tool builds in its own folder, so one that fails halfway leaves nothing behind.
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            page = None
            if name not in failed:
                try:
                    page = make(name, out)
                    for p in out.rglob("*.html"):  # a live copy already has them
                        p.write_text(add_notes(p.read_text(encoding="utf-8")), encoding="utf-8")
                except (Exception, SystemExit) as e:  # the tools' own data checks raise SystemExit
                    if args.keep_live is None:
                        raise
                    failed[name] = f"{type(e).__name__}: {e}"
            if name in failed:
                shutil.rmtree(out)
                out.mkdir()
                # If the live copy can't be had either, stop: the site stays as it is.
                live = live or json.loads(download(MANIFEST))
                page = live_copy(name, live, out)
                problem(name, f"{failed[name]}. " + ("Kept the live copy." if page else "Left out: it was never published."))
                if not page:
                    continue
            made = sorted(p for p in out.rglob("*") if p.is_file())
            for p in made:
                rel = p.relative_to(out).as_posix()
                if (OUT / rel).exists():
                    raise SystemExit(f"{name} and another tool both write {rel}")
            files[name] = {"page": page.relative_to(out).as_posix(),
                           "files": {p.relative_to(out).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest() for p in made}}
            shutil.copytree(out, OUT, dirs_exist_ok=True)
            sources.append((OUT / page.relative_to(out), name in drafts))

    entries = []
    # A generated tool may live in its own folder (events/index.html).
    # Links leave out .html, which GitHub Pages serves fine.
    def href(p: Path) -> str:
        rel = p.relative_to(OUT).as_posix()
        return rel.removesuffix("index.html").removesuffix(".html")

    for path, draft in sorted(sources, key=lambda s: href(s[0])):
        page = path.read_text(encoding="utf-8")
        entries.append({
            "href": href(path),
            "title": title(page) or path.stem,
            "description": meta(page, "description"),
            "draft": draft,
        })

    cards = "\n".join(
        f'  <a class="card" href="{html.escape(e["href"])}">\n'
        f'    <h3>{html.escape(e["title"])}{DRAFT_TAG if e["draft"] else ""}</h3>\n'
        f'    <p class="muted">{html.escape(e["description"])}</p>\n'
        f"  </a>"
        for e in entries
    ) or '  <p class="muted">No tools published yet.</p>'
    (OUT / "index.html").write_text(add_notes(INDEX.replace("{{cards}}", cards)), encoding="utf-8")
    (OUT / ".nojekyll").write_text("")
    (OUT / MANIFEST).write_text(json.dumps({"tools": files}, indent=1) + "\n", encoding="utf-8")
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as f:
            f.write(f"failed={' '.join(sorted(failed))}\n")
    print(f"Built {len(entries)} tool(s) into {OUT.relative_to(ROOT)}/" + (f"; failed: {', '.join(sorted(failed))}" if failed else ""))


INDEX = """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Static Lorcana</title>
  <meta name="description" content="Small standalone Disney Lorcana tools and ideas.">
<style>
  :root {
    --bg: #faf8f4; --surface: #ffffff; --text: #1f1d1a; --muted: #6b665e;
    --border: #e6e1d8; --accent: #6a3fa0; --accent-soft: #f1ebf8;
  }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) {
      --bg: #15131a; --surface: #1e1b24; --text: #ece8f1; --muted: #a29cab;
      --border: #332e3b; --accent: #c3a3ec; --accent-soft: #2a2236;
    }
  }
  :root[data-theme="dark"] {
    --bg: #15131a; --surface: #1e1b24; --text: #ece8f1; --muted: #a29cab;
    --border: #332e3b; --accent: #c3a3ec; --accent-soft: #2a2236;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; background: var(--bg); color: var(--text);
    font: 16px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  main { max-width: 760px; margin: 0 auto; padding: 32px 16px 64px; }
  h1 { font-size: 1.9rem; line-height: 1.25; margin: 0.2em 0 0.3em; }
  h3 { font-size: 1.05rem; margin: 0 0 2px; color: var(--accent); }
  .kicker { color: var(--muted); font-size: 0.9rem; text-transform: uppercase; letter-spacing: 0.06em; }
  .muted { color: var(--muted); font-size: 0.9rem; margin: 0; }
  a.card {
    display: block; text-decoration: none; color: inherit;
    background: var(--surface); border: 1px solid var(--border); border-radius: 10px;
    padding: 14px 16px; margin: 10px 0;
  }
  a.card:hover, a.card:focus-visible { border-color: var(--accent); }
  .draft { font-size: 0.7rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; background: var(--accent-soft); border-radius: 4px; padding: 1px 6px; margin-left: 6px; vertical-align: middle; }
</style>
</head>
<body>
<main>
  <div class="kicker">Disney Lorcana</div>
  <h1>Static Lorcana</h1>
  <p class="muted">Small standalone tools and ideas. Each one is a single page.</p>
{{cards}}
</main>
</body>
</html>
"""

if __name__ == "__main__":
    main()
