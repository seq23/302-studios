"""The niche brief when the web search answers nothing (1 Jan 2027: every web engine stopped
answering GitHub's runners, so new studios' briefs failed and held their first videos), and the
YouTube search that now feeds it (jobs/common.py youtube_search). yt-dlp is faked at subprocess.
Run: python3 -m unittest discover -s jobs/tests
"""
from __future__ import annotations

import json
import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import common  # noqa: E402
import niche_research  # noqa: E402

SPEC = {"mode": "brief", "services": ["legal tech"], "place_words": ["Dover"], "profile": {"who": "A consultancy"}}


def entry(n: int, **over):
    return {
        "channel": f"Maker {n}",
        "uploader_url": f"https://www.youtube.com/@maker{n}",
        "title": f"Video {n}",
        "description": "How we work",
        "view_count": 100 + n,
        **over,
    }


def ran(entries, code: int = 0):
    return mock.Mock(return_value=subprocess.CompletedProcess([], code, stdout=json.dumps({"entries": entries}), stderr=""))


class Search(unittest.TestCase):
    def test_rows_carry_each_videos_channel_link_and_skip_what_has_none(self):
        run = ran([entry(1), entry(2, uploader_url=None, channel_url="https://www.youtube.com/channel/UC2"), entry(3, uploader_url=None), entry(4, uploader_url="https://evil.example/@x"), entry(5, channel=None)])
        with mock.patch.object(common.subprocess, "run", run):
            web = common.Web()
            rows = web.youtube("legal tech", 8)
        self.assertEqual([r["url"] for r in rows], ["https://www.youtube.com/@maker1", "https://www.youtube.com/channel/UC2"])
        self.assertEqual(rows[0]["title"], "Maker 1: Video 1")
        self.assertEqual(rows[0]["description"], "101 views. How we work")
        cmd = run.call_args[0][0]
        self.assertIn("ytsearch8:legal tech", cmd)
        self.assertIn("--skip-download", cmd)
        self.assertEqual((web.used, web.blocked), ({"youtube": 1}, set()))

    def test_a_search_that_cannot_be_reached_is_counted_and_returns_nothing(self):
        for run in (ran([entry(1)], code=1), mock.Mock(side_effect=subprocess.TimeoutExpired("yt-dlp", 120)), mock.Mock(return_value=subprocess.CompletedProcess([], 0, stdout="not json", stderr=""))):
            with mock.patch.object(common.subprocess, "run", run):
                web = common.Web()
                self.assertEqual(web.youtube("legal tech", 8), [])
            self.assertEqual(web.blocked, {"youtube"})


class Blind:
    """The web search as it is from a runner today: nothing at all."""

    def __init__(self, videos):
        self.videos = videos
        self.asked: list[str] = []

    def search(self, q: str, n: int):
        return []

    def youtube(self, q: str, n: int):
        self.asked.append(q)
        return self.videos


def answer(handles):
    return lambda payload: json.dumps({"buyer": "Law firms", "competitors": [{"name": h, "handle": h, "platform": "youtube", "url": f"https://www.youtube.com/{h}"} for h in handles], "hooks": ["a", "b", "c"]})


class Brief(unittest.TestCase):
    rows = [{"url": f"https://www.youtube.com/@maker{n}", "title": f"Maker {n}: Video", "description": "d"} for n in range(6)]

    def test_videos_alone_ground_a_brief_and_unseen_accounts_are_dropped(self):
        web = Blind(self.rows)
        seen: list[str] = []

        def ask(payload):
            seen.append(payload["messages"][1]["content"])
            return answer([f"@maker{n}" for n in range(6)] + ["@invented"])(payload)

        out = niche_research.research_brief(SPEC, web, ask)
        self.assertEqual([c["handle"] for c in out["brief"]["competitors"]], [f"@maker{n}" for n in range(6)])
        self.assertEqual(web.asked, ["legal tech", "legal tech tips", "legal tech Dover"])
        self.assertIn("https://www.youtube.com/@maker5 | Maker 5: Video", seen[0])

    def test_nothing_from_either_search_is_a_named_stop_and_never_asks_the_model(self):
        ask = mock.Mock()
        out = niche_research.research_brief(SPEC, Blind([]), ask)
        self.assertIsNone(out["brief"])
        self.assertIn("could not be researched yet", out["error"])
        ask.assert_not_called()

    def test_a_search_that_is_not_reached_ends_the_video_searches(self):
        web = Blind([])
        web.blocked = {"youtube"}
        niche_research.research_brief(SPEC, web, mock.Mock())
        self.assertEqual(web.asked, ["legal tech"])

    def test_both_sources_take_turns_and_repeats_appear_once(self):
        a = [{"url": f"w{n}", "title": "t"} for n in range(3)]
        b = [{"url": "w0", "title": "t"}, {"url": "v1", "title": "t"}]
        self.assertEqual([r["url"] for r in niche_research.interleave(a, b, 4)], ["w0", "w1", "v1", "w2"])


if __name__ == "__main__":
    unittest.main()
