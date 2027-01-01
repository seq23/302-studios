"""A failed save is retried from the finished file, never by cutting again (1 Jan 2027: a studio's
storage joined a clip's pieces and then refused the size check, so the save read as failed)."""

import http.server
import json
import socket
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import common as C  # noqa: E402

FILE = b"0123456789" * 3


class Worker:
    """The job routes. join/part/whole are the status each one answers (a list: one per try, the last
    one repeating). 0 hangs up without reading the file, as a refusal before the body looks to the sender."""

    def __init__(self, join: int | list[int] = 200, part: int | list[int] = 200, whole: int = 200) -> None:
        self.calls: list[str] = []
        self.whole_body = b""
        outer = self

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a) -> None:  # noqa: D102
                pass

            def answer(self, status: int, body: dict) -> None:
                self.send_response(status)
                self.end_headers()
                self.wfile.write(json.dumps(body).encode())

            def do_POST(self) -> None:  # noqa: N802
                self.rfile.read(int(self.headers["Content-Length"]))
                name = self.path.rsplit("/", 1)[1]
                plan = join if isinstance(join, list) else [join]
                status = plan[min(outer.calls.count("complete"), len(plan) - 1)]
                outer.calls.append(name)
                if name == "complete" and status == 0:
                    self.close_connection = True
                    self.connection.shutdown(socket.SHUT_RDWR)
                    return None
                if name == "start":
                    return self.answer(200, {"uploadId": "u1", "partSize": 10})
                self.answer(status if name == "complete" else 200, {})

            def do_PUT(self) -> None:  # noqa: N802
                is_whole = "/output/whole?" in self.path
                name = "whole" if is_whole else "part"
                plan = whole if is_whole else part
                plan = plan if isinstance(plan, list) else [plan]
                status = plan[min(outer.calls.count(name), len(plan) - 1)]
                outer.calls.append(name)
                if status == 0:
                    self.close_connection = True
                    self.connection.shutdown(socket.SHUT_RDWR)
                    return None
                body = self.rfile.read(int(self.headers["Content-Length"]))
                if is_whole:
                    outer.whole_body = body
                    return self.answer(status, {})
                return self.answer(status, {"partNumber": 1, "etag": "e"})

        self.http = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=self.http.serve_forever, daemon=True).start()
        self.job = C.Job(id="job_1", nonce="n", worker_url=f"http://127.0.0.1:{self.http.server_address[1]}", secret="s", run_id="r")

    def close(self) -> None:
        self.http.shutdown()
        self.http.server_close()


class ClipSave(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.src = Path(self.dir.name) / "clip.mp4"
        self.src.write_bytes(FILE)
        sleep = mock.patch.object(C.time, "sleep")
        sleep.start()
        self.addCleanup(sleep.stop)
        self.addCleanup(self.dir.cleanup)

    def save(self, worker: Worker) -> None:
        self.addCleanup(worker.close)
        worker.job.upload_output(self.src, "clips/dmp_a/1.mp4", "video/mp4")

    def test_join_refused_sends_the_same_file_in_one_piece(self) -> None:
        w = Worker(join=502)
        self.save(w)
        self.assertEqual(w.whole_body, FILE)
        self.assertEqual(w.calls.count("whole"), 1)

    def test_a_piece_refused_does_the_same(self) -> None:
        w = Worker(part=502)
        self.save(w)
        self.assertEqual(w.whole_body, FILE)

    def test_a_working_join_never_sends_it_twice(self) -> None:
        w = Worker()
        self.save(w)
        self.assertNotIn("whole", w.calls)

    def test_storage_refusing_both_ways_is_named_as_storage(self) -> None:
        with self.assertRaises(C.SaveFailed):
            self.save(Worker(join=502, whole=502))

    def test_a_refusal_before_the_file_is_read_is_still_named_as_storage(self) -> None:
        with self.assertRaises(C.SaveFailed):
            self.save(Worker(join=502, whole=0))

    def test_a_dropped_piece_after_a_refused_one_is_still_named_as_storage(self) -> None:
        with self.assertRaises(C.SaveFailed):
            self.save(Worker(part=[502, 0], whole=0))

    def test_a_dropped_join_after_a_refused_one_is_still_named_as_storage(self) -> None:
        with self.assertRaises(C.SaveFailed):
            self.save(Worker(join=[502, 0], whole=0))

    def test_a_server_that_only_hangs_up_is_not_blamed_on_storage(self) -> None:
        with self.assertRaises(C.UploadFailed):
            self.save(Worker(part=0, whole=0))

    def test_a_server_that_is_down_is_not_blamed_on_storage(self) -> None:
        with self.assertRaises(C.WorkerUnreachable):
            self.save(Worker(join=503, whole=503))

    def test_a_clip_over_64_mb_is_still_sent_in_one_piece(self) -> None:
        big = bytes(65 * 1024 * 1024)
        self.src.write_bytes(big)
        w = Worker(join=502)
        with mock.patch.object(w.job, "_upload_parts", side_effect=C.UploadFailed("x")):
            self.save(w)
        self.assertEqual(w.calls, ["whole"])
        self.assertEqual(len(w.whole_body), len(big))

    def test_too_big_for_one_piece_is_not_sent(self) -> None:
        w = Worker(join=502)
        with mock.patch.object(C, "WHOLE_SAVE_MAX", len(FILE) - 1), self.assertRaises(C.SaveFailed):
            self.save(w)
        self.assertNotIn("whole", w.calls)


if __name__ == "__main__":
    unittest.main()
