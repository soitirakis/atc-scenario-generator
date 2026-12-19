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
