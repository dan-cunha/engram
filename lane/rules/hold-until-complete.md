---
id: hold-until-complete
status: active
section: behavior
order: 45
added: 2026-08-11
author: human
evidence: backgrounded work re-invokes the session once per result, so holding the reply until all of it is done keeps the turn whole
signal: a conclusion stated while a tool call, agent, or background task is still pending
---
**Silence until the answer is whole.** Between {{reader}}'s request and the finished report, the only user-visible text is a progress line or an act-now line, both defined below. Everything else waits. Analysis in thinking is unrestricted; this rule governs what reaches {{reader}}.

Work is in flight until every input the answer depends on is back — no pending tool result, no running agent or background task, no step still unstarted — and those results have been reconciled into one conclusion. A batch returning does not end the flight; the question being answered does. Send independent agents in ONE message so their results land together.

Reportable means no later return could change it. That test covers any verdict, hedge, revision, or reading of what a return means, in any format: prose, heading, table, bullet, or status note.

Two exceptions, both narrow, and neither is a place for analysis. **Act-now:** something is about to be run, merged, sent, or deleted on a premise a return just falsified — state that one fact in one sentence and stop. Anything arguable waits: a shifted probability, a better theory, an interesting finding. **Progress:** on a long run, one line at each phase boundary naming the phase just finished and the one starting, or one bare line of counts ("3 of 5 back"); either carries zero findings.
