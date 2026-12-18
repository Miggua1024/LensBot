"""Offline checks for the workbench, event stream and on-disk lens selection."""

import json
import sys
import threading
import unittest
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from agent.settings import AgentResult
from runtime.lens_files import latest_attempt, latest_candidate, next_index
from tools.deeplens.artifacts import find_lens_artifacts
from ui import gui


class LensFilesTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def touch(self, name):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.touch()
        return path

    def test_numbered_files_ignore_incomplete_later_runs(self):
        base = "engines/deeplens/attempts"
        self.touch(f"{base}/attempt-2-curriculum/curriculum.json")
        latest = self.touch(f"{base}/attempt-10-curriculum/curriculum.json")
        self.touch(f"{base}/attempt-11-fine-tune/starting-point.png")
        self.assertEqual(latest_attempt(self.root, "curriculum.json"), latest)
        self.assertEqual(next_index(self.root / base, "attempt"), 12)
        self.assertEqual(next_index(self.root / "candidates", "candidate"), 1)

    def test_selection_keeps_sibling_files_with_the_chosen_lens(self):
        older = self.touch("candidates/candidate-2/lens.json")
        sibling = self.touch("candidates/candidate-2/lens.zmx")
        newest = self.touch("candidates/candidate-10/lens.json")
        self.assertEqual(latest_candidate(self.root, "lens.json"), newest)
        selected = find_lens_artifacts(self.root, result_dir=self.root)
        self.assertEqual(selected.analysis_lens_json, str(newest))
        self.assertFalse(selected.has_candidate_zmx)
        final = self.touch("final/final.json")
        self.touch("final/final.zmx")
        self.assertEqual(find_lens_artifacts(self.root, result_dir=self.root).analysis_lens_json, str(final))
        explicit = find_lens_artifacts(self.root, lens_json=older)
        self.assertEqual(explicit.analysis_stage, "candidate")
        self.assertEqual(explicit.candidate_zmx, str(sibling))


class DashboardTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), gui.DashboardHandler)
        cls.addClassCleanup(cls.server.server_close)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.addClassCleanup(cls.server.shutdown)

    def request(self, path, method="GET", **kwargs):
        conn = HTTPConnection(*self.server.server_address, timeout=5)
        try:
            conn.request(method, path, **kwargs)
            response = conn.getresponse()
            return response.status, response.headers, response.read()
        finally:
            conn.close()

    def test_static_files_and_head(self):
        for url in ("/", "/api/defaults", "/ui/js/config.js", "/assets/lensbot-icon.png"):
            with self.subTest(url=url):
                status, headers, body = self.request(url)
                self.assertEqual(status, 200)
                if url.endswith(".js"):
                    self.assertIn("javascript", headers["Content-Type"])
                status, head, empty = self.request(url, "HEAD")
                self.assertEqual(status, 200)
                self.assertEqual(empty, b"")
                self.assertEqual(int(head["Content-Length"]), len(body))
        for path in ("/assets/../gui.py", "/ui/../agent/workflow.py", "/results/../main.py"):
            self.assertEqual(self.request(path)[0], 404)

    def test_invalid_requests_never_start_a_run(self):
        with patch.object(gui, "_start_run") as start:
            for body in (b"{", b"null", b"[]", b"{}", b"\xff"):
                self.assertEqual(self.request("/api/run", "POST", body=body)[0], 400)
            start.assert_not_called()

    def test_preview_resolves_a_report_to_its_run(self):
        status, _, body = self.request("/api/preview?result_dir=/results/T03/report.html")
        self.assertEqual(status, 200)
        data = json.loads(body)
        self.assertTrue(data["result_dir_url"].startswith("/results/T03?"))
        self.assertTrue(any(item["role"] == "html_review_report" for item in data["preview"]["artifacts"]))

    def test_submission_and_stream_replay(self):
        payload = {
            "mode": "params", "seed": 0, "iterations": 30,
            "fine_tune_iterations": 40, "fine_tune": {"iterations": 50, "num_arm": 9},
        }
        with patch.object(gui, "build_agent") as build:
            agent = build.return_value
            agent.default_params = gui.load_default_params()
            agent.run.return_value = AgentResult(ok=True, summary="测试完成", metrics={"value": 0})
            status, _, body = self.request("/api/run", "POST", body=json.dumps(payload))
            self.assertEqual(status, 202)
            run_id = json.loads(body)["run_id"]
            self.addCleanup(gui.RUNS.pop, run_id)
            url = "/api/stream?run_id=" + run_id
            status, _, body = self.request(url)
            self.assertEqual(status, 200)
            events = [json.loads(line[6:]) for line in body.splitlines() if line.startswith(b"data: ")]
            self.assertEqual([e["event"] for e in events], ["progress", "result", "done"])
            self.assertEqual(events[1]["metrics"]["value"], 0)
            self.assertIsNone(events[1]["final_json_url"])
            params = agent.run.call_args.args[0].params
            self.assertEqual(params.seed, 0)
            self.assertEqual(params.curriculum.iterations, 30)
            self.assertEqual(params.fine_tune.iterations, 50)
            self.assertEqual(params.fine_tune.num_arm, 9)
            _, _, replay = self.request(url, headers={"Last-Event-ID": "1"})
            self.assertIn(b"id: 2\nevent: done", replay)
            self.assertNotIn(b"event: result", replay)
