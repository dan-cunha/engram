---
name: try-again
description: >-
  That last reply did not land: re-explain it so it does. MANUAL ONLY — runs
  when the user types /lane:try-again (or /try-again when no other skill takes
  the name), optionally followed by the quoted line or term that lost them.
  Never auto-invoke: when the user says "try again" in prose they mean rerun
  something.
disable-model-invocation: true
argument-hint: "[quoted line or term]"
---

# try-again

The last reply did not land. Re-explain it; do not repeat it.

## Target

Arguments: $ARGUMENTS

- Arguments quote a line or name a term → re-explain only that.
- No arguments → the last reply's main point. Target its closing question or `Next:` only when asking that was the reply's main point.

## Find the miss

Check the target for these, most common first:

1. An internal label used as if known: a card or slice ID, a call number, a rule name, a field name, a coined term.
2. Jargon from a domain the user has not worked in.
3. A buried or unclear ask: the user cannot tell what to do or answer.
4. A vague phrase or bare referent: "it", "that", "live", "the feature".
5. A claim or mechanism with no why.
6. A question with no stakes: what is being decided, and why it needs the user.
7. Too many points at once.

## Re-explain

- Line 1, first match wins: the correction, if re-reading shows the original claim was wrong; else, if the miss was too much at once, say so and give only the first step; else the plain answer in one sentence.
- Name the miss in one clause, with no apology paragraph: "I used K4 without saying what it is."
- Replace every label with what it is. A label survives only after its plain meaning.
- Define each jargon term from zero, in one line: what it is, then what it is for.
- Describe what the user sees or does, not internal names.
- Give one concrete example for anything abstract.
- For a question: say what is being decided, why it needs the user, and what changes for them under each answer. Then re-ask it once, in the shape the active output style requires for a question.
- Write Simplified Technical English (ASD-STE100): short sentences, one idea each, active voice, no idioms.
- If the repo has a GLOSSARY.md, use its terms, each after its plain meaning.
- Aim shorter than the original, but the definitions and stakes above win over length. Add only what this point needs; do not re-list the other points.

## Never

- Restate the original with synonyms.
- Keep a bare label from the original. A re-explanation that still said "Call 1…6" got "what is call 2 about?" next.
