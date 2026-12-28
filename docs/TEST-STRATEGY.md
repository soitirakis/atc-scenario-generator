# Test strategy

This document describes what each test layer covers, and why it is there.

## Layers at a glance

<!-- test-counts:start -->
| File | What it covers | Tests |
|---|---|---|
| `tests/unit/airac.test.js` | ENR 4.1 and 4.4 parsers against fixtures, the FRA role rule, AIRAC diffs and edition dates, amendment labels from the page footers, the closed-gate check, which issues the weekly check opens, the workflow file | 29 |
| `tests/unit/areas.test.js` | ENR 5.2 parsers (PDF text, HTML table text), strict vertical limits and the known AIP misprints, loading the areas | 20 |
| `tests/unit/civmil.test.js` | military data (training constructs), OAT tracks and non-RVSM minima, the COMLOSS chain, short-notice extensions | 12 |
| `tests/unit/cmdline.test.js` | command line shorthand, malformed input, callsign completion | 17 |
| `tests/unit/country.test.js` | Romania data integrity and the country loader | 15 |
| `tests/unit/geo.test.js` | projection, AIP coordinate parsing, plane geometry, the seeded RNG | 12 |
| `tests/unit/grading.test.js` | per-inject objectives: a pass and a fail case for every inject type, the debrief data; inject targeting (only aircraft on the frequency that stay long enough, over every sector; waiting, skipping, Fire now; not graded when the aircraft was not clearable or left first); an objective still open at the end of the session is not graded (the busy.json military area); a CB cell result names the aircraft the cell is ahead of when another aircraft's request failed (busy.json, DLH43 / DLH2098); nothing answers an event after it ended (coordination after the hand-over, a request after it lapsed or after a transfer); request responses (a reply or a clearance on the subject, partial levels, "unable", late, another subject, a clearance that did not go out, the counts and findings, deviation and direct requests, a CB cell built right ahead) | 73 |
| `tests/unit/link.test.js` | two-window protocol, what the trainee snapshot contains, trainee commands | 14 |
| `tests/unit/nets.test.js` | APW, CLAM, RAM and MTCD on plain data and in the simulator | 21 |
| `tests/unit/performance.test.js` | OpenAP WRAP conversion, ISA airspeeds, wind | 12 |
| `tests/unit/radio.test.js` | readbacks, the busy frequency, one transmission per command line, similar callsigns | 13 |
| `tests/unit/records.test.js` | session record builder and validator, the clearance log, version 3 ids and the STCA alert log (which changes no traffic), version 4 `clearableAt`, version 5 system entries for the traffic assumed at the start (exactly those flights, not commands, validated both ways) and `startControl`, a version 4 record upgraded with no entry invented, import of single records and bundles (version 5 bundles too), storage unavailable | 33 |
| `tests/unit/progress.test.js` | a trainee's progress from fixture records: grouping by name, per inject type (seen, met rate, median, trend), separation and routine per session, the weakest objectives in plain words | 15 |
| `tests/unit/charts.test.js` | inline SVG charts for the Progress view: bars, closest pair against 5 NM, last-sessions squares, escaping; the exercise brief's traffic profile (expected vertical movements, load limit, peak, inject marks) | 9 |
| `tests/unit/findings.test.js` | findings from a fixture record worked out in the header comment: a fail and a pass case for every finding type, settings, competencies from the ICAO names and the inject types' own, `validateFindings` (ids not in the record, aircraft not named, duplicates), the per-competency counts, sessions from the simulator, version 2 records | 55 |
| `tests/unit/brief-ai.test.js` | the exercise brief's AI narrative without the network: what Claude may read (ids for injects, conflicts, the peak, objectives and warnings; the tools; the ids a text names), the checks (a narrative from the brief's own items passes on three library scenarios; citations and their ids; numbers, times and counts only from the brief; never "altitude"; no invented inject, aircraft or id, and a level bust's deviation not taken for a CB cell; length errors that ask to shorten; the shape), the agent (the shared loop with the brief's prompt, tools and schema; a retry named a narrative), the review (one item per section, decisions, history, counter, approval line), scenario files version 2 (the narrative kept, never the key, version 1 and every library file opening, a key refused), the basis (a decision changes nothing, a scenario edit does), the brief PDF (approved sections only, before the warnings, left out when stale), a session record embedding it | 19 |
| `tests/unit/eval-brief.test.js` | the narrative's evaluation without the network: the brief golden set (six scenario files, the generated ones reproduced exactly, every expected.json in step with its brief), scoring canned answers (recall of the injects and the peak, invented inject or aircraft, "altitude", rejections by rule), totals, the report and the comparison table | 5 |
| `tests/unit/ai-debrief.test.js` | the AI debrief in the app without the network: the shared core (the command line re-exports the same functions; no Node, DOM or SDK in the browser modules; SHA-256 equal to node:crypto, so pseudonyms are unchanged; one model table); the browser transport (only api.anthropic.com, the key in its header and not the body, the SDK's API version, the browser-access header, retries on 429/529/5xx, messages for a bad key, no credit, a rate limit, an overload, a server error, the network; runDebrief through it on the findings fixture, with no names or snapshots sent); the key (memory by default, remembered only when asked, Forget, refused storage); the review (items, accept/edit/delete/undo, finished only when nothing is pending, the edit history over several edits and an undo with their times, "edited N×", the counter line and the edit totals, the word diff, the ids in a text, the re-grading banner once for an older record and none for a current one, a draft made before the edit history converted and counted, earlier drafts checked, the picture for a clicked id (that moment within 30 s, otherwise only the nearest, said so) and the aircraft to ring, STCA snapshots with marks and at most 8, the "altitude change" wording rejected and counted as `wording`, the approval line and what gets out of a review (accepted and edited only), the PDF section (heading, model and date, the line, edited marked, the pending note, nothing pending or deleted, before the remarks, the training mark on every page), the trainee snapshot only once the review is finished and only after the session ended, a failed run keeps only the reasons, evidence targets, the nearest snapshot, the stored shape); record version 6 (kept through export and import, an imported key refused, the key in no record, export, PDF, trainee snapshot or log; the key handled in two modules only) | 37 |
| `tests/unit/regrade.test.js` | re-grading saved records with the current rules: busy2's DLH753 request met (cleared 14 s after it) and THY1667's level bust not graded (fired after its transfer), the CB cell kept and flagged as from an older engine, the findings that rested on the old results gone and the others unchanged; easy, los, a pending result at the end (busy), a record saved now untouched; what the overview, `get_grading`, `list_findings`, the prompt and the command line say; `savedVersion` kept through a stored upgrade | 15 |
| `tests/unit/debrief.test.js` | AI debrief without the network: the answer schema, `validateDebrief` (ids not in the record, an observation with no finding, a wrong competency, more than 5 observations, the order by safety impact, findings of different kinds grouped, words that characterise the trainee, an id named in the text but not cited, a strength citing a finding, scores, names, shape and lengths; numbers: counts that are and are not the session's, percentages, x/10, x/100, numbers not in the record), the five tools on the findings fixture (version 4: the first-clearable time and when the response counts reach the model; a version 3 record says it counts from the alert's start), what is never sent, session times checked whole (the los.json 06:26), advice only under control (the busy.json "assumed or not"), idle sessions stopping before the API and at the command line (exit 3); the agent loop with a mocked client (tool calls and results, the pinned model and no fallback, one retry, attempts that only shorten after a length-only rejection, a mixed rejection keeping one retry, the 12-request cap, refusal, cut-off, turn limit, an API error, cost, the end-of-run summary), structural pseudonymisation (trainees named "1", "A", "C", "ROT" and "Andrei": every id, callsign, number and time unchanged, the name never sent; whole-word replacement or a dropped text), the rejected-draft output, the pseudonym and its salt (from `DEBRIEF_SALT`, created in `.debrief-salt` and reused, a bad salt file, no default), no API key or SDK under `src/`; each aircraft's control state from `get_aircraft` (version 5 logged, older records inferred and said so; the easy, busy2 and gen-routine-ner aircraft the debriefs called never assumed), the idle check ignoring system entries | 95 |
| `tests/unit/eval-debrief.test.js` | AI debrief evaluation without the network: the golden set (every record valid, no names, the generated sessions replayed exactly, every finding category twice, 2 clean and an idle generated session, every trap a case and present in its record, expected.json in step with `findingsOf`); scoring canned answers (the accepted los.json debrief, recall, invented claims, forbidden advice, never-assumed advice, trait words, clean and idle sessions, a zero count or another scenario not read as a claim, uncited context, transferred aircraft counted as assumed, "never assumed" statements about transferred aircraft, skipped records); `eval:rescore` gives the same scores with the same scorer and keeps the old ones in history; report names per model and run, `--repeat` spread, the comparison table built from the committed reports and matching the docs; rejections by rule and the source of a number not in the record (the los.json 26 is C6 at 06:26); totals, report.json per model, report.md, the docs blocks; the cost cap in `runDebrief`; model prices | 45 |
| `tests/unit/exercise.test.js` | exercise brief from a fixture scenario and a hand-written trace (worked out in the header comment): traffic per minute and the peak, conflicts and STCA, injects near the peak, objectives and the ten competencies, events, each warning and its setting, keyword hints with the matched word; the assumes change no trajectory; a headless run of the fixture and of every library scenario; the PDF brief | 40 |
| `tests/unit/difficulty-help.test.js` | the traffic levels panel against the generator itself: per level the aircraft simulated, built-in conflicts (and with a conflict objective), injects per session length and their types (`buildLocalScenario`), military and weather from the first length that picks them, the Claude range (`buildClaudePrompt`); the sample session is the exercise run of the builder's scenario; median, peak and climbing or descending share worked out by hand; the sentence on what each level adds; the panel shows each computed number, marks the selected level and escapes text | 9 |
| `tests/unit/recommend.test.js` | suggest next scenario: each rule (repeat the weakest, traffic level up and down, sector not flown recently, overlapping injects), its reasons, and a valid scenario file over 400 generated histories | 19 |
| `tests/unit/phraseology.test.js` | spoken ICAO phraseology: digits and niner, numbers, levels, headings, points, callsigns and telephony (every operator covered), every clearance form, readback errors, requests, voice per callsign, rate to fit the slot | 17 |
| `tests/unit/voice.test.js` | speaking in the radio slot (`RADIO.readbackS`): once, not before or late, cut at the end or on pause, muted, requests not over a readback, rate and volume, the longest readback said whole, only at 1× (nothing above it, dropped not said late, finished not cut when the speed goes up), restart | 14 |
| `tests/unit/pdf.test.js` | PDF debrief from a fixture record: page count, header, objective and criteria, injects, findings and the count per competency, every cited id, stats, timeline, snapshots, remarks, signatures, the training mark on every page, page breaks, text for the PDF fonts | 25 |
| `tests/unit/scenario-file.test.js` | scenario export and import validation, the sample library | 24 |
| `tests/unit/sector-volumes.test.js` | sector layers and vertical limits (KOMAN 1/2), collapsed layers, delegated airspace, several source AIPs, upper-airspace-only units | 27 |
| `tests/unit/scenario.test.js` | local scenario builder and the Claude reply validator | 10 |
| `tests/unit/sim.test.js` | determinism, traffic and built-in conflicts, injects, clearances, the sector routine, pseudo-pilot, performance and wind in the simulator, robustness | 61 |
| `tests/unit/tools.test.js` | range-bearing line, SEP, level probe | 15 |
| `tests/e2e/app.spec.js` | the single window: loading, clearances, injects, data blocks, tools, command line, COMLOSS, no requests to other hosts | 17 × 2 viewports |
| `tests/e2e/two-windows.spec.js` | instructor and trainee windows: sync, what the trainee sees, commands through the link, grading | 9 × 2 viewports |
| `tests/e2e/brief-ai.spec.js` | the exercise brief's AI narrative in the instructor window, with the API mocked: drafting from the brief (its prompt and tools, the key in its header only), the three sections with the counter, ids in the text and the evidence jumping to the brief's line, accept, two edits with their history, delete, the review finished without the scenario counting as changed, the brief PDF without the key, the scenario file keeping the narrative and every decision but never the key, and reopened after an import; a narrative inventing an emergency rejected with the current draft kept, Draft again with earlier drafts kept; the stale banner after a scenario change; nothing in the trainee window | 4 × 2 viewports |
| `tests/e2e/ai-debrief.spec.js` | the AI debrief in the app with the API mocked by route interception: no key (no draft button, how to add one, memory only, gone on reload), Remember with its warning and Forget, a draft with accept, edit and delete, evidence jumping to its finding and its timeline or clearance line, the export and the PDF without the key, reopening from History as left; the counter, an item edited and saved three times with an undo between, its History view (the AI's original, the final text with the changes marked, every step) kept after reopening from History, ids in the text jumping like the evidence buttons; the re-grading banner once above a draft of an imported older record (los.json), and the prompt telling the model not to repeat it; "edited N×, undone"; a draft made before the edit history ("edit history not recorded"); Draft again (asked first, earlier drafts kept, a failed new draft leaving the current one); evidence pictures (that moment, enlarged with the pair ringed; one 3 minutes away said to be the nearest, small, behind a click; a picture without marks); two windows: nothing of the draft in the trainee window until every item has a decision, then the approved text only, labelled, edited marked, the deleted item absent, never the key even when remembered; a session played live taking STCA pictures (at most 8, under 250 KB each, with marks); a draft failing validation (reasons, no draft), an idle session (no call), a 401 explained, the instructor window's trainee link without the key or the draft, no AI section in the trainee window; no horizontal overflow at 400 px | 16 × 2 viewports |
| `tests/e2e/session-records.spec.js` | session history: save, reload, list, open, replay, findings in the debrief with their evidence ids, export one and all, delete, import, no storage | 7 × 2 viewports |
| `tests/e2e/voice.spec.js` | pilot voices with a recording speech engine: readback in ICAO phraseology in its slot, local English voices only, mute and volume remembered, only at 1× (silent at 2×, not cut on speeding up), requests, only the trainee window speaks in two-window mode, no voice installed | 5 × 2 viewports |
| `tests/e2e/scenario-files.spec.js` | export, reload and import round trip, the library in both windows, invalid files | 3 × 2 viewports |
| `tests/e2e/practice-mode.spec.js` | Practice / Instructor switch: Practice for a first-time visitor and what it shows and hides (instructor-only priorities and log lines, the briefing on the Scenario tab, the debrief's record tools), Instructor shows everything, the switch survives a reload both ways, no overflow at 400 px, the same traffic in both modes, no switch in the two-window roles | 3 × 2 viewports |
| `tests/e2e/exercise-brief.spec.js` | exercise brief in the instructor window: every section, every inject finds a flight, the ten competencies, the live session untouched, PDF export, load limit setting, out of date after a change, no overflow at 400 px | 1 × 2 viewports |
| `tests/e2e/difficulty-help.spec.js` | the ? left of the traffic selector: opened with the keyboard, focus on Close and kept in the panel, every level's sector counts filled in, the selected level marked, Escape closes and gives the focus back, counts kept on reopening, no overflow at 400 px | 1 × 2 viewports |
| **Total** | 32 unit files, 10 end-to-end files | 827 unit, 66 end-to-end × 2 viewports |
<!-- test-counts:end -->

The counts come from the test runners: `node scripts/test-counts.mjs` rewrites them, and CI fails if they differ (`--check`). The coverage gate (`npm run test:coverage`, `vite.config.js`) requires 85% per file on `src/sim.js`, `src/scenario.js`, `src/cmdline.js`, `src/records.js`, `src/pdf.js`, `src/progress.js`, `src/charts.js`, `src/recommend.js`, `src/exercise.js`, `src/findings.js`, `src/debrief-schema.js`, `src/debrief-tools.js`, `src/phraseology.js`, `src/voice.js`, `src/nets/*.js` and `src/tools/*.js`.

The unit tests run in Node in a few seconds and need no browser or network. The end-to-end tests run against the production build, on a desktop and a phone viewport. CI (`.github/workflows/ci.yml`) runs the unit tests with coverage, checks these counts, then runs the end-to-end tests, on every push and pull request. A push to `main` deploys to GitHub Pages only if all of that passes.

## Data integrity

**What.** Each country module is checked after loading, as the simulator sees it:
- **Sectors:** every elementary sector contains its own label point; no two elementary sectors claim the same label point (a cheap overlap test); collapsed configurations reference existing sectors.
- **Aerodromes:** all published aerodromes lie inside the FIR.
- **Points:** every point has a known FRA role (`E`, `X`, `EX`, `L`, `I`), and names are unique.
- **Traffic:**
  - every gate point exists;
  - flows run between gates or main airports, never airport to airport;
  - every gate group used in a flow has at least one entry-capable and one exit-capable point;
  - closed gates carry no flows.
- **Main airports:** each has an approach unit, a hand-off distance and both connection points for every flow that uses it.
- **Exit levels:** every open gate and main airport has an agreed level, and the `_note` states that the levels are modelled, not taken from a Letter of Agreement.

**Why.** The data is hand-assembled from PDFs and HTML pages. Most mistakes in that process (a swapped coordinate, a misnamed border segment, a gate that lost its last exit point) do not crash anything. They produce traffic that spawns in the wrong place, or a sector that is silently wrong. These checks turn that kind of mistake into a failing test with the point or sector named in the message. The README asks anyone adding a country to copy this file.

## Determinism

**What.** The same seed, sector and difficulty must produce the same session:
- the unit suite steps two sessions for ten minutes and compares every aircraft's position, level and the full event log;
- a different seed must produce different traffic.

**Why.** Instructors rerun a scenario to compare trainees, and debugging a reported problem needs the exact session back. The simulator advances only through `Sim.step()` (one simulated second) and draws random numbers only from the seeded `this.rng`; `CLAUDE.md` makes both a rule. A stray `Math.random()` or wall-clock dependency breaks this test.

During refactors that should not change behaviour, the same idea is applied more broadly. One example is the change that generalised main airports: 126 seeded sessions (every sector, three difficulties, three seeds, every inject type) were hashed before and after and compared. That check is not part of the suite, because intentional behaviour changes alter the hashes.

## Simulation and inject behaviour

**What.** `sim.test.js` tests behaviour through the same public methods the UI calls (`clearLevel`, `turn`, `direct`, `speed`, `answer`, `assume`, `transfer`, `ackEmergency`, `fireNow`). It never reaches into rendering.
- **Session loading:** traffic count per difficulty; most traffic is relevant to the training sector; cruising transits use semicircular levels.
- **Built-in conflicts:** STCA predicts them at least 60 s before the loss of separation, and a single level change resolves them.
- **Injects:** each inject has a test for its observable effect. For example:
  - a level bust makes the selected level disagree with the clearance;
  - a radio failure squawks 7600 and clearances get no reply until contact returns;
  - an emergency descent descends at about 4000 ft/min towards the nearest aerodrome;
  - a TSA warns five minutes ahead and then activates inside the sector;
  - a coordination request changes the agreed exit level only when accepted;
  - a late transfer arrives inside the sector unannounced and must be assumed.
- **Sector routine:**
  - initial control states;
  - each flight's agreed exit level;
  - a late assume counted once per flight;
  - a late transfer;
  - transfer at the right level against a wrong one;
  - only aircraft on frequency take clearances and raise requests.
- **A disciplined trainee:** a scripted trainee assumes on transfer, re-clears to the exit level and transfers before the boundary. It must finish with zero late assumes, late transfers and wrong exit levels in every sector of both countries. This test is there because the routine counts errors against the trainee, so it must never count one that could not have been avoided. A wider sweep (5 seeds × 19 sectors) found three such cases during development. All were fixed, and this test fails if the boundary rule behind one of them is removed.
- **Instructor controls:**
  - a held inject does not fire on time, but can still be fired by hand;
  - delay and edit validate the minute (not in the past, not past the end) and the inject type;
  - the pseudo-pilot's requests are answered like any other;
  - a refused or queried clearance is not carried out and is armed for one clearance only;
  - a silent pilot gives no reply, shows no radio failure and keeps their squawk.
- **Robustness:**
  - every inject copes with an empty sector;
  - commands reject unknown aircraft and invalid requests;
  - an unknown sector is refused;
  - a country with no main airport runs transit-only traffic.

**Why.** Injects are the training content. A broken inject usually does not throw: it fires on no aircraft, or on the wrong one. Testing each inject's observable effect catches that. `CLAUDE.md` requires a unit test for every new inject type.

## Two-window link

**What.** `tests/unit/link.test.js` runs the instructor and trainee sides of `src/link.js` against a fake channel that behaves like BroadcastChannel: every message is structured-cloned, delivered asynchronously, and never echoed to the sender.
- **The snapshot shows what a controller would know and nothing more:** no inject list, inject warnings, scenario title or instructor log lines; no built-in conflict flags; a radio failure only when 7600 is squawked; the end-of-session debrief without inject counts. It is plain data that survives structured cloning unchanged.
- **The trainee view rebuilds what the radar reads:** the time, sector, aircraft, STCA pairs and priorities, with references pointing at the view's own aircraft.
- **Commands:**
  - a trainee command runs on the instructor's Sim and returns its result;
  - with two trainee windows open, each gets its own reply;
  - instructor actions (`fireNow`, pseudo-pilot calls) and malformed arguments are refused;
  - with no instructor window, a command fails after a timeout (fake timers).
- **Presence and stray messages:** the instructor sees the trainee's hello; messages from another protocol version, or from the same role, are ignored.

**Why.** The trainee window must not learn what is coming. That rule is enforced in one function (`makeSnapshot`) and one list (`TRAINEE_COMMANDS`), so these tests check both directly. Faking the channel keeps the tests in Node and makes timing deterministic.

## Aircraft performance, ISA and wind

**What.**
- **Conversion** (`performance.test.js`): the WRAP parser is tested against OpenAP's own `a320.txt` (`tests/fixtures/openap-wrap-a320.txt`, unchanged), including unit conversion and a table with a missing row. `data/performance.json` must cover every type in the traffic files, keep its source, commit and licence, and have every typical value inside its range. The one quirk in OpenAP's own data is listed by name.
- **Atmosphere and wind:** ISA reference values (sea level, tropopause, speed of sound); textbook conversions (250 KCAS at FL100 is about 289 KTAS; M0.80 at FL370 is about 459 KTAS); the wind's sign convention, interpolation and validation; a seeded default wind.
- **Behaviour** (`sim.test.js`, one aircraft alone, calm air unless a wind is set):
  - an A320 and a B77W given the same climb clearance reach the level at different times, each inside the range WRAP gives for that band;
  - a crosswind gives a track different from the heading, and a heading clearance drifts by the expected angle and distance;
  - own navigation corrects for the wind;
  - ground speed is TAS plus the head or tail wind;
  - each type cruises at its own Mach;
  - Mach and IAS clearances reach the matching TAS, within the type's maximum Mach;
  - "or greater" and "or less" rate clearances change the time to level, and end at the level; a rate the type cannot make is refused;
  - STCA's level profile matches the simulated climb second by second across a band change.
- **Fair traffic:** no aircraft starts inside 5 NM and 1000 ft of another, except the scripted conflict pairs.

**Why.** Performance decides when aircraft reach their levels, which is what a trainee plans separation around, so the times are checked against the published data ranges rather than fixed numbers. The atmosphere and wind are pure functions, so reference values pin them down. A sweep of a disciplined trainee over 152 sessions (both countries, every sector, 8 seeds) found no routine errors after the change; the unit suite keeps a one-seed version of that check.

## Scenario builder and Claude reply validator

**What.**
- **Builder:** the local builder keeps every inject inside the session, puts the objective's theme first, and adds a conflict when the objective is about separation.
- **Prompt:** the prompt names the sector, its real points, the allowed inject types and the inject count for the difficulty.
- **Validator:** it drops unknown inject types, clamps inject times, caps text lengths and counts, fills a sparse reply from the session settings, and rejects a reply with nothing usable.

**Why.** Claude's reply is untrusted input. Whatever comes back, the validator must produce a scenario the simulator can run, or throw.

## Exercise brief

**What.**
- **Numbers:** `briefOf` is tested on a hand-written trace (`tests/fixtures/exercise-trace.json`) for a fixture scenario. The header comment of `tests/unit/exercise.test.js` works out by hand the flights per minute, the peak, which injects are near it, the events in order, the competencies, each warning and the hint; the tests change one setting at a time to show each limit, and check the keyword table phrase by phrase (and that the library's objectives and routine criteria give no hint).
- **Headless run:** the check run's assumes change no trajectory (ARGES with and without them: the same positions and levels every 10 s, and no clearance in the log). The fixture scenario gives the same brief twice and leaves the scenario it is given unchanged. Every library scenario gives a brief with no errors, warnings or hints, every inject finding what it acts on, consistent with its file: one bar per minute, the peak is the largest count, every built-in conflict is placed and predicted by STCA, and the injects are those of the file.
- **Maps:** the ten competency names in order, two not observed and never mapped; every inject type has competencies (in framework order) and an expected action; every observed competency has an inject type.
- **PDF:** the sections, the chart (a rectangle per part of each bar, a mark per inject) and the training mark on every page.
- **End to end:** the instructor checks the exercise, every section is shown, the live session is not touched, the PDF downloads, the load limit and an out-of-date brief work, and there is no overflow at 400 px.

**Why.** A brief that is wrong is worse than none: an instructor plans the session on it. The numbers come from a trace that is simple to reason about, so a change in the counting rule shows up as a different number, not as a different run.

## Findings

**What.**
- **Every type, both ways:** `tests/fixtures/findings-record.json` is a version 4 record with hand-written events, clearances, injects and STCA alerts. The header comment of `tests/unit/findings.test.js` lists the fourteen findings it gives (time, type, the ids they rest on, aircraft, measured value and limit) and the entries that give none: an alert resolved in time, one not on our traffic, the pseudo-pilot's own "say again", an "unable", a met inject, a pending one.
- **Evidence:** every finding passes `validateFindings`; tests break it (an id not in the record, an aircraft its entries do not name, a duplicate id, an unknown type or competency) and check each error.
- **STCA response time:** a pass and a fail case for both conditions: a good clearance at 10 s with the alert still showing at 120 s, a clearance at the limit, an alert that ends on its own, and no finding for those; no clearance within 60 s, a clearance at 61 s, and a loss of separation after a clearance in time or with none, each a finding. What is not a response (assume, transfer, a clearance that did not go through, one to another aircraft) is checked too.
- **Summary:** the ten names in the exercise brief's order, with the counts and statuses as worked out in the header, "not observed by the simulator" and "not exercised in this session"; counts only.
- **Records of every version:** `progress.js` and `recommend.js` call `upgradeRecord` for every record (a spy on it), and version 1, 2 and 3 records, or a mix, give the same progress, trainees and suggestion.
- **From the simulator:** a whole session's findings validate against its record, and the late assumes, late transfers, wrong exit levels and losses of separation match the record's statistics. A version 2 record gets findings too, with ids by position.
- **STCA response window:** only a clearance between the counting start and the alert's end counts: the los.json case (a clearance six minutes after the alert), a clearance after the loss but during the alert, one in the second the alert ended, an alert open at the end of the session.
- **STCA response from when the trainee can act:** counted from the later of the alert's start and `clearableAt`, pass and fail for a clearance and for no clearance, and a version 3 record counting from the alert's start.
- **Record version 3:** ids by position, the alert log (each loss of separation on the timeline has its alert), and a session with and without the alert log has the same traffic and debrief.
- **PDF:** the findings section, the count per competency, and every cited id findable in the PDF.

**Why.** A finding is a claim about a trainee. It must point at what it rests on in the record, so the instructor can check it, and it must not count anything the record does not show.

## AI debrief

**What.** Everything but the API call: the validator on good and bad answers (one test per rule), the tools on `tests/fixtures/findings-record.json`, and `runDebrief` with a mocked client that returns scripted responses: tool calls answered with results matched to their ids, the request settings (model, schema, caching, refusal fallback), a rejected answer retried once with the reasons, a second rejection, a refusal, a cut-off answer, the turn limit, and the token and cost totals. Every request the mock receives is searched for the trainee's and instructor's names, the remarks, the snapshots and the date.

Real runs against the API are reviewed with the eval plan in `docs/DEBRIEF-EVAL.md`; each case found there that the validator can catch gets a unit test.

**Why.** The debrief must never put words in the record's mouth: what it says is checked against the ids, and what leaves the computer is checked against what the README says is sent. `npm test` makes no network request; the real API is only called by `npm run debrief` with a key.

## Parser fixtures

**What.** The AIRAC parsers are tested against text fixtures in `tests/fixtures/`:

| Fixture | Source |
|---|---|
| `enr44-excerpt.txt`, `enr41-excerpt.txt`, `lr-enr-5-2-excerpt.txt` | excerpts of the ROMATSA PDF text |
| `lh-enr441-excerpt.txt`, `lh-enr41-excerpt.txt`, `lh-enr-5-2-excerpt.txt` | **synthetic**: invented names, coordinates and limits in the layout of the HungaroControl eAIP HTML tables. The Hungarian AIP text was removed while Hungary is withdrawn (see the README); the parsers stay. |

The tests check:
- that every point in an excerpt is found;
- the role assigned to each FRA relevance pattern;
- the committed Romanian data agrees with the parser for every point in an excerpt;
- the eAIP index selects the edition in force on a date;
- the change report (`diffPoints`, `diffNavaids`).

**Why.** The AIPs have no data API, and their layout varies (PDF text runs, HTML tables, level bands, combined codes). Fixtures keep the tests fast and offline, and pin the exact text that once caused a misread:
- Four-letter relevance codes such as `(EXAD)` in the letter-code format were first read as intermediate only. The synthetic fixture keeps two such rows, and the test fails with the old three-letter regex.
- In the DVOR/DME table format, the parser must take the VOR position, not the DME antenna position next to it.

The live download (`npm run airac`) is not run in CI, because it depends on third-party sites.

## Geometry

**What.** AIP coordinate parsing, projection, point-in-polygon, segment intersection, bearings and the seeded random generator.

**Why.** Everything else builds on these. They are small and easy to get subtly wrong at the edges: southern or western hemispheres, bearings near north, collinear segments.

## End to end, on two viewports

**What.** Playwright builds the single-file production bundle (`vite build`), serves it with `vite preview` and runs every test twice: on a desktop viewport (1440 × 900) and on a phone (Pixel 7). Any uncaught page error fails the test. The tests cover:
- loading with no horizontal overflow at phone width;
- selecting a track and clearing a level;
- firing an inject and seeing it in the priorities;
- rebuilding a session for another sector;
- switching country;
- label placement: in an advanced ARGES session, data blocks overlap by no more than 20% on desktop, or by no more than 10 points above the best layout possible when tracks bunch; labels stay put between radar updates; a dragged label stays where it was put;
- the sector routine through the panels: assume a pending flight, transfer one at its exit level, accept a coordination request, assume a flight that arrived without transfer;
- the debrief, including the routine counters;
- **two windows** (`two-windows.spec.js`): the instructor and trainee pages open in one browser context, so they share a BroadcastChannel as two windows on one computer do:
  - the trainee mirrors the instructor's traffic, and an "Inject in" warning shows only on the instructor side;
  - freezing in the instructor window shows "Frozen by the instructor" to the trainee;
  - a trainee clearance changes the instructor's Sim;
  - a pseudo-pilot request appears in the trainee's priorities and is approved there, and a refusal comes back to the trainee;
  - the instructor holds, edits and fires injects;
  - solo mode has no link and keeps its inject list.

**Why.** Unit tests do not see the DOM, the canvas, or the build. These tests run the artefact that is deployed. The phone viewport is there because the UI must work at about 400 px (`CLAUDE.md`).

The label limit is relative where it has to be. Each minute, the test computes the best layout possible with the four label positions (`tests/e2e/best-layout.js`, a seeded search), and allows `max(20%, best + 10 points)` on desktop and `max(65%, best + 10 points)` on the phone. Where tracks bunch, as they do in the denser minutes of this session with wind and per-type speeds, even the best layout overlaps by about 30% on desktop and 65% on the phone, so a fixed 20% would test the traffic, not the code. The relative limit still fails when the layout is clearly worse than it could be: it caught the renderer keeping a stale 21% layout where 7% was possible.

## Coverage gate

**What.** `npm run test:coverage` runs the unit suite with V8 coverage on `src/sim.js`, `src/scenario.js` and the safety net and tool modules in `src/nets/` and `src/tools/`, and fails if statements, branches, functions or lines fall below 85% in any of them. CI writes the result to `coverage.json` on the Pages site, which feeds the README badge.

**Why these files.** They hold the logic that decides what a trainee experiences and is scored on, and they have no DOM, so unit tests can reach almost every branch. `src/render.js` and `src/main.js` are covered by the end-to-end tests instead. `src/geo.js` and `src/country.js` are covered indirectly by every test that loads a country.

Branch coverage is the binding metric: it reached the threshold only after adding tests for the validator's fallbacks and for injects in an empty sector, which are real behaviours, not padding.

## Defects found by the tool itself

**Built-in conflicts that never happened.** Each scenario builds crossing conflicts into the traffic (`placeConflict` in `src/sim.js`). In the "climbing" variant, aircraft B starts 3000 ft below A and climbs at 1000 ft/min to 1000 ft above A, so it passes A's level after 3 minutes and levels off after 4. That only meets A at the crossing when the crossing is about 3 minutes ahead. Later conflicts are placed 9.5, 15 and 20.5 minutes ahead, and there B had been level 1000 ft above A for minutes when they crossed: separated, not a conflict. Scenarios that promised N built-in conflicts sometimes delivered fewer.

*How it was found.* While adding MTCD, its unit test checked that MTCD lists a built-in conflict beyond STCA's 3-minute look-ahead. MTCD listed none. Tracing the pair showed it passing 0.4 NM apart at FL350 and FL360, exactly 1000 ft: MTCD was right and the generator was wrong. The STCA test had not caught it because it only looks at the first conflict, which is close enough to work.

*Fix and guard.* The climbing variant is used only when the conflict is 4 minutes ahead or less; later conflicts are level. The random draw still happens, so every seed keeps its traffic. The guard is `every built-in pair really loses separation if nobody acts, including the later ones` in `tests/unit/sim.test.js`: four seeds at advanced traffic, nobody acting, and every built-in pair inside 22 minutes must come within 5 NM / 1000 ft. It fails on the old generator (seed 1's third conflict never happens).

**CLAM flagged a climbing aircraft as a level deviation.** CLAM raised DEV whenever the aircraft was more than 300 ft from the cleared level on the selected level's side, without checking that it had actually crossed the cleared level. An aircraft cleared to FL370 but with FL360 selected, still climbing through FL350, was reported as a deviation instead of a selected-level mismatch.

*How it was found.* The fail case of the readback-error inject: the pilot reads back FL360 instead of FL370, sets it, and the test expected CLAM to show SFL. It showed DEV.

*Fix and guard.* DEV now needs the aircraft to be between the cleared and the selected level (it crossed the cleared level towards the selected one), or moving away from the cleared level. Guarded by `still climbing towards a selected level short of the cleared level: SFL, not DEV` in `tests/unit/nets.test.js`, which fails on the old rule.

## Not covered

- **Generate with Claude:** this path needs the claude.ai artifact runtime, so CI tests the prompt and the validator, not a live model call.
- **AIRAC downloads:** the eAIP downloads run by hand each cycle (see the README); only the parsing is in CI.
- **Rendering:** checked through label geometry and the screenshots in `docs/img/` (`npm run screenshots`), not pixel by pixel.
- **Performance:** not measured.

## Running the tests

```bash
npm test                # unit tests
npm run test:coverage   # unit tests with the 85% gate
npm run test:e2e        # end to end, desktop and phone (builds first)
```
