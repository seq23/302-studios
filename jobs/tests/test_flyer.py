"""A flyer keeps every word (2 Jan 2027: a re-run cropped an event flyer to fill the frame, cut words
off both sides, drew a hook over its text and added the studio's own call to action). A picture a model
did not say is wordless is shown whole, nothing is drawn over it, and its clip carries no studio call to
action. Real ffmpeg on synthetic TEST media.
Run: python3 -m unittest discover -s jobs/tests
"""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import cut  # noqa: E402
import looks as L  # noqa: E402
import see as V  # noqa: E402

CTA = "Book a TEST call"
LINK = "example.com/test"
FLAG = 'no_call_to_action\\": true'  # the clip's own line in the writer's request
EDGES = {"red": (0.5, None), "green": (0.5, None), "blue": (None, 0.5), "yellow": (None, 0.5)}


def flyer(path: Path, edge: int = 48) -> Path:
    """A white 4:5 picture with a colour along each edge: the words a crop would lose."""
    e = edge
    boxes = f"drawbox=x=0:y=0:w={e}:h=ih:color=red:t=fill,drawbox=x=iw-{e}:y=0:w={e}:h=ih:color=0x00ff00:t=fill,drawbox=x={e}:y=0:w=iw-{2 * e}:h={e}:color=blue:t=fill,drawbox=x={e}:y=ih-{e}:w=iw-{2 * e}:h={e}:color=yellow:t=fill"
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=white:size=800x1000", "-vf", boxes, "-frames:v", "1", str(path)], check=True)
    return path


def frame(video: Path, at: float) -> bytes:
    out = subprocess.run(["ffmpeg", "-loglevel", "error", "-ss", f"{at:.2f}", "-i", str(video), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
    assert len(out) == cut.OUT_W * cut.OUT_H * 3, len(out)
    return out


def edges_seen(video: Path, at: float) -> set[str]:
    """Which of the four edge colours are on the middle row (left, right) or middle column (top, bottom)."""
    px = frame(video, at)
    w, h = cut.OUT_W, cut.OUT_H

    def at_xy(x: int, y: int) -> tuple[int, int, int]:
        i = (y * w + x) * 3
        return px[i], px[i + 1], px[i + 2]

    line = [at_xy(x, h // 2) for x in range(w)] + [at_xy(w // 2, y) for y in range(h)]
    kinds = {"red": lambda r, g, b: r > 180 and g < 70 and b < 70, "green": lambda r, g, b: g > 180 and r < 70 and b < 70,
             "blue": lambda r, g, b: b > 180 and r < 70 and g < 70, "yellow": lambda r, g, b: r > 180 and g > 180 and b < 70}
    return {name for name, is_it in kinds.items() if sum(1 for p in line if is_it(*p)) >= 8}


def drawn_over(video: Path, source: Path, at: float) -> float:
    """The share of pixels the render changed a lot: text, cards and logos, not encoder noise."""
    a, b = frame(video, at), frame(source, at)
    return sum(1 for i in range(0, len(a), 3 * 7) if abs(a[i] - b[i]) + abs(a[i + 1] - b[i + 1]) + abs(a[i + 2] - b[i + 2]) > 200) / len(range(0, len(a), 3 * 7))


class Words(unittest.TestCase):
    def test_only_a_plain_no_from_the_model_means_no_words(self) -> None:
        def sheet(*words: object) -> V.ShotSheet:
            return V.ShotSheet.from_json({"shots": [{"start": 0, "end": 5, **({} if w is None else {"words": w})} for w in words]}, "a", 5.0, [])

        self.assertFalse(V.has_words(sheet(False)))
        for unsure in (None, sheet(None), sheet(True), sheet(False, True), sheet("no")):
            self.assertTrue(V.has_words(unsure))

    def test_a_flyer_gets_no_send_this_to_line_either(self) -> None:
        rules = cut.CM.studio_rules({"studio_rules": {"cta_phrases": [CTA]}})
        pb = cut.PB.load({})
        m = cut.P.Plan("montage", None, [cut.P.Part("a", 0, 8, "after", "x")], hook="Saturday in the studio", caption="Doors open at ten.")
        self.assertIn("Send this", cut.CM.final_words(m, rules, pb, 1, False)["caption"])
        extra = cut.copy_extra(rules, pb, 5)
        self.assertEqual(extra["send_line_clips"], [1, 4])
        plans = [cut.P.Plan("montage", None, [cut.P.Part("a", 0, 8, "after", "x")], flyer=i == 1) for i in range(5)]
        self.assertEqual(json.loads(cut.P.copy_prompt(plans, None, extra=extra))["send_line_clips"], [4])


@unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg not installed")
class SavedSheet(unittest.TestCase):
    """A picture looked at before anyone was asked about its words is asked once, and only that."""

    def setUp(self) -> None:
        self.work = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.work, ignore_errors=True)
        self.video = self.work / "still.mp4"
        cut.photo_video(flyer(self.work / "flyer.png"), self.video)

    def see(self, saved: dict, answer: object, picture: bool = True) -> tuple["V.ShotSheet", int]:
        item = {"asset_id": "ast_f", "video": self.video, "duration": 5.5, "picture": picture}
        shot = {"start": 0, "end": 5.5, "what": "a picture", "state": "n/a", **saved}
        with mock.patch.object(V, "ask_vision", return_value=(answer, "free")) as ask:
            out = V.see_videos("k", [item], [], self.work, {"ast_f": {"source": "vision:test", "shots": [shot]}})
        return out["ast_f"], ask.call_count

    def test_an_older_wordless_picture_is_asked_once_and_the_answer_is_kept(self) -> None:
        sheet, asked = self.see({}, {"words": False})
        self.assertEqual((asked, [s.words for s in sheet.shots], sheet.to_json()["shots"][0]["words"]), (1, [False], False))
        self.assertEqual(sheet.shots[0].what, "a picture")  # nothing else about the saved look changes

    def test_no_answer_leaves_the_sheet_as_it_was(self) -> None:
        sheet, asked = self.see({}, None)
        self.assertEqual((asked, sheet.shots[0].words, V.has_words(sheet)), (1, None, True))

    def test_an_answered_sheet_and_a_video_are_not_asked(self) -> None:
        self.assertEqual(self.see({"words": True}, {"words": False})[1], 0)
        self.assertEqual(self.see({}, {"words": False}, picture=False)[1], 0)


class Flyer(unittest.TestCase):
    def setUp(self) -> None:
        self.work = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.work, True)
        self.picture = flyer(self.work / "flyer.png")

    def test_the_moving_photo_shows_the_whole_picture(self) -> None:
        cut.photo_video(self.picture, self.work / "whole.mp4")
        for at in (0.1, cut.PHOTO_SECONDS - 0.2):  # start and the end of the push in
            self.assertEqual(edges_seen(self.work / "whole.mp4", at), set(EDGES))
        cut.photo_video(self.picture, self.work / "fill.mp4", fill=True)  # a wordless photo fills the frame
        self.assertLess(len(edges_seen(self.work / "fill.mp4", 0.1)), 4)

    def test_the_held_last_picture_is_never_trimmed(self) -> None:
        # Wide enough that the fit is width-bound, where the push in used to trim the sides. Edges 22 px
        # wide on screen: thinner than what the 8% push takes off a picture that fills the frame (40 px).
        cut.still_clip(flyer(self.work / "thin.png", 16), self.work / "still.mp4", 2.0)
        self.assertEqual(edges_seen(self.work / "still.mp4", 1.9), set(EDGES))

    def render(self, words: bool) -> tuple[Path, Path]:
        norm = self.work / f"norm_{int(words)}.mp4"
        info = cut.photo_video(self.picture, norm, fill=not words)
        src = cut.Source(norm, info, cut.Transcript(engine="muted"), [], None, muted=True, words=words)
        m = cut.Moment("ast_f", "montage", 0.0, 5.0, [(0.0, 5.0)], hook="TEST HOOK OVER THE TOP")
        opts = L.look_options("clean", {"captions": "clean", "hook": "top_bold", "end_card": True})
        logo = self.work / "logo.png"  # a wide black logo: drawn with or without libass, so the check sees it
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:size=1000x200", "-frames:v", "1", str(logo)], check=True)
        brand = L.branding_from({"cta": CTA, "link": LINK, "handle": "teststudio", "logo_path": str(logo)}, self.work)
        r = cut.render_moment(m, src, opts, brand, self.work, f"c{int(words)}", False)
        return r.mp4, norm

    def test_nothing_is_drawn_over_a_flyer(self) -> None:
        out, norm = self.render(words=True)
        for at in (0.5, 4.6):  # the hook's time and the end card's time
            self.assertLess(drawn_over(out, norm, at), 0.01)
        self.assertEqual(edges_seen(out, 4.6), set(EDGES))
        out, norm = self.render(words=False)  # the same look does draw on a wordless photo
        self.assertGreater(drawn_over(out, norm, 4.6), 0.02)

    def dump(self, words: bool | None) -> tuple[dict, list[str]]:
        def download(_key: str, dest: Path) -> Path:
            shutil.copy(self.picture, dest)
            return dest

        asked: list[str] = []

        def ask(_key: str, payload: dict) -> str:
            asked.append(json.dumps(payload["messages"]))
            return json.dumps({"items": [{"n": 0, "hook": "Saturday starts early here", "hook_alt": "Bring one friend along", "caption": f"Bring a friend and a towel. {CTA}.", "hashtags": []}]})

        spec = {
            "dump_id": "dmp_test", "door": "new", "notes": "", "camera": "off", "output_prefix": "clips/dmp_test/", "llm_key": "TEST-not-a-key",
            "assets": [{"id": "ast_f", "r2_key": "raw/f", "allowed_platforms": ["tiktok"], "mime_type": "image/png"}],
            "shot_sheets": {"ast_f": {"source": "vision:test", "shots": [{"start": 0, "end": 5.5, "what": "a picture", "state": "n/a", **({} if words is None else {"words": words})}]}},
            "studio_rules": {"cta_phrases": [CTA], "cta_link": f"https://{LINK}", "bar": 0},
            "target_clips": {"min": 1, "max": 1}, "rotation": ["clean"], "looks": {"clean": {"captions": "clean", "hook": "top_bold"}},
            "music": [], "steer": {},
        }
        with mock.patch.object(cut, "ask_text", ask), mock.patch.dict("os.environ", {"OPENROUTER_API_KEY": ""}):
            out = cut.cut_dump(spec, self.work / f"w{words}", download, lambda *_: None, lambda *_: None, {"whisper": False, "mediapipe": False})
        return out, asked

    def test_an_upload_seen_before_the_question_is_asked_it_now(self) -> None:
        with mock.patch.object(cut.V, "ask_vision", return_value=({"words": False}, "free")):
            out, _asked = self.dump(words=None)
        self.assertTrue(out["clips"])
        self.assertTrue(all(LINK in c["caption"] for c in out["clips"]))  # a photo again, not a flyer
        self.assertIs(out["shot_sheets"]["ast_f"]["shots"][0]["words"], False)  # kept for next time

    def test_a_flyer_clip_carries_no_studio_call_to_action(self) -> None:
        out, asked = self.dump(words=True)
        self.assertTrue(out["clips"])
        self.assertTrue(any(FLAG in a for a in asked), "the writer was not told")
        for c in out["clips"]:
            # The job's writer pushed anyway ("Bring a friend", the studio's line): none of it ships.
            # The studio's words pass writes a flyer's words and checks them.
            self.assertTrue(c["words_pending"])
            self.assertEqual((c["caption"], c["hook_text"], c["hook_alt"], c["voice_script"]), ("", "", None, None))
        out, asked = self.dump(words=False)  # any other clip still gets the studio's line
        self.assertFalse(any(FLAG in a for a in asked))
        self.assertTrue(all(LINK in c["caption"] for c in out["clips"]) and out["clips"])

    def rerender(self, plain: bool) -> Path:
        def download(_key: str, dest: Path) -> Path:
            shutil.copy(self.picture, dest)
            return dest

        kept = self.work / f"again_{int(plain)}.mp4"

        def upload(path: Path, key: str, _ct: str) -> None:
            if key.endswith(".mp4"):
                shutil.copy(path, kept)

        spec = {
            "clip_id": "clp_t", "look_id": "clean", "look": {"captions": "clean", "hook": "top_bold"}, "parts": [{"src": "raw/f", "start": 0, "end": 4}],
            "cells": None, "voice": 0, "muted": True, "hook_text": "TEST HOOK", "text_beats": [], "branding": {}, "music": [], "asset_id": "ast_f",
            "plain_photos": ["raw/f"] if plain else [], "output_key": "clips/d/c-v2.mp4", "output_cover_key": "clips/d/c-v2.jpg", "final_photo_key": None,
        }
        cut.rerender_clip(spec, self.work / f"r{int(plain)}", download, upload, lambda *_: None, {"whisper": False, "mediapipe": False})
        return kept

    def test_a_re_render_crops_only_a_photo_the_model_called_wordless(self) -> None:
        self.assertEqual(edges_seen(self.rerender(plain=False), 2.0), set(EDGES))
        self.assertLess(len(edges_seen(self.rerender(plain=True), 2.0)), 4)

    def test_a_re_render_takes_each_part_from_its_own_upload(self) -> None:
        clips = {"raw/red": "red", "raw/blue": "blue"}
        for name in clips.values():
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", f"color=c={name}:size=360x640:rate=25:duration=6", "-c:v", "libx264", "-preset", "ultrafast", str(self.work / f"{name}.mp4")], check=True)

        def download(key: str, dest: Path) -> Path:
            shutil.copy(self.work / f"{clips[key]}.mp4", dest)
            return dest

        kept = self.work / "joined.mp4"

        def upload(path: Path, key: str, _ct: str) -> None:
            if key.endswith(".mp4"):
                shutil.copy(path, kept)

        spec = {
            "clip_id": "clp_j", "look_id": "clean", "look": {}, "parts": [{"src": "raw/red", "start": 0, "end": 3}, {"src": "raw/blue", "start": 2, "end": 5}],
            "cells": None, "voice": 0, "muted": True, "hook_text": "", "text_beats": [], "branding": {}, "music": [], "asset_id": "ast_r",
            "output_key": "clips/d/j-v2.mp4", "output_cover_key": "clips/d/j-v2.jpg", "final_photo_key": None,
        }
        cut.rerender_clip(spec, self.work / "j", download, upload, lambda *_: None, {"whisper": False, "mediapipe": False})
        mid = (cut.OUT_H // 2 * cut.OUT_W + cut.OUT_W // 2) * 3
        first, last = frame(kept, 1.0), frame(kept, 4.5)
        self.assertGreater(first[mid], first[mid + 2])  # red first
        self.assertGreater(last[mid + 2], last[mid])  # then blue


if __name__ == "__main__":
    unittest.main()
