# User guide

ATC Scenario Generator 1.0.0. En-route radar training on real AIP data for Romania (Bucharest ACC, LRBB). It is a training aid, not validated against any operational system.

The screenshots are made by `npm run guide:shots` (`scripts/guide-shots.mjs`) from the production build, with seed 4127 in ARGES at advanced traffic. They are the same on every run.

**Contents:**
[Setup](#setup) ·
[Practice or Instructor](#practice-or-instructor) ·
[Solo session](#solo-session) ·
[Two windows](#two-windows) ·
[Sectors](#sectors) ·
[Injects and grading](#injects-and-grading) ·
[Safety nets](#safety-nets) ·
[Tools](#tools) ·
[Command line](#command-line) ·
[Pilot voices](#pilot-voices) ·
[Session records](#session-records) ·
[PDF debrief](#pdf-debrief) ·
[AI debrief](#ai-debrief) ·
[Progress](#progress) ·
[Scenario suggestions](#scenario-suggestions) ·
[AIRAC update](#airac-update) ·
[Data permissions](#data-permissions)

## Setup

**No install.** Open https://soitirakis.github.io/atc-scenario-generator/ in a current browser. The end-to-end tests run in Chromium, on a desktop and a phone viewport; other browsers are not tested.

**Offline, one file.** Download `index.html` from the GitHub release, or build it yourself:

```bash
npm install
npm run build        # dist/index.html: code, styles, fonts and data in one file
```

Open the file directly from disk. It makes no network requests.

**Development:** `npm run dev` serves the app at http://localhost:5173.

Everything stays in the browser: there is no login and no server. Session records are kept in this browser's storage until you export them.

## Practice or Instructor

The top bar has a **Practice / Instructor** switch. The browser remembers it; the first time you open the page it is on **Practice**.

![Practice mode: radar, priorities, MTCD and command line; no inject list](img/guide-practice.png)

- **Practice** is for flying a session on your own. Choose the sector and traffic, press **Start**, and work the traffic: radar, priorities, command line, pilot voices. The debrief at the end shows the inject grading and the findings. The Scenario tab shows only the briefing a controller gets. The inject list, the next-inject time and the instructor's tools (scenario building, library, wind, two windows, names, History, remarks, record export) are hidden, so the injects come as a surprise.
- **Instructor** shows everything, as in the rest of this guide.

The switch changes only what the page shows: the traffic, the grading and the saved record are the same either way. A Practice session is saved too; switch to Instructor to see it on the History tab. The instructor and trainee windows (see [Two windows](#two-windows)) have no switch.

## Solo session

The steps below use **Instructor** mode.

![Start overlay: scenario ready, optional trainee and instructor names](img/guide-start.png)

1. Choose **Country**, **Training sector** and **Traffic** (foundational 7, intermediate 13, advanced 20 aircraft) in the top bar.
2. On the **Scenario** tab, set the objective, session length (20, 30 or 45 min) and seed, then **Build scenario**. The same seed, sector and traffic level always give the same traffic.
3. Type the trainee and instructor names on the start overlay (optional; they go into the session record) and press **Start session**.
4. **Start** / **Freeze** stops and resumes the clock. **1× 2× 4× 8×** sets the speed. **Restart** runs the same scenario from 0.

![Solo session in ARGES: data blocks, STCA prediction in amber, priorities and MTCD list](img/guide-radar.png)

**Radar.**
- **Data block:** callsign; actual level, cleared level and agreed exit level (`X350`, amber when the cleared level differs from it); ground speed in tens of knots (`43` is 430 kt) and aircraft type.
- **Track colour:** white is assumed, blue is pending (transferred to you, to be assumed), grey is other traffic, magenta is military (OAT).
- **Data blocks:** drag one to move it.
- **Map:** zoom with the wheel or **+ −**, and return with **Fit sector** or **Fit FIR**. The chips at the top show or hide sectors, military areas, FRA points, VORs, aerodromes, all labels and the 2-minute vector.

**Live tab.**
- **Sector counts:** in sector, pending, STCA and next inject.
- **Command line:** see [Command line](#command-line).
- **Priorities:** highest first.
- **MTCD list.**
- **Selected aircraft:** click a track to open it.
- **Inject list** and **event log**.

**Selected aircraft.** It shows the flight's data, level, heading, direct, IAS, Mach and rate clearances, **Resume own navigation**, **Resume normal speed** and **Probe level**.

**Sector routine.**
- **Assume** pending traffic before it enters.
- **Clear** leaving traffic to its agreed exit level (XFL).
- **Transfer** it before it crosses the boundary.
- Only pending and assumed aircraft take clearances. Late assumes, late transfers and wrong exit levels are counted in the debrief.

**Radio.**
- Every clearance is one transmission. The pilot reads it back in the log 2-6 s later, in italics; the readback takes 4 s.
- The frequency is busy from the clearance to the end of the readback, shown as *frequency busy · CALLSIGN*. A clearance given then gets "say again" and is not applied.
- Assume and transfer are system actions, not radio calls.

## Two windows

One instructor, one trainee, in the same browser on the same computer. In solo mode, **Scenario → Open instructor and trainee windows**, or open the URLs yourself:

| URL | Role |
|---|---|
| `/` | solo: everything in one window |
| `/?role=instructor` | owns the session; adds the **Instructor** tab |
| `/?role=trainee` | what a controller would know; its clearances run in the instructor window |

![Instructor window: link status, live grading and the inject timeline](img/guide-instructor.png)

**Instructor tab.**
- **Link and grading:** link status and live grading.
- **Inject timeline:** **Fire**, **Hold**, **−1′ / +1′** and **Edit** while the session runs.
- **Pseudo-pilot** for the aircraft selected on the radar:
  - requests: level, weather deviation, direct;
  - refuse or "say again" the next clearance;
  - deviate 20° without clearance;
  - change squawk;
  - go silent for two minutes.

**Clock.** Start, Freeze and the speed buttons apply to both windows.

![Trainee window: no inject list, no instructor lines, frozen by the instructor](img/guide-trainee.png)

**Trainee window.** It shows the radar, priorities, selected aircraft, command line and log. An AI debrief drafted in the instructor window reaches it only once every item has a decision, and then only the accepted and edited text ([AI debrief](#ai-debrief)). It has no inject list, no inject warnings, no scenario title or challenges, and no clock controls. If the instructor window closes, it shows *Instructor window not responding* and keeps the last picture.

## Exercise brief

Before a session, check what the scenario will give the trainee. In the instructor window, **Instructor → Exercise brief → Check exercise**.

![Exercise brief: hints, competencies, traffic profile and events](img/guide-brief.png)

- The brief comes from a run of the whole session in which flights are assumed as they are transferred to the sector, and nothing else is done: no clearances, so conflicts are not solved. The live session is not touched. Each built-in conflict shows when STCA first predicts it and when separation would be lost.
- **Traffic profile:** a bar per minute for the flights in the training sector; the lower part is the **expected vertical movements (from requested and exit levels)**. The dashed line is the load limit, the number is the peak, and the amber marks are injects.
- **Expected controller actions:** for each inject, its time, the aircraft, whether it is near the traffic peak (within 5 minutes), what the controller should do and the objective it is graded on.
- **Competencies:** the ten ICAO ATCO competencies (names only, as in the 2016/2017 framework), with the injects that exercise each. *Teamwork* and *Self-Management & Continuous Development* are marked *not observed by the simulator*.
- **Warnings:**
  - an inject that found nothing to act on;
  - two injects 2 minutes apart or less;
  - minutes over the **load limit** (flights a minute; 12 unless you change it beside the button).
- **Hints:** a word in the objective or criteria that suggests an inject the scenario does not have, for example "Emergency" in "Emergency acknowledged within 30 s" with no emergency inject. It is a keyword match: read it as a suggestion.
- If you change the scenario, edit the wind or move an inject, the heading says *scenario changed: check it again*.
- **Export PDF** saves the brief. Every page says *Training aid, not an official assessment*.

## Sectors

Romania has 10 elementary sectors and 5 collapsed configurations, from the EUROCONTROL NM sector file:
- **KOMAN** is published as two layers: KOMAN 1 below FL245 and KOMAN 2 from FL245 to FL660. The selector shows the band, e.g. "KOMAN 2 FL245-FL660".
- **Collapsed configurations** combine sectors or layers, e.g. KNL is KOMAN + LOMOS + NERDI.
- **Vertical limits:** an aircraft is in a layered sector only within its band. The lower limit is inclusive and the upper exclusive.

The **AIP data** tab lists the source of every file, the eAIP edition and the next AIRAC date.

![AIP data tab: sources, rights, eAIP edition, next AIRAC](img/guide-data.png)

## Injects and grading

Injects fire at their minute and run in the simulation. Each has one measurable objective, graded live (instructor window) and in the debrief.

**Which aircraft.** An inject you must answer on one aircraft (level bust, level request, emergency descent, radio failure, CB cell, COMLOSS) picks only a flight on your frequency (pending or assumed) that stays in the sector long enough to answer: never one already transferred or about to leave. If there is none, it waits a minute at a time, up to 5 minutes, and the instructor log says so; after that it fires with nothing to act on and is not graded. **Fire now** in the instructor window does not wait. An objective is not graded either when its aircraft leaves before it could be answered. Nor is one still open when the session ends (an inject fired too late for its window, such as a military area that only activates after the end); the timeline says why.

**Answering a request.** A pilot's request is answered by **Approve** or **Unable**, or by any clearance on its subject that goes out to that aircraft: a level request by a level clearance (the level asked for, or a part of the way), a weather deviation or a direct by a heading or a direct. The response time runs from the request to that transmission, not to the readback. A clearance that got "say again" does not count. Coordination from the next sector or the military is answered with Approve or Unable only. When an objective is not met, the reason says what happened ("no clearance or reply within 60 s (requested FL380)"). An aircraft that deviates around a CB less than 30 s after asking is not counted against you.

| Inject | Graded on |
|---|---|
| Level request | answered within 60 s |
| Level bust | level re-cleared within 60 s |
| CB cell and deviations | every deviation request from your aircraft near the cell answered before the aircraft deviates on its own (10 min). The inject names the flight the cell is placed ahead of, but any of your aircraft may ask; a result that failed on another aircraft says so |
| Radio failure (7600) | no aircraft within 5 NM / 1000 ft of the 7600 track while it is silent |
| Emergency descent (7700) | acknowledged within 30 s, and no STCA with it in the descent to FL100 |
| Military area activation | none of your aircraft inside the active area within its vertical limits (10 min) |
| Unplanned traffic | no STCA involving it in its first 3 min |
| Exit level coordination | answered within 60 s, and the aircraft leaves at the agreed level |
| Late transfer from previous sector | assumed within 30 s of its first call |
| Readback error | wrong readback corrected before the aircraft acts on it (10 s after the readback) |
| Similar callsigns | clearance taken by the wrong aircraft corrected before it acts on it |
| COMLOSS and QRA scramble | military notified within 2 min of COMLOSS, QRA coordination answered within 60 s, traffic kept 5 NM / 2000 ft (1000 ft below FL290) from the QRA |
| OAT formation (non-RVSM) | coordination answered within 60 s, traffic kept 5 NM / 2000 ft from the formation |
| Short-notice military area extension | none of your aircraft inside the new limits (10 min) |

The civil-military injects are training constructs: which base holds QRA, the aircraft, callsigns and timings are invented. Military areas are the real ENR 5.2 areas; when one is active is the instructor's choice.

The **Scenario** tab has **Export** and **Import** for scenario files (JSON) and a library of sample scenarios. An imported file is checked first and every problem is listed.

![Scenario tab: objective, length, seed, library, export and import, current scenario](img/guide-scenario.png)

## Safety nets

| | What it alerts |
|---|---|
| **STCA** | predicted or actual loss of 5 NM / 1000 ft within 3 min: amber predicted, red loss |
| **APW** | your aircraft inside an active military area, or predicted to enter it within 2 min |
| **CLAM** | selected level differs from the cleared level (SFL), or more than 300 ft off it (DEV) |
| **RAM** | more than 3 NM off the cleared route leg while not on an ATC heading |
| **MTCD** | planned paths compared 20 min ahead; listed on the Live tab with time to loss and closest point, not alerted |

These are simplified training versions: there is no alert suppression and no per-area tuning.

## Tools

![SEP between two tracks and a level probe for the selected aircraft](img/guide-tools.png)

- **RBL:** click a point or a track, then another. It shows bearing (true) and range, and a track end follows the track.
- **SEP:** click two tracks. It shows the closest point if both keep present track and ground speed, amber below 5 NM.
- **Clear** removes all RBL and SEP lines.
- **Probe level** (selected aircraft): choose a level, press **Probe level**. It shows the conflicts and military areas that level would meet in the next 20 min. Nothing is cleared.

## Command line

![Command line: frequency busy after a readback, next clearance typed](img/guide-command.png)

One transmission per line, sent with **Enter**:

| Type | Means |
|---|---|
| `ROT123 370` or `FL370` | climb or descend FL370 |
| `WZZ45 H120` | turn heading 120 |
| `THY1 D NERDI` (or `DNERDI`, `DCT NERDI`) | direct NERDI |
| `DLH3 M78` / `DLH3 S250` | Mach .78 / 250 kt IAS |
| `AFR12 R2000+` / `R1500-` | at 2000 ft/min or greater / 1500 or less |
| `ROT123 370 H120` | several items, read back together |

**Tab** completes the callsign; a partial callsign is never guessed. Errors show at once and nothing is sent. **Escape** clears the line.

## Pilot voices

Readbacks and requests are spoken in ICAO phraseology, with the operator's telephony designator ("WZZ1118" is "Wizz Air one one one eight").

- **Local voices only.** Only English voices installed on the computer are used; nothing is sent online. With none installed, nothing is spoken and the **Voice** button's tooltip says so. Add a voice in the system speech settings.
- **1× only.** Above 1× nothing is said. Transmissions whose slot passes at 2×, 4× or 8× are dropped, not said later. If you speed up while a pilot is talking, the transmission is finished, not cut. Freeze cuts it.
- **In the slot.** Each transmission is said in its radio slot (4 s), slightly faster if needed, and cut at the end; never late.
- **One voice per callsign:** each callsign keeps its voice, pitch and rate.
- **Controls:** **Voice on/off** and volume in the top bar, remembered in this browser. In two-window mode only the trainee window speaks.

Voice input is not supported.

## Session records

Every session that runs to its end is saved as a record, in the solo or instructor window:
- scenario and seed;
- names;
- per-inject results;
- timeline and statistics;
- the full clearance log and the STCA alerts;
- radar snapshots at each inject and loss of separation;
- instructor remarks typed in the debrief.

![Debrief at the end of a session: statistics, inject results, findings](img/guide-debrief.png)

**Findings.** Below the inject results, the debrief lists the findings: each late assume, late transfer, wrong exit level, loss of separation, STCA alert not resolved (on your traffic: no clearance to either aircraft within 60 s while the alert still shows, or a loss of separation), late response, inject objective not met, and clearance given on a busy frequency.
- Each one shows the time, the competency, the measured value against the limit, and its **evidence**: the ids of the timeline events (E), clearances (C), injects (I) and STCA alerts (S) it rests on. The timeline and clearance lists show those ids.
- **STCA response time:** from the start of each alert on your traffic (or from when either aircraft was first on your frequency, if later) to your first clearance to either aircraft before the alert ended; a clearance after it does not count. The finding says when separation was lost before any clearance. The finding shows it; the PDF lists every alert on your traffic with its response time, also when it was within the limit.
- **By competency** lists the same ten competencies as the exercise brief, with the findings and the inject objectives met and not met for each. *Teamwork* and *Self-Management & Continuous Development* are not observed by the simulator; a competency with neither findings nor inject objectives is *not exercised in this session*. There is no score.
- Sessions saved before this version have no STCA alert log, so they show no unresolved STCA alerts.

**Replay.** Above the inject results, the debrief checks that the session replays exactly from its record, then offers **Watch replay**:

![Replay in the debrief: the session at an STCA alert, the trainee's view as a dashed rectangle, markers above the slider](img/guide-replay.png)

- The radar shows the session as it happened, read-only: zoom with the wheel and drag to pan. **Play**/**Pause**, speed **1×** to **16×**, and a time slider (arrow keys move it a second at a time).
- Markers above the slider: injects (blue), STCA alerts (amber), losses of separation (red) and findings (white). A marker replays from 30 s before it. So does **Replay from 30 s before** under each finding and beside the evidence of an AI draft item.
- **Log as it happened**: the log lines up to that second, instructor-only lines marked.
- **Trainee's view**: the dashed rectangle is the part of the airspace that was on the trainee's radar at that second. **Follow the trainee's view** fits the replay radar to it. The table beside the log gives the time at each view width and the time each part of the sector was in view.
- Beside each STCA finding: how long each aircraft of the pair had been outside the trainee's view before the alert, and before separation was lost. It is information for the discussion, not a finding.
- Sessions saved before replay was added, or that the current version no longer reproduces exactly (for example after an airspace data update), say so and offer no replay.
- In two-window sessions the trainee window sends its view to the instructor window; the instructor's own radar is not logged.

**Reference run.** Below the replay radar:

![Compare with reference: both runs' trajectories of the chosen conflict and the table beside the replay](img/guide-compare.png)

- **Mark as reference run** (Instructor mode) makes this session the reference for its scenario and seed. **Unmark** clears it. The choice is kept in this browser.
- On another session of the same scenario and seed (for example after **Run again (same seed)**), **Compare with reference** plays both runs again. The replay radar zooms to the chosen conflict and draws both runs' trajectories as the replay plays: this session solid blue, the reference dashed green, with the reference aircraft marked REF.
- The table beside it lists each built-in conflict and STCA alert pair found in both runs: when the alert started, the closest point (lateral, with the vertical distance then), the aircraft each controller manoeuvred, the clearances (level, heading, direct or speed, with the direction), the greatest distance off the original route, and the first action after the alert. Click a conflict to show it; the replay goes to 30 s before it. It is factual: there is no score.
- **All runs** (with 3 or more sessions on the scenario) overlays every run's resolution of the chosen conflict, one colour per run, with a legend.

  ![All runs: every run's resolution of the chosen conflict, one colour per run](img/guide-all-runs.png)

- A session of another scenario or seed is never compared. Sessions saved before replay was added cannot be compared.

![History tab: saved sessions with Open, Download PDF, Export, Delete](img/guide-history.png)

**History tab.**
- **Open:** the saved debrief. **Replay** reloads the same scenario and seed.
- **Download PDF.**
- **Export** one record, or **Export all**.
- **Import** either kind of file. Each record is checked; a record with the same id replaces the old one.
- **Delete** takes two clicks.

Records are kept in this browser only (IndexedDB). In a private window, or with site data blocked, they last until the page closes: export them.

## PDF debrief

**Download PDF** in the debrief or the History tab. It is made in the browser, offline. A4, named `<date>_<trainee>_<sector>.pdf`, and every page is marked **"Training aid, not an official assessment"**. It contains:
- header;
- objective and criteria;
- inject results with measured times and reasons;
- findings, the count per competency, and the clearances and STCA alerts they cite;
- statistics and timeline (with event ids);
- radar snapshots;
- the AI debrief as you approved it, if you drafted one: only accepted and edited items, under *AI-drafted, approved by instructor* (see [AI debrief](#ai-debrief));
- remarks;
- signature lines.

The standard PDF fonts cover Western European letters only: Ș prints as S in the PDF (the app and the record keep it).

## AI debrief

Optional. Claude drafts a debrief of the findings; you review it item by item; only what you accept or edit is used. It needs your own Anthropic API key (Claude Console, API keys) and an internet connection; everything else in the app works without them. The command line can draft the same debrief from an exported record (README, *AI debrief*).

![The API key: in this tab only, unless you choose to remember it on this device](img/guide-ai-key.png)

**Key.** In the debrief, **Add API key**. By default the key is kept in memory for this tab only and is gone when you close it. **Remember on this device** keeps it in this browser until **Forget key**: anyone using this browser profile could read it, so do not tick it on a shared computer, or on the computer the trainee window runs on. The key goes only to Anthropic's API, never into a session record, an export, the PDF or the trainee window. Set a monthly spend limit on the key's workspace in the Claude Console.

![Before drafting: what is sent, and the model](img/guide-ai-draft.png)

**Draft.** **Draft AI debrief**, in the solo window (Practice and Instructor) and the instructor window, for the session that just ended or one opened from History. The line above says what is sent: the findings, events, clearances and a pseudonymous trainee ID; no names, remarks or radar pictures. The model is Claude Opus 5.5, or Claude Sonnet 5.5 if you choose it. A session with no controller input makes no call and says why. When the draft is ready, the line under the counter gives the model, the number of requests, whether a retry was needed and the estimated cost. A draft that fails the checks (an id that is not in the record, a number that is not in it, a score, a judgement of the trainee, "altitude change" for a flight level) is not shown: you see the reasons and can **Draft again**.

![The review: a counter, each item with its own decision, and an edit's history](img/guide-ai-review.png)

**Review.** The summary, each observation, strength and next focus are separate items, **pending** until you decide:
- **Accept** keeps the AI's text; **Edit** replaces it with your words (not checked again, marked *edited by instructor*); **Delete** leaves it out; **Undo** sets it back to the AI's text, pending. There is no accept-all.
- **History** shows the AI's original and your final text with the changes marked, and every step with its time. An item shows *edited 2×*, or *edited 2×, undone* if it is the AI's text again.
- The counter at the top: *5 items: 1 accepted, 1 edited, 1 deleted, 2 pending · 1 edit on 1 item*. The review is finished when nothing is pending.
- A session saved by an older version shows one banner, *Saved by an older version: findings re-graded with current rules*, with which results changed and which to check yourself.
- **Draft again…** (asked first) makes a new draft; the earlier one and its decisions stay in the session, under *Earlier drafts*. If the new draft fails, the current one stays.

![Evidence: the line it points at, and the radar picture of that moment](img/guide-ai-evidence.png)

**Evidence.** Every id in an item's text and under it is a button: **F** jumps to the finding, **E** to the timeline line, **C** to the clearance, **I** to the inject, **S** to the finding that rests on that STCA alert, highlighted. If a radar picture was taken within 30 s, it is shown; otherwise the line says there is no picture of that moment and which is the nearest, behind a click. Pictures are taken at each inject, each loss of separation and each STCA alert on your traffic as it starts.

![A radar picture enlarged, with the aircraft of the clicked item ringed](img/guide-ai-snapshot.png)

Click a picture to enlarge it; the aircraft of the item you clicked are ringed.

**Saved with the session.** The draft, every decision and edit, the model, the date, the cost and the checks' result are kept in the session record, so History shows the review as you left it.

**PDF.** **Download PDF** prints only the accepted and edited items, under *AI-drafted, approved by instructor*, with the model, the date and *AI draft: 5 items, 3 accepted as written, 1 edited (2 edits), 1 deleted* (the edits are every edit you saved, undone ones included, as in the review's counter); edited items are marked. Pending and deleted items never appear; if any are still pending, the PDF says how many were left out.

![The trainee window: the approved text only, once every item has a decision](img/guide-ai-trainee.png)

**Two windows.** The trainee window never receives the key, the draft or a pending item. When every item has a decision, the accepted and edited text appears in the trainee's debrief, under the same heading.

## Progress

**History → Progress**, then pick the trainee. Names match regardless of case and spacing.

![Progress for one trainee: weakest objectives, per inject type with the last sessions as squares](img/guide-progress.png)

It shows:
- **Weakest objectives:** the three weakest, in plain words.
- **Per inject type:** sessions seen, met rate, median time, and the trend over the last 5 sessions (squares: green met, amber partly, red not met).
- **Every session:** no loss of separation, assume on time, transfer on time, exit levels.
- **Charts:** losses of separation, closest pair against 5 NM, late assumes, late transfers and wrong exit levels per session.

A trend needs 3 sessions, and an objective needs 2 sessions to be called weak.

**Add progress page to PDFs** appends the trainee's progress, as it stood at that session, to the PDF debrief.

## Scenario suggestions

**Progress → Suggest next scenario** proposes the next session from the trainee's records, with a reason for each choice:
- **Repeat:** the weakest objectives, up to three; their injects go in.
- **Traffic level:** up one after 3 sessions in a row at 80% or more of objectives met, and down one after 2 in a row under 50%.
- **Sector:** one not flown yet, or else the one flown longest ago.
- **Overlapping injects:** when prioritisation is weak, an emergency, a routine request and the weak inject come within 2 minutes.

![Suggested next scenario: reasons, then editable title, sector, traffic, length, seed, objective and injects](img/guide-suggest.png)

Everything is editable. **Accept and load** checks the result like an imported file and loads it; **Discard** loads nothing.

## AIRAC update

The eAIP changes every 28 days; the AIP data tab shows the next AIRAC date. From a clone of the repository, with network access to aisro.ro:

```bash
npm run airac                          # report what changed, write nothing
npm run airac -- --edition 2026-10-29  # a specific eAIP edition
npm run airac -- --write               # apply
npm test                               # then commit on a branch and open a PR
```

- **Updates** point coordinates and roles (ENR 4.4) and VOR/DMEs (ENR 4.1).
- **Rewrites** military areas from ENR 5.2.
- **Adds** new entry/exit points.
- **Reports** removed points and lost FRA roles. It never deletes a point the traffic still uses.
- **Sector polygons** are not touched: update them by hand from a new EUROCONTROL NM sector file.

## Data permissions

| Source | Files | Status |
|---|---|---|
| AIP Romania (ROMATSA) | navaids, points, military areas, aerodromes | kept, with attribution "Source: AIP Romania © ROMATSA"; permission requested |
| EUROCONTROL NM sector file (originator ROMATSA) | sectors | kept; covered by the same request |
| AIP Hungary (HungaroControl) | none | withdrawn: GEN 0.1 §5 requires prior written consent |
| FAA JO 7340.2P | telephony designators | US federal government work, source cited |
| OpenAP WRAP (TU Delft) | aircraft performance | GPL-3.0; the reason this project is GPL-3.0 |

The AIP-derived files remain subject to ROMATSA's rights. They are reproduced for non-operational training use, are not covered by this project's GPL-3.0 licence, and will be removed on request. Borders between published sector corners, traffic flows, exit levels and the civil-military injects are modelled, not published data. Details: [README, Data permissions](../README.md#data-permissions).
