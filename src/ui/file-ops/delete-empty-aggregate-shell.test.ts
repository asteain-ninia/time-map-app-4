// 地物を消したあと、集約地物が子の居ない殻として残らない（B73）。
//
// 殻の害は 2 つ: 子の居ない集約地物が地図と一覧に出ること、開き直したときに修復を聞かれること。
// 子の居ない年の集約地物の記録は残ってよい（その年は存在しないと読む）。どの年にも存在しなくなった集約地物は、
// 記録ごと消える。
//
//   npx vitest run src/ui/file-ops/delete-empty-aggregate-shell.test.ts
import { describe, expect, it } from 'vitest';

import { resolveAt } from '../../domain/anchor-series';
import { parentNone } from '../../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { deleteFeatureFromHistories } from '../../domain/deletion/bundle';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import {
  applyAffiliationProposal,
  toAffiliationEditProposal,
} from '../../domain/editing/apply-affiliation-proposal';
import { FEATURE_KIND, type Feature } from '../../domain/feature';
import { recordsLeftWithoutExistence } from '../../domain/hierarchy/fixtures-existence';
import { distinctAnchorTimes } from '../../domain/persistence/consistency';
import { createIdGeneratorState } from '../../domain/id-generator';
import {
  PARSE_OUTCOME,
  checkConsistency,
  manifestToProject,
  parseManifest,
  serialize,
  type DomainProject,
} from '../../domain/persistence/index';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS } from '../../domain/persistence/fixtures';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertexStore, type Vertex } from '../../domain/vertex';
import { createAnchorIntervalCommandForRoot } from '../consistency-interval-binding';
import { featuresAt } from '../live-lookup';
import {
  buildChangeStartIntent,
  buildDeleteAnchorIntent,
  buildEndHereIntent,
  buildSetEndIntent,
} from '../property/index';

import { REPAIR_OUTCOME, applyChosenRepairs, buildRepairRows, defaultRepairChoices } from './repair-flow';

const CAL = getCalendar('gregorian');
const y = timePointYear;

function own(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10, 'F');
  const b = leafTile('b', 10, 0, 10, 10, 'F');
  const c = leafTile('c', 20, 0, 10, 10, 'F');
  const e = (id: string, fs: Feature[], vs: Vertex[]) => ({
    featureId: fid(id),
    series: { entries: [{ anchor: anchorOf(`anchor-${id}`, fs, vs), start: y(1000), end: null }] },
  });
  return {
    histories: [
      e('F', [aggregate('F', ['a', 'b', 'c'])], []),
      e('a', [a.feature], a.vertices),
      e('b', [b.feature], b.vertices),
      e('c', [c.feature], c.vertices),
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
  };
}

function mulberry(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function moveOut(p: DomainProject, id: string, year: number): DomainProject | null {
  const at = y(year);
  const features: Feature[] = [];
  const vs: Vertex[] = [];
  for (const h of p.histories) {
    const r = resolveAt(h.series, at, CAL);
    if (r.kind !== 'present') continue;
    features.push(...r.entry.anchor.snapshot.features);
    vs.push(...r.entry.anchor.snapshot.vertices.byId.values());
  }
  if (!features.some((f) => f.id === fid(id))) return null;
  const result = buildAffiliationProposalForTargets(features, [fid(id)], parentNone, {
    idState: createIdGeneratorState(),
    now: () => 1,
    vertexStore: createVertexStore(vs),
  });
  if (result.status !== 'proposal') return null;
  try {
    return applyAffiliationProposal(p, toAffiliationEditProposal(result.proposal, at), CAL);
  } catch {
    return null;
  }
}

function step(p: DomainProject, rnd: () => number): { next: DomainProject; label: string } {
  const ids = ['a', 'b', 'c'];
  const id = ids[Math.floor(rnd() * ids.length)]!;
  const year = 1000 + Math.floor(rnd() * 10) * 100;
  const op = Math.floor(rnd() * 5);
  if (op === 4) {
    const next = moveOut(p, id, year);
    return next === null ? { next: p, label: 'skip' } : { next, label: `moveOut ${id} ${year}` };
  }
  const h = p.histories.find((x) => x.featureId === fid(id));
  if (h === undefined) return { next: p, label: 'skip' };
  const entry = h.series.entries[Math.floor(rnd() * h.series.entries.length)]!;
  const intent =
    op === 0
      ? buildChangeStartIntent(fid(id), entry.anchor.id, y(year))
      : op === 1
        ? buildSetEndIntent(fid(id), entry.anchor.id, y(year))
        : op === 2
          ? buildEndHereIntent(fid(id), entry.anchor.id, y(year))
          : buildDeleteAnchorIntent(fid(id), entry.anchor.id);
  const built = createAnchorIntervalCommandForRoot(p, intent);
  if (!built.ok) return { next: p, label: 'skip' };
  return { next: built.command.execute(p).state, label: `${intent.op} ${id} ${year}` };
}

/**
 * 害のある殻。境目の年ごとの、子の居ないまま画面に出る集約地物と、保存して開き直したときに検査が指摘するもの
 * （どの年にも存在しない集約地物の記録など）。
 */
function harmfulShells(p: DomainProject): string[] {
  const out: string[] = [];
  for (const t of distinctAnchorTimes(p.histories, CAL)) {
    const features = featuresAt(p, t);
    for (const f of features) {
      if (f.kind === FEATURE_KIND.Aggregate && !features.some((c) => c.parentId === f.id)) out.push(`画面 ${String(f.id)}@${String(t.year)}`);
    }
  }
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(p))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
  for (const i of checkConsistency(manifestToProject(parsed.manifest), CAL).inconsistencies) {
    out.push(`検査 ${String(i.detail)} ${i.featureIds.join(',')}`);
  }
  return out;
}

/** 子の居ない年の集約地物の記録（その年にこの集約地物を指す記録が 1 つも無い）。その年は存在しないと読む。 */
function noChildRows(p: DomainProject): Set<string> {
  const out = new Set<string>();
  for (const r of recordsLeftWithoutExistence(p.histories, CAL)) {
    if (r.detail === 'aggregate-no-children') out.add(`${r.featureId}@${String(r.year)}`);
  }
  return out;
}

/** 子 a が 1400 年で終わるのに、集約地物 F の錨が 1400 年で割られていない古いファイルの形。 */
function oldFile(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10, 'F');
  const b = leafTile('b', 10, 0, 10, 10, 'F');
  return {
    histories: [
      { featureId: fid('F'), series: { entries: [{ anchor: anchorOf('anchor-F', [aggregate('F', ['a', 'b'])], []), start: y(1200), end: null }] } },
      { featureId: fid('a'), series: { entries: [{ anchor: anchorOf('anchor-a', [a.feature], a.vertices), start: y(1200), end: y(1400) }] } },
      { featureId: fid('b'), series: { entries: [{ anchor: anchorOf('anchor-b', [b.feature], b.vertices), start: y(1200), end: null }] } },
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
  };
}

describe('削除で子の居ない殻を残さない（B73）', () => {
  it('対照: 子の居ない集約地物だけの記録は、開き直すと検査が指摘する（この検査が殻を見分けられる）', () => {
    const p = own();
    const alone: DomainProject = { ...p, histories: p.histories.filter((h) => h.featureId === fid('F')) };
    expect(harmfulShells(p)).toEqual([]);
    expect(harmfulShells(alone).some((s) => s.startsWith('検査 '))).toBe(true);
  });

  it('子が途中で終わる集約地物は、残る子を消すと、1400 年からの記録が残っても画面に出ず、検査も何も言わない', () => {
    const p = oldFile();
    expect(noChildRows(p).size).toBe(0);
    const done = deleteFeatureFromHistories(p.histories, fid('b'), CAL)!;
    const deleted: DomainProject = { ...p, histories: done.histories };
    expect([...noChildRows(deleted)]).toEqual(['F@1400']);
    expect(featuresAt(deleted, y(1300)).map((f) => String(f.id))).toEqual(['F', 'a']);
    expect(featuresAt(deleted, y(1400))).toEqual([]);
  });

  it('古いファイルの形も、開くときの既定の修復を通すと、消したあと殻が残らず開き直して検査が何も言わない', () => {
    const p = oldFile();
    const rows = buildRepairRows(checkConsistency(p, CAL), { project: p, calendar: CAL });
    expect(rows.length).toBeGreaterThan(0);
    const applied = applyChosenRepairs(p, rows, defaultRepairChoices(rows), CAL);
    expect(applied.outcome).toBe(REPAIR_OUTCOME.Applied);
    if (applied.outcome !== REPAIR_OUTCOME.Applied) return;
    const done = deleteFeatureFromHistories(applied.project.histories, fid('b'), CAL)!;
    const deleted: DomainProject = { ...applied.project, histories: done.histories };
    const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(deleted))) as unknown);
    if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
    expect(checkConsistency(manifestToProject(parsed.manifest), CAL).inconsistencies).toEqual([]);
  });

  it('存続期間の編集と所属の変更を重ねたあとで消しても、殻が残らない', () => {
    let edits = 0;
    let emptyYears = 0;
    let wholeGone = 0;
    const shells: string[] = [];
    for (let seed = 1; seed <= 300; seed += 1) {
      const rnd = mulberry(seed);
      let p = own();
      const log: string[] = [];
      const count = 1 + Math.floor(rnd() * 5);
      for (let k = 0; k < count; k += 1) {
        const s = step(p, rnd);
        p = s.next;
        if (s.label !== 'skip') {
          log.push(s.label);
          edits += 1;
        }
      }
      const before = harmfulShells(p);
      for (const t of ['a', 'b', 'c']) {
        const done = deleteFeatureFromHistories(p.histories, fid(t), CAL);
        if (done === null) continue;
        const deleted: DomainProject = { ...p, histories: done.histories };
        if (noChildRows(deleted).size > 0) emptyYears += 1;
        if (done.deleted.has(fid('F'))) wholeGone += 1;
        if (harmfulShells(deleted).some((k) => !before.includes(k))) shells.push(`seed ${String(seed)}: ${log.join(' / ')} -> ${t}`);
      }
    }
    expect(edits).toBeGreaterThan(100); // 編集が空回りしていない
    expect(emptyYears).toBeGreaterThan(0); // 子の居ない年ができる形を通っている
    expect(wholeGone).toBeGreaterThan(0); // 集約地物が記録ごと消える形を通っている
    expect(shells).toEqual([]);
  });
});
