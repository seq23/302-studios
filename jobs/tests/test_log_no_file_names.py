"""302's repo is public, so its job logs are too: log() never prints a client's file name or path,
even a short one with no spaces (her ruling 22 Dec 2026). Short enums, numbers and model ids still print."""
import io
import json
import sys
import unittest
from contextlib import redirect_stdout
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import common  # noqa: E402


def logged(**fields):
    buf = io.StringIO()
    with redirect_stdout(buf):
        common.log("t", **fields)
    return json.loads(buf.getvalue())


class LogNoFileNames(unittest.TestCase):
    def test_file_names_and_paths_are_redacted(self):
        for v in ["MyWedding.mp4", "Surprise.MOV", "IMG_2041.HEIC", "dumps/d_1/raw/a.mp4", "voice.m4a", "brief.pdf", "notes.txt"]:
            self.assertEqual(logged(name=v)["name"], "[redacted]", v)

    def test_enums_numbers_models_and_code_places_still_print(self):
        self.assertEqual(logged(c="bold_hook/karaoke=0.032")["c"], "bold_hook/karaoke=0.032")
        out = logged(why="keep", door="new", n=3, ok=True, model="mistral-small-3.2", provider="openrouter", where="cut.py:412", ratio="0.032")
        self.assertEqual(out["why"], "keep")
        self.assertEqual(out["model"], "mistral-small-3.2")
        self.assertEqual(out["where"], "cut.py:412")
        self.assertEqual(out["n"], 3)
        self.assertEqual(out["ratio"], "0.032")


if __name__ == "__main__":
    unittest.main()
