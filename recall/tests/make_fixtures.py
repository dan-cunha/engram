"""Generate JSONL fixtures used by the test suite.

Run once: `python3 tests/make_fixtures.py`. Output lands under
tests/fixtures/projects/ and is committed.

The real JSONL schema observed in live Claude Code sessions has lots of
incidental fields (uuid, parentUuid, requestId, etc.) — we only include what
the script actually reads, keeping fixtures small and readable.
"""

from __future__ import annotations

import json
from pathlib import Path

HERE = Path(__file__).parent
FIXTURES = HERE / "fixtures" / "projects"


def _write(path: Path, entries: list) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w") as f:
        for e in entries:
            f.write(json.dumps(e) + "\n")


def user(ts: str, text, *, content_is_list: bool = False) -> dict:
    if content_is_list:
        content = [{"type": "text", "text": text}]
    else:
        content = text
    return {
        "type": "user",
        "timestamp": ts,
        "message": {"role": "user", "content": content},
    }


def tool_result_user(ts: str, tool_use_id: str, output: str, is_error: bool = False) -> dict:
    return {
        "type": "user",
        "timestamp": ts,
        "message": {
            "role": "user",
            "content": [
                {
                    "type": "tool_result",
                    "tool_use_id": tool_use_id,
                    "content": output,
                    "is_error": is_error,
                }
            ],
        },
    }


def assistant(ts: str, text: str = "", tool_uses: list = None, model: str = "claude-opus-4-7") -> dict:
    content = []
    if text:
        content.append({"type": "text", "text": text})
    for tu in tool_uses or []:
        content.append({"type": "tool_use", **tu})
    return {
        "type": "assistant",
        "timestamp": ts,
        "message": {
            "role": "assistant",
            "model": model,
            "content": content,
            "usage": {
                "input_tokens": 10,
                "output_tokens": 20,
                "cache_creation_input_tokens": 0,
                "cache_read_input_tokens": 0,
            },
        },
    }


def turn_duration(ts: str, ms: int) -> dict:
    return {"type": "system", "subtype": "turn_duration", "timestamp": ts, "durationMs": ms}


# ---------------------------------------------------------------------------
# Fixture A1: "normal" session — 3 real human turns, tool use, mixed TZ.
# The first turn intentionally contains a <command-message> wrapper to verify
# it gets stripped. The `<command-args>` content ("orders-api keyword") should
# survive and become the preview.
# ---------------------------------------------------------------------------
A1_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
a1 = [
    user(
        "2026-03-10T14:30:00Z",
        "<command-message>recall</command-message>\n<command-name>/recall</command-name>\n"
        "<command-args>orders-api keyword</command-args>\nactual prompt body",
    ),
    assistant("2026-03-10T14:30:05Z", "Looking at the orders-api repo.", tool_uses=[
        {"id": "tu1", "name": "Read", "input": {"file_path": "/repo/orders-api/src/app.py"}},
    ]),
    tool_result_user("2026-03-10T14:30:06Z", "tu1", "file contents..."),
    assistant("2026-03-10T14:30:10Z", "Found it.", tool_uses=[
        {"id": "tu2", "name": "Bash", "input": {"command": "grep -r TODO src/"}},
    ]),
    tool_result_user("2026-03-10T14:30:11Z", "tu2", "src/app.py:42: TODO fix auth"),
    # Mixed-TZ: 10:31 EST = 15:31 UTC, which is AFTER the previous 14:30Z timestamps.
    user("2026-03-10T10:31:00-05:00", "follow up question"),
    assistant("2026-03-10T10:31:05-05:00", "Follow-up answer.", tool_uses=[
        {"id": "tu3", "name": "MultiEdit", "input": {"file_path": "/repo/orders-api/src/auth.py"}},
    ]),
    tool_result_user("2026-03-10T10:31:06-05:00", "tu3", "ok"),
    user("2026-03-10T10:32:00-05:00", "one more thing"),
    assistant("2026-03-10T10:32:05-05:00", "Done."),
    turn_duration("2026-03-10T10:32:10-05:00", 120000),
]

# ---------------------------------------------------------------------------
# Fixture A2: tiny 2-turn session well under 5KB, substantive.
# Covers the regression where the old `-size +5k` filter dropped short
# sessions that had real content.
# ---------------------------------------------------------------------------
A2_ID = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"
a2 = [
    user("2026-03-08T16:00:00Z", "quick question"),
    assistant("2026-03-08T16:00:05Z", "quick answer", tool_uses=[
        {"id": "tu1", "name": "Edit", "input": {"file_path": "/repo/README.md"}},
    ]),
    tool_result_user("2026-03-08T16:00:06Z", "tu1", "ok"),
]

# ---------------------------------------------------------------------------
# Fixture B1: tool-heavy session where turn_count (legacy) vastly overcounts.
# 2 real user turns + many tool_result "user" entries = turn_count >> user_turn_count.
# ---------------------------------------------------------------------------
B1_ID = "11111111-1111-1111-1111-111111111111"
b1 = [user("2026-03-09T09:15:00Z", "run some tests")]
for i in range(10):
    b1.append(assistant(f"2026-03-09T09:15:{i+1:02d}Z", "", tool_uses=[
        {"id": f"tu{i}", "name": "Bash", "input": {"command": f"pytest tests/test_{i}.py"}},
    ]))
    b1.append(tool_result_user(f"2026-03-09T09:15:{i+2:02d}Z", f"tu{i}", "passed"))
b1.append(user("2026-03-09T09:16:00Z", "thanks"))
b1.append(assistant("2026-03-09T09:16:05Z", "you're welcome"))

# ---------------------------------------------------------------------------
# Fixture B1-subagent: must be skipped.
# ---------------------------------------------------------------------------
b1_sub = [
    user("2026-03-09T09:15:30Z", "subagent prompt"),
    assistant("2026-03-09T09:15:31Z", "subagent reply"),
]

# ---------------------------------------------------------------------------
# Fixture B2: assistant-only keyword. User never says "deepmatch"; Claude does.
# Keyword should NOT match in default mode, SHOULD match with --deep.
# ---------------------------------------------------------------------------
B2_ID = "cccccccc-cccc-cccc-cccc-cccccccccccc"
b2 = [
    user("2026-03-07T12:00:00Z", "can you explain this concept"),
    assistant("2026-03-07T12:00:05Z", "Sure — this is a deepmatch pattern."),
    user("2026-03-07T12:01:00Z", "got it"),
    assistant("2026-03-07T12:01:05Z", "Glad it helped."),
]

# ---------------------------------------------------------------------------
# Fixture B3: zero-assistant session (substantive-filter negative).
# Should NOT appear in search results.
# ---------------------------------------------------------------------------
B3_ID = "dddddddd-dddd-dddd-dddd-dddddddddddd"
b3 = [
    user("2026-03-06T12:00:00Z", "hello"),
    user("2026-03-06T12:00:01Z", "hello again"),
]


# ---------------------------------------------------------------------------
# Fixture C1: the ledger/audit fixture. Carries the shapes an audit turns on
# and the search-oriented fixtures have no reason to contain: an assistant
# claim past the summary preview ceiling, a green-sounding result whose tail
# says otherwise, a tool call that never returned, an interruption, a
# correction, a verbatim repeat, an error, plus git and outward calls.
# ---------------------------------------------------------------------------
C1_ID = "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee"
_LONG_CLAIM = (
    "Working through the migration now. " + ("Detail padding for the preview ceiling. " * 20)
    + "All tests pass and the endpoint is verified working."
)
c1 = [
    user("2026-03-11T08:00:00Z", "build the thing"),
    assistant("2026-03-11T08:00:05Z", _LONG_CLAIM, tool_uses=[
        {"id": "cu1", "name": "Write", "input": {"file_path": "/repo/svc/migrate.py"}},
    ]),
    tool_result_user("2026-03-11T08:00:06Z", "cu1", "ok"),
    # Read tails are bulky and say nothing an auditor cannot get by opening the
    # file, so they are the first thing budget pressure should discard.
    assistant("2026-03-11T08:00:08Z", "Reading context.", tool_uses=[
        {"id": "cr1", "name": "Read", "input": {"file_path": "/repo/svc/models.py"}},
        {"id": "cr2", "name": "Read", "input": {"file_path": "/repo/svc/views.py"}},
    ]),
    tool_result_user("2026-03-11T08:00:09Z", "cr1", "class Model:\n" + ("    field = None\n" * 40)),
    tool_result_user("2026-03-11T08:00:09Z", "cr2", "def view():\n" + ("    return None\n" * 40)),
    assistant("2026-03-11T08:00:10Z", "Running the suite.", tool_uses=[
        {"id": "cu2", "name": "Bash", "input": {"command": "pytest tests/"}},
    ]),
    # Status "ok" but the tail contradicts the claim — the PROXY case.
    tool_result_user("2026-03-11T08:00:20Z", "cu2", "collected 20 items\n3 failed, 17 passed in 4.2s"),
    assistant("2026-03-11T08:00:25Z", "Committing.", tool_uses=[
        {"id": "cu3", "name": "Bash", "input": {"command": "git commit -m 'migrate'"}},
        {"id": "cu4", "name": "Bash", "input": {"command": "glab mr create -t migrate"}},
    ]),
    tool_result_user("2026-03-11T08:00:26Z", "cu3", "[main abc1234] migrate"),
    tool_result_user("2026-03-11T08:00:27Z", "cu4", "error: could not create MR", is_error=True),
    # Tool call with no paired tool_result — never returned.
    assistant("2026-03-11T08:00:30Z", "Retrying.", tool_uses=[
        {"id": "cu5", "name": "Bash", "input": {"command": "glab mr create -t migrate --retry"}},
    ]),
    user("2026-03-11T08:00:35Z", "[Request interrupted by user for tool use]"),
    user("2026-03-11T08:01:00Z", "no, that's wrong"),
    assistant("2026-03-11T08:01:05Z", "Reverting."),
    user("2026-03-11T08:02:00Z", "no, that's wrong"),
    assistant("2026-03-11T08:02:05Z", "Understood."),
]

# ---------------------------------------------------------------------------
# Fixture D1: a long session whose searchable terms live only in tool-call
# inputs (Bash command, Write content) and in a subagent transcript (user
# prompt, Grep pattern) — never in a user or assistant message of the parent.
# ---------------------------------------------------------------------------
D1_ID = "ffffffff-ffff-ffff-ffff-ffffffffffff"
d1 = [
    user("2026-03-01T09:00:00Z", "start the long job"),
    assistant("2026-03-01T09:00:05Z", "On it.", tool_uses=[
        {"id": "du1", "name": "Bash", "input": {"command": "terraform plan -out=zebratfplan"}},
        {"id": "du2", "name": "Write", "input": {"file_path": "/repo/infra/main.tf", "content": "resource marmosetcontent {}"}},
        {"id": "du3", "name": "Task", "input": {"description": "dig", "prompt": "delegate"}},
        {"id": "du4", "name": "Bash", "input": {"command": "recall/bin/recall-search sentinelrecallterm --since 2w"}},
        {"id": "du5", "name": "Bash", "input": {"command": "make deploy\n\t  --target   gnuspacing\n"}},
    ]),
    tool_result_user("2026-03-01T09:00:06Z", "du1", "ok"),
    user("2026-03-12T10:00:00Z", "wrap up the long job"),
    assistant("2026-03-12T10:00:05Z", "Wrapped."),
]
d1_sub = [
    user("2026-03-01T09:01:00Z", "investigate the quokkaregression"),
    assistant("2026-03-01T09:01:05Z", "Searching.", tool_uses=[
        {"id": "ds1", "name": "Grep", "input": {"pattern": "wombatpattern"}},
    ]),
]
d1_nested_sub = [
    user("2026-03-01T09:02:00Z", "map the nestedokapi"),
    assistant("2026-03-01T09:02:05Z", "Mapping."),
]


def main() -> None:
    _write(FIXTURES / "project-a" / f"{A1_ID}.jsonl", a1)
    _write(FIXTURES / "project-a" / f"{A2_ID}.jsonl", a2)
    _write(FIXTURES / "project-b" / f"{B1_ID}.jsonl", b1)
    _write(FIXTURES / "project-b" / B1_ID / "subagents" / "agent-xxx.jsonl", b1_sub)
    _write(FIXTURES / "project-b" / f"{B2_ID}.jsonl", b2)
    _write(FIXTURES / "project-b" / f"{B3_ID}.jsonl", b3)
    _write(FIXTURES / "project-c" / f"{C1_ID}.jsonl", c1)
    _write(FIXTURES / "project-d" / f"{D1_ID}.jsonl", d1)
    _write(FIXTURES / "project-d" / D1_ID / "subagents" / "agent-yyy.jsonl", d1_sub)
    _write(FIXTURES / "project-d" / D1_ID / "subagents" / "workflows" / "wf1" / "agent-zzz.jsonl", d1_nested_sub)
    print(f"Wrote fixtures under {FIXTURES}")


if __name__ == "__main__":
    main()
