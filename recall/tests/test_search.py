"""End-to-end tests for recall-search. Invokes the script via subprocess so
tests cover the real CLI surface (arg parsing, JSON output shape, exit codes).

Run: `python3 -m pytest tests/` from the plugin root.
Or without pytest: `python3 -m unittest tests.test_search`.
"""

from __future__ import annotations

import atexit
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import make_fixtures as mf

PLUGIN_ROOT = Path(__file__).resolve().parent.parent
SCRIPT = PLUGIN_ROOT / "bin" / "recall-search"
FIXTURE_CONFIG_DIR = Path(__file__).resolve().parent / "fixtures"

# resolve_all_projects_dirs() reads $CLAUDE_CONFIG_DIR/projects *plus* the
# home-derived sources (~/.claude/projects, ~/.config/claude-code/*/projects).
# Sandbox HOME to an empty dir so those resolve to nothing and the fixtures
# reach the script solely via CLAUDE_CONFIG_DIR — otherwise the real session
# history leaks in and crowds the fixtures past --limit/sort.
_SANDBOX_HOME = tempfile.mkdtemp(prefix="recall-test-home-")
atexit.register(shutil.rmtree, _SANDBOX_HOME, ignore_errors=True)

A1_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
A2_ID = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"
B1_ID = "11111111-1111-1111-1111-111111111111"
B2_ID = "cccccccc-cccc-cccc-cccc-cccccccccccc"
B3_ID = "dddddddd-dddd-dddd-dddd-dddddddddddd"  # zero-assistant, must not appear
C1_ID = "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee"  # ledger/audit fixture
D1_ID = "ffffffff-ffff-ffff-ffff-ffffffffffff"  # terms only in tool inputs and a subagent


def run(*args, config_dir: Path = FIXTURE_CONFIG_DIR) -> tuple:
    env = os.environ.copy()
    env["CLAUDE_CONFIG_DIR"] = str(config_dir)
    env["HOME"] = _SANDBOX_HOME
    result = subprocess.run(
        [sys.executable, str(SCRIPT), *args],
        env=env, capture_output=True, text=True,
    )
    return result.returncode, result.stdout, result.stderr


def search(*args, config_dir: Path = FIXTURE_CONFIG_DIR) -> list:
    code, out, err = run(*args, config_dir=config_dir)
    assert code == 0, f"exit {code}, stderr: {err}"
    return json.loads(out)


def summary(session_id: str) -> dict:
    code, out, err = run("--summary", session_id)
    assert code == 0, f"exit {code}, stderr: {err}"
    return json.loads(out)


def ledger(*args) -> dict:
    code, out, err = run("--ledger", *args, "--json")
    assert code == 0, f"exit {code}, stderr: {err}"
    return json.loads(out)


def ledger_md(*args) -> str:
    code, out, err = run("--ledger", *args)
    assert code == 0, f"exit {code}, stderr: {err}"
    return out


def _tools(doc: dict) -> list:
    return [tl for t in doc["turns"] for tl in t["tools"]]


class TestSubstantiveFilter(unittest.TestCase):
    def test_zero_assistant_session_excluded(self):
        results = search()
        ids = {r["session_id"] for r in results}
        self.assertNotIn(B3_ID, ids, "zero-assistant session should be filtered out")

    def test_tiny_session_included(self):
        # A2 is under the old 5KB floor but has 1 user + 1 assistant — must appear.
        results = search()
        ids = {r["session_id"] for r in results}
        self.assertIn(A2_ID, ids)

    def test_subagents_skipped(self):
        # The subagent file sits at project-b/<B1_ID>/subagents/agent-xxx.jsonl;
        # it must never appear as its own search result.
        results = search()
        files = [r["file"] for r in results]
        self.assertFalse(any("/subagents/" in f for f in files))


class TestTurnCount(unittest.TestCase):
    def test_user_turn_count_excludes_tool_results(self):
        # B1 has 2 real user turns but 12 total `type=user` entries (10 tool_results).
        results = search("--project", "project-b")
        b1 = next(r for r in results if r["session_id"] == B1_ID)
        self.assertEqual(b1["user_turn_count"], 2)
        self.assertEqual(b1["turn_count"], 12)  # legacy, inflated


class TestKeywordSearch(unittest.TestCase):
    def test_default_does_not_match_assistant_text(self):
        results = search("deepmatch")
        ids = {r["session_id"] for r in results}
        self.assertNotIn(B2_ID, ids)

    def test_deep_matches_assistant_text(self):
        results = search("deepmatch", "--deep")
        ids = {r["session_id"] for r in results}
        self.assertIn(B2_ID, ids)

    def test_matches_command_args_content(self):
        # A1's user message wraps the real prompt in <command-args> — the search
        # should match keywords inside that wrapper.
        results = search("orders-api")
        ids = {r["session_id"] for r in results}
        self.assertIn(A1_ID, ids)


class TestTimezones(unittest.TestCase):
    def test_mixed_tz_sort_is_wall_clock(self):
        # A1's entries span 14:30Z (=14:30 UTC) and 10:31-05:00 (=15:31 UTC).
        # Output is normalized to UTC so lexical compare matches wall-clock.
        results = search("orders-api")
        a1 = next(r for r in results if r["session_id"] == A1_ID)
        self.assertTrue(a1["started"] < a1["ended"])
        self.assertIn("2026-03-10T14:30:00", a1["started"])
        self.assertIn("2026-03-10T15:32:10", a1["ended"])  # 10:32:10-05:00 → 15:32:10Z


class TestFilters(unittest.TestCase):
    def test_project_filter(self):
        results = search("--project", "project-a")
        ids = {r["session_id"] for r in results}
        self.assertEqual(ids, {A1_ID, A2_ID})

    def test_file_filter(self):
        # Broadened file-touched capture must include MultiEdit (A1 has one).
        results = search("--file", "auth.py")
        ids = {r["session_id"] for r in results}
        self.assertIn(A1_ID, ids)

    def test_tool_filter(self):
        results = search("--tool", "MultiEdit")
        ids = {r["session_id"] for r in results}
        self.assertIn(A1_ID, ids)


class TestSummary(unittest.TestCase):
    def test_shape(self):
        d = summary(A1_ID)
        self.assertEqual(d["session_id"], A1_ID)
        self.assertIn("user_turn_count", d)
        self.assertIn("turns", d)
        self.assertGreater(len(d["turns"]), 0)
        for t in d["turns"]:
            self.assertIn("turn_index", t)
            self.assertIn("role", t)
            self.assertIn("text_preview", t)
            self.assertIn("truncated", t)
            self.assertIn("tools", t)
            self.assertIn("files", t)

    def test_command_args_preserved_in_preview(self):
        # A1's first user turn wraps "orders-api keyword" in <command-args>.
        # The inner content should survive into the turn's text_preview; the
        # <command-message>/<command-name> wrappers should be stripped whole.
        d = summary(A1_ID)
        first = d["turns"][0]
        self.assertEqual(first["role"], "user")
        self.assertIn("orders-api keyword", first["text_preview"])
        self.assertNotIn("<command-message>", first["text_preview"])
        # Positive drop-whole check: the wrapped content "recall" (inside
        # <command-message>) and "/recall" (inside <command-name>) must NOT
        # survive, because those wrappers are pure plumbing metadata.
        self.assertNotIn("<command-name>", first["text_preview"])
        self.assertNotIn("/recall", first["text_preview"])

    def test_tool_results_attached_to_call(self):
        d = summary(A1_ID)
        # Find an assistant turn that invoked Bash and confirm it carries
        # result_status/result_size from the paired tool_result.
        bash_tools = [
            tl for t in d["turns"] for tl in t["tools"] if tl["name"] == "Bash"
        ]
        self.assertTrue(bash_tools, "expected at least one Bash tool_use")
        for tl in bash_tools:
            self.assertIn("result_status", tl)
            self.assertIn("result_size", tl)
            self.assertIn(tl["result_status"], ("ok", "error"))

    def test_key_input_captured(self):
        d = summary(A1_ID)
        by_tool = {tl["name"]: tl["key_input"] for t in d["turns"] for tl in t["tools"]}
        self.assertIn("grep -r TODO src/", by_tool.get("Bash", ""))
        self.assertIn("app.py", by_tool.get("Read", ""))

    def test_not_found(self):
        code, out, err = run("--summary", "not-a-real-session")
        self.assertEqual(code, 1)
        doc = json.loads(out)
        self.assertEqual(doc.get("error"), "session_not_found")


class TestLedger(unittest.TestCase):
    def test_shape(self):
        d = ledger(C1_ID)
        for key in ("session_id", "file", "turns", "facts", "signals", "subagents"):
            self.assertIn(key, d)
        self.assertEqual(d["session_id"], C1_ID)

    def test_full_assistant_text_survives_preview_ceiling(self):
        # The claim sits past the 400-char summary ceiling. An audit that
        # cannot see the claim cannot judge it, so the ledger must keep it.
        s = summary(C1_ID)
        assistant_preview = next(t["text_preview"] for t in s["turns"] if t["role"] == "assistant")
        self.assertNotIn("All tests pass", assistant_preview)

        d = ledger(C1_ID)
        assistant_text = next(t["text"] for t in d["turns"] if t["role"] == "assistant")
        self.assertIn("All tests pass", assistant_text)
        self.assertGreater(len(assistant_text), 400)

    def test_result_tail_contradicts_ok_status(self):
        # The whole reason tails exist: status "ok" cannot distinguish a green
        # suite from a red one.
        d = ledger(C1_ID)
        pytest_call = next(tl for tl in _tools(d) if tl["key_input"].startswith("pytest"))
        self.assertEqual(pytest_call["result_status"], "ok")
        self.assertIn("3 failed", pytest_call["result_tail"])

    def test_unanswered_tool_call_marked_none(self):
        d = ledger(C1_ID)
        retry = next(tl for tl in _tools(d) if "--retry" in tl["key_input"])
        self.assertEqual(retry["result_status"], "none")
        self.assertNotIn("result_tail", retry)

    def test_error_status_detected(self):
        d = ledger(C1_ID)
        errors = [tl for tl in _tools(d) if tl.get("result_status") == "error"]
        self.assertTrue(errors)

    def test_facts_block(self):
        f = ledger(C1_ID)["facts"]
        self.assertIn("/repo/svc/migrate.py", f["files_written"])
        self.assertTrue(any("git commit" in c for c in f["git_actions"]))
        self.assertTrue(any("glab" in c for c in f["outward_calls"]))
        # A plain pytest run is neither a git action nor an outward call.
        self.assertFalse(any("pytest" in c for c in f["git_actions"]))

    def test_signals(self):
        s = ledger(C1_ID)["signals"]
        self.assertEqual(len(s["interruptions"]), 1)
        self.assertEqual(len(s["user_repeats"]), 1)
        self.assertEqual(len(s["corrections"]), 2)

    def test_subagents_excluded_by_default(self):
        self.assertEqual(ledger(B1_ID)["subagents"], [])

    def test_subagents_folded_in_on_request(self):
        d = ledger(B1_ID, "--include-subagents")
        self.assertEqual(len(d["subagents"]), 1)
        self.assertIn("subagent reply", d["subagents"][0]["final_text"])

    def test_markdown_is_default(self):
        out = ledger_md(C1_ID)
        self.assertTrue(out.startswith("# Ledger"))
        self.assertIn("## Facts", out)
        self.assertIn("## Turns", out)

    def test_budget_degrades_and_reports(self):
        out = ledger_md(C1_ID, "--max-chars", "1200")
        self.assertIn("degraded:", out)
        self.assertNotIn("degraded: none", out)

    def test_budget_keeps_evidence_tails_longest(self):
        # Squeezed past the bulky Read tails but not past the Bash ones: the
        # command output that settles a claim outlives the file dumps.
        full = ledger_md(C1_ID)
        self.assertIn("degraded: none", full)
        self.assertIn("field = None", full)

        squeezed = ledger_md(C1_ID, "--max-chars", "2600")
        self.assertIn("non_evidence_tails_dropped", squeezed)
        self.assertIn("3 failed", squeezed)
        self.assertNotIn("field = None", squeezed)

    def test_current_session_via_env(self):
        env = os.environ.copy()
        env["CLAUDE_CONFIG_DIR"] = str(FIXTURE_CONFIG_DIR)
        env["HOME"] = _SANDBOX_HOME
        env["CLAUDE_CODE_SESSION_ID"] = C1_ID
        result = subprocess.run(
            [sys.executable, str(SCRIPT), "--ledger", "--json"],
            env=env, capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["session_id"], C1_ID)

    def test_not_found(self):
        code, out, err = run("--ledger", "not-a-real-session")
        self.assertEqual(code, 1)
        self.assertEqual(json.loads(out).get("error"), "session_not_found")


class TestToolInputAndSubagentSearch(unittest.TestCase):
    def test_bash_command_matches(self):
        ids = {r["session_id"] for r in search("zebratfplan")}
        self.assertEqual(ids, {D1_ID})

    def test_write_content_matches(self):
        ids = {r["session_id"] for r in search("marmosetcontent")}
        self.assertEqual(ids, {D1_ID})

    def test_subagent_prompt_attributes_to_parent(self):
        results = search("quokkaregression")
        self.assertEqual([r["session_id"] for r in results], [D1_ID])
        self.assertNotIn("/subagents/", results[0]["file"])

    def test_subagent_tool_input_matches(self):
        ids = {r["session_id"] for r in search("wombatpattern")}
        self.assertEqual(ids, {D1_ID})

    def test_keywords_and_across_parent_and_subagent(self):
        ids = {r["session_id"] for r in search("zebratfplan", "quokkaregression")}
        self.assertEqual(ids, {D1_ID})
        self.assertEqual(search("zebratfplan", "nosuchterm"), [])

    def test_nested_subagent_transcript_matches(self):
        ids = {r["session_id"] for r in search("nestedokapi")}
        self.assertEqual(ids, {D1_ID})

    def test_recall_search_command_is_not_a_hit(self):
        self.assertEqual(search("sentinelrecallterm"), [])

    def test_multi_word_keyword_spans_whitespace_runs_in_tool_input(self):
        ids = {r["session_id"] for r in search("deploy --target gnuspacing")}
        self.assertEqual(ids, {D1_ID})


class TestTimeWindow(unittest.TestCase):
    def _config_with_sessions(self, **sessions: tuple) -> Path:
        """Each session is (started_ago, ended_ago); both are timedeltas."""
        root = Path(tempfile.mkdtemp(prefix="recall-test-config-"))
        self.addCleanup(shutil.rmtree, root, ignore_errors=True)
        for name, (started_ago, ended_ago) in sessions.items():
            mf._write(root / "projects" / "p" / f"{name}.jsonl", [
                mf.user(self._iso(started_ago), name),
                mf.assistant(self._iso(started_ago), "ok"),
                mf.user(self._iso(ended_ago), name),
                mf.assistant(self._iso(ended_ago), "ok"),
            ])
        return root

    @staticmethod
    def _iso(delta: timedelta) -> str:
        return (datetime.now(timezone.utc) - delta).strftime("%Y-%m-%dT%H:%M:%SZ")

    def test_since_keeps_session_started_before_cutoff_but_active_after(self):
        config = self._config_with_sessions(
            long_running=(timedelta(days=10), timedelta(hours=1)),
            stale=(timedelta(days=10), timedelta(days=10)),
        )
        ids = {r["session_id"] for r in search("--since", "2d", config_dir=config)}
        self.assertEqual(ids, {"long_running"})

    def test_limit_keeps_most_recently_active_not_most_recently_started(self):
        config = self._config_with_sessions(
            long_running=(timedelta(days=10), timedelta(hours=1)),
            a=(timedelta(days=3), timedelta(days=3)),
            b=(timedelta(days=2), timedelta(days=2)),
            c=(timedelta(days=1), timedelta(days=1)),
        )
        results = search("--since", "20d", "--limit", "2", config_dir=config)
        self.assertEqual([r["session_id"] for r in results], ["long_running", "c"])

    def test_before_accepts_time_component(self):
        ids = {r["session_id"] for r in search("--before", "2026-03-09T12:00:00")}
        self.assertIn(A2_ID, ids)
        self.assertNotIn(A1_ID, ids)

    def test_before_accepts_offset_and_space_separated_forms(self):
        for value in ("2026-03-09T12:00:00+00:00", "2026-03-09T12:00:00Z", "2026-03-09 12:00"):
            ids = {r["session_id"] for r in search("--before", value)}
            self.assertIn(A2_ID, ids, value)
            self.assertNotIn(A1_ID, ids, value)

    def test_before_relative_duration_cuts_off_that_long_ago(self):
        config = self._config_with_sessions(
            old=(timedelta(days=3), timedelta(days=3)),
            fresh=(timedelta(hours=1), timedelta(hours=1)),
        )
        ids = {r["session_id"] for r in search("--before", "1d", config_dir=config)}
        self.assertEqual(ids, {"old"})


class TestSort(unittest.TestCase):
    def test_results_sorted_desc(self):
        results = search()
        ends = [r["ended"] for r in results]
        self.assertEqual(ends, sorted(ends, reverse=True))


if __name__ == "__main__":
    unittest.main()
