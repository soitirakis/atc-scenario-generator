// The AI draft of the exercise brief's narrative: the same agent as the debrief (runAgent,
// src/debrief-core.js), over the computed brief (src/brief-tools.js), checked by validateBriefDraft
// (src/brief-schema.js). The brief decides; Claude only writes prose; the instructor approves each
// section (src/ai-review.js). DOM-free; the API transport is passed in.
import { DEBRIEF, runAgent } from './debrief-core.js';
import { BRIEF_TOOLS, briefContext } from './brief-tools.js';
import { BRIEF_SCHEMA, BRIEF_LIMITS, BRIEF_SECTIONS, validateBriefDraft } from './brief-schema.js';

export const BRIEF_SYSTEM = `You draft the narrative of an exercise brief for an en-route ATC training session, for the instructor, who reviews and edits it before the session. It is a drafting aid.

The first message is an overview of the computed brief: a run of the scenario with no controller input. Use the tools to read its injects, conflicts, traffic profile, objectives, competencies and warnings before you write. The brief decides what happens: write only about the injects, conflicts, aircraft, times and traffic it lists. Never add an inject, a conflict, an aircraft or an objective, and never predict how the trainee will do.

Write three sections:
- scenario: what the trainee will face, in plain controller language: the sector, the traffic and when it peaks, the conflicts and the injects in time order.
- instructor_notes: what to watch for at each inject and around the traffic peak (P1), and the warnings if there are any.
- expected_actions: what the trainee is expected to do at each inject and conflict, in narrative form, from the brief's expected actions.

Every section cites the brief items it rests on in its evidence: injects I1, I2..., conflicts K1, K2..., the peak P1, objectives O1..., warnings W1...; every id written in the text must be in its evidence. Mention each inject at least once across the sections, and the peak. Use only numbers and times that appear in what you read. For flight levels write "level", "level change", "climb" or "descend", never "altitude". Each section is at most ${BRIEF_LIMITS.textChars} characters, including spaces. Plain, operational English. Answer with the JSON object only.`;

/**
 * Draft the narrative of a brief (briefOf). config as for the debrief (DEBRIEF: model, effort, limits,
 * price). Returns runAgent's result; debrief is the narrative ({ scenario, instructor_notes,
 * expected_actions }, each { text, evidence }).
 */
export async function runBriefDraft({ client, brief, config = DEBRIEF, log = () => {} }) {
  const ctx = briefContext(brief);
  return runAgent({
    client, config, log, system: BRIEF_SYSTEM, tools: BRIEF_TOOLS, run: ctx.run, schema: BRIEF_SCHEMA, noun: 'narrative',
    validate: d => validateBriefDraft(d, ctx),
    first: `Exercise brief overview (JSON):\n${JSON.stringify(ctx.overview, null, 1)}\n\nDraft the three sections: ${BRIEF_SECTIONS.join(', ')}.`
  });
}
