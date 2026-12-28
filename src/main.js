// UI wiring: header controls, panel tabs, priorities, aircraft commands,
// injects, log, debrief. All simulation state lives in the Sim instance.
//
// Roles (?role=…): solo (default, one window), instructor (owns the Sim, adds the
// inject timeline, pseudo-pilot and live grading) and trainee (no Sim: shows the
// instructor's snapshots and sends clearances back over src/link.js).
import { COUNTRIES } from '../data/countries.js';
import { loadCountry, sectorLabel } from './country.js';
import { fmtFL, fmtT, dist } from './geo.js';
import { Sim, TYPES, DIFF, injectDue } from './sim.js';
import { buildLocalScenario, buildClaudePrompt, parseClaudeScenario, exportScenario, validateScenarioFile, DURATIONS, INJECT_TEXT } from './scenario.js';
import { suggestScenario } from './recommend.js';
import { Voice } from './voice.js';
import { LIBRARY } from '../data/scenarios/index.js';
import { parseCommand, completeCallsign } from './cmdline.js';
import { Renderer } from './render.js';
import { Link, SimView, makeSnapshot, CHANNEL_NAME } from './link.js';
import { tasToMach, machToCas } from './atmos.js';
import { buildRecord, readImport, summary, debriefOf, bundle, recordFileName, pdfFileName, upgradeRecord, statRows, SNAPSHOT_MAX, SNAPSHOT_STCA, byTrainee } from './records.js';
import { buildDebriefPdf, buildBriefPdf, TRAINING_MARK } from './pdf.js';
import { exerciseBrief, briefFileName, EXERCISE } from './exercise.js';
import { findingsOf, competencySummary, quantity, summaryWords } from './findings.js';
import { progressOf, trainees, traineeKey, PROGRESS } from './progress.js';
import { barsSvg, closestSvg, squaresSvg, profileSvg } from './charts.js';
import { openRecords } from './store.js';
import { regradeRecord, instructorNotes } from './regrade.js';
import { DEBRIEF, MODELS, runDebrief, idleReason, pseudonymOf } from './debrief-core.js';
import { keyStore } from './ai-key.js';
import { browserClient, apiErrorText } from './ai-transport.js';
import { approvedForTrainee, approvedOf, reviewFromRun, decide, itemLabel, evidenceTarget, evidenceTime, snapshotFor, reviewStats, reviewLine, editsOf, wordDiff, regradeBanner } from './ai-review.js';
import { Replay, checkReplay, REPLAY } from './replay.js';
import { ViewLog, viewOf, viewAt, dwellOf, alertViews } from './views.js';
import { scenarioKey, sampleRun, compareRuns, resolutionOf, resolutionText, trailsOf, runsOfScenario, referenceStore, COMPARE } from './compare.js';
import PERF from '../data/performance.json';

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const ROLE = (r => (r === 'instructor' || r === 'trainee' ? r : 'solo'))(new URLSearchParams(location.search).get('role'));
document.body.dataset.role = ROLE;
// Practice / Instructor, in the solo window: what the page shows, remembered in this browser; Practice the first
// time. Practice hides the instructor's tools (CSS .not-practice) and the instructor-only priorities and log lines.
// It changes only the view: the Sim and the session records are the same in both.
const MODE_KEY = 'atc.mode';
document.body.dataset.mode = (() => { try { return localStorage.getItem(MODE_KEY) === 'instructor' ? 'instructor' : 'practice'; } catch { return 'practice'; } })();
const practice = () => ROLE === 'solo' && document.body.dataset.mode === 'practice';

const loaded = {};
const countryData = code => (loaded[code] ||= loadCountry(COUNTRIES.find(c => c.code === code).data));
let C = countryData(COUNTRIES.find(c => !c.planned).code);
const link = ROLE === 'solo' ? null : new Link(new BroadcastChannel(CHANNEL_NAME), ROLE);
const sim = ROLE === 'trainee' ? new SimView(link, countryData) : new Sim(C);
const R = new Renderer($('scope'), sim);
const ui = { lastRecord: null, viewRecord: null, snaps: [], tlSeen: 0, alertsSnapped: new Set(), histView: 'sessions', progKey: null, pdfProgress: false, running: false, speed: 1, debriefShown: false, acBoxFor: null, acBoxSig: '', lastPanel: 0, toastT: 0, session: 0, lastPub: 0, editInj: null, ppFor: null, ppSig: '', ex: null, views: new ViewLog(), viewSent: { at: 0, key: '' }, rp: null };
// session records (src/records.js) in IndexedDB (src/store.js); the trainee window has no Sim, so it keeps none
let records = null;
const recordsReady = ROLE === 'trainee' ? Promise.resolve(null) : openRecords().then(s => { records = s; return s; });
// pilot voices: in the solo window, and in two-window mode only in the trainee window
const voice = ROLE === 'instructor' ? null : new Voice();
window.__voice = voice;
window.__sim = sim; // handy for e2e tests and console debugging
window.__radar = R;
window.__link = link;
// e2e: step as the run loop does, with the radar snapshots it takes (captureEvents), n seconds
// e2e: the trainee's view log of this session (src/views.js)
window.__views = () => ui.views.list;
// e2e: the replay's trainee view rectangle, whether its radar is fitted to it, and the debrief of an edited record
window.__rpView = () => (ui.rp && ui.rp.R ? ui.rp.R.viewBox : null);
window.__rpFollowing = () => { const rp = ui.rp, v = rp && rp.R && rp.R.viewBox; return !!(v && rp.follow && Math.abs(rp.R.V.cx - v.cx) < 0.5 && Math.abs(rp.R.V.cy - v.cy) < 0.5); };
window.__rpTrails = () => (ui.rp && ui.rp.R && ui.rp.R.trails ? ui.rp.R.trails.map(t => ({ color: t.color, label: t.label, pts: t.pts })) : null);
window.__showRecord = edit => showDebrief(edit(structuredClone(ui.lastRecord)));
window.__stepCapture = n => { for (let k = 0; k < n && !sim.ended; k++) { sim.step(); captureEvents(); } };

/* ---------- session control ---------- */
function readCfg() {
  return {
    sector: $('sector').value, difficulty: $('difficulty').value, duration: +$('duration').value,
    seed: (+$('seed').value | 0) || 1, objective: $('objective').value.trim() || 'General radar handling.'
  };
}
function applyScenario(scn) {
  $('sector').value = scn.sector; $('difficulty').value = scn.difficulty; $('duration').value = String(scn.duration);
  startSession(scn);
  renderScenarioCard();
  switchTab('live');
}
function startSession(scn = sim.scenario) {
  sim.load(scn);
  ui.session++; ui.views = new ViewLog(); ui.editInj = null; ui.lastRecord = null; ui.snaps = []; ui.tlSeen = 0; ui.alertsSnapped = new Set();
  ui.debriefShown = false; R.sel = null; ui.acBoxFor = -1; R.resetLabels();
  setRunning(false);
  $('pausedTag').hidden = false;
  $('pausedTitle').textContent = 'Scenario ready';
  $('pausedSub').textContent = `${sim.ac.length} aircraft loaded in ${sim.sector.name}. Read the injects, then start.`;
  R.fitSector();
  updatePanel(true);
  publish();
}
function setRunning(r) {
  ui.running = r;
  // the instructor freezes the session for both windows
  $('playBtn').textContent = ROLE === 'instructor' ? (r ? 'Freeze' : sim.t > 0 ? 'Unfreeze' : 'Start') : r ? 'Pause' : (sim.t > 0 ? 'Resume' : 'Start');
  $('playBtn').classList.toggle('primary', !r);
  if (r) $('pausedTag').hidden = true;
  publish();
}
function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(ui.toastT); ui.toastT = setTimeout(() => { t.hidden = true; }, 2600);
}
/** Commands return { ok, msg }; in the trainee window they return a promise of it. */
function result(r) {
  Promise.resolve(r).then(x => { if (x && !x.ok && x.msg) toast(x.msg); updatePanel(true); publish(); });
}

/* ---------- two windows ---------- */
/** Instructor: send the trainee window what a controller may see. */
function publish() {
  if (ROLE !== 'instructor' || !sim.scenario) return;
  ui.lastPub = performance.now();
  link.publish(makeSnapshot(sim, { session: ui.session, running: ui.running, speed: ui.speed, ai: approvedForTrainee(ui.lastRecord && ui.lastRecord.aiDebrief) }));
}
const roleUrl = role => `${location.pathname}?role=${role}`;
function openTrainee() { window.open(roleUrl('trainee'), 'atc-trainee'); }
function initLink() {
  if (ROLE === 'instructor') {
    link.serve((name, args) => {
      const r = sim[name](...args);
      queueMicrotask(() => { updatePanel(true); publish(); }); // after the reply has gone out
      return r;
    });
    link.onHello = () => publish();
    link.onView = v => ui.views.note(sim.t, v); // the trainee's radar view, logged with this window's sim time
    $('openTrainee').onclick = openTrainee;
  }
  if (ROLE === 'trainee') {
    link.onSnapshot = snap => {
      const fresh = snap.session !== ui.session;
      sim.apply(snap);
      if (fresh) { // a new session in the instructor window
        ui.session = snap.session; ui.debriefShown = false; ui.acBoxFor = -1;
        setCountry(snap.country);
        $('sector').value = snap.sector; $('difficulty').value = snap.brief.difficulty;
        R.sel = null; R.resetLabels(); R.fitSector();
        renderScenarioCard();
      }
      ui.running = snap.running;
      // the instructor finished the review after the debrief opened: show the approved text now
      const sig = JSON.stringify(snap.ai || null);
      if (sig !== ui.aiSig) { ui.aiSig = sig; if (!$('debrief').hidden) renderAiApproved(); }
    };
    link.hello();
    setInterval(() => link.hello(), 2000);
    for (const id of ['country', 'sector', 'difficulty']) $(id).disabled = true;
  }
  $('roleTag').hidden = false;
  updateLinkState();
  setInterval(updateLinkState, 1000);
}
function updateLinkState() {
  const ok = ROLE === 'instructor' ? link.traineeSeen() : link.instructorSeen();
  $('roleTag').textContent = `${ROLE.toUpperCase()} · ${ok ? 'linked' : ROLE === 'instructor' ? 'no trainee window' : 'no instructor window'}`;
  $('roleTag').classList.toggle('off', !ok);
  if (ROLE === 'instructor') $('linkState').textContent = ok ? 'connected' : 'not connected';
  if (ROLE === 'trainee') traineeOverlay(ok);
}
/** Trainee: the overlay says why the clock is not running. */
function traineeOverlay(linked) {
  let title = null, sub = '';
  if (!sim.snap) { title = 'Waiting for the instructor'; sub = 'Open the instructor window on this computer. This window follows its session.'; }
  else if (!linked) { title = 'Instructor window not responding'; sub = 'The picture is frozen at the last update.'; }
  else if (!sim.snap.running && !sim.ended) {
    title = sim.t > 0 ? 'Frozen by the instructor' : 'Session ready';
    sub = sim.t > 0 ? 'Traffic is held. Wait for the instructor.' : `${sim.ac.length} aircraft in ${sim.sector.name}. The instructor will start the session.`;
  }
  $('pausedTag').hidden = title === null;
  if (title) { $('pausedTitle').textContent = title; $('pausedSub').textContent = sub; }
}

/* ---------- Claude (only inside a claude.ai artifact viewer) ---------- */
let sampleFn = null;
async function initClaude() {
  try {
    if (!window.claude || !window.claude.use) return;
    sampleFn = await window.claude.use('sample');
    if (sampleFn) {
      $('buildAI').hidden = false;
      $('aiNote').textContent = 'Generate with Claude writes the scenario from your objective using your Claude account. The injects it picks run in the simulator.';
    }
  } catch { sampleFn = null; }
}
async function buildWithClaude() {
  const cfg = readCfg(), btn = $('buildAI'), old = btn.textContent;
  btn.disabled = true; btn.textContent = 'Thinking…';
  try {
    const j = await sampleFn.json(buildClaudePrompt(C, cfg), { cache: false });
    applyScenario(parseClaudeScenario(j, cfg));
  } catch (e) {
    const code = e && e.code;
    if (code === 'not_granted' || code === 'sampling_disabled') btn.hidden = true;
    $('aiNote').textContent = code === 'rate_limited' ? 'Claude is busy for your account right now. The local builder still works.' : 'Claude could not build this one, so the local builder made it instead.';
    applyScenario(buildLocalScenario(C, cfg));
  } finally { btn.disabled = false; btn.textContent = old; }
}

/* ---------- panel ---------- */
function updatePanel(force) {
  if (!force && performance.now() - ui.lastPanel < 500) return;
  ui.lastPanel = performance.now();
  const scn = sim.scenario;
  $('clock').innerHTML = `${fmtT(sim.t)} <small>/ ${fmtT(scn.duration * 60)}</small>`;
  $('secName').textContent = `${sim.sector.name} · ${sim.sector.rad}`;
  $('stIn').textContent = sim.ac.filter(a => a.lastIn).length;
  $('stInb').textContent = sim.ac.filter(a => a.ctl === 'pend').length;
  const pred = sim.stca.filter(c => c.level === 'pred').length, los = sim.stca.filter(c => c.level === 'los').length;
  $('stStca').innerHTML = los ? `<span style="color:var(--alert)">${los} LoS</span>` : `<span style="color:${pred ? 'var(--warn)' : 'var(--text)'}">${pred}</span>`;
  const next = scn.injects.find(i => i.status === 'pending');
  if (ROLE !== 'trainee') $('stNext').textContent = next ? fmtT(Math.max(0, injectDue(next) - sim.t)) : '—';

  const pr = sim.priorities().filter(p => !(p.instr && practice()));
  $('prio').innerHTML = pr.length ? pr.slice(0, 10).map(it => `<div class="pi p${it.p}" data-ac="${it.ac ? it.ac.id : ''}"><span class="lvl">P${it.p}</span><div class="t"><b>${esc(it.h)}</b><span>${esc(it.s)}</span></div><div class="acts">${actButtons(it)}</div></div>`).join('') : '<div class="empty">No open items. Keep scanning the sector.</div>';

  const busy = sim.freqBusy();
  $('freqState').textContent = busy ? `frequency busy · ${sim.freq.cs}` : 'frequency free';
  $('freqState').classList.toggle('busy', busy);
  const md = sim.nets.mtcd;
  $('mtcdCount').textContent = md.length ? `${md.length} predicted, 20 min` : '20 min look-ahead';
  $('mtcd').innerHTML = md.length ? md.slice(0, 8).map(c => `<div class="mt" data-ac="${c.a}"><b>${fmtT(c.t)}</b><span>${esc(c.acs)} / ${esc(c.bcs)}</span><span>min ${c.minNM.toFixed(1)} NM at ${fmtT(c.tMin)}${c.dvFt ? `, ${c.dvFt} ft` : ''}</span></div>`).join('') : '<div class="empty">No conflicts predicted in the next 20 minutes.</div>';
  renderAcBox();
  if (ROLE === 'solo') {
    $('injCount').textContent = `${scn.injects.filter(i => i.status === 'fired').length}/${scn.injects.length} fired`;
    $('injList').innerHTML = scn.injects.map((i, k) => `<div class="inj-row ${i.status}"><span class="tm">${String(i.min).padStart(2, '0')}:00</span><div class="tx"><b>${esc(TYPES[i.type])}${i.target ? ' · ' + esc(i.target) : ''}</b>${esc(i.text)}${gradeLine(i)}</div>${i.status === 'pending' ? `<button class="btn sm" data-fire="${k}">Fire now</button>` : `<span class="tag on">fired ${fmtT(i.firedAt)}</span>`}</div>`).join('');
  }
  if (ROLE === 'instructor') renderInstructor();
  $('log').innerHTML = sim.logs.filter(l => !(l.who === 'i' && practice())).slice(0, 40).map(l => `<div class="${l.cls}"><b>${fmtT(l.t)}</b> ${esc(l.text)}</div>`).join('') || '<div>Nothing yet.</div>';
}

/** What-if level probe for the selected aircraft; in the trainee window it runs in the instructor's Sim. */
function probe(id, fl) {
  Promise.resolve(sim.probeLevel(id, fl)).then(r => {
    const out = $('probeOut');
    if (!out || !r) return;
    out.hidden = false;
    if (!r.ok) { out.className = 'probe-out err'; out.textContent = r.msg; return; }
    const lines = [...r.conflicts.map(c => `${c.cs}: loss in ${fmtT(c.t)}, min ${c.minNM.toFixed(1)} NM${c.dvFt ? ` / ${c.dvFt} ft` : ''} at ${fmtT(c.tMin)}`), ...r.areas.map(z => `enters ${z.id} in ${fmtT(z.tt)}`)];
    out.className = 'probe-out' + (lines.length ? ' warn' : ' ok');
    out.innerHTML = `<b>FL${fmtFL(r.fl)}</b> ${lines.length ? lines.map(esc).join('<br>') : 'no conflict or military area in the next 20 minutes'}`;
  });
}

function actButtons(it) {
  const id = it.ac && it.ac.id, b = (a, label, cls = '') => `<button class="btn sm ${cls}" data-a="${a}" data-id="${id}">${label}</button>`;
  if (it.act === 'notify') return b('notify', 'Notify MIL', 'warn');
  if (it.act === 'req') return it.ac.req && it.ac.req.kind === 'mil' ? b('ok', 'Acknowledge') : it.ac.req && it.ac.req.kind === 'coord' ? b('ok', 'Accept') + b('no', 'Refuse') : b('ok', 'Approve') + b('no', 'Unable');
  if (it.act === 'ack') return b('ack', 'Ack', 'warn');
  if (it.act === 'assume') return b('assume', 'Assume', 'primary');
  if (it.act === 'xfer') return b('xfer', 'Transfer');
  return '';
}
const CTL = { none: 'NOT CONCERNED', pend: 'PENDING', ass: 'ASSUMED', xfer: 'TRANSFERRED' };

function renderAcBox() {
  const a = sim.get(R.sel);
  if (!a) {
    if (ui.acBoxFor !== null) { $('acBox').innerHTML = '<div class="empty">Click an aircraft on the radar or a priority item to issue clearances.</div>'; ui.acBoxFor = null; }
    return;
  }
  const sig = `${a.id}|${a.req ? a.req.text : ''}|${a.rcf}|${a.emg}${a.emgAck}|${a.ctl}${a.noXfer}|${a.xfl}|${a.oat ? Math.round(a.fl) + a.oat.phase + Math.round(a.gs / 10) : ''}`;
  if (ui.acBoxFor === a.id && sig === ui.acBoxSig) { if (!a.oat) updateKv(a); return; }
  ui.acBoxFor = a.id; ui.acBoxSig = sig;
  const lvls = []; for (let f = 100; f <= 410; f += 10) lvls.push(f);
  const pts = [...a.route.slice(a.ri).map(w => w.id), ...C.pointList.filter(p => dist(p.xy, [a.x, a.y]) < 150).map(p => p.id)];
  if (a.oat) { // military: shown for awareness, no clearances
    $('acBox').innerHTML = `<div class="ac-card"><div class="ac-head"><b>${esc(a.cs)}</b><span>${esc(a.type)}${a.oat.n > 1 ? ' x' + a.oat.n : ''} · OAT · ${a.oat.kind === 'qra' ? 'QRA ' + a.oat.phase : 'formation'}</span></div>
      <div class="note">Operational air traffic under military control. Not on your frequency: no clearances. ${a.oat.nonRvsm ? 'Non-RVSM: keep 2000 ft from FL290 up, 1000 ft below, or 5 NM.' : ''}</div>
      <div class="kv"><div><span>FL</span>${fmtFL(a.fl)}</div><div><span>Target FL</span>${fmtFL(a.sfl)}</div><div><span>GS</span>${Math.round(a.gs)}</div><div><span>TRK</span>${String(Math.round(a.trk) || 360).padStart(3, '0')}</div></div>
      ${a.req ? `<div class="row-btns"><span class="note" style="flex:1;min-width:0">${esc(a.req.text)}</span><button class="btn sm primary" data-a="ok" data-id="${a.id}">Acknowledge</button></div>` : ''}</div>`;
    return;
  }
  $('acBox').innerHTML = `<div class="ac-card">
    <div class="ac-head"><b>${esc(a.cs)}</b><span>${esc(a.type)} · ${esc(a.entry)} → ${esc(a.exit)} · ${a.cat.toUpperCase()}</span></div>
    <div class="row-btns" id="acCtl"><span class="note" style="flex:1;min-width:0">${a.noXfer && a.ctl === 'none' ? 'NOT TRANSFERRED by the previous sector' : CTL[a.ctl]}${a.xfl !== null ? ` · agreed exit FL${fmtFL(a.xfl)}` : ''}</span>${a.ctl === 'pend' || a.noXfer ? `<button class="btn sm primary" data-a="assume" data-id="${a.id}">Assume</button>` : a.ctl === 'ass' ? `<button class="btn sm" data-a="xfer" data-id="${a.id}">Transfer</button>` : ''}</div>
    <div class="kv" id="acKv"></div>
    ${a.req ? `<div class="row-btns"><span class="note" style="flex:1;min-width:0">${esc(a.req.text)}</span><button class="btn sm primary" data-a="ok" data-id="${a.id}">${a.req.kind === 'coord' ? 'Accept' : 'Approve'}</button><button class="btn sm" data-a="no" data-id="${a.id}">${a.req.kind === 'coord' ? 'Refuse' : 'Unable'}</button></div>` : ''}
    ${a.emg && !a.emgAck ? `<div class="row-btns"><button class="btn sm warn" data-a="ack" data-id="${a.id}">Acknowledge emergency</button></div>` : ''}
    ${a.rcf ? '<div class="note warn">No two-way contact. Clearances will not be read back.</div>' : ''}
    <div class="cmds">
      <label for="cFl">Level</label><select id="cFl">${lvls.map(f => `<option value="${f}" ${f === Math.round(a.cfl) ? 'selected' : ''}>FL${fmtFL(f)}</option>`).join('')}</select><button class="btn sm" id="bFl">Clear</button>
      <label for="cHdg">Heading</label><input type="number" id="cHdg" min="1" max="360" value="${Math.round(a.hdg) || 360}"><button class="btn sm" id="bHdg">Turn</button>
      <label for="cDct">Direct</label><input type="text" id="cDct" list="dctList" value="${esc(a.route[a.ri] ? a.route[a.ri].id : '')}" autocomplete="off"><button class="btn sm" id="bDct">Direct</button>
      <label for="cSpd">IAS kt</label><input type="number" id="cSpd" step="5" value="${Math.round(machToCas(tasToMach(a.tas, a.fl * 100), a.fl * 100) / 5) * 5}"><button class="btn sm" id="bSpd">Set</button>
      <label for="cMach">Mach</label><input type="number" id="cMach" step="0.01" min="0.6" max="0.9" value="${tasToMach(a.tas, a.fl * 100).toFixed(2)}"><button class="btn sm" id="bMach">Set</button>
      <label for="cRate">Rate ft/min</label><span class="rate-in"><input type="number" id="cRate" step="100" min="500" max="6000" value="2000"><select id="cRateKind" aria-label="Rate limit"><option value="min">or greater</option><option value="max">or less</option></select></span><button class="btn sm" id="bRate">Set</button>
    </div>
    <datalist id="dctList">${[...new Set(pts)].map(p => `<option value="${p}">`).join('')}</datalist>
    <div class="row-btns"><button class="btn sm" id="bOwn">Resume own navigation</button><button class="btn sm" id="bNormSpd">Resume normal speed</button><button class="btn sm" id="bProbe" title="What if cleared to the level above: conflicts and military areas in the next 20 minutes">Probe level</button></div>
    <div class="probe-out" id="probeOut" hidden></div>
  </div>`;
  updateKv(a);
  const id = a.id;
  $('bFl').onclick = () => result(sim.clearLevel(id, +$('cFl').value));
  $('bHdg').onclick = () => result(sim.turn(id, +$('cHdg').value));
  $('bDct').onclick = () => result(sim.direct(id, $('cDct').value));
  $('bSpd').onclick = () => result(sim.speed(id, +$('cSpd').value));
  $('bMach').onclick = () => result(sim.mach(id, +$('cMach').value));
  $('bRate').onclick = () => result(sim.clearRate(id, +$('cRate').value, $('cRateKind').value));
  $('bNormSpd').onclick = () => result(sim.resumeSpeed(id));
  $('bOwn').onclick = () => result(sim.resumeNav(id));
  $('bProbe').onclick = () => probe(id, +$('cFl').value);
}
function updateKv(a) {
  const k = $('acKv'); if (!k) return;
  const w = a.route[a.ri];
  k.innerHTML = `<div><span>FL</span>${fmtFL(a.fl)}</div><div><span>CFL</span>${fmtFL(a.cfl)}${Math.round(a.sfl) !== Math.round(a.cfl) ? ' <b style="color:var(--alert)">≠' + fmtFL(a.sfl) + '</b>' : ''}</div><div><span>IAS</span>${Math.round(machToCas(tasToMach(a.tas, a.fl * 100), a.fl * 100))}${a.spd && a.spd.mode === 'ias' ? ' ✓' : ''}</div><div><span>Mach</span>${tasToMach(a.tas, a.fl * 100).toFixed(2).slice(1)}${a.spd && a.spd.mode === 'mach' ? ' ✓' : ''}</div><div><span>TAS</span>${Math.round(a.tas)}</div><div><span>GS</span>${Math.round(a.gs)}</div><div><span>HDG</span>${String(Math.round(a.hdg) || 360).padStart(3, '0')}</div><div><span>TRK</span>${String(Math.round(a.trk) || 360).padStart(3, '0')}</div><div><span>Rate</span>${a.rate ? a.rate.fpm + (a.rate.kind === 'min' ? '+' : '−') : '—'}</div><div><span>Next</span>${w ? w.id : '—'}</div><div><span>Dist</span>${w ? Math.round(dist([a.x, a.y], w.xy)) + ' NM' : '—'}</div><div><span>Mode</span>${a.mode === 'nav' ? 'OWN NAV' : 'HDG'}</div><div><span>SSR</span>${a.sq}</div><div><span>XFL</span>${a.xfl === null ? '—' : fmtFL(a.xfl) + (a.ctl === 'ass' && Math.round(a.cfl) !== a.xfl ? ' <b style="color:var(--warn)">≠CFL</b>' : '')}</div><div><span>Exit</span>${a.ctl === 'ass' && a.tExit !== null ? fmtT(a.tExit) : a.tEntry !== null ? 'in ' + fmtT(a.tEntry) : '—'}</div>`;
}

/* ---------- instructor ---------- */
function renderInstructor() {
  renderExState();
  $('gradeStats').innerHTML = gradeItems(sim.debrief()).map(statHtml).join('');
  renderTimeline(false);
  renderPseudoPilot();
}
function renderTimeline(force) {
  const inj = sim.scenario.injects;
  $('tlCount').textContent = `${inj.filter(i => i.status === 'fired').length}/${inj.length} fired`;
  if (ui.editInj !== null && !force) return; // keep what the instructor is typing
  $('tlList').innerHTML = inj.map((i, k) => {
    const mm = String(i.min).padStart(2, '0');
    if (ui.editInj === k) return `<div class="inj-row"><div class="tl-edit">
      <input type="number" id="tlMin" aria-label="Minute" min="1" max="${sim.scenario.duration - 1}" value="${i.min}">
      <select id="tlType" aria-label="Inject type">${Object.entries(TYPES).map(([t, label]) => `<option value="${t}" ${t === i.type ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select>
      <input class="full" type="text" id="tlText" aria-label="Instructor note" value="${esc(i.text)}">
      <div class="row-btns full"><button class="btn sm primary" data-tl="save" data-i="${k}">Save</button><button class="btn sm" data-tl="cancel" data-i="${k}">Cancel</button></div>
    </div></div>`;
    const acts = i.status === 'fired' ? `<span class="tag on">fired ${fmtT(i.firedAt)}</span>`
      : [['fire', 'Fire'], i.status === 'held' ? ['release', 'Release'] : ['hold', 'Hold'], ['earlier', '−1′'], ['later', '+1′'], ['edit', 'Edit']]
        .map(([a, label]) => `<button class="btn sm" data-tl="${a}" data-i="${k}">${label}</button>`).join('');
    return `<div class="inj-row ${i.status}"><span class="tm">${mm}:00</span><div class="tx"><b>${esc(TYPES[i.type])}${i.target ? ' · ' + esc(i.target) : ''}${i.status === 'held' ? ' · held' : ''}</b>${esc(i.text)}${gradeLine(i)}</div><div class="tl-acts">${acts}</div></div>`;
  }).join('');
}
function timeline(action, k) {
  if (action === 'fire') sim.fireNow(k);
  if (action === 'hold' || action === 'release') result(sim.holdInject(k, action === 'hold'));
  if (action === 'earlier' || action === 'later') result(sim.delayInject(k, action === 'later' ? 1 : -1));
  if (action === 'edit') ui.editInj = k;
  if (action === 'cancel') ui.editInj = null;
  if (action === 'save') {
    const r = sim.editInject(k, { min: +$('tlMin').value, type: $('tlType').value, text: $('tlText').value });
    if (r.ok) ui.editInj = null;
    result(r);
  }
  renderTimeline(true);
  updatePanel(true);
}
function renderPseudoPilot() {
  const a = sim.get(R.sel);
  $('ppFor').textContent = a ? `speaking as ${a.cs}` : 'select an aircraft';
  const sig = a ? `${a.id}|${a.pilotNext}|${a.rcf > 0}|${a.req ? a.req.text : ''}|${a.sq}` : '';
  if (sig === ui.ppSig) return;
  ui.ppSig = sig;
  if (!a) { $('ppBox').innerHTML = '<div class="empty">Select an aircraft on the radar to speak as its pilot.</div>'; return; }
  const next = a.pilotNext || 'normal';
  $('ppBox').innerHTML = `<div class="pp">
    <div class="row-btns"><label for="ppKind">Request</label>
      <select id="ppKind"><option value="climb">Climb to FL</option><option value="descend">Descend to FL</option><option value="wx">Weather deviation, ° (− left)</option><option value="direct">Direct to point</option></select>
      <input type="text" id="ppVal" aria-label="Request value" value="${Math.min(410, Math.round(a.cfl) + 20)}"><button class="btn sm" data-pp="req">Ask</button></div>
    <div class="row-btns"><label>Next clearance</label>${[['normal', 'Comply'], ['refuse', 'Refuse'], ['query', 'Say again']].map(([m, label]) => `<button class="btn sm" data-pp="next-${m}" aria-pressed="${next === m}"${next === m ? ' style="border-color:var(--accent)"' : ''}>${label}</button>`).join('')}</div>
    <div class="row-btns"><label>Deviate</label><button class="btn sm" data-pp="left">20° left</button><button class="btn sm" data-pp="right">20° right</button></div>
    <div class="row-btns"><label for="ppSq">Squawk</label><input type="text" id="ppSq" maxlength="4" value="${esc(a.sq)}"><button class="btn sm" data-pp="squawk">Set</button></div>
    <div class="row-btns"><label>Radio</label>${a.rcf > 0 ? '<span class="note warn">silent</span><button class="btn sm" data-pp="back">Back on frequency</button>' : '<button class="btn sm" data-pp="silent">Go silent 2 min</button>'}</div>
    ${a.req ? `<div class="note">Open request: ${esc(a.req.text)}</div>` : ''}
  </div>`;
}
function pseudoPilot(action) {
  const a = sim.get(R.sel); if (!a) return;
  const run = {
    req: () => sim.pilotRequest(a.id, $('ppKind').value, $('ppVal').value),
    'next-normal': () => sim.pilotNextReply(a.id, null), 'next-refuse': () => sim.pilotNextReply(a.id, 'refuse'), 'next-query': () => sim.pilotNextReply(a.id, 'query'),
    left: () => sim.pilotDeviate(a.id, -20), right: () => sim.pilotDeviate(a.id, 20),
    squawk: () => sim.pilotSquawk(a.id, $('ppSq').value),
    silent: () => sim.pilotSilent(a.id, 120), back: () => sim.pilotSilent(a.id, 0)
  }[action];
  if (run) result(run());
  ui.ppSig = '';
}

/** Wind table (solo and instructor): four rows of level, direction, speed. */
function renderWind() {
  const rows = [...sim.wind];
  while (rows.length < 4) rows.push({ fl: '', dir: '', kt: '' });
  $('windTable').innerHTML = '<span>Level FL</span><span>From °</span><span>Speed kt</span>' + rows.map((w, i) =>
    `<input type="number" data-w="fl" data-i="${i}" aria-label="Wind level ${i + 1}" value="${w.fl}"><input type="number" data-w="dir" data-i="${i}" aria-label="Wind direction ${i + 1}" value="${w.dir}"><input type="number" data-w="kt" data-i="${i}" aria-label="Wind speed ${i + 1}" value="${w.kt}">`).join('');
}
function applyWind(calm) {
  const rows = [];
  if (!calm) for (let i = 0; i < 4; i++) {
    const v = k => document.querySelector(`#windTable input[data-w="${k}"][data-i="${i}"]`).value;
    if (v('fl') !== '' && v('kt') !== '') rows.push({ fl: +v('fl'), dir: +(v('dir') || 0), kt: +v('kt') });
  }
  const r = sim.setWind(rows);
  result(r);
  if (r.ok) { renderWind(); toast(calm ? 'Wind: calm' : 'Wind applied'); }
}

/* ---------- exercise brief (src/exercise.js): a headless run of the current scenario ---------- */
const scenarioSig = () => JSON.stringify(exportScenario(sim.scenario, C.meta.code));
function exMessage(lines, error = false) {
  const m = $('exMsg');
  m.hidden = !lines.length; m.classList.toggle('err', error);
  m.innerHTML = lines.map(l => `<div>${esc(l)}</div>`).join('');
}
function renderExState() {
  const st = !ui.ex ? 'not checked' : ui.ex.sig === scenarioSig() ? `checked, ${ui.ex.brief.warnings.length || 'no'} warning${ui.ex.brief.warnings.length === 1 ? '' : 's'}` : 'scenario changed: check it again';
  if ($('exState').textContent !== st) $('exState').textContent = st;
}
function buildBrief() {
  const limit = +$('exLimit').value;
  if (!Number.isInteger(limit) || limit < 1 || limit > 60) { exMessage(['Load limit: a whole number of flights from 1 to 60.'], true); return; }
  const r = exerciseBrief(exportScenario(sim.scenario, C.meta.code), availableCountries(), { loadLimit: limit });
  if (!r.ok) { exMessage(['The brief could not be built:', ...r.errors], true); return; }
  ui.ex = { brief: r.brief, sig: scenarioSig() };
  exMessage([]);
  renderBrief(r.brief);
  renderExState();
  $('exPdf').disabled = false;
}
function renderBrief(b) {
  const mm = min => `${String(min).padStart(2, '0')}:00`, li = xs => xs.map(x => `<li>${x}</li>`).join('');
  const label = t => b.objectives.find(o => o.type === t).label;
  $('exBrief').hidden = false;
  $('exBrief').innerHTML = `<p class="ex-mark">${esc(TRAINING_MARK)}</p>
    <h3>${esc(b.title)}</h3>
    <div class="meta"><span class="tag">${esc(b.sectorName)}</span><span class="tag">${esc(b.band || 'all levels')}</span><span class="tag">${b.duration} min</span><span class="tag">seed ${b.seed}</span><span class="tag">${esc(b.difficultyLabel)}</span></div>
    <h4>Warnings</h4>${b.warnings.length ? `<ul class="ex-warn">${li(b.warnings.map(w => esc(w.text)))}</ul>` : '<p class="note">None.</p>'}
    <h4>Objective</h4><p>${esc(b.objective)}</p>
    <h4>Inject objectives</h4>${b.objectives.length ? `<ul>${li(b.objectives.map(o => `<b>${esc(o.label)}</b>${o.injects > 1 ? ` ×${o.injects}` : ''}: ${esc(o.text)}`))}</ul>` : '<p class="note">No injects.</p>'}
    <h4>Hints</h4>${b.hints.length ? `<ul class="ex-hint">${li(b.hints.map(h => `<b>“${esc(h.word)}”</b> in “${esc(h.in)}”: no ${esc(h.types.map(t => TYPES[t]).join(' or '))} inject.`))}</ul>` : '<p class="note">None.</p>'}
    <h4>Competencies</h4><ul class="ex-comp">${li(b.competencies.map(c => `<b>${esc(c.name)}</b>: ${!c.observed ? '<span class="note">not observed by the simulator</span>' : c.types.length ? esc(c.types.map(t => TYPES[t]).join(', ')) : '<span class="note">no inject in this scenario</span>'}`))}</ul>
    <p class="note">ICAO ATCO competency framework (PANS-TRG, Doc 9868), names only, as in 2016/2017; the 2022 edition may differ. Which injects exercise which competency is this simulator's mapping.</p>
    <h4>Traffic profile</h4>
    <figure class="ex-chart">${profileSvg(b.traffic, { limit: b.settings.loadLimit, peak: b.peak, injects: b.injects })}
      <figcaption><span class="ex-leg"><i class="ex-key ex-key-vert"></i>expected vertical movements (from requested and exit levels)</span><span class="ex-leg"><i class="ex-key ex-key-level"></i>level</span><span class="ex-leg"><i class="ex-key-inj">▲</i>inject</span><span class="ex-leg"><i class="ex-key-lim"></i>load limit ${b.settings.loadLimit}</span> ${b.flights} flights in the sector; peak ${b.peak.count} at ${mm(b.peak.min)}.</figcaption></figure>
    <h4>Events timeline</h4><div class="ex-events">${b.events.map(e => `<div class="ex-ev ex-${e.kind}"><span>${fmtT(e.t)}</span>${esc(e.text)}</div>`).join('')}</div>
    <h4>Expected controller actions</h4>${b.injects.length ? `<div class="ex-acts">${b.injects.map(i => `<div class="ex-act"><div class="tm">${mm(i.min)}</div><div><b>${esc(i.label)}</b> · ${i.target ? esc(i.target) : '<span class="ex-none">nothing to act on</span>'}${i.nearPeak ? ' <span class="tag">near the peak</span>' : ''}<p>${esc(i.action)}</p><p class="note">Measured by: ${esc(i.objective)}</p></div></div>`).join('')}</div>` : '<p class="note">No injects.</p>'}
    <h4>Assessment criteria</h4>${b.criteria.length ? `<ul>${li(b.criteria.map(esc))}</ul>` : '<p class="note">None in this scenario.</p>'}
    <p class="note">From a run with no controller input: conflicts are not solved and no clearances are given. Near the peak: within ${b.settings.peakWindowMin} min.</p>`;
}
function exportBrief() {
  if (!ui.ex) return;
  try {
    const name = briefFileName(ui.ex.brief);
    downloadBlob(buildBriefPdf(ui.ex.brief).output('blob'), name);
    exMessage([`Downloaded ${name}`]);
  } catch (e) { exMessage([`The PDF could not be built: ${e.message}`], true); }
}

/* ---------- scenario files ---------- */
function ioMessage(lines, error = false) {
  const m = $('scnIoMsg');
  m.hidden = !lines.length;
  m.classList.toggle('err', error);
  m.innerHTML = lines.map(l => `<div>${esc(l)}</div>`).join('');
}
/** Validate a scenario file, switch country if needed, and load it (the link sends it to the trainee window). */
function loadScenarioFile(j, source) {
  const r = validateScenarioFile(j, availableCountries());
  if (!r.ok) { ioMessage(['This scenario was not loaded:', ...r.errors], true); return false; }
  if (r.country !== C.meta.code) setCountry(r.country);
  r.scenario.source = source;
  $('seed').value = r.scenario.seed; $('objective').value = r.scenario.objective;
  ioMessage([]);
  applyScenario(r.scenario);
  toast(`Loaded: ${r.scenario.title}`);
  return true;
}
/** Save a JSON file through the browser's download. */
const download = (obj, filename) => downloadBlob(new Blob([JSON.stringify(obj, null, 2) + '\n'], { type: 'application/json' }), filename);
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const availableCountries = () => Object.fromEntries(COUNTRIES.filter(c => !c.planned).map(c => [c.code, countryData(c.code)]));
function exportCurrent() {
  const j = exportScenario(sim.scenario, C.meta.code), name = `scenario-${j.country}-${j.sector}-${j.seed}.json`.toLowerCase();
  download(j, name);
  ioMessage([`Exported ${name}`]);
}
async function importFile(f) {
  let j;
  try { j = JSON.parse(await f.text()); } catch { ioMessage([`This scenario was not loaded:`, `${f.name} is not a JSON file.`], true); return; }
  loadScenarioFile(j, 'file');
}

function renderScenarioCard() {
  const s = sim.scenario;
  if (ROLE !== 'trainee') renderWind();
  if (ROLE === 'trainee' || practice()) { // the briefing a controller gets: no title, challenges or injects
    $('scnSource').textContent = 'briefing';
    $('scnCard').innerHTML = `<div class="scn">
      <div class="meta"><span class="tag">${esc(sim.sector.name)}</span><span class="tag">${esc(DIFF[s.difficulty].label)}</span><span class="tag">${s.duration} min</span></div>
      <p>${esc(s.objective)}</p></div>`;
    return;
  }
  $('scnSource').textContent = { claude: 'written by Claude', library: 'from the library', file: 'imported from a file', record: 'replayed from a saved session', suggested: 'suggested from progress' }[s.source] || 'built locally';
  $('scnCard').innerHTML = `<div class="scn">
    <h3>${esc(s.title)}</h3>
    <div class="meta"><span class="tag">${esc(C.sectors[s.sector].name)}</span><span class="tag">${esc(DIFF[s.difficulty].label)}</span><span class="tag">${s.duration} min</span><span class="tag">seed ${s.seed}</span><span class="tag">${s.conflicts} built-in conflicts</span></div>
    <p>${esc(s.objective)}</p>
    <h4>Key challenges</h4><ul>${s.challenges.map(c => `<li>${esc(c)}</li>`).join('')}</ul>
    <h4>Injects</h4><ul>${s.injects.map(i => `<li><b style="font-family:var(--f-data);font-weight:500;color:var(--warn)">${String(i.min).padStart(2, '0')}:00</b> ${esc(TYPES[i.type])}: ${esc(i.text)}</li>`).join('')}</ul>
    <h4>Success criteria</h4><ul>${s.criteria.map(c => `<li>${esc(c)}</li>`).join('')}</ul>
  </div>`;
}

export function nextAirac(d, ref = Date.UTC(2026, 9, 1)) {
  let t = ref;
  while (t <= d.getTime()) t += 28 * 864e5;
  return new Date(t);
}
function renderDataTab() {
  const m = C.meta, A = m.airac || {}, aips = C.aips;
  $('airacTag').textContent = aips.length > 1 ? `${aips.length} eAIPs` : `eAIP ${aips[0].edition}`;
  const layered = C.elementary.filter(s => s.vol).length;
  const rows = [
    ['FIR', `${m.firName} (${m.fir}) · ${m.unit}${C.upperOnly ? ` · upper airspace only, from FL${C.upperOnly.lowerFL}` : ''}`],
    ['Sectors', `${C.elementary.length} elementary${layered ? ` (${layered} with vertical limits)` : ''} + ${C.sectorList.length - C.elementary.length} collapsed${A.sectors ? ' · ' + A.sectors : ''}`],
    ['Navaids', `${C.navaids.length} VOR/DME · ENR 4.1${A.enr41 ? ', ' + A.enr41 : ''}`],
    ['FRA points', `${C.pointList.length} of the ENR 4.4 list, with entry/exit roles${A.enr44 ? ' · ' + A.enr44 : ''}`],
    ['Aerodromes', `${C.airportList.length} reference points`],
    ['Performance', `OpenAP WRAP, ${Object.keys(PERF.types).length} aircraft types (GPL-3.0, commit ${PERF._source.commit.slice(0, 7)}). ISA atmosphere; wind per scenario.`],
    ['Next AIRAC', `${nextAirac(new Date()).toISOString().slice(0, 10)}. Re-check the eAIP for amendments on or after this date.`]
  ];
  // one row per source AIP: a module can be built from several states' AIPs
  rows.unshift(...aips.map(a => [aips.length > 1 ? `AIP ${a.state}` : 'AIP', `eAIP ${a.edition} · ${a.amendment}`]));
  // whose rights the data is under, and on what terms it is reproduced (meta.rights)
  if (m.rights) rows.splice(aips.length, 0, ['Rights', `Source: ${m.rights.source}. ${m.rights.note}`]);
  $('dataList').innerHTML = rows.map(d => `<div><span>${esc(d[0])}</span><span>${esc(d[1])}</span></div>`).join('') +
    (aips.length > 1 ? `<div><span>eAIPs</span><span>${aips.map(a => `<a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.state)}</a>`).join('<br>')}</span></div>` : '') +
    `<div><span>Links</span><span>${m.sources.map(s => `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.title)}</a>`).join('<br>')}</span></div>`;
  $('simNote').textContent = m.simNote || '';
  $('roadmap').innerHTML = COUNTRIES.map(c => `<div><span>${esc(c.name)}${c.note ? ` <small>${esc(c.note)}</small>` : ''}</span><span class="tag ${c.planned ? '' : 'on'}">${c.planned ? 'planned' : 'available'}</span></div>`).join('');
  $('schema').textContent = `data/<CODE>/
  meta.json      fir, center, defaultSector, airac, simNote, sources, rights{source, note}, aips?[{state, url, edition, amendment}], upperOnly?{lowerLimit, lowerUnit}
  sectors.json   sectors[{id, rad, name, vert, lower?, upper?, group?, poly:["DMS", {b:"KEY", upTo?}], include?[], exclude?[]}], collapsed[{id, parts}]
  borders.json   KEY: [[lat, lon], ...]   (border vertices)
  navaids.json   [{id, name, freq, pos:"DMS"}]   ENR 4.1
  points.json    [{id, pos:"DMS", role:E|X|EX|L|I}]   ENR 4.4
  airports.json  [{icao, name, pos:"DMS"}]
  traffic.json   gates, flows, operators, mainAirports[{icao, approach, handoffNM | lowerUnit{name, handoffNM, arrFL, depFL}, arr, dep}], exitLevels{gates, arrivals, app}
  map.json       neighbours, coast`;
}

/** Practice or Instructor (solo window); remembered in this browser. */
function setMode(m) {
  document.body.dataset.mode = m;
  for (const b of $('modeSeg').children) b.setAttribute('aria-pressed', b.dataset.m === m);
  try { localStorage.setItem(MODE_KEY, m); } catch { /* storage blocked: the mode lasts this page only */ }
  const open = [...document.querySelectorAll('.tabs button')].find(b => b.getAttribute('aria-selected') === 'true');
  if (open && open.offsetParent === null) switchTab('live'); // its tab is hidden in this mode
  renderScenarioCard();
  updatePanel(true);
}
function switchTab(t) {
  for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-selected', b.dataset.tab === t);
  for (const p of ['live', 'scenario', 'history', 'data', 'instr']) $('pane-' + p).hidden = p !== t;
  if (t === 'history') renderHistory();
}

/* ---------- session records and history ---------- */
const fmtDate = iso => { const d = new Date(iso), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };
function histMessage(lines, error = false) {
  const m = $('histMsg');
  m.hidden = !lines.length; m.classList.toggle('err', error);
  m.innerHTML = lines.map(l => `<div>${esc(l)}</div>`).join('');
}
/** The radar as it is drawn now, at most 800 px wide as JPEG, with where each aircraft is in it (marks). */
function snapshotNow(t, kind, label) {
  const src = $('scope');
  if (!src.width || !src.height) return;
  R.draw();
  const w = Math.min(800, src.width), h = Math.round((src.height * w) / src.width), c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d').drawImage(src, 0, 0, w, h);
  const k = w / R.V.w, marks = [];
  for (const a of sim.ac) {
    const x = Math.round(R.sx([a.x, a.y]) * k), y = Math.round(R.sy([a.x, a.y]) * k);
    if (x >= 0 && y >= 0 && x <= w && y <= h) marks.push({ cs: a.cs, x, y });
  }
  ui.snaps.push({ t, kind, label, image: c.toDataURL('image/jpeg', 0.72), w, h, marks });
}
/**
 * Radar snapshots for the record: at each inject and each loss of separation (timeline marks), and
 * when each STCA alert on the trainee's traffic starts (at most SNAPSHOT_STCA, none within 10 s of
 * another picture). Only reads the Sim. Called after every step.
 */
function captureEvents() {
  if (ROLE === 'trainee' || !sim.timeline) return;
  for (; ui.tlSeen < sim.timeline.length; ui.tlSeen++) {
    const e = sim.timeline[ui.tlSeen], kind = /^Loss of separation /.test(e.text) ? 'los' : / fired(,|$)/.test(e.text) ? 'inject' : null;
    if (kind && ui.snaps.length < SNAPSHOT_MAX) snapshotNow(e.t, kind, e.text);
  }
  for (const a of sim.alerts || []) {
    if (!a.ours || ui.alertsSnapped.has(a)) continue;
    ui.alertsSnapped.add(a);
    if (ui.snaps.length >= SNAPSHOT_MAX || ui.snaps.filter(s => s.kind === 'stca').length >= SNAPSHOT_STCA || ui.snaps.some(s => Math.abs(s.t - sim.t) <= 10)) continue;
    snapshotNow(sim.t, 'stca', `STCA ${a.a} / ${a.b}`);
  }
}
/** At the end of a session: build its record, keep it for the debrief's Export, and save it. */
async function saveRecord() {
  captureEvents();
  const rec = buildRecord(sim, { country: sim.C.meta.code, trainee: $('traineeName').value, instructor: $('instructorName').value, snapshots: ui.snaps, views: ui.views.list });
  ui.lastRecord = rec;
  try { await (await recordsReady).put(rec); } catch (e) { histMessage([`This session was not saved (${e.message}). Export it from the debrief to keep it.`], true); }
  renderHistory();
}
async function renderHistory() {
  if (ROLE === 'trainee') return;
  const store = await recordsReady, list = (await store.list()).map(upgradeRecord);
  if (ui.histView === 'progress') renderProgress(list);
  $('histStore').textContent = store.available
    ? 'Saved in this browser only, with no login or server. Export to keep a copy or to move sessions to another computer.'
    : `Session history is not available: ${store.reason} Sessions are kept only until this page closes. Use Export record in the debrief, or Export all, to keep them.`;
  $('histStore').classList.toggle('warn', !store.available);
  $('histCount').textContent = list.length ? `${list.length} session${list.length > 1 ? 's' : ''}` : '';
  $('histList').innerHTML = list.length ? list.map(r => `<div class="hist-row" data-id="${esc(r.id)}">
      <div class="hist-head"><b>${fmtDate(r.savedAt)}</b><span>${esc(r.trainee || 'No trainee name')}${r.instructor ? ' · instructor ' + esc(r.instructor) : ''}</span></div>
      <div>${esc(r.scenario.title)}</div>
      <div class="hist-sum">${esc(r.country)} ${esc(r.sectorName)} · seed ${r.seed} · ${esc(summary(r).text)}</div>
      <div class="row-btns"><button class="btn sm" data-h="open">Open</button><button class="btn sm" data-h="pdf">Download PDF</button><button class="btn sm" data-h="export">Export</button><button class="btn sm" data-h="del">Delete</button></div>
    </div>`).join('') : '<div class="empty">No sessions yet. A session is saved here when it ends.</div>';
}
async function historyClick(e) {
  const b = e.target.closest('button[data-h]'), row = b && b.closest('.hist-row');
  if (!row) return;
  const store = await recordsReady, rec = upgradeRecord(await store.get(row.dataset.id));
  if (!rec) { renderHistory(); return; }
  if (b.dataset.h === 'open') showDebrief(rec);
  if (b.dataset.h === 'pdf') downloadPdf(rec, histMessage);
  if (b.dataset.h === 'export') { download(rec, recordFileName(rec)); histMessage([`Exported ${recordFileName(rec)}`]); }
  if (b.dataset.h === 'del') {
    // two clicks: the first arms the button, the second deletes
    if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'Confirm delete'; setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = 'Delete'; } }, 4000); return; }
    await store.remove(rec.id); histMessage([`Deleted the session of ${fmtDate(rec.savedAt)}.`]); renderHistory();
  }
}
async function exportAll() {
  const list = await (await recordsReady).list();
  if (!list.length) { histMessage(['No sessions to export.']); return; }
  const name = `sessions-${new Date().toISOString().slice(0, 10)}.json`;
  download(bundle(list), name);
  histMessage([`Exported ${list.length} session${list.length > 1 ? 's' : ''} to ${name}`]);
}
/** The record's PDF debrief (src/pdf.js), built in the browser and downloaded. */
async function downloadPdf(rec, say) {
  try {
    const C2 = availableCountries()[rec.country], name = pdfFileName(rec);
    let progress = null;
    if (ui.pdfProgress) {
      // the trainee's progress as it stood at this session: their records up to it, this one included
      const all = (await (await recordsReady).list()).map(upgradeRecord).filter(r => r.id !== rec.id && r.savedAt <= rec.savedAt);
      progress = progressOf([...all, rec], traineeKey(rec.trainee));
    }
    downloadBlob(buildDebriefPdf(rec, { countryName: C2 && C2.meta.name, progress }).output('blob'), name);
    say([`Downloaded ${name}`]);
  } catch (e) { say([`The PDF could not be built: ${e.message}`], true); }
}
/* ---------- progress (src/progress.js), drawn with src/charts.js ---------- */
const pctText = r => (r === null ? '—' : `${Math.round(r * 100)}%`);
const TREND_TEXT = { improving: 'improving', declining: 'getting worse', steady: 'no clear change' };
function renderProgress(list) {
  const ts = trainees(list), sel = $('progTrainee');
  if (!ts.some(t => t.key === ui.progKey)) ui.progKey = ts.length ? ts[0].key : null;
  sel.innerHTML = ts.map(t => `<option value="${esc(t.key)}">${esc(t.name)} (${t.sessions} session${t.sessions > 1 ? 's' : ''})</option>`).join('');
  sel.disabled = !ts.length;
  if (ui.progKey !== null) sel.value = ui.progKey;
  if (!ts.length) { $('progBody').innerHTML = '<div class="empty">No sessions yet. Progress is built from the sessions saved in History.</div>'; return; }
  const p = progressOf(list, ui.progKey), recent = p.series.slice(-12), day = iso => iso.slice(5, 10);
  // one row per objective: name and the last sessions as squares, the objective, then the numbers in words
  const table = (items, unit) => `<ul class="prog-list">${items.map(o => `<li data-obj="${esc(o.type || o.key)}">
      <div class="prog-head"><b>${esc(o.label)}</b>${squaresSvg(o.last)}</div>
      <div class="note">${esc(o.objective)}</div>
      <div class="prog-nums">${o[unit]} session${o[unit] === 1 ? '' : 's'} · met ${o.graded ? `${o.met}/${o.graded} (${pctText(o.rate)})` : '—'}${o.medianS === null || o.medianS === undefined ? '' : ` · median ${Math.round(o.medianS)} s`} · ${o.trend ? TREND_TEXT[o.trend] : 'trend after 3 sessions'}</div>
    </li>`).join('')}</ul>`;
  const pt = (s, value, what) => ({ label: day(s.savedAt), value, title: `${s.savedAt.slice(0, 10)} · ${s.title}: ${what}` });
  const fig = (cap, svg) => `<figure><figcaption>${cap}</figcaption>${svg}</figure>`;
  $('progBody').innerHTML = `<div class="prog">
    <p class="note">${p.sessions} session${p.sessions > 1 ? 's' : ''}, ${p.from.slice(0, 10)} to ${p.to.slice(0, 10)}. Trends compare the met rate over the last ${PROGRESS.trendWindow} sessions; squares are green when met, amber when partly met, red when not met, oldest on the left.</p>
    <h4>Weakest objectives</h4>
    ${p.weakest.length ? `<ol class="prog-weak" id="progWeak">${p.weakest.map(w => `<li>${esc(w.text)}</li>`).join('')}</ol>` : '<p class="note" id="progWeak">None yet: each objective needs at least two sessions, and objectives met every time are not listed.</p>'}
    ${p.injects.length ? `<h4>Injects</h4>${table(p.injects, 'seen')}` : ''}
    <h4>Every session</h4>${table(p.standing, 'sessions')}
    <h4>Separation</h4><div class="prog-charts">
      ${fig('Losses of separation per session', barsSvg(recent.map(s => pt(s, s.los, `${s.los} loss${s.los === 1 ? '' : 'es'} of separation`)), 'Losses of separation per session'))}
      ${fig('Closest pair (NM); open circle: no loss of separation', closestSvg(recent.map(s => ({ ...pt(s, s.minSep, s.minSep === null ? 'no loss of separation (5 NM or more)' : `closest pair ${s.minSep.toFixed(1)} NM`) })), 'Closest pair per session'))}
    </div>
    <h4>Sector routine</h4><div class="prog-charts">
      ${fig('Late assumes', barsSvg(recent.map(s => pt(s, s.lateAssume, `${s.lateAssume} late assumes`)), 'Late assumes per session'))}
      ${fig('Late transfers', barsSvg(recent.map(s => pt(s, s.lateXfer, `${s.lateXfer} late transfers`)), 'Late transfers per session'))}
      ${fig('Wrong exit levels', barsSvg(recent.map(s => pt(s, s.wrongXfl, `${s.wrongXfl} wrong exit levels`)), 'Wrong exit levels per session'))}
    </div>
    ${p.series.length > recent.length ? `<p class="note">Charts show the last ${recent.length} of ${p.series.length} sessions.</p>` : ''}
  </div>`;
}
/* ---------- suggest next scenario (src/recommend.js): shown, editable, loaded only on Accept ---------- */
const RULE_LABEL = { repeat: 'Repeat', difficulty: 'Traffic level', sector: 'Sector', overlap: 'Overlapping injects', country: 'Country', fallback: 'Fallback' };
async function showSuggestion() {
  const list = (await (await recordsReady).list()).map(upgradeRecord), cs = availableCountries();
  const s = suggestScenario(list, ui.progKey || '', cs);
  if (!s.ok) { $('suggestBox').innerHTML = `<p class="note err">${esc(s.reasons[0].text)}</p>`; $('suggestBox').hidden = false; return; }
  ui.suggest = s;
  const t = trainees(list).find(x => x.key === ui.progKey);
  ui.suggestName = t && t.key ? t.name : '';
  const f = s.file, Cs = cs[f.country], opt = (v, label, sel) => `<option value="${esc(v)}"${v === sel ? ' selected' : ''}>${esc(label)}</option>`;
  const typeOpts = sel => Object.keys(TYPES).map(t => opt(t, TYPES[t], sel)).join('');
  $('suggestBox').innerHTML = `<h4>Suggested next scenario</h4>
    <ul class="sugg-why" id="sgWhy">${s.reasons.map(r => `<li data-rule="${r.rule}"><b>${RULE_LABEL[r.rule] || r.rule}.</b> ${esc(r.text)}</li>`).join('')}</ul>
    <div class="form">
      <div class="full"><label for="sgTitle">Title</label><input type="text" id="sgTitle" maxlength="90" value="${esc(f.title)}"></div>
      <div><label for="sgSector">Sector</label><select id="sgSector">${[...Cs.sectorList.map(x => [x.id, `${sectorLabel(x)} (${x.rad})`]), ['FIR', 'Whole FIR']].map(([v, l]) => opt(v, l, f.sector)).join('')}</select></div>
      <div><label for="sgDiff">Traffic</label><select id="sgDiff">${Object.keys(DIFF).map(d => opt(d, DIFF[d].label, f.difficulty)).join('')}</select></div>
      <div><label for="sgDur">Session length</label><select id="sgDur">${DURATIONS.map(d => opt(String(d), `${d} minutes`, String(f.duration))).join('')}</select></div>
      <div><label for="sgSeed">Seed</label><input type="number" id="sgSeed" value="${f.seed}"></div>
      <div class="full"><label for="sgObj">Objective</label><textarea id="sgObj">${esc(f.objective)}</textarea></div>
    </div>
    <h4 style="margin-top:10px">Injects <small>minute and type</small></h4>
    <div class="sugg-inj" id="sgInj">${f.injects.map(i => `<div><input type="number" class="sg-min" min="1" value="${i.min}" aria-label="Minute"><select class="sg-type" aria-label="Inject type">${typeOpts(i.type)}</select><button class="btn sm" data-sg="del" aria-label="Remove inject">Remove</button></div>`).join('')}</div>
    <button class="btn sm" id="sgAdd">Add inject</button>
    <div class="note io-msg err" id="sgErr" role="alert" hidden></div>
    <div class="row-btns" style="margin-top:10px"><button class="btn primary" id="sgAccept">Accept and load</button><button class="btn" id="sgDiscard">Discard</button></div>
    <p class="note" style="margin:6px 0 0">Nothing is loaded until you accept. The current session is replaced when you do.</p>`;
  $('suggestBox').hidden = false;
  ui.sgTypeOpts = typeOpts;
}
/** The suggestion as edited: a scenario file, checked like any import before it loads. */
function acceptSuggestion() {
  const f = ui.suggest && ui.suggest.file;
  if (!f) return;
  const injects = [...$('sgInj').children].map(row => {
    const type = row.querySelector('.sg-type').value;
    return { min: Number(row.querySelector('.sg-min').value), type, text: INJECT_TEXT[type] };
  });
  const file = { ...f, title: $('sgTitle').value.trim() || f.title, sector: $('sgSector').value, difficulty: $('sgDiff').value, duration: Number($('sgDur').value), seed: Number($('sgSeed').value), objective: $('sgObj').value.trim() || f.objective, injects };
  const v = validateScenarioFile(file, availableCountries());
  if (!v.ok) { $('sgErr').innerHTML = ['This scenario cannot be loaded yet:', ...v.errors].map(l => `<div>${esc(l)}</div>`).join(''); $('sgErr').hidden = false; return; }
  $('traineeName').value = ui.suggestName; // the session is the trainee's
  $('suggestBox').hidden = true; ui.suggest = null;
  loadScenarioFile(file, 'suggested');
}
function suggestClick(e) {
  const b = e.target.closest('button'); if (!b) return;
  if (b.id === 'sgAccept') acceptSuggestion();
  if (b.id === 'sgDiscard') { $('suggestBox').hidden = true; ui.suggest = null; }
  if (b.id === 'sgAdd') $('sgInj').insertAdjacentHTML('beforeend', `<div><input type="number" class="sg-min" min="1" value="${Math.max(1, Number($('sgDur').value) - 5)}" aria-label="Minute"><select class="sg-type" aria-label="Inject type">${ui.sgTypeOpts('CLIMB_REQUEST')}</select><button class="btn sm" data-sg="del" aria-label="Remove inject">Remove</button></div>`);
  if (b.dataset.sg === 'del') b.parentElement.remove();
}

/* ---------- pilot voices (src/voice.js): mute and volume, remembered in this browser ---------- */
function initVoice() {
  const pref = k => { try { return localStorage.getItem('atc.voice.' + k); } catch { return null; } };
  const keep = (k, v) => { try { localStorage.setItem('atc.voice.' + k, String(v)); } catch { /* storage blocked: the setting lasts this page only */ } };
  const show = () => {
    $('voiceBtn').textContent = voice.muted ? 'Voice off' : 'Voice on';
    $('voiceBtn').setAttribute('aria-pressed', !voice.muted);
    $('voiceBtn').title = voice.status();
  };
  voice.setMuted(pref('muted') === '1');
  if (pref('volume') !== null) voice.setVolume(+pref('volume'));
  $('voiceVol').value = voice.volume;
  $('voiceBtn').onclick = () => { voice.setMuted(!voice.muted); keep('muted', voice.muted ? 1 : 0); show(); };
  $('voiceVol').oninput = () => { voice.setVolume($('voiceVol').value); keep('volume', voice.volume); };
  voice.onchange = show;
  show();
}

function setHistView(v) {
  ui.histView = v;
  for (const b of $('histSeg').children) b.setAttribute('aria-pressed', b.dataset.v === v);
  $('histSessions').hidden = v !== 'sessions'; $('histProgress').hidden = v !== 'progress';
  renderHistory();
}
function setPdfProgress(on) { ui.pdfProgress = on; $('pdfProgress').checked = on; $('debPdfProgress').checked = on; }

/** Instructor remarks typed in the debrief: kept in the record shown and saved with it. */
let remarksTimer = 0;
function remarksChanged() {
  const rec = ui.viewRecord || ui.lastRecord;
  if (!rec) return;
  rec.remarks = $('debRemarks').value.slice(0, 4000);
  clearTimeout(remarksTimer);
  remarksTimer = setTimeout(async () => { try { await (await recordsReady).put(rec); } catch (e) { toast(`Remarks not saved: ${e.message}`); } }, 400);
}
async function importRecords(f) {
  let j;
  try { j = JSON.parse(await f.text()); } catch { histMessage([`${f.name} is not a JSON file.`], true); return; }
  const { records: ok, errors } = readImport(j, availableCountries()), store = await recordsReady;
  for (const r of ok) await store.put(r);
  histMessage([ok.length ? `Imported ${ok.length} session${ok.length > 1 ? 's' : ''} from ${f.name}.` : `Nothing was imported from ${f.name}:`, ...errors], !ok.length);
  renderHistory();
}

const gradeItems = statRows; // shared with the PDF debrief
/** One line under a fired inject: its objective result (instructor and solo only). */
function gradeLine(i) {
  const r = i.result;
  if (!r) return i.status === 'fired' ? '<span class="grade none" data-grade="none">Not graded: no suitable aircraft</span>' : '';
  const cls = r.state === 'not met' ? 'fail' : r.state;
  return `<span class="grade ${cls}" data-grade="${cls}"><b>${r.state === 'pending' ? 'Pending' : r.state === 'met' ? 'Met' : 'Not met'}${r.t === null ? '' : ' · ' + r.t + ' s'}</b> ${esc(r.reason)}</span>`;
}
function debriefInjects(d) {
  if (!d.injects || !d.injects.length) return '';
  const rows = d.injects.map(i => {
    const r = i.result, st = r ? r.state : i.status === 'fired' ? 'not graded' : 'not fired';
    const cls = st === 'met' ? 'met' : st === 'not met' ? 'fail' : st === 'pending' ? 'pending' : 'none';
    return `<tr${i.id ? ` data-ref="${esc(i.id)}"` : ''}><td>${i.firedAt === null ? String(i.min).padStart(2, '0') + ':00' : fmtT(i.firedAt)}</td><td>${esc(i.label)}${i.target ? ' · ' + esc(i.target) : ''}</td><td><span class="grade ${cls}"><b>${esc(st)}</b></span></td><td>${r && r.t !== null ? r.t + ' s' : '—'}</td><td>${esc(r ? r.reason : i.objective)}</td></tr>`;
  }).join('');
  const met = d.injects.filter(i => i.result && i.result.state === 'met').length, graded = d.injects.filter(i => i.result).length;
  return `<h4>Injects: ${met}/${graded} objectives met</h4><div class="deb-scroll"><table class="deb-table"><thead><tr><th>Time</th><th>Inject</th><th>Result</th><th>Measured</th><th>Reason</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}
/**
 * Findings (src/findings.js) of a record: each with what it rests on, then the count per competency.
 * Read re-graded with the current rules (src/regrade.js), as the AI debrief reads it, so a draft's F ids
 * are these; a record graded by an older engine says which results were judged again.
 */
function debriefFindings(rec) {
  if (!rec) return '';
  const g = regradeRecord(rec), fs = findingsOf(g.record), sum = competencySummary(fs, g.record), notes = instructorNotes({ ...g, olderEngine: [] });
  const regraded = notes.length ? `<p class="note">Saved by an older version: findings re-graded with current rules. ${notes.map(esc).join(' ')}</p>` : '';
  const items = fs.map(f => `<div class="find-item" data-ref="${esc(f.id)}"><div class="find-h"><span class="eid">${esc(f.id)}</span><b>${fmtT(f.t)}</b> ${esc(f.label)} <span class="find-c">${esc(f.competency)}</span></div>`
    + `<div>${esc(f.text)}</div><div class="find-m">measured ${esc(quantity(f.measured))} · limit ${esc(quantity(f.limit))} · evidence <span class="refs">${esc(f.refs.join(' '))}</span></div>`
    + findingViewHtml(f) + replayFromHtml(f.t, f.id) + '</div>').join('');
  const comp = sum.map(c => {
    const w = summaryWords(c);
    return `<li class="${c.status === 'exercised' ? '' : 'find-off'}"><b>${esc(c.name)}</b>: ${esc(w.status || `${w.findings}; inject objectives ${w.objectives}`)}</li>`;
  }).join('');
  return `<h4>Findings (${fs.length}) <small class="ex-mark">${esc(TRAINING_MARK)}</small></h4>` + regraded
    + (fs.length ? `<div class="find-list">${items}</div>` : '<p class="note">None: nothing in this record is outside the limits.</p>')
    + `<h4>By competency</h4><ul class="find-comp">${comp}</ul>`
    + '<p class="note">Counts from the findings and the inject grading only; no score. Evidence: ids of timeline events (E), clearances (C), injects (I) and STCA alerts (S) in the record.</p>';
}
/** Beside an STCA or loss-of-separation finding: how long each aircraft had been outside the trainee's view. Information, not a finding. */
function findingViewHtml(f) {
  const rp = ui.rp, info = rp && rp.alerts && f.refs.map(id => rp.alerts.get(id)).filter(Boolean);
  if (!info || !info.length) return '';
  const who = x => (x.unknown ? `${x.cs} not known` : !x.outsideS ? `${x.cs} in view` : `${x.cs} outside it for ${fmtT(x.outsideS)}${x.from === 'appeared' ? ' (since it appeared)' : x.from === 'not logged' ? ' (since the view was first logged)' : x.from === 'session start' ? ' (since the start)' : ''}`);
  const line = (m, what) => m && `<div class="find-view" data-view="${esc(f.id)}">Trainee's view before ${what} (${fmtT(m.t)}): ${m.pair.map(who).map(esc).join('; ')}.</div>`;
  return info.map(a => [line(a.stca, 'the alert'), line(a.los, 'separation was lost')].filter(Boolean).join('')).join('');
}
/** "Replay from 30 s before" for a moment of the session, when the record can be replayed. */
function replayFromHtml(t, what) {
  if (!ui.rp || !ui.rp.check || !ui.rp.check.ok || t === null || t === undefined) return '';
  const from = Math.max(0, t - REPLAY.leadS);
  return `<button class="btn sm rp-from" data-rp="${from}" aria-label="Replay ${esc(what)} from 30 s before, ${fmtT(from)}">Replay from 30 s before</button>`;
}
function debriefTimeline(d) {
  if (!d.timeline || !d.timeline.length) return '';
  return `<h4>Timeline</h4><div class="deb-tl">${d.timeline.map(e => `<div class="${e.cls}"${e.id ? ` data-ref="${esc(e.id)}"` : ''}><b>${fmtT(e.t)}</b>${e.id ? `<span class="eid">${e.id}</span>` : ''} ${esc(e.text)}</div>`).join('')}</div>`;
}
const statHtml = i => `<div class="stat"><div class="k">${esc(i[0])}</div><div class="v" style="color:${i[2] === 'a' ? 'var(--alert)' : i[2] === 'w' ? 'var(--warn)' : 'var(--text)'}">${esc(String(i[1]))}</div></div>`;
// the count is the trainee's actions; the traffic assumed at the start (system entries) is listed, marked
function debriefClearances(list) {
  if (!list || !list.length) return '';
  const own = list.filter(byTrainee).length, sys = list.length - own;
  return `<h4>Clearances (${own})${sys ? ` · ${sys} assumed at the start` : ''}</h4><div class="deb-tl">${list.map(c => byTrainee(c)
    ? `<div class="${c.result === 'ok' ? '' : 'w'}"${c.id ? ` data-ref="${esc(c.id)}"` : ''}><b>${fmtT(c.t)}</b>${c.id ? `<span class="eid">${c.id}</span>` : ''} ${esc(c.cs)} ${esc(c.text)}${c.result === 'ok' ? '' : ` <span class="clr-r">(${esc(c.result)})</span>`}</div>`
    : `<div class="sys"${c.id ? ` data-ref="${esc(c.id)}"` : ''}><b>${fmtT(c.t)}</b>${c.id ? `<span class="eid">${c.id}</span>` : ''} ${esc(c.cs)} ${esc(c.text)} <span class="clr-r">(in the sector at the start; not a controller action)</span></div>`).join('')}</div>`;
}
/** The debrief of the session that just ended, or of a saved record (Replay instead of Run again). */
function showDebrief(rec = null) {
  // the session that just ended: its record (saved just before) has the ids the findings point at
  const shown = rec || (ROLE !== 'trainee' ? ui.lastRecord : null);
  const d = shown ? debriefOf(shown) : sim.debrief(), scn = rec ? rec.scenario : sim.scenario;
  if (!d) return;
  ui.viewRecord = rec;
  $('debTitle').textContent = rec ? `Session debrief · ${fmtDate(rec.savedAt)}` : 'Session debrief';
  $('debStats').innerHTML = gradeItems(d).map(statHtml).join('');
  $('debInjects').innerHTML = debriefInjects(d);
  $('debFindings').innerHTML = debriefFindings(shown);
  $('debTimeline').innerHTML = debriefTimeline(d);
  $('debClearances').innerHTML = debriefClearances(shown ? shown.clearances : sim.clearances);
  const who = rec ? [rec.trainee && `trainee ${rec.trainee}`, rec.instructor && `instructor ${rec.instructor}`].filter(Boolean).join(', ') : '';
  $('debNotes').textContent = ROLE === 'trainee' ? `Seed ${scn.seed}. Your instructor has the full scenario and the injects.`
    : `Scenario "${scn.title}"${rec ? `, ${rec.country} ${rec.sectorName}` : ''}, seed ${scn.seed}${who ? `, ${who}` : ''}. Success criteria: ${scn.criteria.join('; ')}.`;
  $('debRestart').hidden = $('debNew').hidden = !!rec;
  $('debReplay').hidden = !rec;
  $('debExport').hidden = $('debPdf').hidden = $('debPdfProgressBox').hidden = $('debRemarksBox').hidden = !rec && !ui.lastRecord;
  $('debRemarks').value = (rec || ui.lastRecord || { remarks: '' }).remarks;
  ai.editing = null; ai.history.clear(); ai.confirmRedraft = false; ai.notice = null;
  initReplay(shown);
  renderAi();
  renderAiApproved();
  $('debrief').hidden = false;
}

/* ---------- trainee's view (src/views.js): UI data, not Sim state ---------- */
// The solo window logs its own radar view; the trainee window sends its view to the instructor window
// (link.sendView, at most once a second), which logs it with its own sim time. The instructor's radar in
// two-window mode is not the trainee's view and is not logged.
function trackView(now) {
  const v = viewOf(R.V);
  if (ROLE === 'solo') ui.views.note(sim.t, v);
  else if (ROLE === 'trainee' && link) {
    const key = JSON.stringify(v);
    if (key !== ui.viewSent.key && now - ui.viewSent.at >= 1000 && v.hw > 0 && v.hh > 0) { link.sendView(v); ui.viewSent = { at: now, key }; }
  }
}

/* ---------- session replay (src/replay.js): its own Sim and radar, never the live session ---------- */
// The record is played to the end first (checkReplay); only a replay that gives the same session is
// offered. Seeking back plays again from the start, which takes a fraction of a second.
const rpTime = () => (ui.rp && ui.rp.replay ? ui.rp.replay.t : 0);
function initReplay(rec) {
  stopReplay();
  $('debCard').classList.remove('replaying');
  $('rpBody').hidden = true; $('rpOpen').hidden = true; $('rpFollow').checked = false; $('rpPlay').textContent = 'Play';
  if (!rec || ROLE === 'trainee') { ui.rp = null; $('rpBox').hidden = true; return; }
  $('rpCmp').hidden = true; $('rpCmp').innerHTML = ''; $('rpMain').classList.remove('comparing'); $('rpRef').innerHTML = '';
  ui.rp = { rec, check: null, alerts: null, cmp: null, all: null, ref: null, records: [], views: (upgradeRecord(rec).views || []), replay: null, R: null, playing: false, speed: 1, acc: 0, last: 0, raf: 0, follow: false, logT: -1 };
  $('rpBox').hidden = false;
  $('rpState').textContent = 'Checking that the record replays exactly…';
  const mine = ui.rp;
  setTimeout(() => { // after the debrief is on screen: the check plays the whole session
    if (ui.rp !== mine) return;
    const C2 = availableCountries()[rec.country];
    mine.check = C2 ? checkReplay(C2, rec, availableCountries()) : { ok: false, reason: `No airspace data for ${rec.country} in this version.` };
    if (mine.check.ok && mine.views.length) mine.alerts = new Map(alertViews(upgradeRecord(rec), mine.views, mine.check.tracks).map(a => [a.id, a]));
    $('rpState').textContent = mine.check.ok
      ? `Every action is in the record: the replay is the session as it happened.${mine.views.length ? '' : " The trainee's view was not logged in this session."}`
      : mine.check.reason;
    $('rpOpen').hidden = !mine.check.ok;
    if (mine.check.ok) renderRef();
    $('debFindings').innerHTML = debriefFindings(rec);
    if ($('aiReplayFrom')) $('aiReplayFrom').innerHTML = '';
  }, 30);
}
function stopReplay() {
  const rp = ui.rp; if (!rp) return;
  rp.playing = false; if (rp.raf) cancelAnimationFrame(rp.raf); rp.raf = 0;
}
/** Open the replay at a second (the evidence buttons and markers open it 30 s before their moment). */
function openReplay(t = 0) {
  const rp = ui.rp; if (!rp || !rp.check || !rp.check.ok) return;
  $('debCard').classList.add('replaying');
  $('rpBody').hidden = false; $('rpOpen').hidden = true;
  const C2 = availableCountries()[rp.rec.country];
  if (!rp.replay) {
    rp.replay = new Replay(C2, rp.rec, availableCountries());
    rp.R = new Renderer($('rpScope'), rp.replay.sim);
    rp.R.fitSector();
    $('rpSlider').max = String(rp.replay.end);
    $('rpSpeed').innerHTML = REPLAY.speeds.map(x => `<button data-rps="${x}" aria-pressed="${x === rp.speed}">${x}×</button>`).join('');
    $('rpFollowBox').hidden = !rp.views.length;
    renderMarks(); renderDwell();
  }
  rpSeek(t);
  $('rpBox').scrollIntoView({ block: 'start', behavior: 'smooth' });
  if (!rp.raf) rp.raf = requestAnimationFrame(rpFrame);
}
function rpSeek(t) {
  const rp = ui.rp; if (!rp || !rp.replay) return;
  rp.replay.seek(t);
  if (rp.R.sim !== rp.replay.sim) { rp.R.sim = rp.replay.sim; rp.R.resetLabels(); }
  rp.acc = 0; rpShow();
}
function rpPlay(on) {
  const rp = ui.rp; if (!rp || !rp.replay) return;
  if (on && rp.replay.done) rpSeek(0);
  rp.playing = on; rp.last = performance.now();
  $('rpPlay').textContent = on ? 'Pause' : 'Play';
}
function rpFrame(now) {
  const rp = ui.rp; if (!rp || !rp.replay || $('debrief').hidden || $('rpBody').hidden) { if (rp) rp.raf = 0; return; }
  if (rp.playing) {
    rp.acc += Math.min(0.25, (now - rp.last) / 1000) * rp.speed;
    while (rp.acc >= 1 && rp.replay.step()) rp.acc -= 1;
    if (rp.replay.done) rpPlay(false);
  }
  rp.last = now;
  rpShow();
  rp.raf = requestAnimationFrame(rpFrame);
}
/** Draw the replay at its second: the radar, the trainee's view, the clock, the slider and the log. */
function rpShow() {
  const rp = ui.rp, t = rp.replay.t, v = viewAt(rp.views, t);
  rp.R.viewBox = v;
  rp.R.trails = compareTrails(t);
  if (rp.follow && v) rp.R.fitBox(v.cx - v.hw, v.cy - v.hh, v.cx + v.hw, v.cy + v.hh, 12);
  rp.R.draw();
  $('rpClock').textContent = `${fmtT(t)} / ${fmtT(rp.replay.end)}`;
  if (document.activeElement !== $('rpSlider')) $('rpSlider').value = String(t);
  if (rp.logT !== t) {
    rp.logT = t;
    $('rpLog').innerHTML = rp.replay.sim.logs.slice(0, 40).map(l => `<div class="${esc(l.who === 'i' ? 'i' : l.cls || '')}"><b>${fmtT(l.t)}</b>${esc(l.text)}${l.who === 'i' ? ' (instructor)' : ''}</div>`).join('') || '<div class="i">Nothing yet.</div>';
  }
}
/** Markers on the slider: injects as fired, STCA alerts and losses of separation on the trainee's traffic, findings. */
function renderMarks() {
  const rp = ui.rp, r = upgradeRecord(rp.rec), end = Math.max(1, rp.replay.end), marks = [];
  for (const i of r.injects) if (i.firedAt !== null) marks.push({ t: i.firedAt, kind: 'inject', text: `Inject ${i.label}` });
  for (const a of r.alerts) if (a.ours) {
    if (a.losAt !== a.t) marks.push({ t: a.t, kind: 'stca', text: `STCA ${a.a} / ${a.b}` });
    if (a.losAt !== null) marks.push({ t: a.losAt, kind: 'los', text: `Loss of separation ${a.a} / ${a.b}` });
  }
  for (const f of findingsOf(regradeRecord(rp.rec).record)) marks.push({ t: f.t, kind: 'finding', text: `${f.id} ${f.label}` });
  $('rpMarks').innerHTML = marks.filter(m => m.t <= end).map(m => {
    const from = Math.max(0, m.t - REPLAY.leadS);
    return `<button class="rp-mark ${m.kind}" style="left:${(100 * m.t / end).toFixed(2)}%" data-rp="${from}" title="${esc(m.text)} at ${fmtT(m.t)}" aria-label="${esc(m.text)} at ${fmtT(m.t)}: replay from ${fmtT(from)}"></button>`;
  }).join('');
}
/** Where the trainee looked: time per zoom band and per part of the sector. */
function renderDwell() {
  const rp = ui.rp, r = upgradeRecord(rp.rec);
  if (!rp.views.length) { $('rpDwell').innerHTML = "<h5>Trainee's view</h5><p class=\"note\">Not logged in this session: a two-window session without a trainee window, or a record from before the view was kept.</p>"; return; }
  const d = dwellOf(rp.views, rp.replay.sim.sector, rp.replay.end), pct = s => (d.logged ? Math.round(100 * s / d.logged) : 0);
  const rows = list => list.map(x => `<tr><td>${esc(x.band || x.name)}</td><td>${fmtT(x.s)}</td><td class="bar"><span style="width:${pct(x.s)}%"></span></td></tr>`).join('');
  $('rpDwell').innerHTML = `<h5>Trainee's view</h5><p class="note" style="margin:0 0 4px">Logged for ${fmtT(d.logged)} of ${fmtT(d.total)}.</p>`
    + `<table class="rp-dw" aria-label="Time per zoom level"><tbody><tr><td colspan="3"><b>By view width</b></td></tr>${rows(d.zoom)}</tbody></table>`
    + `<table class="rp-dw" aria-label="Time per part of the sector"><tbody><tr><td colspan="3"><b>By part of ${esc(r.sectorName)}</b> (part in view)</td></tr>${rows(d.parts)}</tbody></table>`;
}
function initReplayUi() {
  $('rpOpen').onclick = () => openReplay(0);
  $('rpPlay').onclick = () => rpPlay(!ui.rp.playing);
  $('rpSlider').oninput = () => rpSeek(Number($('rpSlider').value));
  $('rpFollow').onchange = () => { ui.rp.follow = $('rpFollow').checked; if (!ui.rp.follow) ui.rp.R.fitSector(); rpShow(); };
  $('rpRef').onclick = refClick;
  $('rpRef').onchange = e => { if (e.target.id === 'rpAll') toggleAllRuns(e.target.checked); };
  $('rpCmp').onclick = e => { const b = e.target.closest('[data-cmp-sel]'); if (b) selectItem(Number(b.dataset.cmpSel)); };
  $('rpSpeed').onclick = e => {
    const b = e.target.closest('[data-rps]'); if (!b) return;
    ui.rp.speed = Number(b.dataset.rps);
    for (const x of $('rpSpeed').children) x.setAttribute('aria-pressed', String(x === b));
  };
  // the evidence buttons, the markers: open the replay 30 s before their moment
  $('debrief').addEventListener('click', e => { const b = e.target.closest('[data-rp]'); if (b) { e.preventDefault(); openReplay(Number(b.dataset.rp)); } });
  // read-only radar: zoom and pan only; a manual pan stops following the trainee's view
  const cv = $('rpScope');
  cv.addEventListener('wheel', e => { const rp = ui.rp; if (!rp || !rp.R) return; e.preventDefault(); const r = cv.getBoundingClientRect(); rp.R.zoomAt(e.clientX - r.left, e.clientY - r.top, e.deltaY < 0 ? 1.15 : 1 / 1.15); unfollow(); rpShow(); }, { passive: false });
  let drag = null;
  cv.addEventListener('pointerdown', e => { if (ui.rp && ui.rp.R) { drag = [e.clientX, e.clientY]; cv.setPointerCapture(e.pointerId); } });
  cv.addEventListener('pointermove', e => { if (!drag) return; const V = ui.rp.R.V; V.cx -= (e.clientX - drag[0]) / V.sc; V.cy -= (e.clientY - drag[1]) / V.sc; drag = [e.clientX, e.clientY]; unfollow(); rpShow(); });
  cv.addEventListener('pointerup', () => { drag = null; });
  new ResizeObserver(() => { if (ui.rp && ui.rp.R) { ui.rp.R.resize(); rpShow(); } }).observe(cv);
}
/* ---------- reference run (src/compare.js): the same scenario and seed, compared run by run ---------- */
// The reference run of each scenario is the instructor's choice, kept in this browser (referenceStore),
// never in a record. Both runs are played again on their own Sims; the replay and the live Sim are not touched.
const refs = referenceStore(ROLE === 'trainee' ? null : (() => { try { return globalThis.localStorage; } catch { return null; } })());
const RUN_COLORS = { trainee: '#4fc3f7', reference: '#7ee08a', all: ['#4fc3f7', '#7ee08a', '#ffb454', '#f27da6', '#b39dff', '#e8e36b', '#5fd3c4', '#ff8a65'] };
const runLabel = r => `${fmtDate(r.savedAt)}${r.trainee ? ` · ${r.trainee}` : ''}`;
async function renderRef() {
  const rp = ui.rp; if (!rp || !rp.check || !rp.check.ok) return;
  const key = scenarioKey(rp.rec), list = (await (await recordsReady).list()).map(upgradeRecord);
  if (ui.rp !== rp) return;
  rp.key = key;
  rp.records = list.filter(r => r.id !== rp.rec.id && scenarioKey(r) === key);
  const refId = refs.get(key), isRef = refId === rp.rec.id;
  rp.ref = !isRef && refId ? rp.records.find(r => r.id === refId) || null : null;
  const n = rp.records.length + 1, parts = [];
  parts.push(isRef ? '<span class="tag" id="rpIsRef">Reference run for this scenario</span><button class="btn sm not-practice" data-ref-act="unmark">Unmark</button>'
    : '<button class="btn sm not-practice" data-ref-act="mark">Mark as reference run</button>');
  if (rp.ref) parts.push(`<button class="btn sm${rp.cmp ? '' : ' primary'}" data-ref-act="${rp.cmp ? 'stop' : 'compare'}">${rp.cmp ? 'Stop comparing' : 'Compare with reference'}</button><span class="note">Reference: ${esc(runLabel(rp.ref))}</span>`);
  else if (!isRef) parts.push(`<span class="note">${rp.records.length ? 'No reference run is marked for this scenario and seed.' : 'No other session on this scenario and seed to compare with.'}</span>`);
  if (rp.cmp && n >= 3) parts.push(`<label class="check"><input type="checkbox" id="rpAll"${rp.all ? ' checked' : ''}> All runs (${Math.min(n, COMPARE.maxRuns)})</label>`);
  $('rpRef').innerHTML = parts.join('');
}
function refClick(e) {
  const b = e.target.closest('[data-ref-act]'); if (!b) return;
  const rp = ui.rp, act = b.dataset.refAct;
  if (act === 'mark') { refs.set(rp.key, rp.rec.id); toast('Marked as the reference run for this scenario and seed.'); stopCompare(); renderRef(); }
  else if (act === 'unmark') { refs.clear(rp.key); stopCompare(); renderRef(); }
  else if (act === 'compare') startCompare();
  else if (act === 'stop') { stopCompare(); renderRef(); rpShow(); }
}
function stopCompare() {
  const rp = ui.rp; if (!rp) return;
  rp.cmp = null; rp.all = null;
  $('rpCmp').hidden = true; $('rpCmp').innerHTML = ''; $('rpMain').classList.remove('comparing');
}
/** Play both runs again and compare them (both must replay exactly, as the replay itself). */
function startCompare() {
  const rp = ui.rp, C2 = availableCountries()[rp.rec.country], cs = availableCountries();
  $('rpCmp').hidden = false; $('rpMain').classList.add('comparing');
  $('rpCmp').innerHTML = '<p class="note">Playing both runs again…</p>';
  setTimeout(() => {
    if (ui.rp !== rp) return;
    const chk = checkReplay(C2, rp.ref, cs);
    if (!chk.ok) { $('rpCmp').innerHTML = `<p class="note">The reference run cannot be compared: ${esc(chk.reason)}</p>`; return; }
    const trainee = sampleRun(C2, rp.rec, cs), reference = sampleRun(C2, rp.ref, cs);
    rp.cmp = { trainee, reference, rows: compareRuns(trainee, reference), sel: 0 };
    renderCompare(); renderRef();
    if (rp.cmp.rows.length) selectItem(0); else rpShow();
  }, 30);
}
const startOf = res => (res.alert ? res.alert.t : res.closest ? Math.max(0, res.closest.t - 90) : 0);
function selectItem(k) {
  const rp = ui.rp; rp.cmp.sel = k;
  const row = rp.cmp.rows[k];
  if (rp.all) for (const x of rp.all.runs) x.missing = !x.run.tracks.has(row.item.pair[0]) || !x.run.tracks.has(row.item.pair[1]);
  renderCompare();
  rpSeek(Math.max(0, Math.min(startOf(row.trainee), startOf(row.reference)) - REPLAY.leadS));
  fitItem();
}
/** The replay radar fitted to the chosen item's trajectories, in every run shown. */
function fitItem() {
  const rp = ui.rp, c = rp.cmp, row = c && c.rows[c.sel]; if (!row) return;
  const runs = rp.all ? rp.all.runs.filter(x => !x.missing).map(x => x.run) : [c.trainee, c.reference], b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const run of runs) {
    const res = resolutionOf(run, row.item);
    for (const tr of trailsOf(run, row.item.pair, res.window[0], res.window[1] + COMPARE.offRouteAfterS)) for (const p of tr.pts) { b[0] = Math.min(b[0], p[0]); b[1] = Math.min(b[1], p[1]); b[2] = Math.max(b[2], p[0]); b[3] = Math.max(b[3], p[1]); }
  }
  if (!Number.isFinite(b[0])) return;
  unfollow();
  rp.R.fitBox(b[0] - 15, b[1] - 15, b[2] + 15, b[3] + 15);
  rpShow();
}
function renderCompare() {
  const rp = ui.rp, c = rp.cmp; if (!c) return;
  const key = color => `<span class="run-k" style="background:${color}"></span>`;
  const when = res => (res.alert ? `${fmtT(res.alert.t)}${res.alert.losAt !== null ? `, separation lost ${fmtT(res.alert.losAt)}` : ''}` : 'none');
  const close = res => (res.closest ? `${res.closest.nm.toFixed(1)} NM, ${res.closest.ft} ft apart, at ${fmtT(res.closest.t)}` : '—');
  const rows = c.rows.map((row, k) => {
    const T = resolutionText(row.trainee), R = resolutionText(row.reference);
    const line = (label, a, b) => `<tr><th scope="row">${label}</th><td>${esc(a)}</td><td>${esc(b)}</td></tr>`;
    return `<tr class="item-h${k === c.sel ? ' sel' : ''}"><td colspan="3"><button class="btn sm item-b" data-cmp-sel="${k}" aria-pressed="${k === c.sel}">${esc(row.item.id)} ${esc(row.item.pair.join(' / '))}</button> ${row.item.kind === 'conflict' ? 'built-in conflict' : 'STCA alert'}</td></tr>`
      + line('STCA alert', when(row.trainee), when(row.reference)) + line('Closest (lateral)', close(row.trainee), close(row.reference))
      + line('Aircraft manoeuvred', T.manoeuvred, R.manoeuvred) + line('Clearances', T.clearances, R.clearances)
      + line('Off route (max)', T.offRoute, R.offRoute) + line('First action after the alert', T.first, R.first);
  }).join('');
  const legend = rp.all
    ? `<div class="rp-runs">${rp.all.runs.map(x => `<span>${key(x.color)}<b>${esc(x.tag)}</b> ${esc(runLabel(x.record))}${x.record.id === rp.rec.id ? ' (this session)' : x.record.id === (rp.ref && rp.ref.id) ? ' (reference)' : ''}${x.missing ? ' · this conflict not in this run' : ''}</span>`).join('')}${rp.all.skipped ? `<span class="note">${rp.all.skipped} run(s) cannot be replayed exactly and are left out.</span>` : ''}</div>`
    : `<p class="note">${key(RUN_COLORS.trainee)}This session · ${key(RUN_COLORS.reference)}Reference, ${esc(runLabel(rp.ref))}</p>`;
  $('rpCmp').innerHTML = `<h5>${rp.all ? 'All runs of this scenario' : 'Compared with the reference run'}</h5>${legend}`
    + (c.rows.length ? `<table><thead><tr><th></th><th>This session</th><th>Reference</th></tr></thead><tbody>${rows}</tbody></table>` : '<p class="note">No conflict or STCA alert is in both runs.</p>')
    + '<p class="note">Clearances to either aircraft from 5 min before the alert to its end; without an alert, up to 1 min after the pair\'s closest point. Off route: the greatest distance from the route each aircraft had when it first appeared, for any reason (weather deviations included). Facts only, no score.</p>';
}
/** Trajectories for the radar: the chosen item's aircraft in both runs up to now, or every run's resolution of it. */
function compareTrails(t) {
  const rp = ui.rp, c = rp && rp.cmp; if (!c || !c.rows.length) return null;
  const row = c.rows[c.sel], pair = row.item.pair, out = [];
  if (rp.all) {
    for (const x of rp.all.runs) {
      if (x.missing) continue;
      const res = resolutionOf(x.run, row.item);
      for (const tr of trailsOf(x.run, pair, res.window[0], res.window[1] + COMPARE.offRouteAfterS)) {
        const now = x.run.tracks.get(tr.cs) && x.run.tracks.get(tr.cs).pts.get(t);
        out.push({ color: x.color, pts: tr.pts, head: now ? [now[0], now[1]] : null, label: `${x.tag} ${tr.cs}` });
      }
    }
    return out;
  }
  const from = Math.min(row.trainee.window[0], row.reference.window[0]);
  for (const [run, color, ref] of [[c.trainee, RUN_COLORS.trainee, false], [c.reference, RUN_COLORS.reference, true]]) {
    for (const tr of trailsOf(run, pair, from, t)) {
      const now = run.tracks.get(tr.cs) && run.tracks.get(tr.cs).pts.get(t);
      out.push({ color, pts: tr.pts, dash: ref ? [7, 4] : null, head: ref && now ? [now[0], now[1]] : null, label: ref ? `REF ${tr.cs}` : '' });
    }
  }
  return out;
}
/** Every run of the scenario (at most COMPARE.maxRuns), played again, each in its colour. */
function toggleAllRuns(on) {
  const rp = ui.rp;
  if (!on) { rp.all = null; renderCompare(); rpShow(); return; }
  const C2 = availableCountries()[rp.rec.country], cs = availableCountries(), item = rp.cmp.rows[rp.cmp.sel] && rp.cmp.rows[rp.cmp.sel].item;
  $('rpCmp').insertAdjacentHTML('afterbegin', '<p class="note" id="rpAllBusy">Playing every run again…</p>');
  setTimeout(() => {
    if (ui.rp !== rp) return;
    let skipped = 0;
    const runs = runsOfScenario(rp.rec, rp.records).map(record => {
      if (record.id !== rp.rec.id && !checkReplay(C2, record, cs).ok) { skipped++; return null; }
      return { record, run: record.id === rp.rec.id ? rp.cmp.trainee : record.id === rp.ref.id ? rp.cmp.reference : sampleRun(C2, record, cs) };
    }).filter(Boolean).map((x, k) => ({ ...x, tag: `R${k + 1}`, color: RUN_COLORS.all[k % RUN_COLORS.all.length], missing: item ? !x.run.tracks.has(item.pair[0]) || !x.run.tracks.has(item.pair[1]) : true }));
    rp.all = { runs, skipped };
    renderCompare(); fitItem();
  }, 30);
}

function unfollow() { if (ui.rp && ui.rp.follow) { ui.rp.follow = false; $('rpFollow').checked = false; } }

/* ---------- AI debrief draft (src/debrief-core.js, the same agent as the command line) ---------- */
// The AI drafts, the findings decide, the instructor approves. The key is the instructor's own, in
// aiKeys (src/ai-key.js): memory for this tab, or this device when remembered; nothing else holds it.
// the trainee window gets no storage either: a key remembered on this device is never read there
const aiKeys = keyStore(ROLE === 'trainee' ? null : (() => { try { return globalThis.localStorage; } catch { return null; } })());
const ai = { running: null, editing: null, history: new Set(), confirmRedraft: false, notice: null, model: DEBRIEF.model };
const aiRecord = () => ui.viewRecord || ui.lastRecord;
const modelLabel = m => (MODELS[m] ? MODELS[m].label : m);
const usd = x => `US$${Number(x).toFixed(4)}`;
// a salt for this draft only: the pseudonym is needed in the request, not afterwards
const draftSalt = () => [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join('');

function renderAi() {
  const box = $('debAi'), rec = aiRecord(), card = $('debCard');
  if (ROLE === 'trainee' || !rec) { box.hidden = true; card.classList.remove('wide'); return; }
  box.hidden = false;
  // a draft made before the edit history is read as it is stored now (upgradeReview); saved with the next decision
  const up = upgradeRecord(rec);
  if (up.aiDebrief !== rec.aiDebrief) rec.aiDebrief = up.aiDebrief;
  if (up.aiDebriefPrevious !== rec.aiDebriefPrevious) rec.aiDebriefPrevious = up.aiDebriefPrevious;
  const review = rec.aiDebrief, key = aiKeys.get();
  card.classList.toggle('wide', Boolean(review && review.ok));
  const settings = `<button class="btn" data-act="key">${key ? 'AI settings' : 'Add API key'}</button>`;
  if (ai.running && ai.running.rec === rec) { box.innerHTML = `<h4>AI debrief draft</h4><p class="ai-line" aria-live="polite">Drafting with ${esc(modelLabel(ai.running.model))}: request ${ai.running.turn}…</p>`; return; }
  if (review && review.ok) { box.innerHTML = aiReviewHtml(rec, review, key) + aiPreviousHtml(rec); return; }
  const failed = review && !review.ok ? `<p class="ai-line"><b>No draft</b>: it did not pass the checks, so nothing is shown. ${esc(aiRunLine(review))}</p><ul class="ai-why">${review.validator.errors.map(e => `<li>${esc(e)}</li>`).join('')}</ul>` : '';
  if (!key) {
    box.innerHTML = `<h4>AI debrief draft</h4>${failed}<p class="ai-line">Claude can draft a debrief of these findings for you to review. Add your Anthropic API key to draft one: it stays in this tab unless you choose to remember it.</p><div class="ai-row">${settings}</div>`;
    return;
  }
  const idle = idleReason(upgradeRecord(rec));
  if (idle) { box.innerHTML = `<h4>AI debrief draft</h4>${failed}<p class="ai-line" id="aiIdle">${esc(idle)}</p><div class="ai-row">${settings}</div>`; return; }
  const opts = modelOptions();
  box.innerHTML = `<h4>AI debrief draft</h4>${failed}`
    + `<p class="ai-line" id="aiNotice">Sends the findings, events, clearances and a pseudonymous trainee ID to Anthropic (${esc(modelLabel(ai.model))}). No names, remarks or snapshots.</p>`
    + `<div class="ai-row"><label class="check" for="aiModel">Model</label><select id="aiModel">${opts}</select><button class="btn primary" data-act="draft">${failed ? 'Draft again' : 'Draft AI debrief'}</button>${settings}</div>` + aiPreviousHtml(rec);
}
const modelOptions = () => Object.entries(MODELS).map(([m, x]) => `<option value="${esc(m)}"${m === ai.model ? ' selected' : ''}>${esc(x.label)}${m === DEBRIEF.model ? ' (default)' : ''}</option>`).join('');
/** Draft again on a record that has a draft: asked first; the current draft and its decisions are kept under Earlier drafts. */
function aiRedraftHtml(key) {
  if (!key) return '';
  if (!ai.confirmRedraft) return `<div class="ai-row"><button class="btn" data-act="redraft">Draft again…</button><button class="btn" data-act="key">AI settings</button></div>`;
  return `<div class="ai-confirm" id="aiConfirm" role="group" aria-label="Draft again"><p class="ai-line"><b>Draft again?</b> A new draft replaces this one on screen. This draft and every decision on it stay in the record, under Earlier drafts; nothing is deleted. If the new draft fails, this one stays.</p>`
    + `<p class="ai-line">Sends the findings, events, clearances and a pseudonymous trainee ID to Anthropic (${esc(modelLabel(ai.model))}). No names, remarks or snapshots.</p>`
    + `<div class="ai-row"><label class="check" for="aiModel">Model</label><select id="aiModel">${modelOptions()}</select><button class="btn primary" data-act="draft">Draft again</button><button class="btn" data-act="noredraft">Cancel</button></div></div>`;
}
/** The record's earlier drafts and failed attempts (aiDebriefPrevious), newest first, read-only. */
function aiPreviousHtml(rec) {
  const list = rec.aiDebriefPrevious || [];
  if (!list.length) return '';
  const one = x => `<li><b>${esc(fmtDate(x.date))}</b> · ${esc(aiRunLine(x))}<br>${x.ok ? esc(reviewLine(x)) : `no draft: ${esc(x.validator.errors.join(' '))}`}`
    + (x.ok ? `<ul>${x.items.map(it => `<li><span class="ai-chip ${it.status}">${it.status}</span> <b>${esc(itemLabel(it))}</b>: ${esc(it.text)}</li>`).join('')}</ul>` : '') + '</li>';
  return `<details class="ai-prev" id="aiPrev"><summary>Earlier drafts of this session (${list.length}), kept with their decisions</summary><ol reversed>${[...list].reverse().map(one).join('')}</ol></details>`;
}
const aiRunLine = r => `${modelLabel(r.model)} · ${r.requests} request${r.requests === 1 ? '' : 's'} · retry: ${r.retry ? 'yes' : 'no'} · ${usd(r.cost)} estimated`;

/** In the trainee window: the AI debrief text the instructor approved, once the review is finished, labelled as such. */
function renderAiApproved() {
  const box = $('debAiOk'), a = ROLE === 'trainee' && sim.aiApproved ? sim.aiApproved() : null;
  box.hidden = !a;
  if (!a) { box.innerHTML = ''; return; }
  box.innerHTML = `<h4>${esc(a.heading)}</h4><p class="ai-line">${esc(modelLabel(a.model))}, drafted ${esc(fmtDate(a.date))}. Your instructor reviewed each item; edited ones are marked.</p>`
    + a.items.map(x => `<div class="ai-item" data-status="${x.edited ? 'edited' : 'accepted'}"><div class="ai-h"><b>${esc(x.label)}</b>${x.edited ? '<span class="ai-chip edited">edited by instructor</span>' : ''}</div><div class="ai-text">${esc(x.text)}</div></div>`).join('');
}
/** A text with its record ids as buttons (the same as the evidence buttons); ids not in the record stay text. */
function aiText(rec, text) {
  return esc(text).replace(/\b[FECIS]\d+\b/g, id => (evidenceTarget(upgradeRecord(rec), id) ? `<button class="ai-id" data-ev="${id}" title="Show ${id}">${id}</button>` : id));
}
const AI_DONE = { accept: 'accepted', edit: 'edited', delete: 'deleted', undo: 'undone (back to the AI\'s text, pending)' };
/** An item's history: the AI's original and the final text with the changes marked, then every decision with its time. */
function aiHistoryHtml(rec, it) {
  const diff = wordDiff(it.original, it.text).map(p => (p.op === 'same' ? esc(p.text) : `<${p.op}>${esc(p.text)}</${p.op}>`)).join('');
  const legacy = review => review && review.historyRecorded === false;
  const steps = (it.history || []).map(h => `<li><b>${esc(fmtDate(h.at))}</b> ${esc(AI_DONE[h.action])}${h.action === 'edit' ? `: <span class="ai-v">${esc(h.text)}</span>` : ''}</li>`).join('');
  return `<div class="ai-hist"><div><span class="ai-k">AI original</span><div class="ai-text">${aiText(rec, it.original)}</div></div>`
    + `<div><span class="ai-k">Final${it.status === 'deleted' ? ' (deleted)' : ''}, changes marked</span><div class="ai-text ai-diff">${diff}</div></div>`
    + `<ol class="ai-steps">${steps || '<li>No decision yet.</li>'}</ol>`
    + (legacy(aiRecord() && aiRecord().aiDebrief) ? '<p class="ai-line">Edit history not recorded for this draft: it was drafted before the app kept one, so only the last saved text and its time are known.</p>' : '') + '</div>';
}
function aiReviewHtml(rec, review, key) {
  const st = reviewStats(review), banner = regradeBanner(regradeRecord(rec));
  const items = review.items.map(it => {
    const editing = ai.editing === it.id, open = ai.history.has(it.id), n = editsOf(it);
    const chip = `<span class="ai-chip ${it.status}">${it.status === 'edited' ? 'edited by instructor' : it.status}</span>${n ? `<span class="ai-chip" data-edits="${n}">edited ${n}×${it.text === it.original ? ', undone' : ''}</span>` : ''}`;
    const ev = it.evidence.length ? `<div class="ai-ev" aria-label="Evidence">${it.evidence.map(id => `<button data-ev="${esc(id)}" title="Show ${esc(id)}">${esc(id)}</button>`).join('')}</div>` : '';
    const body = editing ? `<textarea data-edit="${esc(it.id)}" aria-label="Edit ${esc(itemLabel(it))}">${esc(it.text)}</textarea>` : `<div class="ai-text">${aiText(rec, it.text)}</div>`;
    const hist = (it.history || []).length ? `<button class="btn" data-act="history" data-item="${esc(it.id)}" aria-expanded="${open}">History</button>` : '';
    const acts = editing ? `<button class="btn primary" data-act="save" data-item="${esc(it.id)}">Save</button><button class="btn" data-act="cancel">Cancel</button>`
      : (it.status === 'pending' ? `<button class="btn primary" data-act="accept" data-item="${esc(it.id)}">Accept</button><button class="btn" data-act="edit" data-item="${esc(it.id)}">Edit</button><button class="btn" data-act="delete" data-item="${esc(it.id)}">Delete</button>`
        : `<button class="btn" data-act="edit" data-item="${esc(it.id)}">Edit</button><button class="btn" data-act="undo" data-item="${esc(it.id)}">Undo</button>`) + hist;
    return `<div class="ai-item" data-item="${esc(it.id)}" data-status="${it.status}"><div class="ai-h"><b>${esc(itemLabel(it))}</b>${it.competency ? `<span class="find-c">${esc(it.competency)}</span>` : ''}${chip}</div>${body}${ev}<div class="ai-acts">${acts}</div>${open && !editing ? aiHistoryHtml(rec, it) : ''}</div>`;
  }).join('');
  return `<h4>AI-drafted debrief: for your review</h4>`
    + (banner ? `<div class="ai-banner" id="aiBanner" role="note"><b>${esc(banner.title)}</b><details><summary>Which results</summary><ul>${banner.lines.map(l => `<li>${esc(l)}</li>`).join('')}</ul></details></div>` : '')
    + `<p class="ai-count" id="aiCounts" data-finished="${st.finished}"><b>${esc(reviewLine(review))}</b><br>${st.finished ? 'Review finished: every item has a decision.' : `Review not finished: ${st.pending} item${st.pending === 1 ? '' : 's'} still need${st.pending === 1 ? 's' : ''} a decision.`}</p>`
    + `<p class="ai-line">${esc(aiRunLine(review))} · ${esc(fmtDate(review.date))}. The findings decide; accept, edit or delete each item. Only accepted and edited items are used.</p>`
    + (ai.notice ? `<div class="ai-banner" id="aiNotice2" role="status"><b>The new draft did not pass the checks; this draft is unchanged.</b> The attempt is kept under Earlier drafts.<ul class="ai-why">${ai.notice.reasons.map(e => `<li>${esc(e)}</li>`).join('')}</ul></div>` : '')
    + aiRedraftHtml(key)
    + `<div id="aiReplayFrom"></div><figure class="ai-snap" id="aiSnap" hidden></figure>${items}`;
}

async function aiDraft() {
  const rec = aiRecord(), key = aiKeys.get();
  if (!rec || !key || ai.running) return;
  const model = ai.model;
  ai.running = { rec, model, turn: 1 }; renderAi();
  let r, errors = null;
  try {
    r = await runDebrief({
      client: browserClient({ key }), record: upgradeRecord(rec), pseudonym: pseudonymOf(rec.trainee, draftSalt()),
      config: { ...DEBRIEF, model, price: MODELS[model].price },
      log: m => { if (/^tool /.test(m) && ai.running) { ai.running.turn++; if (aiRecord() === rec) renderAi(); } }
    });
    if (r.error) errors = [apiErrorText(r.error, model)];
  } catch (e) {
    r = { ok: false, errors: [e.message], turns: 0, attempts: 0, usage: {}, cost: 0 };
  }
  ai.running = null; ai.confirmRedraft = false;
  if (r.idle) { toast(r.errors[0]); renderAi(); return; }
  const run = reviewFromRun(r, { model, date: new Date().toISOString(), errors }), before = rec.aiDebrief;
  ai.notice = null;
  if (before && before.ok && !run.ok) {
    // the new attempt failed: the draft under review stays; the attempt is kept with its reasons
    rec.aiDebriefPrevious = [...(rec.aiDebriefPrevious || []), run];
    ai.notice = { reasons: run.validator.errors };
    toast('The new draft did not pass the checks: the current draft is unchanged.');
  } else {
    if (before) rec.aiDebriefPrevious = [...(rec.aiDebriefPrevious || []), before];
    rec.aiDebrief = run;
    toast(r.ok ? `AI draft ready: ${run.items.length} items to review.` : 'No AI draft: see the reasons in the debrief.');
  }
  await aiSave(rec);
  if (aiRecord() === rec) renderAi();
}
async function aiSave(rec) {
  try { await (await recordsReady).put(rec); } catch (e) { toast(`AI review not saved: ${e.message}`); }
}
function aiDecide(id, action, text) {
  const rec = aiRecord(); if (!rec || !rec.aiDebrief) return;
  try { rec.aiDebrief = decide(rec.aiDebrief, id, action, { text }); } catch (e) { toast(e.message); return; }
  ai.editing = null;
  aiSave(rec); renderAi();
}
/** An evidence id clicked in the draft: its line in the findings, timeline, clearances or injects, highlighted; the radar picture of that moment, or the nearest one said to be the nearest. */
function aiShowEvidence(id) {
  const rec = aiRecord(); if (!rec) return;
  const up = upgradeRecord(rec), t = evidenceTarget(up, id), el = t && $('debrief').querySelector(`.deb-main [data-ref="${t.id}"]`);
  for (const x of $('debrief').querySelectorAll('[data-ref].hl')) x.classList.remove('hl');
  if (el) { el.classList.add('hl'); el.scrollIntoView({ block: 'center', behavior: 'smooth' }); setTimeout(() => el.classList.remove('hl'), 4000); }
  else toast(`${id} is not shown in this debrief.`);
  const fig = $('aiSnap');
  if (!fig) return;
  const at = evidenceTime(up, id), from = $('aiReplayFrom');
  if (from) from.innerHTML = replayFromHtml(at, id);
  const p = snapshotFor(up, id);
  fig.hidden = !p;
  if (!p) { fig.innerHTML = ''; return; }
  const k = p.snap ? (up.snapshots || []).indexOf(p.snap) : -1, cs = esc(p.aircraft.join(' '));
  const img = (cls, alt) => `<button class="snap-open ${cls}" data-snap="${k}" data-cs="${cs}" data-for="${esc(id)}" title="Enlarge"><img src="${p.snap.image}" alt="${alt}"></button>`;
  if (!p.snap) fig.innerHTML = `<figcaption id="aiSnapCap">No radar picture near ${fmtT(p.at)} (${esc(id)}).</figcaption>`;
  else if (p.sameMoment) fig.innerHTML = img('', `Radar at ${fmtT(p.snap.t)}`) + `<figcaption id="aiSnapCap">Radar at ${fmtT(p.snap.t)} · ${esc(p.snap.label)} (${esc(id)} at ${fmtT(p.at)}). Click to enlarge.</figcaption>`;
  else fig.innerHTML = `<figcaption id="aiSnapCap">No radar picture at ${fmtT(p.at)}; nearest is ${fmtT(p.snap.t)} (${esc(p.snap.label)}).</figcaption>`
    + `<details class="snap-far"><summary>Show the ${fmtT(p.snap.t)} picture</summary>${img('small', `Radar at ${fmtT(p.snap.t)}, not at ${fmtT(p.at)}`)}</details>`;
}
/** A snapshot enlarged, with the aircraft of the clicked item ringed where the record knows where they were. */
function openSnapshot(k, aircraft, id) {
  const rec = aiRecord(), snap = rec && (upgradeRecord(rec).snapshots || [])[k];
  if (!snap) return;
  const marks = (snap.marks || []).filter(m => aircraft.includes(m.cs));
  $('snapTitle').textContent = `Radar at ${fmtT(snap.t)} · ${snap.label}`;
  // as large as fits: up to 1.6 times the picture, within the dialog's width and height
  $('snapWrap').style.width = `min(100%, ${Math.round(snap.w * 1.6)}px, calc(74vh * ${(snap.w / snap.h).toFixed(4)}))`;
  $('snapWrap').innerHTML = `<img src="${snap.image}" alt="Radar at ${fmtT(snap.t)}">` + marks.map(m => `<span class="snap-mark${m.x > snap.w * 0.7 ? ' left' : ''}" style="left:${(100 * m.x / snap.w).toFixed(2)}%;top:${(100 * m.y / snap.h).toFixed(2)}%" data-cs="${esc(m.cs)}"><b>${esc(m.cs)}</b></span>`).join('');
  $('snapNote').textContent = !aircraft.length ? '' : marks.length ? `Ringed: ${marks.map(m => m.cs).join(', ')} (${id}).`
    : snap.marks ? `${aircraft.join(', ')} (${id}) not in this picture.` : `This picture was saved before aircraft positions were kept with it, so ${aircraft.join(', ')} cannot be marked.`;
  $('snapDlg').hidden = false;
}
function aiClick(e) {
  const sn = e.target.closest('[data-snap]'); if (sn) { openSnapshot(Number(sn.dataset.snap), sn.dataset.cs ? sn.dataset.cs.split(' ') : [], sn.dataset.for); return; }
  const ev = e.target.closest('[data-ev]'); if (ev) { aiShowEvidence(ev.dataset.ev); return; }
  const b = e.target.closest('[data-act]'); if (!b) return;
  const act = b.dataset.act, id = b.dataset.item;
  if (act === 'key') openKeyDialog();
  else if (act === 'draft') aiDraft();
  else if (act === 'edit') { ai.editing = id; renderAi(); const ta = $('debAi').querySelector('textarea'); if (ta) ta.focus(); }
  else if (act === 'cancel') { ai.editing = null; renderAi(); }
  else if (act === 'history') { if (!ai.history.delete(id)) ai.history.add(id); renderAi(); }
  else if (act === 'redraft') { ai.confirmRedraft = true; renderAi(); }
  else if (act === 'noredraft') { ai.confirmRedraft = false; renderAi(); }
  else if (act === 'save') aiDecide(id, 'edit', $('debAi').querySelector(`textarea[data-edit="${id}"]`).value);
  else aiDecide(id, act);
}
function openKeyDialog() {
  const key = aiKeys.get();
  $('aiKeyInput').value = '';
  $('aiKeyRemember').checked = aiKeys.remembered();
  $('aiKeyWarn').hidden = !$('aiKeyRemember').checked;
  $('aiKeyState').textContent = key ? `A key is set${aiKeys.remembered() ? ' and remembered on this device' : ' for this tab'}. Paste a new one to replace it.` : 'No key is set.';
  $('aiKeyForget').hidden = !key;
  $('aiKeyDlg').hidden = false;
  $('aiKeyInput').focus();
}
function initAi() {
  $('debAi').onclick = aiClick;
  $('debAi').onchange = e => { if (e.target.id === 'aiModel') { ai.model = e.target.value; renderAi(); } };
  $('snapClose').onclick = () => { $('snapDlg').hidden = true; };
  $('snapDlg').onclick = e => { if (e.target.id === 'snapDlg') $('snapDlg').hidden = true; };
  $('aiKeyRemember').onchange = () => { $('aiKeyWarn').hidden = !$('aiKeyRemember').checked; };
  $('aiKeySave').onclick = () => {
    const typed = $('aiKeyInput').value, key = typed.trim() ? typed : aiKeys.get();
    const r = aiKeys.set(key, { remember: $('aiKeyRemember').checked });
    $('aiKeyInput').value = '';
    $('aiKeyState').textContent = r.msg;
    if (r.ok) { $('aiKeyDlg').hidden = true; toast(r.msg); renderAi(); }
  };
  $('aiKeyForget').onclick = () => { aiKeys.forget(); $('aiKeyDlg').hidden = true; toast('Key forgotten: removed from this tab and this device.'); renderAi(); };
  $('aiKeyClose').onclick = () => { $('aiKeyInput').value = ''; $('aiKeyDlg').hidden = true; };
}

/* ---------- input ---------- */
/* ---------- range-bearing line and SEP ---------- */
function setTool(mode) {
  R.tools.mode = mode; R.tools.first = null;
  $('toolRbl').setAttribute('aria-pressed', mode === 'rbl');
  $('toolSep').setAttribute('aria-pressed', mode === 'sep');
  if (mode) toast(mode === 'rbl' ? 'RBL: click a point or a track, then another' : 'SEP: click two tracks');
}
/** One click with a tool on: a track (if one is under the pointer) or a point on the map. */
function toolClick(ac, xy) {
  const T = R.tools;
  if (T.mode === 'sep' && !ac) { toast('SEP: click a track'); return; }
  const end = ac ? { ac: ac.id, xy: [ac.x, ac.y] } : { xy };
  if (!T.first) { T.first = end; return; }
  if (T.mode === 'rbl') T.rbl.push({ a: T.first, b: end });
  else if (end.ac !== T.first.ac) T.sep.push({ a: T.first.ac, b: end.ac });
  setTool(null);
}

/* ---------- command line ---------- */
const CMD_HELP = 'Tab completes the callsign. 370 level · H120 heading · D NERDI direct · M78 / S250 speed · R2000+ rate';
function cmdHint(text, cls = '') { const h = $('cmdHint'); h.textContent = text; h.className = 'note cmd-hint ' + cls; }
function sendCommand() {
  const text = $('cmdLine').value.trim();
  if (!text) return;
  const p = parseCommand(text, sim.ac.map(a => a.cs)); // checked here for an immediate answer; the Sim parses it again
  if (!p.ok) { cmdHint(p.error, 'err'); return; }
  Promise.resolve(sim.command(text)).then(r => {
    if (r && r.ok) { $('cmdLine').value = ''; cmdHint(CMD_HELP); } else cmdHint((r && r.msg) || 'Not sent', 'err');
    updatePanel(true); publish();
  });
}
function bindCommandLine() {
  const input = $('cmdLine');
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); sendCommand(); return; }
    if (e.key === 'Escape') { input.value = ''; cmdHint(CMD_HELP); return; }
    if (e.key !== 'Tab' || /\s/.test(input.value.trim())) return; // Tab completes the first word only
    const m = completeCallsign(input.value, sim.ac.map(a => a.cs));
    if (!m.length) return;
    e.preventDefault();
    let common = m[0];
    for (const cs of m) while (!cs.startsWith(common)) common = common.slice(0, -1);
    input.value = m.length === 1 ? m[0] + ' ' : common;
    cmdHint(m.length === 1 ? CMD_HELP : m.join('  '));
  });
  input.addEventListener('input', () => {
    const v = input.value.trim();
    if (!v || /\s/.test(v)) { if (!v) cmdHint(CMD_HELP); return; }
    const m = completeCallsign(v, sim.ac.map(a => a.cs));
    cmdHint(m.length ? m.slice(0, 8).join('  ') : `No callsign starting ${v.toUpperCase()}`, m.length ? '' : 'err');
  });
  $('cmdSend').onclick = sendCommand;
}

function bindInput() {
  bindCommandLine();
  const cv = $('scope');
  let drag = null;
  cv.addEventListener('pointerdown', e => {
    const r = cv.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
    // pressing on a data block (not a track symbol) drags that label; anywhere else pans the scope
    const label = R.plotAt(mx, my) ? null : R.labelAt(mx, my);
    drag = { x: e.clientX, y: e.clientY, cx: R.V.cx, cy: R.V.cy, moved: false, label, from: label === null ? null : R.labelOffset(label) };
    cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener('pointermove', e => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
    if (!drag.moved) return;
    if (drag.label !== null) R.moveLabel(drag.label, drag.from[0] + dx, drag.from[1] + dy);
    else { R.V.cx = drag.cx - dx / R.V.sc; R.V.cy = drag.cy - dy / R.V.sc; }
  });
  cv.addEventListener('pointerup', e => {
    if (drag && !drag.moved && R.tools.mode) {
      const r = cv.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
      toolClick(R.hitTest(mx, my), R.toNM(mx, my));
      drag = null;
      return;
    }
    if (drag && !drag.moved) {
      const r = cv.getBoundingClientRect();
      const a = R.hitTest(e.clientX - r.left, e.clientY - r.top);
      R.sel = a ? a.id : null; ui.acBoxFor = -1; updatePanel(true);
    }
    drag = null;
  });
  cv.addEventListener('wheel', e => {
    e.preventDefault();
    const r = cv.getBoundingClientRect();
    R.zoomAt(e.clientX - r.left, e.clientY - r.top, e.deltaY < 0 ? 1.15 : 1 / 1.15);
  }, { passive: false });
  $('toolRbl').onclick = () => setTool(R.tools.mode === 'rbl' ? null : 'rbl');
  $('toolSep').onclick = () => setTool(R.tools.mode === 'sep' ? null : 'sep');
  $('toolClear').onclick = () => { R.tools.rbl = []; R.tools.sep = []; setTool(null); };
  $('zoomIn').onclick = () => { R.V.sc = Math.min(12, R.V.sc * 1.25); };
  $('zoomOut').onclick = () => { R.V.sc = Math.max(0.3, R.V.sc / 1.25); };
  $('fitSector').onclick = () => R.fitSector();
  $('fitFir').onclick = () => R.fitFir();

  document.addEventListener('click', e => {
    const b = e.target.closest('button[data-a]');
    if (b) {
      const id = +b.dataset.id;
      if (b.dataset.a === 'assume') result(sim.assume(id));
      if (b.dataset.a === 'xfer') result(sim.transfer(id));
      if (b.dataset.a === 'ok') result(sim.answer(id, true));
      if (b.dataset.a === 'no') result(sim.answer(id, false));
      if (b.dataset.a === 'ack') result(sim.ackEmergency(id));
      if (b.dataset.a === 'notify') result(sim.notifyMil(id));
      return;
    }
    const tl = e.target.closest('button[data-tl]');
    if (tl) { timeline(tl.dataset.tl, +tl.dataset.i); return; }
    const pp = e.target.closest('button[data-pp]');
    if (pp) { pseudoPilot(pp.dataset.pp); return; }
    const f = e.target.closest('button[data-fire]');
    if (f) { sim.fireNow(+f.dataset.fire); updatePanel(true); return; }
    const pi = e.target.closest('.pi, .mt');
    if (pi && pi.dataset.ac) {
      R.sel = +pi.dataset.ac; ui.acBoxFor = -1;
      const a = sim.get(R.sel); if (a) R.centreOn(a);
      updatePanel(true);
    }
  });

  const defs = [['sectors', 'Sectors'], ['mil', 'Mil areas'], ['points', 'FRA E/X'], ['navaids', 'VOR'], ['airports', 'Aerodromes'], ['labels', 'All labels'], ['vec', 'Vector 2 min']];
  $('layerChips').innerHTML = defs.map(d => `<button class="chip" data-l="${d[0]}" aria-pressed="${R.layers[d[0]] !== false}">${d[1]}</button>`).join('');
  $('layerChips').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    const l = b.dataset.l, L = R.layers;
    if (l === 'points') {
      L.points = L.points === 'ex' ? 'all' : L.points === 'all' ? 'off' : 'ex';
      b.textContent = L.points === 'ex' ? 'FRA E/X' : L.points === 'all' ? 'FRA all' : 'FRA off';
      b.setAttribute('aria-pressed', L.points !== 'off');
    } else if (l === 'vec') { L.vec = L.vec === 1 ? 2 : L.vec === 2 ? 3 : 1; b.textContent = `Vector ${L.vec} min`; }
    else { L[l] = !L[l]; b.setAttribute('aria-pressed', L[l]); }
  };

  document.querySelector('.tabs').onclick = e => { const b = e.target.closest('button'); if (b) switchTab(b.dataset.tab); };
  $('playBtn').onclick = () => { if (sim.ended) startSession(); setRunning(!ui.running); };
  $('pausedStart').onclick = () => setRunning(true);
  $('restartBtn').onclick = () => startSession();
  $('speedSeg').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    ui.speed = +b.dataset.s;
    for (const x of $('speedSeg').children) x.setAttribute('aria-pressed', x === b);
  };
  $('buildLocal').onclick = () => applyScenario(buildLocalScenario(C, readCfg()));
  $('libSel').innerHTML = LIBRARY.map(l => `<option value="${l.id}">${esc(l.label)}</option>`).join('');
  $('libLoad').onclick = () => loadScenarioFile(LIBRARY.find(l => l.id === $('libSel').value).file, 'library');
  $('scnExport').onclick = exportCurrent;
  $('scnImport').onclick = () => $('scnFile').click();
  $('scnFile').onchange = () => { const f = $('scnFile').files[0]; $('scnFile').value = ''; if (f) importFile(f); };
  $('buildAI').onclick = () => buildWithClaude();
  $('newSeed').onclick = () => { $('seed').value = 1000 + Math.floor(Math.random() * 9000); };
  $('sector').onchange = () => applyScenario(buildLocalScenario(C, readCfg()));
  $('difficulty').onchange = () => applyScenario(buildLocalScenario(C, readCfg()));
  $('debRestart').onclick = () => { $('debrief').hidden = true; startSession(); };
  $('debNew').onclick = () => { $('debrief').hidden = true; $('seed').value = 1000 + Math.floor(Math.random() * 9000); applyScenario(buildLocalScenario(C, readCfg())); };
  $('debClose').onclick = () => { stopReplay(); $('debrief').hidden = true; };
  initReplayUi();
  $('debReplay').onclick = () => {
    const rec = ui.viewRecord; if (!rec) return;
    $('debrief').hidden = true;
    $('traineeName').value = rec.trainee; $('instructorName').value = rec.instructor;
    loadScenarioFile(rec.scenario, 'record');
  };
  $('debPdf').onclick = () => { const rec = ui.viewRecord || ui.lastRecord; if (rec) downloadPdf(rec, lines => toast(lines[0])); };
  $('debRemarks').oninput = remarksChanged;
  $('debExport').onclick = () => { const rec = ui.viewRecord || ui.lastRecord; if (rec) { download(rec, recordFileName(rec)); toast(`Exported ${recordFileName(rec)}`); } };
  $('histList').onclick = historyClick;
  if (ROLE !== 'trainee') initAi();
  if (voice) initVoice();
  $('histSeg').onclick = e => { const b = e.target.closest('button'); if (b) setHistView(b.dataset.v); };
  $('progTrainee').onchange = () => { ui.progKey = $('progTrainee').value; $('suggestBox').hidden = true; ui.suggest = null; renderHistory(); };
  $('progSuggest').onclick = showSuggestion;
  $('suggestBox').onclick = suggestClick;
  $('pdfProgress').onchange = () => setPdfProgress($('pdfProgress').checked);
  $('debPdfProgress').onchange = () => setPdfProgress($('debPdfProgress').checked);
  $('histExportAll').onclick = exportAll;
  $('histImport').onclick = () => $('histFile').click();
  $('histFile').onchange = () => { const f = $('histFile').files[0]; $('histFile').value = ''; if (f) importRecords(f); };
  $('windApply').onclick = () => applyWind(false);
  $('windCalm').onclick = () => applyWind(true);
  $('openTwo').onclick = () => { openTrainee(); location.href = roleUrl('instructor'); };
  $('exLimit').value = EXERCISE.loadLimit;
  for (const b of $('modeSeg').children) { b.setAttribute('aria-pressed', b.dataset.m === document.body.dataset.mode); b.onclick = () => setMode(b.dataset.m); }
  $('exBuild').onclick = buildBrief;
  $('exPdf').onclick = exportBrief;
  document.addEventListener('keydown', e => {
    if (ROLE === 'trainee' || e.target.matches('input,textarea,select')) return;
    if (e.code === 'Space') { e.preventDefault(); $('playBtn').click(); }
  });
}

/* ---------- country ---------- */
function setCountry(code) {
  C = countryData(code);
  if (ROLE !== 'trainee') sim.C = C; // the trainee view takes its country from the snapshots
  $('country').value = code;
  $('firTag').textContent = `${C.meta.fir} · ${C.meta.unit}`;
  const opts = [...C.sectorList.map(s => [s.id, `${sectorLabel(s)} (${s.rad})`]), ['FIR', 'Whole FIR']];
  $('sector').innerHTML = opts.map(o => `<option value="${o[0]}">${esc(o[1])}</option>`).join('');
  $('sector').value = C.meta.defaultSector || C.sectorList[0].id;
  renderDataTab();
}

/* ---------- boot ---------- */
function boot() {
  $('country').innerHTML = COUNTRIES.map(c => `<option value="${c.code}" ${c.planned ? 'disabled' : ''}>${esc(c.name)}${c.planned ? ` — ${esc(c.note || 'planned')}` : ''}</option>`).join('');
  $('country').onchange = () => { setCountry($('country').value); applyScenario(buildLocalScenario(C, readCfg())); };
  setCountry(C.meta.code);
  bindInput();
  if (ROLE !== 'trainee') applyScenario(buildLocalScenario(C, readCfg()));
  if (link) initLink();
  new ResizeObserver(() => R.resize()).observe($('scope'));
  if (ROLE !== 'trainee') initClaude();

  let last = performance.now(), acc = 0;
  function frame(now) {
    const dt = Math.min(0.25, (now - last) / 1000); last = now;
    if (ROLE === 'trainee' && !sim.snap) { requestAnimationFrame(frame); return; } // nothing to show yet
    if (ROLE !== 'trainee' && ui.running && !sim.ended) {
      acc += dt * ui.speed;
      let n = 0;
      while (acc >= 1 && n < 40) { sim.step(); captureEvents(); acc -= 1; n++; }
    }
    if (ROLE !== 'trainee') captureEvents(); // injects fired from the instructor panel
    if (sim.ended && !ui.debriefShown) { ui.debriefShown = true; setRunning(false); updatePanel(true); if (ROLE !== 'trainee') saveRecord(); showDebrief(); }
    // more often while a pilot is due to speak, so the trainee window hears it in its slot
    if (ROLE === 'instructor' && now - ui.lastPub >= (sim.tx.some(x => x.until >= sim.t) ? 250 : 1000)) publish();
    if (voice) voice.update(sim, ROLE === 'trainee' ? { running: !!(sim.snap && sim.snap.running), speed: (sim.snap && sim.snap.speed) || 1 } : { running: ui.running, speed: ui.speed });
    trackView(now);
    R.draw();
    updatePanel(false);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
boot();
