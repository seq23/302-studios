"""A flyer in a photo post is shown whole (jobs/photopack.py): never cropped, never animated by a
model. A picture is a flyer unless a model plainly says it carries no words (jobs/see.py
picture_has_words), asked on free models only.
Run: python3 -m unittest discover -s jobs/tests
"""
from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import ai as A  # noqa: E402
import photopack  # noqa: E402
import see  # noqa: E402

FFMPEG = shutil.which("ffmpeg")
try:
    import PIL  # noqa: F401
    HAVE_PIL = True
except ImportError:
    HAVE_PIL = False

RED, BLUE = (230, 20, 20), (20, 20, 230)


class IsItAFlyer(unittest.TestCase):
    def ask(self, answer=None, error=None) -> tuple[bool, list]:
        seen: list = []

        def fake(*a, **k):
            seen.append((A.AI_MODELS.get("paid"), A.AI_MODELS.get("own")))
            if error:
                raise error
            return answer, "m"

        with mock.patch.object(see, "ask_vision", side_effect=fake), mock.patch.dict(A.AI_MODELS, {"paid": True, "own": {"provider": "x", "key": "k"}}):
            got = see.picture_has_words("k", Path("x.jpg"))
            self.assertEqual((A.AI_MODELS["paid"], A.AI_MODELS["own"]), (True, {"provider": "x", "key": "k"}))
        return got, seen

    def test_only_a_plain_no_is_a_photo(self) -> None:
        self.assertFalse(self.ask({"words": False})[0])
        for unsure in ({"words": True}, {}, None, {"words": "false"}):
            self.assertTrue(self.ask(unsure)[0], unsure)
        self.assertTrue(self.ask(error=RuntimeError("down"))[0])

    def test_only_a_plain_yes_is_a_flyer(self) -> None:
        def flyer(answer) -> bool:
            with mock.patch.object(see, "ask_vision", return_value=(answer, "m")):
                return see.picture_read("k", Path("x.jpg"))[1]

        self.assertTrue(flyer({"words": True, "flyer": True}))
        for other in ({"words": True}, {"words": True, "flyer": False}, {"words": True, "flyer": "true"}, {"flyer": True}, None):
            self.assertFalse(flyer(other), other)

    def test_asked_on_free_models_only(self) -> None:
        self.assertEqual(self.ask({"words": False})[1], [(False, None)])


@unittest.skipUnless(HAVE_PIL and FFMPEG, "needs pillow and ffmpeg")
class ShownWhole(unittest.TestCase):
    """A tall flyer with a red band along the top and a blue one along the bottom: both must still
    be there in every piece the pack makes."""

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.work = Path(self.tmp.name)
        from PIL import Image

        img = Image.new("RGB", (600, 1500), (250, 250, 250))
        img.paste(RED, (0, 0, 600, 60))
        img.paste(BLUE, (0, 1440, 600, 1500))
        self.src = self.work / "flyer.png"
        img.save(self.src)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def bands(self, path: Path) -> tuple[bool, bool]:
        """(the sharp red band, the sharp blue band) are on the middle column of this picture."""
        from PIL import Image

        img = Image.open(path).convert("RGB")
        column = [img.getpixel((img.width // 2, y)) for y in range(img.height)]
        near = lambda want: sum(all(abs(a - b) < 45 for a, b in zip(px, want)) for px in column) > 15
        return near(RED), near(BLUE)

    def last_frame(self, video: Path) -> Path:
        out = self.work / f"{video.stem}-last.png"
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-sseof", "-0.2", "-i", str(video), "-update", "1", "-frames:v", "1", str(out)], check=True)
        return out

    def test_a_flyer_is_whole_in_the_set_the_reel_and_the_before_after(self) -> None:
        photos = [(self.src, "before"), (self.src, "after")]
        with mock.patch.object(photopack, "realistic_clip", side_effect=AssertionError("a model would move the words")):
            made = photopack.make_pack(photos, self.work, False, True, "hf-token", lambda p: (True, True))
        self.assertTrue(made["flyer"])
        for picture in [*made["carousel"], made["reel_cover"], made["before_after_cover"], self.last_frame(made["reel"]), self.last_frame(made["before_after"])]:
            self.assertEqual(self.bands(picture), (True, True), picture.name)

    def numbered(self, answer: tuple, show: bool) -> tuple[bool, bool]:
        """The red band reads as a number and the blue one as a face; a blur paints it black."""
        paint = lambda img, box, radius: img.paste((0, 0, 0), box)
        with mock.patch.object(photopack, "find_numbers", return_value=[(0, 0, 600, 60)]), mock.patch.object(photopack, "find_faces", return_value=[(0, 1440, 600, 1500)]), mock.patch.object(photopack, "_blur_box", paint):
            made = photopack.make_pack([(self.src, "main")], self.work, False, False, None, lambda p: answer, show)
        return self.bands(made["carousel"][0])

    def test_a_flyer_keeps_its_numbers_and_still_loses_faces(self) -> None:
        self.assertEqual(self.numbered((True, True), True), (True, False))

    def test_numbers_stay_blurred_when_unsure_or_the_studio_hides_addresses(self) -> None:
        self.assertEqual(self.numbered((None, False), True), (False, False))
        self.assertEqual(self.numbered((True, True), False), (False, False))

    def test_a_screenshot_stays_blurred(self) -> None:
        """Words to read, so kept whole, but not a flyer: someone's number in it stays hidden."""
        self.assertEqual(self.numbered((True, False), True), (False, False))

    def test_a_plain_photo_still_fills_the_frame(self) -> None:
        made = photopack.make_pack([(self.src, "main")], self.work, False, False, None, lambda p: (False, False))
        self.assertFalse(made["flyer"])
        self.assertEqual(self.bands(made["carousel"][0]), (False, False))


if __name__ == "__main__":
    unittest.main()
