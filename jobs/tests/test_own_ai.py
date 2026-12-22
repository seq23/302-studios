"""A client's own Claude / OpenAI / Gemini API key (owner's word 22 Dec 2026: "clients can sign in with their
own claude or openai or gemini if they want"): the job asks that provider first on its cheapest capable model
(shared/models.json `own`), and when the key fails 302's lanes answer and the Worker is told why. 302's paid
OpenRouter model goes first only when the spec says 302's own key runs the job. Never a key in a log or message."""
from __future__ import annotations

import io
import json
import sys
import unittest
import urllib.error
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import ai as A  # noqa: E402
import common as C  # noqa: E402

KEY = "sk-ant-api03-theirtheirtheirtheir"


def http(code: int, body: str = "") -> urllib.error.HTTPError:
    return urllib.error.HTTPError("u", code, "x", {}, io.BytesIO(body.encode()))


def payload_for(model: str) -> dict:
    return {
        "model": model,
        "max_tokens": 300,
        "response_format": {"type": "json_object"},
        "messages": [
            {"role": "system", "content": "be brief"},
            {"role": "user", "content": [{"type": "text", "text": "look"}, {"type": "image_url", "image_url": {"url": "data:image/png;base64,QUJD"}}]},
        ],
    }


class OwnAiTest(unittest.TestCase):
    def setUp(self) -> None:
        A.reset()
        self.saved = dict(C.AI_MODELS)
        self.sleep = A.time.sleep
        A.time.sleep = lambda *_: None
        C.set_ai_models({"own_ai": {"provider": "anthropic", "key": KEY}})

    def tearDown(self) -> None:
        A.time.sleep = self.sleep
        C.AI_MODELS.clear()
        C.AI_MODELS.update(self.saved)
        A.reset()

    def test_the_spec_sets_an_own_key_only_for_a_real_provider_and_key(self):
        self.assertEqual(C.AI_MODELS["own"]["provider"], "anthropic")
        for bad in ({"provider": "evil", "key": KEY}, {"provider": "openai", "key": " "}, {"provider": "openai"}, "x", None):
            C.set_ai_models({"own_ai": bad})
            self.assertIsNone(C.AI_MODELS["own"], bad)
        C.set_ai_models({})  # a demo spec carries none
        self.assertIsNone(C.AI_MODELS["own"])

    def test_the_request_is_each_providers_cheapest_model_in_its_current_shape(self):
        for provider in ("anthropic", "openai", "gemini"):
            url, headers, body = A.own_request(provider, payload_for("x"))
            cfg = A.MODELS["own"][provider]
            self.assertEqual((url, body["model"]), (cfg["url"], cfg["model"]))
            self.assertNotIn("response_format", body)
            self.assertIn("only one JSON object", json.dumps(body))
            self.assertNotIn(KEY, json.dumps([headers, body]))
        _, _, anth = A.own_request("anthropic", payload_for("x"))
        self.assertEqual(anth["system"].split("\n")[0], "be brief")
        image = [b for b in anth["messages"][0]["content"] if b["type"] == "image"][0]
        self.assertEqual(image["source"], {"type": "base64", "media_type": "image/png", "data": "QUJD"})
        _, _, oa = A.own_request("openai", payload_for("x"))
        self.assertEqual((oa["max_completion_tokens"], oa["reasoning_effort"]), (300, "none"))

    def test_an_answer_from_the_clients_key_is_used_and_no_other_lane_is_asked(self):
        seen = []

        def call(provider, key, payload, timeout=0):
            seen.append((provider, key, payload["model"]))
            return '{"a":1}'

        orx = []
        out = A.ask_own(payload_for, "text", call=call)
        self.assertEqual(out, ('{"a":1}', f"anthropic:{A.MODELS['own']['anthropic']['model']}"))
        self.assertEqual(seen, [("anthropic", KEY, A.MODELS["own"]["anthropic"]["model"])])
        self.assertEqual(orx, [])

    def test_a_wrong_or_out_of_credit_key_reports_why_without_the_key_and_302s_lanes_answer(self):
        reports = []
        seen = []

        def bad(provider, key, payload, timeout=0):
            raise http(402, json.dumps({"error": {"message": f"credit balance too low for {KEY}"}}))

        self.assertEqual(A.ask_own(payload_for, "text", call=bad, report=lambda *a: reports.append(a)), (None, ""))
        self.assertEqual(len(reports), 1)
        provider, ok, message = reports[0]
        self.assertEqual((provider, ok), ("anthropic", False))
        self.assertIn("out of credit", message)
        self.assertNotIn(KEY, message)
        self.assertNotIn("sk-ant", message)
        # The lane is off for the rest of the job: one report, not one per call.
        self.assertEqual(A.ask_own(payload_for, "text", call=bad, report=lambda *a: reports.append(a)), (None, ""))
        self.assertEqual(len(reports), 1)
        # ask_openrouter carries on to 302's OpenRouter with the answer, never a silent failure.
        A.reset()

        def orask(key, body, **_k):
            seen.append(key)
            return '{"or":1}', {}

        C.set_ai_models({"own_ai": {"provider": "anthropic", "key": KEY}})
        real, A.own_content = A.own_content, bad
        real_report, C.report_own_ai = C.report_own_ai, lambda *a: reports.append(a)
        A.report_own_ai = C.report_own_ai
        try:
            out = A.ask_openrouter("sk-or-302", payload_for, [], "text", ask=orask)
        finally:
            A.own_content = real
            C.report_own_ai = real_report
            A.report_own_ai = real_report
        self.assertEqual(out[0], '{"or":1}')
        self.assertEqual(seen, ["sk-or-302"])

    def test_a_key_that_answers_with_no_usable_json_is_not_blamed(self):
        reports = []
        out = A.ask_own(payload_for, "text", call=lambda *a, **k: "no json here", report=lambda *a: reports.append(a))
        self.assertEqual(out, (None, ""))
        self.assertEqual(reports, [])
        self.assertFalse(A.STATE["own_out"])

    def test_a_key_that_works_again_clears_the_red_card_once(self):
        C.set_ai_models({"own_ai": {"provider": "openai", "key": KEY, "failed": True}})
        reports = []
        ok = lambda *a, **k: '{"a":1}'  # noqa: E731
        A.ask_own(payload_for, "text", call=ok, report=lambda *a: reports.append(a))
        A.ask_own(payload_for, "text", call=ok, report=lambda *a: reports.append(a))
        self.assertEqual(reports, [("openai", True, "")])

    def test_no_own_key_means_the_lane_is_never_touched(self):
        C.set_ai_models({})
        called = []
        self.assertEqual(A.ask_own(payload_for, "text", call=lambda *a, **k: called.append(1)), (None, ""))
        self.assertEqual(called, [])

    def test_the_key_is_never_written_to_a_log(self):
        lines = []
        real = A.log
        A.log = lambda *a, **k: lines.append((a, k))
        try:
            A.ask_own(payload_for, "text", call=lambda *a, **k: (_ for _ in ()).throw(http(401, f"bad {KEY}")), report=lambda *a: None)
            A.ask_own(payload_for, "text", call=lambda *a, **k: '{"a":1}', report=lambda *a: None)
        finally:
            A.log = real
        self.assertTrue(lines)
        self.assertNotIn("theirtheir", json.dumps(lines, default=str))

    def test_redact_blanks_the_exact_key_and_anything_key_shaped(self):
        out = C.redact(f"x {KEY} sk-abcdefgh12345 AIzaSyAbcdefghijklmnopqr", KEY)
        for needle in (KEY, "sk-abcdefgh", "AIzaSy"):
            self.assertNotIn(needle, out)


class PaidModelTest(unittest.TestCase):
    def setUp(self) -> None:
        self.saved = dict(C.AI_MODELS)

    def tearDown(self) -> None:
        C.AI_MODELS.clear()
        C.AI_MODELS.update(self.saved)

    def test_302s_paid_model_goes_first_only_when_the_spec_says_302s_key_runs_the_job(self):
        paid = A.MODELS["paid"]["words"][0]
        C.set_ai_models({"ai_models": {"paid": True}})
        self.assertEqual(A.models_for("text")[0], paid)
        self.assertEqual(A.models_for("text")[1:], A.MODELS["openrouter"]["words"])  # the free chain stays behind it
        for spec in ({"ai_models": {"paid": False}}, {"ai_models": {}}, {}):  # her own pasted key, the demo, no word at all
            C.set_ai_models(spec)
            self.assertNotIn(paid, A.models_for("text"), spec)
            self.assertEqual(A.models_for("text"), A.MODELS["openrouter"]["words"])

    def test_redact_blanks_a_key_that_is_not_vendor_shaped(self):
        odd = "plain-secret-token-9f8e7d"  # no sk- or AIza prefix: only the exact-key rule can catch it
        out = C.redact(f"the provider said {odd} was refused", odd)
        self.assertNotIn(odd, out)


if __name__ == "__main__":
    unittest.main()
