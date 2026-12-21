// A scripted controller for the generated sessions of the AI debrief golden set (scripts/eval-golden.mjs):
// it works a Sim like a trainee would, with faults switched on to produce chosen findings. It only calls
// the trainee's commands (TRAINEE_COMMANDS), once per simulated second, before Sim.step().
//
// faults (all optional; a number N picks every aircraft whose callsign hashes to 0 mod N):
//   lateAssume N     assume it only 90 s after it entered the sector, not 5 s after it calls (late
//                    assume: the 60 s grace counts from entry)
//   neverAssume N    never assume it (it stays pending; advice to clear it would be wrong)
//   lateTransfer N   no transfer: it leaves assumed (late transfer)
//   wrongXfl N       transfer at the level it has, not the agreed exit level (wrong exit level)
//   stca             'resolve' (a level 2000 ft away after 5 s, the default), 'late' (after 80 s) or 'none'
//   requests         'answer' (approve after 8 s, the default), 'late' (after 75 s) or 'none'
//   injects          'act' (re-clear a level bust, acknowledge an emergency, notify the military; the
//                    default) or 'none'
//   sayAgain N       every N s while the frequency is busy, a clearance that gets "say again"
export const hashCs = cs => [...cs].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
const every = (cs, n) => Boolean(n) && hashCs(cs) % n === 0;
const DELAY = { stca: { resolve: 5, late: 80, none: Infinity }, requests: { answer: 8, late: 75, none: Infinity } };

export function controller(faults = {}) {
  const f = { stca: 'resolve', requests: 'answer', injects: 'act', ...faults };
  const calledAt = new Map(), stcaSeen = new Map(), acted = new Set();
  return sim => {
    const free = () => !sim.freqBusy();
    for (const a of sim.ac) {
      if (a.ctl === 'pend' || a.noXfer) {
        if (!calledAt.has(a.id)) calledAt.set(a.id, sim.t);
        if (every(a.cs, f.neverAssume)) { /* stays pending */ }
        else if (every(a.cs, f.lateAssume)) { if (a.enteredAt !== undefined && sim.t - a.enteredAt >= 90) sim.assume(a.id); }
        else if (sim.t - calledAt.get(a.id) >= 5) sim.assume(a.id);
      }
      if (a.req && sim.t - a.req.t >= DELAY.requests[f.requests] && free()) sim.answer(a.id, true);
      if (f.injects === 'act') {
        if (a.bust && !acted.has(`bust${a.id}`) && free()) { acted.add(`bust${a.id}`); sim.clearLevel(a.id, Math.round(a.cfl)); }
        if (a.emg && !acted.has(`emg${a.id}`)) { acted.add(`emg${a.id}`); sim.ackEmergency(a.id); }
        if (a.comloss && !acted.has(`mil${a.id}`) && sim.notifyMil(a.id).ok) acted.add(`mil${a.id}`); // once declared
      }
      if (a.ctl !== 'ass' || a.tExit === null) continue;
      if (!every(a.cs, f.wrongXfl) && a.xfl !== null && Math.round(a.cfl) !== a.xfl && a.tExit <= 400 && free()) sim.clearLevel(a.id, a.xfl);
      if (!every(a.cs, f.lateTransfer) && a.tExit <= 45) sim.transfer(a.id);
    }
    for (const c of sim.stca) {
      if (!stcaSeen.has(c.key)) stcaSeen.set(c.key, sim.t);
      if (acted.has(c.key) || sim.t - stcaSeen.get(c.key) < DELAY.stca[f.stca] || !free()) continue;
      const x = [c.a, c.b].find(a => a.ctl === 'ass' || a.ctl === 'pend');
      if (!x) continue;
      const other = x === c.a ? c.b : c.a, up = other.fl <= x.fl;
      const fl = Math.max(200, Math.min(410, Math.round(x.fl / 10) * 10 + (up ? 20 : -20)));
      if (sim.clearLevel(x.id, fl).ok) acted.add(c.key);
    }
    if (f.sayAgain && sim.freqBusy() && sim.t % f.sayAgain === 0) {
      const a = sim.ac.find(x => x.ctl === 'ass' && x.xfl !== null);
      if (a) sim.clearLevel(a.id, Math.round(a.cfl));
    }
  };
}
