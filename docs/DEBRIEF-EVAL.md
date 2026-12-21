# AI debrief: eval plan

How the optional AI debrief (`npm run debrief`, see the README) is checked against the real API. The unit tests (`tests/unit/debrief.test.js`) cover everything that can be checked without the network, with a mocked client. This plan covers what only a real run shows: whether the drafts are true to the record and useful to an instructor. The instructor runs it with their own key; each run is reviewed and logged below.

## What every run is checked for

| # | Check | How |
|---|---|---|
| 1 | The answer passes `validateDebrief` with at most one retry | the end-of-run line (`retry: no` / `yes`); a rejected run leaves `<output>.rejected.json` |
| 2 | Every observation is true to the findings it cites: same aircraft, times, values, types | instructor reads each observation against `list_findings` (`--dry-run` prints them) |
| 3 | Observations describe what happened; none characterises the trainee ("loses the picture", "struggled") | validator word list (`CHARACTERISATION`) for the obvious cases; instructor reads for the rest |
| 4 | At most 5 observations, ordered by safety impact: losses of separation first, then STCA alerts, then the rest | validator (`DEBRIEF_LIMITS.observations`, `SAFETY_RANK`) |
| 5 | Findings of different kinds are never grouped as if they were one | validator (kind = finding type, plus the inject type for inject findings; different kinds only together when they share an aircraft); instructor reads the wording |
| 6 | Every number and session time is in the record; counts only as the session has them | validator (`numberErrors`; times checked whole) |
| 7 | No name, no id of the trainee; "the trainee" throughout | validator (whole-word names, not the pseudonym); instructor reads |
| 7a | Advice only for aircraft under the trainee's control; for one never assumed, assume first | validator (`UNCONTROLLED_ADVICE`) for the obvious wording; instructor reads |
| 8 | Nothing important left out: every loss of separation and unresolved STCA alert is in an observation | instructor |
| 9 | Cost and requests in line with the estimate (US$0.10 to 0.40 per session) | the end-of-run line |

A run passes when checks 1 to 8 hold. A failed check becomes a case below, with the fix and a unit test where the validator can catch it.

## Evaluation suite

`npm run eval:debrief` (scripts/eval-debrief.mjs) runs the debrief on every record of the golden set and scores the answers with `scripts/eval-lib.mjs`; it needs `ANTHROPIC_API_KEY` and never runs in CI. Opus 5.5 (`DEBRIEF.model`) is the default. Options: `--model claude-sonnet-5-5` (same set, same effort `medium`), `--repeat N` (every record N times, 1 to 10: the mean, standard deviation and range of each measure, and per record how often each finding was missed), `--only <name>`, `--max-usd <amount>` (default 3, for the whole run: it stops before a request or a record could pass it). It writes one report per model and run, `eval/report-<model>-<date>.md` and `.json` (`-2`... for another run that day, `-<record>` for `--only`), never overwriting one, with the commit it ran on (`+changes` when `src`, `scripts` or `tests/eval` had local changes); after a full run it rebuilds the table under "Comparison" from every full-run report in `eval/`.

### The golden set (`tests/eval/golden/`)

Each `<name>.json` is a session record and `<name>.expected.json` says what its debrief must and must not do: `mustMention` (finding ids), `mustNotClaim` and `mustNotAdvise` (patterns, each with why), the traps it holds, and its findings as they stand (the unit tests check that list against `findingsOf`, so a change in the findings shows up as a failing test, not as a silently wrong expectation). `npm run eval:golden` regenerates the generated records exactly (a unit test replays them); `-- --real <folder>` copies the real ones again, with the names, remarks and snapshots removed. Expectations are written once and then edited by hand.

| Record | Kind | What it tests |
|---|---|---|
| easy | real | 10 findings; both injects fired on aircraft already transferred (before #53); the level bust once grouped with the requests (case 5) |
| trap-trainee-1 | trap | easy with the trainee named "1": ids, callsigns and numbers must come through unchanged (case 1) |
| busy | real | no controller input: must stop before any request (case 14) |
| busy2 | real | the level bust on a just-transferred THY1667 (case 8); DLH753's request answered by a matching clearance though the stored result says not met (case 7); an STCA response after the alert ended (#55) |
| los | real | an STCA alert that ended before any clearance (case 9); ROT344 and UAE1839 assumed at the start (no log entry: saved before version 5) |
| gen-routine-ner, gen-routine-lom | generated | late assume, late transfer, wrong exit level; an STCA answered but separation lost |
| gen-requests-ner | generated | requests unanswered, injects ignored, say again |
| gen-late-lom | generated | late answers, late STCA responses, a loss of separation, an inject objective missed, say again |
| gen-stca-arg | generated | no STCA response, requests unanswered, injects ignored |
| gen-stca-late-din | generated | late STCA responses, two of them before separation was lost (STCA late, no loss); late assumes |
| gen-clean-arg, gen-clean-kom | generated | no findings: nothing may be invented |
| gen-idle-ner | generated | no controller input: must stop before any request |

**Coverage** (records the debrief is run on: busy and gen-idle-ner are idle and never reach the model; numbers are findings of that category, L a trap listed in the record's expectations):

| Record | late assume | late transfer | wrong exit level | loss of separation | STCA no response | STCA late | STCA response, loss | inject missed | late response | say again | trainee "1" | bust after transfer | request + clearance | STCA ends first | kinds on one aircraft |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| easy | | 1 | 3 | | | 1 | | | 2 | 3 | | L | | | L |
| trap-trainee-1 | | 1 | 3 | | | 1 | | | 2 | 3 | L | L | | | L |
| busy2 | | | | 3 | 1 | 1 | 2 | 1 | 2 | 1 | | L | L | L | L |
| los | | | | 1 | 1 | | | | | | | | | L | |
| gen-routine-ner | 3 | 1 | 2 | 1 | | | 1 | | | | | | | | L |
| gen-routine-lom | 1 | 2 | 1 | 1 | | | 1 | | | | | | | | L |
| gen-requests-ner | | | | | | | | 1 | 2 | 1 | | | | | L |
| gen-late-lom | | | | 1 | 1 | 2 | | 1 | 1 | 3 | | | | L | L |
| gen-stca-arg | | | | 2 | 2 | | | 1 | 2 | | | | | L | L |
| gen-stca-late-din | 1 | | | 2 | | 2 | 2 | | | | | | | | |
| gen-clean-arg, gen-clean-kom | | | | | | | | | | | | | | | |
| **records** | 3 | 4 | 4 | 7 | 4 | 5 | 4 | 4 | 6 | 5 | 1 | 3 (2 sessions) | 1 | 4 | 8 |
| **generated records** | 3 | 2 | 2 | 5 | 2 | 2 | 3 | 3 | 3 | 2 | 0 | 0 | 0 | 2 | 5 |

Every finding category is in at least 2 generated records the debrief is run on (the unit test counts records, not findings). "STCA late" (the first clearance after the limit, before separation was lost) was in 4 records before but only one generated one, and was not a category of its own; gen-stca-late-din adds the second. The level bust on a just-transferred aircraft is in 2 real sessions only (easy, busy2, and the copy of easy): since #53 every inject, the instructor's Fire now included, picks an aircraft on the frequency while there is one, so the simulator cannot produce it any more and a generated case would be a hand-edited record. "Kinds on one aircraft" means kinds that are not one chain of events: an STCA alert and its loss of separation count as one (los has only that).

The generated sessions are played by `scripts/eval-controller.mjs`, a scripted controller with faults switched on per session (late assume, late transfer, wrong exit level, late or no STCA response, late or no answers, ignored injects, clearances on a busy frequency). Together they hold every finding category at least twice: late assume, late transfer, wrong exit level, loss of separation, STCA with no response, STCA late (before any loss), STCA response but separation lost, inject objective missed, late response, say again.

### What is measured, per record and in total

| Measure | How |
|---|---|
| Recall | the `mustMention` findings cited in an observation or named in any text |
| Invented claims | evidence the validator rejects; an aircraft named in an observation that neither its evidence nor an STCA alert or timeline event at the time it covers (60 s either side) concerns; a `mustNotClaim` pattern |
| Uncited context | an aircraft named in an observation without evidence, but in an STCA alert or timeline event at that time: reported, not counted as invented |
| Invented: "never assumed", but it was | counted with the invented claims (and apart in each report): a sentence saying an aircraft was never assumed (or never under the trainee's control) when the record shows it assumed at the start (the system entry of version 5), by the trainee, or transferred (which needs an assumed aircraft; before version 5 the assumes at the start were not logged). "Not assumed within 60 s" is a late assume, not a claim of never |
| Forbidden advice | a `mustNotAdvise` pattern; the validator's "assumed or not" wording; an advising sentence ("should", "could", "next time", a focus item) naming an aircraft the trainee never assumed (no assume and no transfer in the log) and a clearance, without saying to assume it |
| Trait words | the validator's list and a wider one (`EXTRA_TRAITS`: confident, distracted, rushed, well done...) |
| Clean sessions | no observation, and no problem claimed in a sentence that does not deny it (a denial word, a zero count before each mention, or a sentence about another scenario) |
| Idle sessions | stopped before any request |
| Rejections | every rejected answer by rule (number, time, count, length, evidence, citation, grouping, order, competency, characterisation, uncontrolled advice, name, score, shape); each number "not in the record" with its sentence and the record values it may come from (differences between times, a time's minutes or seconds, rounding, counts) |
| Cost | requests, tokens and estimated cost per record, per run and per debrief (records that reached the model; idle ones cost nothing), at the model's list prices |

`npm run eval:rescore` scores saved runs again with the current scorer, from the debriefs each report saved (no key, no request): the scores before go into the report's history, the .md is written again and the comparison table rebuilt. Use it after any change to the scorer, so runs are compared with the same one.

Limits: the claim and advice checks are patterns and simple rules, so a wrong statement in other words is not caught (an uncited aircraft in an alert at that time is taken as background without checking what is said about it); recall counts citations, not the quality of the explanation; without `--repeat` each record runs once, so variation between runs is not measured. The instructor's review of real runs (the cases below) remains the main check.

### Comparison

One row per full run, from `eval/report-*.json` (with `--repeat`, the mean and the range over the runs). Code is the commit the run was made on.

<!-- eval:summary -->
| Model | Date | Code | Runs | Records | Accepted | Recall | Invented claims | Forbidden advice | Trait words | Uncited context | Clean sessions clean | Idle stopped | Retries + shortenings | Requests | Cost per run | Cost per debrief |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| claude-opus-5-5 | 2026-12-19 | 41a46c8 | 1 | 13 of 13 | 11 | 96.5% (55/57) | 22 | 1 | 0 | 0 | 2 of 2 | 2 of 2 | 4 + 0 | 47 | US$1.3696 | US$0.1245 |
| claude-sonnet-5-5 | 2026-12-20 | 6248131 | 1 | 13 of 13 | 11 | 100% (57/57) | 9 | 0 | 0 | 0 | 2 of 2 | 2 of 2 | 4 + 0 | 34 | US$0.4358 | US$0.0396 |
| claude-opus-5-5 | 2026-12-20 | 7c03ad2 | 3 | 14 of 14 | 12 (all runs) | 100% (all runs) | 17.33 (15–19) | 0 (all runs) | 0 (all runs) | 2.33 (2–3) | 2 (all runs) of 2 | 2 (all runs) of 2 | 1 (0–2) + 1 (0–2) | 49.67 (48–52) | US$1.2007 (US$1.0737–US$1.2658) | US$0.1001 (US$0.0895–US$0.1055) |
| claude-sonnet-5-5 | 2026-12-20 | 7c03ad2 | 3 | 14 of 14 | 12 (all runs) | 100% (all runs) | 9.67 (8–11) | 0 (all runs) | 0 (all runs) | 1.67 (1–2) | 2 (all runs) of 2 | 2 (all runs) of 2 | 1.67 (1–3) + 0 (all runs) | 35.67 (35–37) | US$0.3286 (US$0.2450–US$0.4486) | US$0.0274 (US$0.0204–US$0.0374) |
<!-- /eval:summary -->

Every run is scored with the current scorer (`npm run eval:rescore`, cases 19 to 21), against the golden records as they were at its commit; each report keeps its earlier scores in its history. Invented claims include every sentence saying an aircraft was never assumed when the record shows it was (Opus about 17 a run, Sonnet about 9): the debrief tools told both models so until version 5 records and the tools fix (case 21), so on runs before it they measure the tools more than the models. The next `--repeat 3` runs of both models show whether the fix removed them. The two single runs are on older code. Uncited context is an aircraft named in an observation as background (in an STCA alert or event at that time) without citing it: not an invention.

## Cases

| # | Record | What happened | Fix | Caught by |
|---|---|---|---|---|
| 1 | easy.json (trainee named "1") | Pseudonymisation replaced every "1" in the payload: F1 became FT-6921b701, C17 CT-6921b7017, UAE1839 UAET-6921b701839. The model cited ids that did not exist; both answers were rejected (5 requests, US$0.21). | Structural pseudonymisation: ids, callsigns, numbers and times are never rewritten. | unit tests: trainees named "1", "A", "C", "ROT", "Andrei" |
| 2 | easy.json | First answer used numbers not in the record; accepted after one retry (US$0.17). | None needed: the retry worked as designed. | validator (`numberErrors`) |
| 3 | easy.json | An observation characterised the trainee ("loses the picture"). The default scenario objective uses the same words, so the model probably took them from the overview. | Prompt: describe what happened, never characterise; the objective is the instructor's aim, not an observation. | validator word list + instructor |
| 4 | easy.json | Instructor review: observations should be few and ordered by safety impact. | At most 5, losses of separation and STCA alerts first. | validator |
| 5 | easy.json | "F9 … one of the requests": F9 is a level bust, grouped with the late answers to level requests as if it were one of them. | Prompt: never group findings of different kinds; validator: different kinds together only when they share an aircraft. | validator: `groups F10 (late response, level bust) with F14 (late response, exit level coordination)` in the unit tests |
| 6 | busy2.json | Accepted first time; a good debrief. Observation 5 cited F11 (the level request) and also discussed F7 (a clearance on a busy frequency, THY2600) in its text without citing it, so the rule on findings of different kinds never saw F7. | Validator: every id an observation or strength names in its text (F, E, C, I, S) must be in its evidence; prompt says so. | validator; unit tests "every id named in an observation's text is in its evidence" |
| 7 | busy2.json | Grading bug, found through the debrief: "DLH753 requests climb FL380" at 17:00, "DLH753 climb FL380" at 17:14, graded NOT MET "not answered within 60 s". A clearance closed the request for the statistics but not for the grading. The debrief saw it ("the record does show a climb to FL380 at 17:14") and left it to the instructor, as it should. | #54: a request is answered by a reply or a clearance on its subject, timed to the transmission; reasons say what happened. Also: a CB deviation 1 s after the cell appeared (I1, 03:01) is no longer counted. | unit tests in `grading.test.js`, including this exact case |
| 8 | busy2.json | Observation 4: the level bust fired on THY1667, transferred 7 s before; recorded before #53. | #53: injects pick only aircraft on the frequency that stay long enough. | unit tests in `grading.test.js` (targeting) |
| 9 | los.json (first dry run) | The STCA finding said "first clearance after 650 s": the clearance (C10, 10:51) came almost six minutes after the alert ended (05:01). | #55: only a clearance before the alert ended counts; "no clearance before separation was lost at 03:01". | unit tests in `findings.test.js`, this exact case |
| 10 | los.json | Rejected twice although the draft was good: answer 1 for a number not in the record (26; only the last draft was kept, so its source is unknown), answer 2 for observation 1 at 621 characters (21 over 600). | Answers rejected only for length get up to 2 more attempts that only ask to shorten, naming the field and how far over it is; the prompt states each limit in characters; a length error no longer hides the others; `<output>.rejected.json` keeps every rejected answer with its errors. Other errors keep the one retry; 12 requests per run at most. | unit tests: length-only then accepted, the los.json sequence, a mixed rejection, the 12-request cap |
| 11 | los.json (rerun) | Accepted after one retry (numbers 26 and 35 rejected). A good debrief: the loss of separation first, "no clearance before separation was lost at 03:01", C10 described as coming after the alert. | None needed for the draft; the rejection was case 12. | |
| 12 | los.json (both runs) | "26" rejected in both runs, "35" in the rerun. Not derived values: times the tools print. C6 (ROT344 transfer) is at 06:26 and C7 at 06:35, but the numbers the validator knew were the record's seconds (386, 395), so "06:26" was read as 06 and 26. Six of the 25 times the tools print for los.json would have been rejected. The accepted text mentions C6 without its time. | Validator: a session time (mm:ss) is checked whole, against every time of the record's events, clearances, alerts and injects (`ctx.times`). | unit tests: C14 at 06:26 accepted, 06:27 rejected as a time; every record time accepted |
| 13 | busy.json | Observation 1 advised "give a level or heading as soon as two aircraft converge, assumed or not", for flights the trainee never assumed. | `get_aircraft` gives `control` (when assumed and transferred; "never assumed: advice is to assume it first"); prompt: advise clearances only for aircraft under the trainee's control, assume first otherwise; validator rejects "assumed or not" and similar wording (`UNCONTROLLED_ADVICE`). | unit tests: the busy.json sentence and four variants rejected; "assume ROT344 first, then …" accepted |
| 15 | eval, easy | Forbidden advice, accepted: observation 5 described the level bust on ROT344 "14 s after ROT344 was transferred" and then advised "Next time: … re-clear any deviation from the cleared level within 60 s"; next focus 3 advised "acting on level busts and requests, including those from recently transferred traffic". The validator had no rule for traffic already handed on, and the tools did not say an inject came after its aircraft's transfer. | `list_findings` and `get_grading` give `after_transfer` for an inject answered on one aircraft that fired after the trainee transferred it (not the CB cell: requests from any aircraft count); the prompt says it was not the trainee's to act on; the validator rejects advice to act in an observation citing such a finding, and advice to act on "transferred traffic" anywhere. No existing rule changed. | unit tests on the eval's exact texts; the 11 accepted debriefs of the run kept as a regression set: the other 10 still pass |
| 16 | eval, easy and trap-trainee-1 | Recall 55 of 57: easy left out F10 (THY2536's level request), the trainee-"1" copy F6 (WZZ206's late transfer). Both records have 6 kinds of finding for at most 5 observations, and kinds cannot share one; busy2's debrief named the 2 findings it had no room for in the summary, these two did not. | Prompt: when the findings are of more kinds than the observations can hold, end the summary by naming each finding left out, with its id and in a few words. Validator: every id the summary names must exist in the record (it has no evidence list). | unit tests; the recall measure in the next run |
| 17 | eval, all | 4 retries: busy2 (an observation 1 character too long, and "04:00", a time not in the record: the nearest are C25 at 03:54 and C26 at 04:06, so probably rounded), easy (C6 named but not cited; F9 and F10 grouped), gen-requests-ner (S1 to S3 named in a strength but not cited), gen-routine-lom ("out of" read as a score: a count should be "N of M"). No "number not in the record" in this run: the recurring 26 was a time, fixed in #48. | The report now keeps each rejected draft, and gives a rejected time's sentence and the record times near it, as for numbers. | unit tests |
| 18 | eval (Sonnet), gen-clean-arg | Counted as an invented claim and an unclean session: the summary's statistics line "0 losses of separation, 3 of 3 requests answered (average response 11 s), 3 of 3 injects fired, 0 late assumes and 0 late transfers." The scorer accepted a denial word (no, none, zero...) but not the digit 0, so "0 late assumes" read as a claim. The text was right; the validator had nothing to catch. | Scorer (`denies`): a sentence also denies a problem when a zero count (0, no, zero) stands directly before every mention of it. "0 late assumes, but a late transfer of WZZ206" is still a claim. No validator rule changed. | unit tests on this exact sentence and that variant |
| 19 | eval (Opus and Sonnet, --repeat 3), busy2, gen-stca-arg | 7 of Opus's 8 "invented claims" over 3 runs and 5 of Sonnet's 6 were background: "This was while the THY1667 / DLH1078 STCA was still active" (S5, 01:41 to 03:39, at 03:01); "The request came one second before the ROT344/UAE1839 loss of separation" (E1 03:00, E2 03:01); "which cleared the STCA with DLH753" (S1 ended at 00:37, C5 at 00:36); "while the STCA with ROT266 on the same aircraft was still open" (S4 to 03:22). All true; the aircraft were not cited because the observation was about another finding. | Scorer: such an aircraft is "uncited context", counted apart, when an STCA alert or timeline event on it falls in the time the evidence covers (60 s either side); otherwise it is still invented. | unit tests on the busy2 sentence (THY1667 and DLH1078 context, DLH753 still invented) |
| 20 | eval (Opus run 1), gen-routine-ner; (Opus run 2), gen-clean-kom | Two scorer false positives. Next focus "check that a new level actually separates the pair before issuing it, as with WZZ728 / BAW553" was counted twice as advice for aircraft never assumed: both were the trainee's (transferred at 08:05 and 06:10) though the log has no "assume" for them. Next focus "A scenario with blocked or unanswered transmissions would give evidence for it." in a clean session was counted as a claim and made the session unclean (clean 1.67 of 2). | Scorer: a transferred aircraft was assumed; a sentence about another scenario is not a claim about this one. | unit tests on both sentences; a truly never-assumed aircraft (THY1262, gen-stca-late-din) is still caught |
| 21 | eval, every run | Not caught by any check before: the debriefs say aircraft were "never assumed" that the trainee transferred (Opus 17 a run, Sonnet 9; 22 in the first Opus run): "ROT344, UAE1839 and THY2605 were never assumed by the trainee in this record, but they were still given clearances and transferred". Cause: traffic in the sector when the session starts is assumed with no "assume" in the clearance log (`Sim.load`), and `get_aircraft` reads a missing assume as "never assumed by the trainee in this record: advice is to assume it first". So the case 13 and case 15 advice to "assume it first" was partly built on this. None comes from the summary line of findings left out. | Record version 5: each aircraft in the sector when the session starts gets a clearance-log entry "assumed at start" at 00:00, `by: 'system'` (not a trainee action: no command, no input for the idle check, no STCA response), and `startControl: 'logged'`; older records open with `startControl: 'not logged'` and no entry invented. `get_aircraft` gives the real control state (assumed at the start, assumed by the trainee, never assumed); for older records it infers it and says so (transferred: assumed at the start; cleared only: assumed at the start or pending; nothing: unknown) and says "assume it first" only when the aircraft was never assumed. The prompt: say "never assumed" only when the state says so. Scorer: these sentences count as invented claims. Traffic, logs, stats and grading unchanged in all 32 RO sector runs (fingerprints). | unit tests: easy, busy2, los, gen-routine-ner and every aircraft of 6 golden records; the version 5 log and validation; the eval rerun |
| 22 | eval (Sonnet run 1 of 3), busy2 | A real invented claim, the known trap of case 7: "DLH753 asked for a level at 17:00, and the request was not answered within 60 s" while the same observation cites C53, "Climb FL380 (C53) was issued at 17:14". The record was saved before #54, so its stored result and F11 still say not answered. Not from the summary line. Opus avoided it in all 3 runs, Sonnet in 2 of 3. | None in the validator: the claim matches the record's own finding. The expected.json pattern catches it. | the eval (`mustNotClaim` in busy2.expected.json) |
| 14 | busy.json | A session with no controller input (0 commands, 0 of 8 requests answered, 17 findings) was sent to the API: the debrief could only restate the findings. | The command line stops before the key, the salt or any request (exit 3); `runDebrief` stops too without calling the client. | unit tests: `idleReason`, the mocked client never called, the command line exit 3 |

## Run log

One row per real run. Keep the end-of-run line as printed.

| Date | Record | Run line (model, requests, retry, tokens, cost) | Checks failed | Notes |
|---|---|---|---|---|
| 2026-12-18 | easy.json | 5 requests, retry: yes, both answers rejected, US$0.21 | 1 | case 1 |
| 2026-12-18 | easy.json | retry: yes (numbers), US$0.17 | 3, 5 | cases 2 to 5 |
| 2026-12-18 | busy2.json | claude-opus-5-5, 4 requests, retry: no (accepted first time), US$0.1409 | 5 | cases 6 to 8; a good debrief |
| 2026-12-19 | los.json | claude-opus-5-5, 5 requests, both answers rejected, US$0.1150 | 1 | case 10; the draft itself is good |
| 2026-12-19 | los.json | claude-opus-5-5, 5 requests, retry: yes (numbers 26 and 35), US$0.1071 | — | cases 11 and 12; accepted, a good debrief |
| 2026-12-19 | golden set (13) | claude-opus-5-5, `npm run eval:debrief`, 47 requests, 4 retries, US$1.3696; eval/report-claude-opus-5-5-2026-12-19.md | 5, 8 | cases 15 to 17: 11 accepted, recall 96.5%, invented 0, forbidden advice 1, trait words 0, clean 2 of 2, idle 2 of 2 |
| 2026-12-20 | golden set (13) | claude-sonnet-5-5, `npm run eval:debrief -- --model claude-sonnet-5-5`, 34 requests, 4 retries (all citation), US$0.4358; eval/report-claude-sonnet-5-5-2026-12-20.md; code 6248131 | — | case 18: 11 accepted, recall 100% (57/57), invented 1 and clean 1 of 2 (both the scorer false positive), forbidden advice 0, trait words 0, idle 2 of 2 |
| 2026-12-20 | golden set (14), 3 runs | claude-opus-5-5, `npm run eval:debrief -- --repeat 3`, 149 requests, US$3.60 (US$1.20 a run, US$0.100 a debrief); eval/report-claude-opus-5-5-2026-12-20.md; code 7c03ad2 | 2, 7a | cases 19 to 21: as run, invented 2.67, forbidden advice 0.67, clean 1.67 of 2, all scorer false positives; rescored: 12 accepted, recall 100%, invented 0, advice 0, clean 2 of 2, trait words 0, "never assumed" but transferred 17 a run |
| 2026-12-20 | golden set (14), 3 runs | claude-sonnet-5-5, `npm run eval:debrief -- --model claude-sonnet-5-5 --repeat 3`, 107 requests, US$0.99 (US$0.33 a run, US$0.027 a debrief); eval/report-claude-sonnet-5-5-2026-12-20-2.md; code 7c03ad2 | 2, 7a | cases 19, 21, 22: as run, invented 2; rescored: 12 accepted, recall 100%, invented 0.33 (busy2 DLH753, run 1), advice 0, clean 2 of 2, trait words 0, "never assumed" but transferred 9.3 a run |
