import contextlib
import io
import json
import os
import tempfile
import threading
import unittest
from unittest import mock
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import benchmark_runner as bench

FIXTURES = Path(__file__).parent / "benchmark_fixtures"
LABELS = FIXTURES / "labels.jsonl"
QUESTIONS = Path(__file__).parent / "router-questions.json"
REPOSITORY = Path(__file__).resolve().parent.parent
SPEC = REPOSITORY / "docs" / "specs" / "cross-backend-routing.md"
# Shared with the core's cutPrompt (packages/core/test/prompt-cut.test.ts).
CUT_FIXTURE = REPOSITORY / "packages" / "core" / "test" / "fixtures" / "prompt-cut.json"
SPEC_TEXT = {
    "difficulty": {
        "instructions": "How difficult is this task for an experienced software engineer?",
        "options": [
            ("routine", "Routine: a lookup, a one-line edit, a commit message, or a short mechanical change"),
            ("ordinary", "Ordinary: a normal feature, a fix with a clear cause, or reviewing a diff"),
            ("hard", "Hard: a subtle or intermittent bug, a broad migration, or open-ended design work"),
        ],
    },
    "deliverable": {
        "instructions": "What will this task produce?",
        "options": [
            (False, "A change to source code or configuration files"),
            (False, "A diagnosis, an explanation, or an answer to a question"),
            (True, "A document written for people to read, such as a README, guide or announcement"),
        ],
    },
}


class Oracle:
    """Knows the gold labels, answers them regardless of option order, and reports 0.9 confidence."""

    name = "oracle"

    def __init__(self, records):
        self.gold = {record["prompt"]: record for record in records}

    def ask(self, prompt, question, descriptions):
        value_of = {description: value for value, description in question.options}
        wanted = self.gold[prompt][question.field]
        index = next(i for i, description in enumerate(descriptions) if value_of[description] == wanted)
        return bench.Answer(index, 0.9, 0.0)


class FixtureReport(unittest.TestCase):
    def setUp(self):
        self.records = bench.load_labels(LABELS)
        self.questions = bench.load_questions(QUESTIONS)

    def test_position_fake_has_known_report(self):
        report = bench.run(self.records, self.questions, bench.FakePosition(), 1, LABELS.name)
        difficulty = report["questions"]["difficulty"]
        # Always "routine" (option 1): right on f1 and f2; within one on f3 and f4; two hard tasks under-routed.
        self.assertEqual(difficulty["exact"], 0.3333)
        self.assertEqual(difficulty["within_one"], 0.6667)
        # f3, f4: gap 1 under-routed (2 each); f5, f6: gap 2 under-routed (4 each); mean over six.
        self.assertEqual(difficulty["penalty_mean"], 2.0)
        self.assertEqual(difficulty["under_routed"], 0.6667)
        self.assertEqual(difficulty["hardest_under_routed"], {"items": 2, "under_routed": 2})
        self.assertIsNone(difficulty["calibration"])
        # Deliverable is nominal: always option 1 (false) is right on f1, f2, f4 and f5.
        deliverable = report["questions"]["deliverable"]
        self.assertEqual(deliverable["exact"], 0.6667)
        self.assertIsNone(deliverable["within_one"])
        self.assertIsNone(deliverable["penalty_mean"])
        self.assertEqual(report["labels"], {"file": "labels.jsonl", "records": 6, "frozen": 6, "self_labelled": 6})
        self.assertEqual(report["speed"]["decisions"], 6)

    def test_position_fake_is_flagged_unstable(self):
        report = bench.run(self.records, self.questions, bench.FakePosition(), 1, LABELS.name)
        for qid in ("difficulty", "deliverable"):
            stability = report["questions"][qid]["stability"]
            self.assertEqual(stability["verdict"], "UNSTABLE", qid)
            self.assertLess(stability["same_answer"], bench.STABLE_AT)
            self.assertEqual(stability["comparable"], 6)

    def test_oracle_is_perfect_stable_and_calibrated(self):
        report = bench.run(self.records, self.questions, Oracle(self.records), 1, LABELS.name)
        difficulty = report["questions"]["difficulty"]
        self.assertEqual(difficulty["exact"], 1.0)
        self.assertEqual(difficulty["within_one"], 1.0)
        self.assertEqual(difficulty["penalty_mean"], 0.0)
        self.assertEqual(difficulty["under_routed"], 0.0)
        self.assertEqual(difficulty["stability"]["verdict"], "stable")
        self.assertEqual(difficulty["stability"]["same_answer"], 1.0)
        calibration = difficulty["calibration"]
        self.assertEqual(calibration["items"], 6)
        self.assertEqual(calibration["expected_error"], 0.1)
        filled = [row for row in calibration["bins"] if row["items"]]
        self.assertEqual(filled, [{"bin": "0.8-1.0", "items": 6, "mean_confidence": 0.9, "accuracy": 1.0}])

    def test_seeded_runs_repeat(self):
        first = bench.run(self.records, self.questions, bench.FakeRandom(7), 7, LABELS.name)
        second = bench.run(self.records, self.questions, bench.FakeRandom(7), 7, LABELS.name)
        # Wall-clock speed and the machine's load are the only fields allowed to differ between runs.
        for report in (first, second):
            report.pop("speed")
            report.pop("environment")
        self.assertEqual(first, second)

    def test_permutation_depends_only_on_its_inputs(self):
        self.assertEqual(bench.permutation(3, "f1", "difficulty", 3), bench.permutation(3, "f1", "difficulty", 3))
        self.assertEqual(sorted(bench.permutation(3, "f1", "difficulty", 3)), [0, 1, 2])

    def test_cli_prints_one_report(self):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            code = bench.main(["--labels", str(LABELS), "--questions", str(QUESTIONS), "--classifier", "fake-position"])
        self.assertEqual(code, 0)
        text = output.getvalue()
        self.assertIn("question difficulty", text)
        self.assertIn("exact:               0.333", text)
        self.assertIn("UNSTABLE", text)
        self.assertEqual(text.count("speed (wall clock"), 1)


class Timed:
    """Answers the first option; the timed ask of each of the two questions takes half the prompt's time."""

    name = "timed"

    def __init__(self, ms_by_prompt):
        self.ms_by_prompt = ms_by_prompt

    def ask(self, prompt, question, descriptions):
        return bench.Answer(0, None, self.ms_by_prompt[prompt] / 2)


def load_of(*values):
    """A fake getloadavg: each call returns the next 1-minute figure."""
    remaining = list(values)
    return lambda: (remaining.pop(0), 0.0, 0.0)


def unavailable():
    raise OSError("no load average")


class SpeedReport(unittest.TestCase):
    def setUp(self):
        self.records = bench.load_labels(LABELS)
        self.questions = bench.load_questions(QUESTIONS)

    def run_with(self, load_avg, classifier=None, cpus=lambda: 8):
        return bench.run(self.records, self.questions, classifier or bench.FakePosition(), 1, LABELS.name,
                         load_avg, cpus)

    def test_environment_carries_the_injected_load(self):
        env = self.run_with(load_of(0.8, 1.1))["environment"]
        self.assertEqual(env["load_avg_1m_start"], 0.8)
        self.assertEqual(env["load_avg_1m_end"], 1.1)
        self.assertEqual(env["cpu_count"], 8)

    def test_load_warning_is_above_half_the_cores(self):
        half = 8 / 2
        self.assertFalse(self.run_with(load_of(half, half - 0.1))["environment"]["load_warning"])
        self.assertTrue(self.run_with(load_of(half + 0.1, 0.0))["environment"]["load_warning"])
        self.assertTrue(self.run_with(load_of(0.0, half + 0.1))["environment"]["load_warning"])

    def test_affinity_smaller_than_cpu_count_wins(self):
        self.assertEqual(bench.usable_cpus(affinity=lambda pid: {0, 1}, count=lambda: 24), 2)

    def test_without_affinity_cpu_count_is_used(self):
        self.assertEqual(bench.usable_cpus(affinity=None, count=lambda: 24), 24)

    def test_load_warning_uses_the_usable_cpu_count(self):
        # Load 3 is under half of 24 cores but over half of the 4 the process may use.
        self.assertFalse(self.run_with(load_of(3.0, 3.0), cpus=lambda: 24)["environment"]["load_warning"])
        env = self.run_with(load_of(3.0, 3.0), cpus=lambda: 4)["environment"]
        self.assertTrue(env["load_warning"])
        self.assertEqual(env["cpu_count"], 4)

    def test_unavailable_load_is_null_without_a_warning(self):
        for load_avg in (unavailable, None):
            env = self.run_with(load_avg)["environment"]
            self.assertIsNone(env["load_avg_1m_start"])
            self.assertIsNone(env["load_avg_1m_end"])
            self.assertFalse(env["load_warning"])

    def test_load_is_read_before_the_first_request_and_after_the_last(self):
        events = []

        class Spy(bench.FakePosition):
            def ask(self, *args):
                events.append("ask")
                return super().ask(*args)

        def load():
            events.append("load")
            return (0.0, 0.0, 0.0)

        self.run_with(load, Spy())
        self.assertEqual(events[0], "load")
        self.assertEqual(events[-1], "load")
        self.assertEqual(events.count("load"), 2)

    def test_speed_splits_by_position_from_known_times(self):
        # Each decision is two questions; f1,f3,f5 are first, f2,f4,f6 later.
        ms = {"f1": 10.0, "f2": 100.0, "f3": 30.0, "f4": 300.0, "f5": 20.0, "f6": 200.0}
        by_prompt = {record["prompt"]: ms[record["id"]] for record in self.records}
        speed = self.run_with(load_of(0, 0), Timed(by_prompt))["speed"]
        self.assertEqual(speed["decisions"], 6)
        self.assertEqual(speed["by_position"], {
            "first": {"n": 3, "median_ms": 20.0, "p95_ms": 30.0},
            "later": {"n": 3, "median_ms": 200.0, "p95_ms": 300.0},
        })

    def test_a_position_with_no_records_is_omitted(self):
        speed = bench.speed({"a": 1.0, "b": 3.0}, {"a": "first", "b": "first"})
        self.assertEqual(list(speed["by_position"]), ["first"])

    def report_with_later(self, later, first):
        decision_ms = {f"l{i}": 1.0 for i in range(later)} | {f"f{i}": 1.0 for i in range(first)}
        positions = {key: "later" if key.startswith("l") else "first" for key in decision_ms}
        report = self.run_with(load_of(0, 0))
        report["speed"] = bench.speed(decision_ms, positions)
        return bench.format_text(report)

    def test_later_heavy_sample_warns_above_a_quarter(self):
        text = self.report_with_later(later=26, first=74)
        self.assertIn("WARNING: speed sample is 26% later prompts; model-match classifies only first prompts", text)
        self.assertNotIn("later prompts;", self.report_with_later(later=25, first=75))

    def test_no_later_warning_without_both_positions(self):
        self.assertNotIn("later prompts;", self.report_with_later(later=10, first=0))

    def test_text_shows_environment_and_position_lines(self):
        report = self.run_with(load_of(0.8, 1.1))
        text = bench.format_text(report)
        self.assertIn(f"load 1m: 0.8 -> 1.1 on 8 cores", text)
        self.assertIn("  first prompts: 3 decisions, median", text)
        self.assertIn("  later prompts: 3 decisions, median", text)
        self.assertNotIn("inflated by machine load", text)
        busy = bench.format_text(self.run_with(load_of(1000.0, 1000.0)))
        self.assertIn("WARNING: speed figures are inflated by machine load", busy)

    def test_json_output_carries_the_new_fields(self):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            bench.main(["--labels", str(LABELS), "--questions", str(QUESTIONS), "--classifier", "fake-position",
                        "--format", "json"])
        report = json.loads(output.getvalue())
        self.assertEqual(
            set(report["environment"]), {"load_avg_1m_start", "load_avg_1m_end", "cpu_count", "load_warning"})
        self.assertEqual(set(report["speed"]["by_position"]), {"first", "later"})
        self.assertEqual(report["speed"]["by_position"]["first"]["n"], 3)


class InputRejection(unittest.TestCase):
    def write(self, lines):
        handle = tempfile.NamedTemporaryFile("w", suffix=".jsonl", delete=False, encoding="utf-8")
        handle.write("\n".join(lines))
        handle.close()
        return Path(handle.name)

    def test_bad_difficulty_names_line_not_prompt(self):
        good = json.loads(LABELS.read_text(encoding="utf-8").splitlines()[0])
        bad = dict(good, id="bad", difficulty="medium", prompt="a secret prompt")
        path = self.write([json.dumps(good), json.dumps(bad)])
        with self.assertRaises(bench.BenchmarkError) as context:
            bench.load_labels(path)
        self.assertIn(":2:", str(context.exception))
        self.assertNotIn("secret prompt", str(context.exception))

    def test_missing_field_and_duplicate_id_rejected(self):
        good = json.loads(LABELS.read_text(encoding="utf-8").splitlines()[0])
        missing = {key: value for key, value in good.items() if key != "frozen"}
        with self.assertRaises(bench.BenchmarkError):
            bench.load_labels(self.write([json.dumps(missing)]))
        with self.assertRaises(bench.BenchmarkError):
            bench.load_labels(self.write([json.dumps(good), json.dumps(good)]))

    def test_unknown_label_value_is_rejected_at_scoring(self):
        records = bench.load_labels(LABELS)
        records[0] = dict(records[0], deliverable="essay")
        questions = bench.load_questions(QUESTIONS)
        with self.assertRaises(bench.BenchmarkError):
            bench.evaluate(records, questions, bench.FakePosition(), 1)

    def test_deliverable_label_must_be_boolean(self):
        good = json.loads(LABELS.read_text(encoding="utf-8").splitlines()[0])
        with self.assertRaises(bench.BenchmarkError):
            bench.load_labels(self.write([json.dumps(dict(good, deliverable="document"))]))

    def test_questions_match_the_spec_wording(self):
        questions = {question.id: question for question in bench.load_questions(QUESTIONS)}
        self.assertEqual(set(questions), set(SPEC_TEXT))
        for qid, expected in SPEC_TEXT.items():
            self.assertEqual(questions[qid].instructions, expected["instructions"], qid)
            self.assertEqual(list(questions[qid].options), expected["options"], qid)
        spec = SPEC.read_text(encoding="utf-8")
        for question in questions.values():
            for text in [question.instructions, *question.descriptions]:
                self.assertIn(f"`{text}`", spec)
        self.assertTrue(questions["difficulty"].ordinal)
        self.assertFalse(questions["deliverable"].ordinal)

    def test_remote_d3_endpoint_is_refused(self):
        with self.assertRaises(bench.BenchmarkError):
            bench.make_classifier("d3=http://example.com:18791", model="m", seed=0, api_key_file=None)

    def test_a_missing_or_empty_key_stops_the_run_before_any_request(self):
        empty = self.write([""])
        for extra in ([], ["--api-key-file", str(empty)]):
            errors = io.StringIO()
            with mock.patch.dict(os.environ, {"DECISION_API_KEY": " "}), contextlib.redirect_stderr(errors):
                with mock.patch.object(bench.D3Classifier, "ask") as ask:
                    code = bench.main(["--labels", str(LABELS), "--questions", str(QUESTIONS),
                                       "--classifier", "d3=http://127.0.0.1:18791", *extra])
            self.assertEqual(code, 2)
            self.assertIn("needs a key", errors.getvalue())
            ask.assert_not_called()


class D3Contract(unittest.TestCase):
    """The Wire protocol, against a local stub."""

    def serve(self, reply, status=200, headers=None, raw=None):
        seen = {}

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers["Content-Length"])
                seen["path"] = self.path
                seen["requests"] = seen.get("requests", 0) + 1
                seen["auth"] = self.headers.get("Authorization")
                seen["body"] = json.loads(self.rfile.read(length))
                if raw is not None:
                    self.wfile.write(raw)
                    return
                payload = json.dumps(reply).encode()
                self.send_response(status)
                for name, value in (headers or {}).items():
                    self.send_header(name, value)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, *args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return f"http://127.0.0.1:{server.server_address[1]}", seen

    def ask(self, url):
        question = bench.load_questions(QUESTIONS)[0]
        return bench.D3Classifier(url, model="m", api_key="k", timeout=5).ask("p", question, question.descriptions)

    def good_reply(self, **extra):
        return {"model": "m", "answers": {"route": {"type": "choice", "choice": "o1"}}, **extra}

    def test_a_redirect_is_not_followed(self):
        target, followed = self.serve(self.good_reply())
        url, seen = self.serve({}, status=307, headers={"Location": f"{target}/v1/systemone"})
        answer = self.ask(url)
        self.assertIsNone(answer.index)
        self.assertEqual(answer.error, "request failed: HTTPError")
        self.assertEqual(seen["requests"], 1)
        self.assertEqual(followed, {})

    def test_a_status_other_than_200_is_no_answer(self):
        for status in (203, 401, 500):
            with self.subTest(status=status):
                url, _ = self.serve(self.good_reply(), status=status)
                self.assertIsNone(self.ask(url).index)

    def test_an_oversize_reply_is_no_answer(self):
        url, _ = self.serve(self.good_reply(padding="x" * bench.MAX_REPLY))
        answer = self.ask(url)
        self.assertIsNone(answer.index)
        self.assertEqual(answer.error, "reply is too large")

    def test_a_broken_http_reply_is_one_errored_case(self):
        for raw, error in (
            (b"not http\r\n\r\n", "BadStatusLine"),
            (b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n32\r\n{", "IncompleteRead"),
        ):
            with self.subTest(error=error):
                url, _ = self.serve({}, raw=raw)
                answer = self.ask(url)
                self.assertIsNone(answer.index)
                self.assertEqual(answer.error, f"request failed: {error}")

    def test_request_shape_and_choice_mapping(self):
        reply = {"model": "vllm-sr/d3-lite", "answers": {"route": {"type": "choice", "choice": "o2", "confidence": 0.25}}}
        url, seen = self.serve(reply)
        classifier = bench.D3Classifier(url, model="vllm-sr/d3-lite", api_key="k")
        question = bench.load_questions(QUESTIONS)[0]
        prompt = "".join(chr(97 + index % 26) for index in range(2500))
        answer = classifier.ask(prompt, question, question.descriptions)
        self.assertEqual(seen["path"], "/v1/systemone")
        self.assertEqual(seen["auth"], "Bearer k")
        body = seen["body"]
        self.assertEqual(body["model"], "vllm-sr/d3-lite")
        self.assertEqual(body["state"], prompt[:600] + "\n…\n" + prompt[-400:], "the cut: first 600, last 400")
        self.assertEqual(sorted(body["questions"]["route"]["criteria"]), ["o1", "o2", "o3"])
        self.assertEqual(answer.index, 1)
        self.assertEqual(answer.confidence, 0.25)

    def test_a_prompt_under_the_cap_is_sent_unchanged(self):
        url, seen = self.serve({"model": "m", "answers": {"route": {"type": "choice", "choice": "o1"}}})
        question = bench.load_questions(QUESTIONS)[0]
        prompt = "q" * 999 + "?"
        bench.D3Classifier(url, model="m", api_key="k").ask(prompt, question, question.descriptions)
        self.assertEqual(seen["body"]["state"], prompt)

    def test_a_prompt_one_over_the_cut_keeps_its_first_600_and_last_400(self):
        url, seen = self.serve({"model": "m", "answers": {"route": {"type": "choice", "choice": "o1"}}})
        question = bench.load_questions(QUESTIONS)[0]
        prompt = "".join(chr(97 + index % 26) for index in range(1001))
        bench.D3Classifier(url, model="m", api_key="k").ask(prompt, question, question.descriptions)
        self.assertEqual(seen["body"]["state"], prompt[:600] + "\n…\n" + prompt[601:])

    def test_a_long_prompt_keeps_the_question_after_its_paste(self):
        ask = "So why does the worker keep retrying after the queue drains?"
        prompt = "2026-12-24T03:00:00Z worker WARN queue depth=7 retry=1\n" * 80 + ask
        self.assertTrue(bench.cut_state(prompt).endswith(ask))

    def test_the_cut_matches_the_shared_fixture(self):
        def expand(runs):
            return "".join(text * times for text, times in runs)

        for case in json.loads(CUT_FIXTURE.read_text(encoding="utf-8"))["cases"]:
            with self.subTest(case=case["name"]):
                prompt = expand(case["input"])
                self.assertEqual(len(prompt), case["codePoints"])
                self.assertEqual(bench.cut_state(prompt), expand(case["expected"]))

    def test_an_invalid_confidence_or_share_rejects_the_reply(self):
        shares = {"o1": 0.1, "o2": 0.8, "o3": 0.1}
        for extra in (
            {"confidence": 2}, {"confidence": None}, {"confidence": float("nan")},
            {"probabilities": {"o1": 1.0}}, {"probabilities": {**shares, "o2": -1}},
        ):
            with self.subTest(extra=extra):
                route = {"type": "choice", "choice": "o2", **extra}
                raw = json.dumps({"model": "m", "answers": {"route": route}}).encode()
                self.assertIsNone(bench.parse_d3_answer(raw, "m", ["o1", "o2", "o3"], 1.0).index)
        route = {"type": "choice", "choice": "o2", "probabilities": shares}
        raw = json.dumps({"model": "m", "answers": {"route": route}}).encode()
        self.assertEqual(bench.parse_d3_answer(raw, "m", ["o1", "o2", "o3"], 1.0).index, 1)

    def test_a_proxy_from_the_environment_is_not_used(self):
        url, seen = self.serve({"model": "m", "answers": {"route": {"type": "choice", "choice": "o1"}}})
        question = bench.load_questions(QUESTIONS)[0]
        with mock.patch.dict(os.environ, {"http_proxy": "http://192.0.2.1:9", "no_proxy": ""}):
            answer = bench.D3Classifier(url, model="m", api_key="k", timeout=5).ask("p", question, question.descriptions)
        self.assertEqual(answer.index, 0)
        self.assertEqual(seen["path"], "/v1/systemone")

    def test_wrong_model_or_garbage_is_no_answer(self):
        url, _ = self.serve({"model": "other", "answers": {"route": {"type": "choice", "choice": "o1"}}})
        question = bench.load_questions(QUESTIONS)[0]
        answer = bench.D3Classifier(url, model="vllm-sr/d3-lite", api_key=None).ask("p", question, question.descriptions)
        self.assertIsNone(answer.index)
        self.assertEqual(answer.error, "reply names another model")

    def test_out_of_range_choice_is_no_answer(self):
        url, _ = self.serve({"model": "vllm-sr/d3-lite", "answers": {"route": {"type": "choice", "choice": "o9"}}})
        question = bench.load_questions(QUESTIONS)[0]
        answer = bench.D3Classifier(url, model="vllm-sr/d3-lite", api_key=None).ask("p", question, question.descriptions)
        self.assertIsNone(answer.index)


if __name__ == "__main__":
    unittest.main()
