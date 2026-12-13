// 所属変更で元の上位領域から離れた直轄領は、ふつうの末端地物になる（B-2 の仮決定 30。直轄領の枝の審査の止める指摘）。
//
// 画面の所属変更は、集約地物を選ぶとその末端の全部（直轄領を含む）を行き先の直下へ移す。直す前は、直轄領が印を持ったまま
// 行き先の下位領域になり、行き先の名前に揃えられて「A 直轄領」が黙って「E 直轄領」に変わった（行き先が形を持つ末端なら移した
// 確定そのもので、集約地物なら後の改名で）。直轄領だけを移したとき（深さを開いて押す）と、最上位へ移したときも同じ。
//
//   npx vitest run src/ui/reparent/moved-direct-domain.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../../domain/anchor';
import { createAnchorEntry } from '../../domain/anchor-series';
import { parentCreate, parentExisting, parentNone, type ParentDecision } from '../../domain/affiliation/decision';
import { planAffiliationTargets } from '../../domain/affiliation/preview';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { createBasicAttributes, createColorInfo, withName } from '../../domain/attributes';
import { PROCESS_STATUS, createEditProposal, type ProcessResult } from '../../domain/consistency/index';
import { toAffiliationEditProposal } from '../../domain/editing/apply-proposal';
import { createLeafFeature, isDirectDomainLeaf, withAttributes, type Feature } from '../../domain/feature';
import { createIdGeneratorState } from '../../domain/id-generator';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../../domain/ids';
import { checkConsistency, type DomainProject, type FeatureHistory } from '../../domain/persistence/index';
import { collectRawIds } from '../../domain/promotion/materialize-over-time';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore } from '../../domain/vertex';
import { createLiveAffiliationBinding, createLiveEditBinding, createLiveIntervalBinding, type DomainRoot } from '../consistency-binding';
import { featuresAt, verticesAt } from '../live-lookup';
import { ANCHOR_INTERVAL_OP, type AnchorIntervalEditIntent } from '../property/contracts';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const Y = timePointYear;
const fid = asFeatureId;

// A（0..20, 0..10）、X（20..30, 0..10）、E（0..20, 20..30）、Z（20..30, 20..30）。
const V = (
  [
    ['a0', 0, 0], ['a1', 20, 0], ['a2', 20, 10], ['a3', 0, 10],
    ['x1', 30, 0], ['x2', 30, 10],
    ['e0', 0, 20], ['e1', 20, 20], ['e2', 20, 30], ['e3', 0, 30],
    ['z1', 30, 20], ['z2', 30, 30],
  ] as const
).map(([id, lon, lat]) => createVertex(asVertexId(id), { lon, lat }));
const leaf = (id: string, ring: readonly string[]): Feature =>
  createLeafFeature(fid(id), createBasicAttributes(id, 0, 0), COLOR, createShape([createTerritoryRing(asRingId(`r-${id}`), ring.map(asVertexId))]));
const history = (f: Feature): FeatureHistory => ({
  featureId: f.id,
  series: { entries: [createAnchorEntry(createAnchor(asAnchorId(`a-${String(f.id)}-0`), { features: [f], vertices: createVertexStore(V) }), Y(0))] },
});
const START: DomainProject = {
  histories: [
    history(leaf('A', ['a0', 'a1', 'a2', 'a3'])),
    history(leaf('X', ['a1', 'x1', 'x2', 'a2'])),
    history(leaf('E', ['e0', 'e1', 'e2', 'e3'])),
    history(leaf('Z', ['e1', 'z1', 'z2', 'e2'])),
  ],
  settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
  baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
};

function committed(result: ProcessResult<DomainRoot>): DomainRoot {
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
  return result.state;
}

let seq = 0;
/** 画面と同じく、対象を末端へ広げてから所属変更を確定する。 */
function move(root: DomainProject, ids: readonly string[], decision: ParentDecision, year: number): DomainRoot {
  const t = Y(year);
  const feats = featuresAt(root, t);
  const plan = planAffiliationTargets(feats, ids.map(fid));
  const built = buildAffiliationProposalForTargets(feats, plan.leafIds, decision, {
    idState: createIdGeneratorState(0, 100 * (seq += 1)),
    now: () => 1,
    vertexStore: verticesAt(root, t),
    reservedIds: collectRawIds(root),
  });
  if (built.status !== 'proposal') throw new Error('提案が断られた');
  return committed(createLiveAffiliationBinding({ getRoot: () => root }).startProcess(toAffiliationEditProposal(built.proposal, t)));
}

function rename(root: DomainRoot, id: FeatureId, year: number, name: string): DomainRoot {
  const f = featuresAt(root, Y(year)).find((x) => x.id === id)!;
  return committed(
    createLiveEditBinding({ getRoot: () => root }).startProcess(
      createEditProposal(id, Y(year), { feature: withAttributes(f, withName(f.attributes, name)), vertices: [] }),
    ),
  );
}

/** 地物 `id` の最後の歴史の錨の存続期間を編集する。 */
function editLastAnchor(
  root: DomainRoot,
  id: FeatureId,
  edit: { readonly op: typeof ANCHOR_INTERVAL_OP.EndHere; readonly at: number } | { readonly op: typeof ANCHOR_INTERVAL_OP.SetEnd },
): DomainRoot {
  const anchorId = root.histories.find((h) => h.featureId === id)!.series.entries.at(-1)!.anchor.id;
  const intent: AnchorIntervalEditIntent =
    edit.op === ANCHOR_INTERVAL_OP.EndHere
      ? { op: edit.op, featureId: id, anchorId, at: Y(edit.at) }
      : { op: edit.op, featureId: id, anchorId, newEnd: null };
  const started = createLiveIntervalBinding({ getRoot: () => root }).start(intent);
  if (!started.ok) throw new Error(`断られた: ${JSON.stringify(started.reason)}`);
  return committed(started.result);
}

const issues = (root: DomainProject): string[] => checkConsistency(root, calendar).inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}`);

/** A の直轄領（「A 直轄領」の id）の、その年の姿。 */
function aDomainAt(root: DomainProject, id: FeatureId, year: number): string {
  const f = featuresAt(root, Y(year)).find((x) => x.id === id);
  if (f === undefined) return '居ない';
  return `${f.attributes.name}/${isDirectDomainLeaf(f) ? '直轄領' : '末端'}/${f.parentId === undefined ? '最上位' : String(f.parentId)}`;
}

// A は 0 年から集約地物（下位領域 X と「A 直轄領」）。
const S0 = move(START, ['X'], parentExisting(fid('A')), 0);
const A_DD = featuresAt(S0, Y(500)).find((f) => isDirectDomainLeaf(f) && f.parentId === fid('A'))!.id;

describe('所属変更で元の上位領域から離れた直轄領は、ふつうの末端地物になる（仮決定 30）', () => {
  it('直轄領を持つ集約地物を、形を持つ末端の下へ移す: 「A 直轄領」の名前のまま、印の無い末端として E の下に入る', () => {
    const s = move(S0, ['A'], parentExisting(fid('E')), 1000);
    expect(aDomainAt(s, A_DD, 1500)).toBe('A 直轄領/末端/E');
    expect(aDomainAt(s, A_DD, 500)).toBe('A 直轄領/直轄領/A');
    expect(issues(s)).toEqual([]);
    const renamed = rename(s, fid('E'), 2000, '帝国');
    expect(aDomainAt(renamed, A_DD, 2500)).toBe('A 直轄領/末端/E');
  });

  it('直轄領を持つ集約地物を、集約地物の下へ移し、行き先を後で改名しても「A 直轄領」のまま', () => {
    const e0 = move(S0, ['Z'], parentExisting(fid('E')), 0);
    const s = move(e0, ['A'], parentExisting(fid('E')), 1000);
    expect(aDomainAt(s, A_DD, 1500)).toBe('A 直轄領/末端/E');
    const renamed = rename(s, fid('E'), 2000, '帝国');
    expect(aDomainAt(renamed, A_DD, 2500)).toBe('A 直轄領/末端/E');
    expect(issues(renamed)).toEqual([]);
  });

  it('新しい上位領域を作ってその下へ移し、後で改名しても「A 直轄領」のまま', () => {
    const s = move(S0, ['A', 'Z'], parentCreate({ name: '連邦' }, parentNone), 1000);
    const fed = featuresAt(s, Y(1500)).find((f) => f.attributes.name === '連邦')!;
    const renamed = rename(s, fed.id, 2000, '大連邦');
    expect(aDomainAt(renamed, A_DD, 2500)).toBe(`A 直轄領/末端/${String(fed.id)}`);
  });

  it('直轄領だけを別の上位領域の下へ移す（深さを開いて押す）: 印を外し、A は X だけの集約地物のまま', () => {
    const s = move(S0, [String(A_DD)], parentExisting(fid('E')), 1000);
    expect(aDomainAt(s, A_DD, 1500)).toBe('A 直轄領/末端/E');
    expect(featuresAt(s, Y(1500)).find((f) => f.id === fid('A'))?.kind).toBe('aggregate');
    expect(issues(s)).toEqual([]);
  });

  it('直轄領を最上位へ移す: 印を外したふつうの最上位の地物', () => {
    const s = move(S0, [String(A_DD)], parentNone, 1000);
    expect(aDomainAt(s, A_DD, 1500)).toBe('A 直轄領/末端/最上位');
    expect(aDomainAt(s, A_DD, 500)).toBe('A 直轄領/直轄領/A');
  });

  it('A が終わった後の年へ直轄領だけを延ばし、その年に E の下へ移す: 印を外し、E が終わった後の年も地図に残る', () => {
    // A と直轄領は 1000 年に終わる。直轄領の終わりだけを外すと、1000 年からは上位領域の無い、印を持ったままの記録になる。
    const extended = editLastAnchor(editLastAnchor(S0, fid('A'), { op: ANCHOR_INTERVAL_OP.EndHere, at: 1000 }), A_DD, {
      op: ANCHOR_INTERVAL_OP.SetEnd,
    });
    expect(aDomainAt(extended, A_DD, 1200)).toBe('A 直轄領/直轄領/最上位');
    const moved = move(editLastAnchor(extended, fid('E'), { op: ANCHOR_INTERVAL_OP.EndHere, at: 2000 }), [String(A_DD)], parentExisting(fid('E')), 1200);
    expect(aDomainAt(moved, A_DD, 1500)).toBe('A 直轄領/末端/E');
    // E の直轄領は、E の土地から作ったものだけ。
    expect(featuresAt(moved, Y(1500)).filter((f) => isDirectDomainLeaf(f) && f.parentId === fid('E'))).toHaveLength(1);
    expect(aDomainAt(moved, A_DD, 2500)).not.toBe('居ない');
    expect(aDomainAt(moved, A_DD, 500)).toBe('A 直轄領/直轄領/A');
  });
});
