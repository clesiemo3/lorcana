"""Build the Events hub (events/index.html) and one page per event.

events.toml lists the events; update.py writes their data to data/<slug>.json.
Each event page loads <slug>-data.json, and <slug>-version.json says when it
last changed, so open pages can offer fresh results past GitHub Pages' cache.
A DLC's side events are in <slug>-side-data.json, loaded by the Watch tab.
Events with side events also get a Ticket planner page, <slug>-tickets.html.
Events with `link` (Worlds) only get a card on the hub. Links leave out
.html, which GitHub Pages serves fine. Standard library only.
"""

import html
import json
import shutil
import tomllib
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from events.update import data_path, has_side, load_events, read

HERE = Path(__file__).resolve().parent
HUB = HERE / "hub.html"
SUBDIR = "events"
KIND = {"ccq": "CCQ", "dlc": "DLC", "worlds": "Worlds"}


def esc(s) -> str:
    return html.escape(str(s or ""), quote=True)


def script_json(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")


def text(name: str) -> str:
    return (HERE / name).read_text(encoding="utf-8")


def when(ev: dict) -> str:
    """"Dec 18 – Dec 20, 2026", in the event's time zone."""
    a, b = (datetime.fromisoformat(ev[k]).astimezone(ZoneInfo(ev.get("timezone") or "UTC")) for k in ("start", "end"))
    day = f"{b:%b} {b.day}, {b.year}"
    return day if a.date() == b.date() else f"{a:%b} {a.day} – {day}"


def player_count(div: dict) -> int:
    """People paired at least once, as on the event page; sign-ups until round 1 is paired."""
    paired = {uid for m in div["matches"] for uid in m[2:4] if uid is not None}
    return len(paired) or div.get("players") or 0


def planner(ev: dict) -> str:
    """The Ticket planner page, for events with side events
    (events.toml `side = "side/<slug>.toml"`)."""
    with open(HERE / ev["side"], "rb") as f:
        side = tomllib.load(f)
    side.update(slug=ev["slug"], name=ev["name"], location=ev.get("location"))
    return (text("planner.html")
            .replace("__TITLE__", esc(f"{ev['name']} Ticket planner"))
            .replace("__DESCRIPTION__", esc(f"Plan your {ev['name']} weekend: side events, On Demand runs and main events, with what they cost and pay in Prize Tix."))
            .replace("__STYLE__", text("style.css"))
            .replace("__EVENT_HREF__", esc(ev["slug"]))
            .replace("__EVENT_NAME__", esc(ev["name"]))
            .replace("__SUB__", esc(" · ".join(x for x in (ev.get("location"), when(ev)) if x)))
            .replace("__SCROLL__", text("scroll.js"))
            .replace("__SIDE_JSON__", script_json(side))
            .replace("__PLANNER__", text("planner.js")))


def build(out_dir: Path) -> Path:
    out = out_dir / SUBDIR
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)

    cards = []
    for ev in load_events():
        p = data_path(ev["slug"])
        data = json.loads(p.read_text(encoding="utf-8")) if p.exists() else None
        if ev.get("link"):
            href, status = ev["link"], "complete"
        elif data:
            href, status = ev["slug"], data.get("status", "upcoming")
            payload = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
            (out / f"{ev['slug']}-data.json").write_text(payload, encoding="utf-8")
            side = read(f"{ev['slug']}-side") if has_side(ev) else None
            if side:
                (out / f"{ev['slug']}-side-data.json").write_text(json.dumps(side, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
            (out / f"{ev['slug']}-version.json").write_text(json.dumps({"updated": data["updated"], "side": side and side["updated"]}) + "\n", encoding="utf-8")
            meta = {k: ev.get(k) for k in ("slug", "name", "kind", "location", "timezone", "start", "end", "streams", "inkdecks", "pending", "info")}
            if (meta["info"] or {}).get("guide"):
                meta["info"] = {**meta["info"], "guide": tomllib.loads(text("main-event-guide.toml"))}
            meta.update(updated=data["updated"], data=f"{ev['slug']}-data.json", version=f"{ev['slug']}-version.json")
            meta["side"] = {"data": f"{ev['slug']}-side-data.json", "updated": side["updated"], "done": side["done"]} if side else None
            tickets = f"{ev['slug']}-tickets" if ev.get("side") else None
            meta["tickets"] = tickets
            desc = f"{ev['name']}: live standings, pairings, OMW% and tiebreakers" + (
                ", ink meta and matchups" if ev.get("kind") == "dlc" else "") + ", with team tag search."
            page = (text("template.html")
                    .replace("__TITLE__", esc(ev["name"]))
                    .replace("__DESCRIPTION__", esc(desc))
                    .replace("__STYLE__", text("style.css"))
                    .replace("__SCROLL__", text("scroll.js"))
                    .replace("__MODEL__", text("model.js").rstrip())
                    .replace("__EVENT_META__", json.dumps(meta, ensure_ascii=False).replace("</", "<\\/")))
            (out / f"{href}.html").write_text(page, encoding="utf-8")
            if tickets:
                (out / f"{tickets}.html").write_text(planner(ev), encoding="utf-8")
        else:
            continue  # no data yet: update.py hasn't fetched it
        players = sum(player_count(d) for d in data["divisions"]) if data else None
        cards.append({
            "href": href, "name": ev["name"], "kind": KIND.get(ev.get("kind"), ""), "status": status,
            "start": ev["start"], "end": ev["end"], "tz": ev.get("timezone"), "location": ev.get("location"),
            "players": players, "divisions": [d["name"] for d in data["divisions"]] if data and len(data["divisions"]) > 1 else [],
            "streams": ev.get("streams") or [],
            "tickets": f"{ev['slug']}-tickets" if ev.get("side") and status != "complete" else None,
        })

    order = {"live": 0, "upcoming": 1, "complete": 2}
    cards.sort(key=lambda c: (order.get(c["status"], 1), c["start"] if c["status"] != "complete" else -datetime.fromisoformat(c["start"]).timestamp()))
    hub = HUB.read_text(encoding="utf-8").replace("__EVENTS_JSON__", json.dumps(cards, ensure_ascii=False).replace("</", "<\\/"))
    index = out / "index.html"
    index.write_text(hub, encoding="utf-8")
    return index
