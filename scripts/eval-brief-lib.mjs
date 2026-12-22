// Scoring for the evaluation of the exercise brief's AI narrative (scripts/eval-brief.mjs, golden set in
// tests/eval/brief-golden/). Nothing here calls the API: tests/unit/eval-brief.test.js scores canned
// answers. The computed brief decides; a narrative is measured on:
//   recall    the items expected.json says it must mention (every inject and the peak), cited or named
//   invented  in the final answer: an inject kind, an aircraft or an id the brief does not have
//   wording   "altitude" for a flight level
//   rejections every rejected answer by rule (as the validator words it)
import { briefContext, BRIEF_ID } from '../src/brief-tools.js';
import { validateBriefDraft, BRIEF_SECTIONS } from '../src/brief-schema.js';
import { isLengthError } from '../src/debrief-schema.js';
import { spreadOf } from './eval-lib.mjs';

/** The generated scenarios of the golden set, besides the library's: sector, traffic, length, seed. */
export const BRIEF_GENERATED = [
  { name: 'gen-bud-advanced', sector: 'BUD', difficulty: 'advanced', duration: 45, seed: 4127, note: 'A long, busy session in BUD: many injects, conflicts and a high peak.' },
  { name: 'gen-kom2-foundational', sector: 'KOM2', difficulty: 'foundational', duration: 20, seed: 5001, note: 'A short, quiet session in KOM2: few injects.' }
];

/** A first expected.json for a brief: every inject and the peak must be mentioned. Edited by hand afterwards. */
export function expectedFromBrief(b, { kind, note = '' }) {
  const c = briefContext(b);
  return {
    kind, note,
    injects: c.overview.injects.map(i => `${i.id} ${i.time} ${i.inject} · ${i.aircraft}`),
    conflicts: c.overview.conflicts.map(x => `${x.id} ${x.aircraft}`),
    peak: `P1 ${c.overview.peak.time}, ${c.overview.peak.flights} flights`,
    mustMention: [...c.overview.injects.map(i => i.id), 'P1']
  };
}

/** Which check a validator error comes from. */
export function briefRuleOf(e) {
  if (isLengthError(e)) return 'length';
  const rules = [
    ['number', /the number .* is not in the brief/], ['time', /the time .* is not in the brief/], ['count', /is not a count in the brief/],
    ['citation', /cite at least one brief item|is named in the text but not in its evidence/], ['evidence', /is not an item of this brief/],
    ['wording', /never "altitude"/], ['invented inject', /names an inject this brief does not have/], ['invented aircraft', /is not an aircraft of this brief/],
    ['json', /not valid JSON|must be a JSON object/]
  ];
  const hit = rules.find(([, re]) => re.test(e));
  return hit ? hit[0] : 'shape';
}

/** Score one scenario's run. result: what runBriefDraft returned (or { skipped }). */
export function scoreBriefRun({ name, brief, expected, result }) {
  const base = { name, kind: expected.kind };
  if (result.skipped) return { ...base, status: 'skipped', reason: result.skipped };
  const usage = result.usage || { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  const rejections = (result.rejected || []).map(x => ({ answer: x.answer, errors: x.errors, rules: [...new Set(x.errors.map(briefRuleOf))], draft: x.draft }));
  const byRule = {};
  for (const x of rejections) for (const e of x.errors) byRule[briefRuleOf(e)] = (byRule[briefRuleOf(e)] || 0) + 1;
  const status = result.ok ? 'accepted' : result.draft !== undefined ? 'rejected' : 'error';
  const d = result.ok ? result.debrief : (result.draft && typeof result.draft === 'object' ? result.draft : null);
  const ctx = briefContext(brief), cited = new Set();
  for (const k of BRIEF_SECTIONS) if (d && d[k]) { for (const id of d[k].evidence || []) cited.add(id); for (const id of String(d[k].text || '').match(BRIEF_ID) || []) cited.add(id); }
  const must = expected.mustMention || [];
  const recall = { expected: must.length, mentioned: must.filter(id => cited.has(id)).length, missing: must.filter(id => !cited.has(id)) };
  const errors = d ? (validateBriefDraft(d, ctx).errors || []) : [];
  const invented = errors.filter(e => ['invented inject', 'invented aircraft', 'evidence'].includes(briefRuleOf(e)));
  const wording = errors.filter(e => briefRuleOf(e) === 'wording');
  return { ...base, status, requests: result.turns || 0, answers: result.attempts || 0, retries: result.retries || 0, shortens: result.shortens || 0, usage, cost: Number((result.cost || 0).toFixed(4)), rejections, byRule, recall, invented, wording, ...(result.ok ? {} : { errors: result.errors }), narrative: d };
}

/** Totals over the scored scenarios of one run. */
export function briefTotals(records) {
  const ran = records.filter(x => x.status !== 'skipped'), sum = k => ran.reduce((s, x) => s + (x[k] || 0), 0);
  const recall = ran.reduce((s, x) => ({ expected: s.expected + x.recall.expected, mentioned: s.mentioned + x.recall.mentioned }), { expected: 0, mentioned: 0 });
  const byRule = {};
  for (const x of ran) for (const [k, v] of Object.entries(x.byRule)) byRule[k] = (byRule[k] || 0) + v;
  return {
    records: records.length, run: ran.length, skipped: records.length - ran.length, accepted: ran.filter(x => x.status === 'accepted').length,
    recall: { ...recall, pct: recall.expected ? Math.round(1000 * recall.mentioned / recall.expected) / 10 : null },
    invented: ran.reduce((s, x) => s + x.invented.length, 0), wording: ran.reduce((s, x) => s + x.wording.length, 0),
    requests: sum('requests'), retries: sum('retries'), shortens: sum('shortens'), byRule, cost: Number(ran.reduce((s, x) => s + x.cost, 0).toFixed(4))
  };
}

const MEASURES = { accepted: t => t.accepted, recall: t => t.recall.pct, invented: t => t.invented, wording: t => t.wording, retries: t => t.retries, requests: t => t.requests, cost: t => t.cost, costPerNarrative: t => (t.run ? Math.round(10000 * t.cost / t.run) / 10000 : null) };
/** A run: every repetition with its scenarios and totals, and the spread of each measure. */
export function buildBriefRun({ date, model, effort, maxUsd, code = null, only = null, stoppedByCap = false, reps }) {
  return { date, model, effort, maxUsd, code, ...(only ? { only } : {}), repeat: reps.length, stoppedByCap, reps, spread: Object.fromEntries(Object.entries(MEASURES).map(([k, f]) => [k, spreadOf(reps.map(x => f(x.totals)))])) };
}

const usd = x => `US$${Number(x).toFixed(4)}`, pct = x => (x === null || x === undefined ? '–' : `${x}%`), round = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d;
const cell = (s, fmt = x => String(x), d = 2) => (!s ? '–' : s.n === 1 ? fmt(s.mean) : `${fmt(round(s.mean, d))} (${s.min === s.max ? 'all runs' : `${fmt(s.min)}–${fmt(s.max)}`})`);

/** The comparison table: one row per full run (--only runs left out), oldest first. */
export function briefSummaryTable(runs) {
  const rows = runs.filter(r => !r.only).sort((a, b) => a.date.localeCompare(b.date) || a.model.localeCompare(b.model)).map(r => {
    const t = r.reps[0].totals, s = r.spread;
    return `| ${r.model} | ${r.date.slice(0, 10)} | ${r.code || '–'} | ${r.repeat} | ${t.run} of ${t.records} | ${cell(s.accepted)} | ${cell(s.recall, pct, 1)}${r.repeat === 1 ? ` (${t.recall.mentioned}/${t.recall.expected})` : ''} | ${cell(s.invented)} | ${cell(s.wording)} | ${cell(s.retries)} | ${cell(s.requests)} | ${cell(s.cost, usd, 4)} | ${cell(s.costPerNarrative, usd, 4)} |`;
  });
  return ['| Model | Date | Code | Runs | Scenarios | Accepted | Recall (injects and peak) | Invented | "Altitude" | Retries | Requests | Cost per run | Cost per narrative |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|', ...rows].join('\n');
}

/** eval/brief-report-<model>-<date>.md: the summary row, and per repetition each scenario and the issues. */
export function renderBriefReport(run) {
  const out = ['# Exercise brief narrative: evaluation', '', `${run.model}, ${run.date}, code ${run.code || 'unknown'}, effort ${run.effort}, cost cap ${usd(run.maxUsd)}${run.stoppedByCap ? ' (reached: later scenarios skipped)' : ''}${run.only ? `; only ${run.only}` : ''}. Generated by \`npm run eval:brief\` on the golden set in \`tests/eval/brief-golden/\`.`, '', briefSummaryTable([{ ...run, only: null }]), ''];
  run.reps.forEach((rep, i) => {
    const t = rep.totals, rules = Object.entries(t.byRule).sort((a, b) => b[1] - a[1]);
    out.push(`## ${run.repeat > 1 ? `Run ${i + 1} of ${run.repeat}` : 'Scenarios'}`, '', `**Validator rejections by rule:** ${rules.length ? rules.map(([k, v]) => `${k} ${v}`).join(', ') : 'none'}.`, '',
      '| Scenario | Kind | Status | Recall | Invented | "Altitude" | Rejected answers (rules) | Requests | Cost |', '|---|---|---|---|---|---|---|---|---|');
    for (const x of rep.records) {
      if (x.status === 'skipped') { out.push(`| ${x.name} | ${x.kind} | skipped: ${x.reason} | | | | | | |`); continue; }
      out.push(`| ${x.name} | ${x.kind} | ${x.status} | ${x.recall.mentioned}/${x.recall.expected} | ${x.invented.length} | ${x.wording.length} | ${x.rejections.map(y => `${y.answer}: ${y.rules.join(', ')}`).join('; ') || '–'} | ${x.requests} | ${usd(x.cost)} |`);
    }
    const issues = rep.records.flatMap(x => [...(x.recall && x.recall.missing.length ? [`${x.name}: not mentioned ${x.recall.missing.join(', ')}`] : []), ...(x.invented || []).map(e => `${x.name}: ${e}`), ...(x.wording || []).map(e => `${x.name}: ${e}`), ...(x.errors ? [`${x.name}: ${x.errors.join(' ')}`] : [])]);
    out.push('', issues.length ? '**Issues:**' : '**Issues:** none.', '', ...issues.map(e => `- ${e}`), '');
  });
  return out.join('\n');
}
