# Changelog

## Unreleased

### Session replay
- **Replay a recorded session in the debrief.** Session records version 7 keep what an exact replay needs: the injects and wind as loaded and every controller and instructor action with its simulated second (clearances, assumes, transfers, answers, injects fired, held, moved or edited by hand, pseudo-pilot actions, wind changes), logged at the Sim's public methods (`REPLAY_OPS`). The replay runs on a Sim of its own, never the live one, and is offered only once it reproduces the record exactly; older records and records the current version no longer reproduces say why. Read-only radar, play and pause, 1× to 16×, a slider with markers (injects, STCA, losses of separation, findings), the log as it happened, and "Replay from 30 s before" on findings and AI evidence.
- **The trainee's view.** The trainee's radar view (centre and size) is logged when it changes, at most once per simulated second, in the record (`views`); the trainee window sends it to the instructor window. The replay draws it as a rectangle, with an option to follow it, a dwell summary per view width and per part of the sector, and, beside each STCA finding, how long each aircraft of the pair had been outside the view before the alert and before separation was lost (information, not a finding).
- The generated golden records of the AI debrief eval are regenerated as version 7 (only `replay` and `views` added; findings unchanged). Traffic, grading and statistics are unchanged.

### Traffic levels
- A **?** left of the Traffic selector explains Foundational, Intermediate and Advanced: aircraft typically and at the peak in the training sector (5 sample sessions of the chosen length, flown headless as for the exercise brief), the share climbing or descending, injects per session length and their order, built-in conflicts, military activity, weather, the injects Generate with Claude asks for, and a sentence on what each level adds. Every number comes from the generator's settings (`INJECT_POOL`, `injectCount`, `conflictsFor`, `CLAUDE_INJECTS`, now exported from `src/scenario.js`, and `DIFF`), checked against the builder in a unit test. Keyboard accessible; Space no longer starts the clock while focus is on a button that opens a panel or inside one. Traffic is unchanged.

### Data and AIRAC
- eAIP Romania edition 2026-11-26. The AIRAC script reads the amendment labels from the page footers and checks the closed Ukrainian gate against each edition; `--status-file` writes the result as JSON.
- Weekly AIRAC check (GitHub Actions): opens an issue when the data is behind the edition in force, a new edition is published, a closed gate's points change, or the report fails.

### AI debrief (optional)
- **The AI debrief in the app.** In the debrief (solo and instructor window), Claude drafts a debrief of the findings with your own Anthropic API key, kept in memory for the tab unless you choose to remember it on the device; it goes only to Anthropic's API, never into records, exports, the PDF or the trainee window. The same agent, prompt and checks as the command line (now one shared core). The draft is reviewed item by item: accept, edit (your words, marked, with every version kept) or delete, with a counter, no accept-all, Draft again keeping earlier drafts, and evidence ids that jump to their line and show the radar picture of that moment. The review is saved with the session (records version 6). The PDF prints only the accepted and edited items, under "AI-drafted, approved by instructor", with "AI draft: N items, X accepted as written, Y edited (Z edits), W deleted" and a note for items still pending; the trainee window shows the approved text once every item has a decision. Radar pictures are now also taken when each STCA alert on your traffic starts (at most 8), with the aircraft positions, so the clicked item's aircraft are ringed when a picture is enlarged. Debriefs say "level change", "climb" or "descend" for flight levels, never "altitude change".
- Records saved by an older version of the simulator are re-graded with the current rules where the record allows it, before the debrief: a level request answered by a level clearance is met (it was "not answered" before #54), an inject on an aircraft already transferred and an objective still open at the end are not graded. Results that cannot be re-graded from the record are marked as graded by an older engine. The command line and the debrief output list both for the instructor; the model is told the same. Records keep the version they were saved as (`savedVersion`) when stored upgraded.
- The debrief no longer says flights were "never assumed" that were the trainee's from the start. Session records version 5 log the traffic in the sector when the session starts (assumed then) as a system entry, "assumed at start" at 00:00, not counted as a controller action; older records still open, and the debrief tools infer each aircraft's control state from them and say it is inferred. "Assume it first" is advised only for an aircraft never assumed. The eval counts "never assumed" sentences about an aircraft that was as invented claims, scoring each saved run against the golden records of its own commit. Traffic, grading and statistics are unchanged.
- `npm run debrief -- <record.json>`: a draft debrief by Claude for the instructor, from the command line with `ANTHROPIC_API_KEY`. It reads the record through read-only tools, explains the findings with ids that exist in the record, and is validated before it is printed (no new findings, no scores, no names; one retry). Names, remarks and snapshots are never sent; the trainee is a pseudonymous id with a private salt (`DEBRIEF_SALT` or a random `.debrief-salt`). Pseudonymisation is structural (ids, callsigns and numbers are never rewritten); a run whose answers are all rejected leaves its last draft in `<output>.rejected.json`. The model is pinned with no fallback; numbers must come from the record; every run ends with the model, retry, tokens and estimated cost. Times are checked whole ("06:26" was rejected as the number 26). Advice only for aircraft the trainee had assumed. A session with no controller input stops before anything is sent. Answers rejected only for length get up to 2 attempts to shorten, told which field is over and by how much. At most 5 observations, by safety impact, describing what happened, never grouping different kinds of finding; an eval plan for real runs (`docs/DEBRIEF-EVAL.md`). The web app is unchanged.
- Evaluation suite: `npm run eval:debrief` runs the debrief on a golden set (`tests/eval/golden/`: 4 real sessions without names, a trainee named "1", 9 generated sessions covering every finding type twice, 2 clean and 2 idle sessions, the known traps) and scores recall, invented claims, forbidden advice, trait words, clean and idle sessions, rejections by rule (with the likely source of each number "not in the record") and cost; `--model` to compare Opus 5.5 and Sonnet 5.5, `--only`, `--max-usd` (default 3). Reports in `eval/`; never runs in CI. First Opus run (US$1.37): no advice to act on traffic already transferred (tools give `after_transfer`, new validator checks); rejected times traced like numbers; findings the 5 observations have no room for are named in the summary, with ids that must exist. The Opus 5.5 cache-read price is corrected to US$0.20 per million tokens (it was US$0.40, so estimates ran slightly high). One report per model and run (`eval/report-<model>-<date>.md`/`.json`, with the commit it ran on), never overwritten, and a comparison table of every run in `docs/DEBRIEF-EVAL.md` and the README; `--repeat N` runs every record N times and reports the mean and spread of each measure and how often each finding was missed. First Sonnet 5.5 run (US$0.44). "STCA late" (no loss of separation) is a category of its own, now in 2 generated sessions (gen-stca-late-din added). The scorer no longer reads "0 late assumes" in a statistics line as a claim. `npm run eval:rescore` scores saved runs again without any request, keeping the old scores in each report's history. Scorer: background aircraft in an alert at that time are "uncited context", not invented; a transferred aircraft counts as assumed; a sentence about another scenario is not a claim; new count of debriefs saying a transferred aircraft was never assumed (the debrief tools say so for traffic assumed at the start: to fix). Cost per debrief in the comparison table.

### Grading
- CB cell: the objective says requests from any of your aircraft near the cell count, not only the flight the inject names; a result that failed on another aircraft says so ("DLH2098 deviation request not answered, 05:02; the cell is ahead of DLH43, and requests from any of your aircraft count"). Saved records keep their wording.
- An objective still open when the session ends is "not graded", with the reason ("the session ended before LRTRA100T was active", or "ended 300 s after activation, before the 10 min window closed"); it no longer stays "pending" in the record and the debrief.
- STCA response time: only a clearance to either aircraft before the alert ended counts (a clearance at 10:51 was counted for an alert that ended at 05:01); the finding says "no clearance before separation was lost" or "no clearance to either aircraft before the alert ended". A reply to the next sector's coordination after the flight was transferred is refused.
- A pilot request is answered by a reply or by any clearance on its subject (a level clearance, partial or not, for a level request; a heading or a direct for a deviation or a direct), timed to that transmission: a level request cleared by "climb FL380" was graded "not answered". Not-met reasons say what happened ("no clearance or reply within 60 s (requested FL380)"). A deviation less than 30 s after its request is not counted against the trainee.

### Injects and grading
- Injects the trainee must answer on one aircraft pick only a flight on their frequency that stays long enough to answer; with none they wait (up to 5 min, logged for the instructor) or fire with nothing to act on. An objective is not graded when its aircraft could not be cleared or left first.
- The STCA response time in findings counts from when the trainee could first clear either aircraft (session records version 4, `clearableAt`).

### Practice mode
- Practice / Instructor switch in the top bar of the single window, remembered in the browser, Practice for a first-time visitor: Practice shows the sector, traffic, Start, radar, priorities, command line, voice and the debrief, and hides the instructor's tools. Only the view changes.

### Scenarios, records and progress
- Exercise brief in the instructor window: a headless run of the scenario (flights assumed, no clearances), its traffic per minute with expected vertical movements and the peak, built-in conflicts and STCA, injects near the peak, objectives, the ten ICAO ATCO competency names, expected controller actions, warnings and keyword hints, with a PDF export.

### Findings
- Findings in the debrief and the PDF: late assumes and transfers, wrong exit levels, losses of separation, unresolved STCA alerts (no clearance within 60 s of the alert, or a loss of separation; response times shown), late responses, inject objectives not met and clearances on a busy frequency, each with the record ids it rests on, the measured value against its limit and an ICAO ATCO competency; a count per competency over the same ten names as the exercise brief, no score.
- Session records version 3: ids on timeline events, clearances and injects, and an STCA alert log; older records still import.

## 1.0.0 (2026-11-14)

The first release: pull requests #1 to #40. #12 and #14 were closed unmerged and replaced by #15 and #16.

### Simulation
- Romania (Bucharest ACC, LRBB) radar training simulator on real AIP data: sector polygons, VOR/DMEs, FRA points, aerodromes; seeded, repeatable traffic with built-in conflicts.
- Main airports for arrivals and departures, generalised per country (#2).
- Sector routine: assume and transfer of control, agreed exit levels, late assumes, late transfers and wrong exit levels in the debrief (#8); an emergency descent releases the agreed exit level (#17).
- Per-type aircraft performance from OpenAP WRAP, ISA airspeeds and wind; speed, Mach and rate clearances (#11).
- Sector volumes: vertical layers (KOMAN 1/2), delegated airspace, modules built from several AIPs, upper-airspace-only units (#29).
- Seeded random numbers throughout (#26).

### Injects and grading
- A measurable objective for every inject type, graded live and in the debrief (#16).
- Military area activation uses a real TRA layer from eAIP ENR 5.2 (#20); strict ENR 5.2 limits (#23).
- Readback error and similar-callsign injects (#24).
- Civil-military training constructs: COMLOSS and QRA scramble, non-RVSM OAT formation, short-notice military area extension (#25).

### Radar, safety nets and tools
- Data blocks placed around tracks to avoid overlap; draggable labels (#5).
- APW, CLAM, RAM and an MTCD list alongside STCA (#21).
- Range-bearing line, SEP and a what-if level probe (#22).

### Radio and voice
- Command line in controller shorthand; pilot readbacks that occupy the frequency, "say again" when busy (#24).
- Pilot voices: readbacks and requests spoken in ICAO phraseology with telephony designators, local English voices only, offline (#37).
- Readback slot of 4 s (#39).
- Voices speak only at 1× sim speed (#40).

### Instructor and trainee
- Instructor and trainee windows synced over BroadcastChannel: inject timeline, pseudo-pilot, live grading; the trainee sees only what a controller would know (#10).

### Scenarios, records and progress
- Scenario export and import with validation; a library of sample scenarios (#18), including a night shift on the collapsed KNL sector (#23).
- Session records: local history with debrief, replay, export and import (#31).
- PDF debrief with radar snapshots and instructor remarks (#33).
- Progress view per trainee, with an optional PDF progress page (#35).
- Suggest next scenario from a trainee's records, with reasons, loaded only on Accept (#36).

### Data and AIRAC
- AIRAC update script: diff against the eAIP, report points that lose their FRA role (#1); source links follow `--write` (#7); eAIP edition 2026-10-29 (#7).
- Hungary (LHCC) added as the second country (#3), with `npm run airac -- --country HU` (#6), then withdrawn pending HungaroControl's written consent; its parsers stay, tested on synthetic fixtures (#32).
- Data permissions: where each source stands, attribution "Source: AIP Romania © ROMATSA", what GPL-3.0 covers (#34).
- OpenAP performance data source and GPL-3.0 licence documented (#15).

### Build, tests and CI
- Single-file build deployed to GitHub Pages from CI (#4).
- Coverage gate, test strategy, README screenshots and GIF (#9, #19); bundled fonts and test counts checked against the docs (#26).
- Vite 8, Vitest 5, Dependabot (#27); dependency updates (#28, #30).
- CI runners pinned to ubuntu-24.04, Chromium installed without apt (#38).
- `main` protected; CLAUDE.md notes it (#13).
- User guide with reproducible screenshots (`npm run guide:shots`) and this changelog.
