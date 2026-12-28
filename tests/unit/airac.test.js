import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyRole, parseEnr44, parseEnr41, parseLhEnr441, parseLhEnr41, lhRelevance, lhEditionOn, htmlText, diffPoints, diffNavaids, airacDates, pageAmdt, amdtLabel, closedGateCheck, airacIssues } from '../../scripts/airac-lib.mjs';
import points from '../../data/RO/points.json';
import navaids from '../../data/RO/navaids.json';

const fx = f => fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', f), 'utf8');

describe('ENR 4.4 parsing', () => {
  const parsed = Object.fromEntries(parseEnr44(fx('enr44-excerpt.txt')).map(p => [p.id, p]));

  it('finds every point in the excerpt', () => {
    expect(Object.keys(parsed)).toEqual(['ABATU', 'ABOLO', 'ADINA', 'AKLEF', 'ARCAZ', 'BAGRI', 'CETUL', 'DIRER', 'MAVIT', 'OSTOV', 'PILAT', 'TALAM', 'KAJNA']);
    expect(parsed.ADINA.pos).toBe('434812N 0303018E');
  });

  it('classifies FRA relevance', () => {
    expect(parsed.ADINA.role).toBe('EX');
    expect(parsed.AKLEF.role).toBe('EX');   // "FRA (X) EVEN" without colon
    expect(parsed.BAGRI.role).toBe('E');
    expect(parsed.DIRER.role).toBe('X');
    expect(parsed.MAVIT.role).toBe('E');    // FL175-FL660 is upper
    expect(parsed.TALAM.role).toBe('X');
    expect(parsed.ARCAZ.role).toBe('L');    // E/X only FL105-FL175
    expect(parsed.OSTOV.role).toBe('L');    // FL165-FL175
    expect(parsed.PILAT.role).toBe('L');
    expect(parsed.CETUL.role).toBe('L');
    expect(parsed.ABOLO.role).toBe('I');
    expect(parsed.ABATU.role).toBeNull();
    expect(parsed.KAJNA.role).toBeNull();
  });

  it('the committed data agrees with the parser for every point in the excerpt', () => {
    for (const p of points) if (parsed[p.id]) {
      expect(p.pos, p.id).toBe(parsed[p.id].pos);
      expect(p.role, p.id).toBe(parsed[p.id].role);
    }
  });

  it('role rule edge case: upper entry plus lower exit is an entry', () => {
    expect(classifyRole('FRA (E): ODD FRA (X): FL105-FL175: EVEN')).toBe('E');
  });
});

// The lh-* fixtures are synthetic (invented names and coordinates) in the layout of the HungaroControl
// eAIP tables: the parsers are kept, the Hungarian data is withdrawn pending HungaroControl's consent.
describe('ENR 4.4.1 parsing (letter-code format)', () => {
  const parsed = Object.fromEntries(parseLhEnr441(fx('lh-enr441-excerpt.txt')).map(p => [p.id, p]));

  it('finds every point in the excerpt', () => {
    expect(Object.keys(parsed)).toEqual(['TSTAA', 'TSTAB', 'TSTAC', 'TSTAD', 'TSTAE', 'TSTAF', 'TSTAG', 'TSTAH', 'TSTAI', 'TSTAJ', 'TSTAK', 'TSTAL', 'TSTAM', 'TSTAN']);
    expect(parsed.TSTAK.pos).toBe('011100N 0011100E');
  });

  it('rewrites level-banded codes for classifyRole, 9500 FT AMSL as FL095', () => {
    expect(lhRelevance('(I) FL245-FL660 Nil (X) 9500 FT AMSL-FL245')).toBe('FRA (I) FL245-FL660 FRA (X) FL095-FL245');
    expect(lhRelevance('(EXA) Mandatory waypoint')).toBe('FRA (E) FRA (X) FRA (A)');
  });

  it('classifies FRA relevance with the same rule as Romania', () => {
    expect(parsed.TSTAA.role).toBe('I');
    expect(parsed.TSTAF.role).toBe('EX');
    expect(parsed.TSTAM.role).toBe('EX');
    expect(parsed.TSTAB.role).toBe('X');   // exit only up to FL245: above FL175, so not L
    expect(parsed.TSTAC.role).toBe('E');
    expect(parsed.TSTAI.role).toBe('EX');  // (EXD) up to FL205
    expect(parsed.TSTAH.role).toBe('L');   // exit only up to FL105
    expect(parsed.TSTAJ.role).toBe('L');   // entry only up to FL175
    expect(parsed.TSTAL.role).toBe('L');
    expect(parsed.TSTAE.role).toBe('I');   // (ID)
    expect(parsed.TSTAG.role).toBeNull();  // departure connection only
    expect(parsed.TSTAD.role).toBeNull();  // no FRA relevance
  });

  it('reads four-letter codes such as (EXAD)', () => {
    // a {1,3} letter limit once read these as intermediate only
    expect(parsed.TSTAK.role).toBe('EX');
    expect(parsed.TSTAN.role).toBe('EX');
  });
});

describe('ENR 4.1 (DVOR/DME table format) and eAIP index', () => {
  it('reads DVOR/DME stations, frequency to three decimals, accented names', () => {
    const v = parseLhEnr41(fx('lh-enr41-excerpt.txt'));
    expect(v.map(n => n.id)).toEqual(['KSR', 'MNT', 'PRB']);
    expect(v[0].name).toBe('KÍSÉRLET');
    expect(v[1]).toEqual({ id: 'MNT', name: 'MINTAVÁR', freq: '117.300', pos: '010502N 0010458E' }); // not the DME COORD 010501N
  });

  const index = `Currently effective and future AIP amendments with related AIRAC dates AMDT identifier Cut-off date Publication date Effective date Download
    AMDT identifier AIRAC AMDT 006/2026 Cut-off date 2026-05-16 Publication date 2026-07-23 Effective date 2026-09-03 Download
    AMDT identifier AIRAC AMDT 007/2026 Cut-off date 2026-08-08 Publication date 2026-10-15 Effective date 2026-11-26 Download
    Effective Date: the day when the information published becomes effective.`;
  it('picks the edition in force on a date, since Hungary is not amended every cycle', () => {
    expect(lhEditionOn(index, '2026-10-29')).toEqual({ amdt: '006/2026', edition: '2026-09-03' });
    expect(lhEditionOn(index, '2026-11-26')).toEqual({ amdt: '007/2026', edition: '2026-11-26' });
    expect(lhEditionOn(index, '2026-01-01')).toBeNull();
  });

  it('turns eAIP HTML into text', () => {
    expect(htmlText('<td class="x">KÍSÉRLET&nbsp;DVOR/DME</td><td>&#40;decl.: +6&#xB0;&#41;</td><script>var a = "<b>";</script>').replace(/\s+/g, ' ').trim())
      .toBe('KÍSÉRLET DVOR/DME (decl.: +6°)');
  });
});

describe('ENR 4.1 parsing', () => {
  it('reads VOR/DME stations and skips DME-only entries', () => {
    const v = parseEnr41(fx('enr41-excerpt.txt'));
    expect(v.map(n => n.id)).toEqual(['ARD', 'BRV', 'STJ']);
    expect(v[0]).toEqual({ id: 'ARD', freq: '109.000', pos: '461103N 0210837E' });
  });
  it('the committed navaids agree with the excerpt', () => {
    for (const n of parseEnr41(fx('enr41-excerpt.txt'))) {
      const c = navaids.find(x => x.id === n.id);
      expect(c.pos).toBe(n.pos); expect(c.freq).toBe(n.freq);
    }
  });
});

describe('diffs', () => {
  it('reports moved, removed and new entry/exit points', () => {
    const cur = [{ id: 'AAAAA', pos: '450000N 0250000E', role: 'I' }, { id: 'BBBBB', pos: '450000N 0250000E', role: 'E' }];
    const par = [{ id: 'AAAAA', pos: '450001N 0250000E', role: 'I' }, { id: 'CCCCC', pos: '460000N 0260000E', role: 'X' }, { id: 'DDDDD', pos: '460000N 0260000E', role: 'I' }];
    const d = diffPoints(cur, par);
    expect(d.changed).toEqual([{ id: 'AAAAA', pos: ['450000N 0250000E', '450001N 0250000E'] }]);
    expect(d.removed.map(r => r.id)).toEqual(['BBBBB']);
    expect(d.added.map(r => r.id)).toEqual(['CCCCC']); // intermediate points are not auto-added
    // a module that keeps every FRA-relevant point passes all roles
    expect(diffPoints(cur, par, ['E', 'X', 'EX', 'L', 'I']).added.map(r => r.id)).toEqual(['CCCCC', 'DDDDD']);
  });
  it('reports role changes, including a point that loses its FRA role', () => {
    const cur = [{ id: 'AAAAA', pos: 'p', role: 'I' }, { id: 'BBBBB', pos: 'p', role: 'E' }, { id: 'CCCCC', pos: 'p', role: 'L' }];
    const par = [{ id: 'AAAAA', pos: 'p', role: 'EX' }, { id: 'BBBBB', pos: 'p', role: null }, { id: 'CCCCC', pos: 'p', role: 'L' }];
    expect(diffPoints(cur, par).changed).toEqual([
      { id: 'AAAAA', role: ['I', 'EX'] },
      { id: 'BBBBB', role: ['E', null] }
    ]);
  });
  it('navaid frequency change is reported', () => {
    const d = diffNavaids([{ id: 'XXX', pos: 'p', freq: '110.000' }], [{ id: 'XXX', pos: 'p', freq: '110.200' }]);
    expect(d.changed).toHaveLength(1);
  });
});

describe('AIRAC calendar', () => {
  it('cycles every 28 days from 01 OCT 2026', () => {
    expect(airacDates(new Date(Date.UTC(2026, 9, 28)))).toEqual(['2026-10-01', '2026-10-29', '2026-11-26']);
    expect(airacDates(new Date(Date.UTC(2026, 9, 29)))[0]).toBe('2026-10-29');
    expect(airacDates(new Date(Date.UTC(2026, 8, 20)))[0]).toBe('2026-09-03');
  });
});

describe('amendment labels from the page footers', () => {
  it('reads the amendment in a ROMATSA footer, also with the "A IRAC" split the PDF text gives', () => {
    expect(pageAmdt('ENR 4.4-1\n26 NOV 2026\nROMATSA   AIRAC AIP AMDT 12/26 ')).toBe('12/26');
    expect(pageAmdt('A IRAC AIP AMDT 04/25   ROMATSA')).toBe('04/25');
    expect(pageAmdt('no footer here')).toBeNull();
  });
  it('the label: the latest amendment, then the pages still at an older one, as meta.json keeps it', () => {
    expect(amdtLabel(['11/26', '11/26', '01/25'])).toBe('AIRAC AMDT 11/26 (page 3: 01/25)');
    expect(amdtLabel(['11/26', '11/26', '12/26', '11/26', '11/26', '11/26', '12/26', '11/26', '11/26', '11/26'])).toBe('AIRAC AMDT 12/26 (pages 1-2, 4-6, 8-10: 11/26)');
    expect(amdtLabel(['04/25', '04/25'])).toBe('AIRAC AMDT 04/25');
    expect(amdtLabel(['01/27', '12/26', null])).toBe('AIRAC AMDT 01/27 (page 2: 12/26)'); // a new year sorts after December
    expect(amdtLabel([null, null])).toBeNull();
  });
  it('the committed meta.json labels have that form', () => {
    const meta = JSON.parse(fs.readFileSync(new URL('../../data/RO/meta.json', import.meta.url), 'utf8'));
    for (const k of ['enr41', 'enr44']) expect(meta.airac[k], k).toMatch(/^AIRAC AMDT \d{2}\/\d{2}( \(pages? [\d, -]+: \d{2}\/\d{2}(; pages? [\d, -]+: \d{2}\/\d{2})*\))?$/);
  });
});

describe('closed gates against an edition', () => {
  const traffic = { gates: { N: { label: 'Ukraine', closed: true, pts: ['AAA', 'BBB', 'CCC', 'DDD'] }, W: { label: 'West', pts: ['EEE'] } } };
  const stored = [{ id: 'AAA', pos: '1N 1E', role: 'EX' }, { id: 'BBB', pos: '2N 2E', role: 'EX' }, { id: 'CCC', pos: '3N 3E', role: 'EX' }, { id: 'DDD', pos: '4N 4E', role: 'EX' }];
  it('every closed point still published with the same position and role: ok', () => {
    expect(closedGateCheck(traffic, stored, stored)).toEqual([{ gate: 'N', label: 'Ukraine', ok: true, points: ['AAA', 'BBB', 'CCC', 'DDD'].map(id => ({ id, status: 'same' })) }]);
  });
  it('a closed point moved, with a new role, or no longer published: not ok, with what changed', () => {
    const parsed = [{ id: 'AAA', pos: '1N 1E', role: 'EX' }, { id: 'BBB', pos: '2N 9E', role: 'EX' }, { id: 'CCC', pos: '3N 3E', role: 'I' }];
    expect(closedGateCheck(traffic, stored, parsed)[0]).toEqual({ gate: 'N', label: 'Ukraine', ok: false, points: [
      { id: 'AAA', status: 'same' }, { id: 'BBB', status: 'moved', from: '2N 2E', to: '2N 9E' }, { id: 'CCC', status: 'role', from: 'EX', to: 'I' }, { id: 'DDD', status: 'missing' }
    ] });
  });
  it('the committed data: the Ukrainian gate is the one closed gate, with eight points', () => {
    const t = JSON.parse(fs.readFileSync(new URL('../../data/RO/traffic.json', import.meta.url), 'utf8'));
    expect(Object.entries(t.gates).filter(([, g]) => g.closed).map(([k, g]) => [k, g.label, g.pts.length])).toEqual([['N', 'Ukraine', 8]]);
  });
});

describe('weekly AIRAC check: which issues to open', () => {
  const diff = (n = 0) => ({ changed: Array(n).fill({ id: 'X' }), removed: [], added: [] });
  const st = (o = {}) => ({ country: 'RO', published: true, dataEdition: '2026-11-26', changes: 0, points: diff(), navaids: diff(), areas: diff(), amendments: [], closedGates: [{ gate: 'N', label: 'Ukraine', ok: true, points: [] }], behind: false, ...o });
  const rep = (edition, code = 0, status = st()) => ({ edition, code, status: code === 0 ? status : null, output: 'line 1\nline 2' });
  const titles = r => airacIssues(r).map(i => i.title);

  it('data current, next edition not published yet: nothing', () => {
    expect(titles({ current: rep('2026-11-26'), next: rep('2026-12-24', 3) })).toEqual([]);
  });
  it('data behind the edition in force: an issue, with what differs', () => {
    const [i] = airacIssues({ current: rep('2026-12-24', 0, st({ behind: true, points: diff(2), amendments: [{ doc: 'enr44', edition: 'AIRAC AMDT 13/26', data: 'AIRAC AMDT 12/26' }] })), next: rep('2027-01-21', 3) });
    expect(i.title).toBe('AIRAC: data/RO is behind edition 2026-12-24');
    expect(i.body).toContain('data/RO is on edition 2026-11-26.');
    expect(i.body).toContain('Points: 2 changed, 0 removed, 0 new.');
    expect(i.body).toContain('enr44: the edition is at AIRAC AMDT 13/26; data/RO says AIRAC AMDT 12/26.');
    expect(i.body).toContain('npm run airac -- --edition 2026-12-24');
  });
  it('the next edition published and newer than the data: an issue to prepare it', () => {
    expect(titles({ current: rep('2026-11-26'), next: rep('2026-12-24', 0, st({ behind: true })) })).toEqual(['AIRAC: RO edition 2026-12-24 is published']);
    // already in data/RO (merged early): nothing
    expect(titles({ current: rep('2026-11-26'), next: rep('2026-12-24', 0, st({ behind: false, dataEdition: '2026-12-24' })) })).toEqual([]);
  });
  it('a closed gate whose points changed is in the issue', () => {
    const [i] = airacIssues({ current: rep('2026-11-26', 0, st({ behind: true, closedGates: [{ gate: 'N', label: 'Ukraine', ok: false, points: [{ id: 'BUKOV', status: 'missing' }, { id: 'ROMOL', status: 'same' }] }] })), next: rep('2026-12-24', 3) });
    expect(i.body).toContain('Closed gate N (Ukraine): BUKOV missing. Check the closure in traffic.json still fits.');
  });
  it('a report that failed, or an edition in force that is not on the eAIP: an issue with the end of the output', () => {
    expect(airacIssues({ current: rep('2026-11-26', 2), next: rep('2026-12-24', 1) }).map(i => [i.title, i.body.includes('line 2')])).toEqual([
      ['AIRAC check failed for RO edition 2026-11-26', true], ['AIRAC check failed for RO edition 2026-12-24', true]
    ]);
    expect(titles({ current: rep('2026-11-26', 3), next: rep('2026-12-24', 3) })).toEqual(['AIRAC: RO edition 2026-11-26 is not on the eAIP']);
  });
  it('the workflow runs weekly, can be run by hand, and opens issues only outside pull requests', () => {
    const wf = fs.readFileSync(new URL('../../.github/workflows/airac-check.yml', import.meta.url), 'utf8');
    expect(wf).toMatch(/schedule:\n\s+- cron: '\d+ \d+ \* \* \d'/);
    expect(wf).toContain('workflow_dispatch:');
    expect(wf).toContain("issues: write");
    expect(wf).toContain("node scripts/airac-check.mjs ${{ github.event_name != 'pull_request' && '--open-issues' || '' }}");
    for (const line of wf.split('\n').filter(l => /^\s+run: /.test(l))) expect(line).not.toContain('--write'); // report only
  });
});

