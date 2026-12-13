// 所属変更は、選んだ地物そのものを移す（`docs/ui-redesign/案/実装計画-2026-12-13-国を丸ごと移す.md` の段 S1）。
//
// 国（集約地物）を渡すと、国は残ったまま行き先の下に入り、州と直轄領は今までどおり国の下に並ぶ。提案
// （`affiliation/proposal.ts`）から確定の口（`createLiveAffiliationBinding`）まで通し、年ごとの姿とデータ整合性チェックで
// 固定する。材料は隣り合う 1 枚の面情報で、A は 0 年から集約地物（下位領域は X と「A 直轄領」）。

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../../domain/anchor';
import { createAnchorEntry } from '../../domain/anchor-series';
import { featuresWithDestination } from '../../domain/affiliation/candidates';
import { parentCreate, parentExisting, parentNone, type ParentDecision } from '../../domain/affiliation/decision';
import { MSG_AFFILIATION_CYCLE, MSG_AFFILIATION_SAME } from '../../domain/affiliation/messages';
import { gainingParentId } from '../../domain/affiliation/preview';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { createBasicAttributes, createColorInfo, withName } from '../../domain/attributes';
import { PROCESS_STATUS, createEditProposal, type ProcessResult } from '../../domain/consistency/index';
import { toAffiliationEditProposal } from '../../domain/editing/apply-proposal';
import { createAggregateFeature, createLeafFeature, isDirectDomainLeaf, isTopLevelByUser, withAggregateChildIds, withAttributes, type Feature } from '../../domain/feature';
import { createIdGeneratorState } from '../../domain/id-generator';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { propertyInherit } from '../../domain/merge/decision';
import { MERGE_STATUS, buildMergeProposal, toMergeEditProposal } from '../../domain/merge/index';
import { checkConsistency, type DomainProject, type FeatureHistory } from '../../domain/persistence/index';
import { collectRawIds } from '../../domain/promotion/materialize-over-time';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore } from '../../domain/vertex';
import { createLiveAffiliationBinding, createLiveEditBinding, createLiveMergeBinding, type DomainRoot } from '../consistency-binding';
import { featuresAt, recordedFeaturesAt, verticesAt } from '../live-lookup';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const Y = timePointYear;
const fid = asFeatureId;

// A（0..20, 0..10）、X（20..30, 0..10）、E（0..20, 20..30）、Z（20..30, 20..30）、W（40..50, 0..10）。
const V = (
  [
    ['a0', 0, 0], ['a1', 20, 0], ['a2', 20, 10], ['a3', 0, 10],
    ['x1', 30, 0], ['x2', 30, 10],
    ['e0', 0, 20], ['e1', 20, 20], ['e2', 20, 30], ['e3', 0, 30],
    ['z1', 30, 20], ['z2', 30, 30],
    ['w0', 40, 0], ['w1', 50, 0], ['w2', 50, 10], ['w3', 40, 10],
    ['u0', 0, -10], ['u1', 30, -10],
  ] as const
).map(([id, lon, lat]) => createVertex(asVertexId(id), { lon, lat }));
const leaf = (id: string, ring: readonly string[]): Feature =>
  createLeafFeature(fid(id), createBasicAttributes(id, 0, 0), COLOR, createShape([createTerritoryRing(asRingId(`r-${id}`), ring.map(asVertexId))]));
/** 地物 1 件の歴史（始まりの年ごとの姿）。 */
const historyOf = (records: readonly (readonly [year: number, feature: Feature])[]): FeatureHistory => ({
  featureId: records[0]![1].id,
  series: {
    entries: records.map(([year, f]) =>
      createAnchorEntry(createAnchor(asAnchorId(`a-${String(f.id)}-${String(year)}`), { features: [f], vertices: createVertexStore(V) }), Y(year)),
    ),
  },
});
const history = (f: Feature): FeatureHistory => historyOf([[0, f]]);
const withHistory = (root: DomainProject, added: FeatureHistory): DomainRoot => ({
  ...root,
  histories: [...root.histories.filter((h) => h.featureId !== added.featureId), added],
});
/** `id` の最後の歴史の錨を `year` で終わらせる。 */
const ended = (root: DomainProject, id: string, year: number): DomainRoot => ({
  ...root,
  histories: root.histories.map((h) =>
    h.featureId === fid(id)
      ? { ...h, series: { entries: h.series.entries.map((e, i, all) => (i === all.length - 1 ? { ...e, end: Y(year) } : e)) } }
      : h,
  ),
});
const START: DomainProject = {
  histories: [
    history(leaf('A', ['a0', 'a1', 'a2', 'a3'])),
    history(leaf('X', ['a1', 'x1', 'x2', 'a2'])),
    history(leaf('E', ['e0', 'e1', 'e2', 'e3'])),
    history(leaf('Z', ['e1', 'z1', 'z2', 'e2'])),
    history(leaf('W', ['w0', 'w1', 'w2', 'w3'])),
  ],
  settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
  baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
};

let seq = 0;

/** 選んだ地物を、そのまま提案から確定まで通す。断られたらその文を返す。 */
function tryMove(
  root: DomainProject,
  ids: readonly string[],
  decision: ParentDecision,
  year: number,
): { readonly state?: DomainRoot; readonly refused?: string } {
  const t = Y(year);
  const built = buildAffiliationProposalForTargets(
    featuresWithDestination(featuresAt(root, t), recordedFeaturesAt(root, t), gainingParentId(decision)),
    ids.map(fid),
    decision,
    {
    idState: createIdGeneratorState(0, 100 * (seq += 1)),
    now: () => 1,
    vertexStore: verticesAt(root, t),
    reservedIds: collectRawIds(root),
    },
  );
  if (built.status !== 'proposal') return { refused: built.message };
  const result: ProcessResult<DomainRoot> = createLiveAffiliationBinding({ getRoot: () => root }).startProcess(
    toAffiliationEditProposal(built.proposal, t),
  );
  if (result.status === PROCESS_STATUS.Committed) return { state: result.state };
  return { refused: 'message' in result ? String(result.message) : result.status };
}

function move(root: DomainProject, ids: readonly string[], decision: ParentDecision, year: number): DomainRoot {
  const r = tryMove(root, ids, decision, year);
  if (r.state === undefined) throw new Error(r.refused);
  return r.state;
}

function rename(root: DomainRoot, id: string, year: number, name: string): DomainRoot {
  const f = featuresAt(root, Y(year)).find((x) => x.id === fid(id))!;
  const result = createLiveEditBinding({ getRoot: () => root }).startProcess(
    createEditProposal(fid(id), Y(year), { feature: withAttributes(f, withName(f.attributes, name)), vertices: [] }),
  );
  if (result.status !== PROCESS_STATUS.Committed) throw new Error('改名が確定しない');
  return result.state;
}

const issues = (root: DomainProject): string[] =>
  checkConsistency(root, calendar).inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}`);

const idNamed = (root: DomainProject, name: string, year: number): string =>
  String(featuresAt(root, Y(year)).find((f) => f.attributes.name === name)!.id);

/** その年の木（「名前→上位領域の名前」。集約地物は名前の後ろに＊、直轄領の印のあるものは（直））。 */
function tree(root: DomainProject, year: number): string[] {
  const feats = featuresAt(root, Y(year));
  const nameOf = (f: Feature): string =>
    f.parentId === undefined ? '最上位' : (feats.find((g) => g.id === f.parentId)?.attributes.name ?? `?${String(f.parentId)}`);
  return feats
    .map((f) => `${f.attributes.name}${f.kind === 'aggregate' ? '＊' : ''}${isDirectDomainLeaf(f) ? '（直）' : ''}→${nameOf(f)}`)
    .sort();
}
/** 木のうち、名前が `names` のどれかの行。 */
const rows = (root: DomainProject, year: number, ...names: readonly string[]): string[] =>
  tree(root, year).filter((line) => names.includes(line.replace(/[＊（→].*$/, '')));

/** 地物の歴史の錨の始まりの年。 */
const anchorsOf = (root: DomainProject, id: string): number[] =>
  root.histories.find((h) => h.featureId === fid(id))!.series.entries.map((e) => (e.start as { year: number }).year);

// A は 0 年から集約地物（下位領域は X と「A 直轄領」）。
const S0 = move(START, ['X'], parentExisting(fid('A')), 0);
// E も 0 年から集約地物（下位領域は Z と「E 直轄領」）。
const S1 = move(S0, ['Z'], parentExisting(fid('E')), 0);

describe('国（集約地物）を渡すと、国が残ったまま行き先の下に入る', () => {
  it('1 枚の面 E の下へ: A は集約地物のまま E の下、X と「A 直轄領」は A の下。X の歴史の錨は増えない', () => {
    const s = move(S0, ['A'], parentExisting(fid('E')), 1000);
    expect(tree(s, 500)).toEqual(tree(S0, 500));
    expect(tree(s, 1500)).toEqual(
      ['A 直轄領（直）→A', 'A＊→E', 'E 直轄領（直）→E', 'E＊→最上位', 'W→最上位', 'X→A', 'Z→最上位'].sort(),
    );
    expect(issues(s)).toEqual([]);
    expect(anchorsOf(s, 'A')).toEqual([0, 1000]);
    expect(anchorsOf(s, 'X')).toEqual([0]);
    expect(anchorsOf(s, idNamed(S0, 'A 直轄領', 0))).toEqual([0]);
    // 直轄領の名前は、行き先ではなく A に付いて行く。
    const renamed = rename(rename(s, 'A', 2000, '新A'), 'E', 2500, '帝国');
    expect(rows(renamed, 3000, '新A 直轄領', '新A', '帝国 直轄領')).toEqual(
      ['新A 直轄領（直）→新A', '新A＊→帝国', '帝国 直轄領（直）→帝国'].sort(),
    );
    expect(issues(renamed)).toEqual([]);
  });

  it('集約地物 E の下へ、その後 A を最上位へ: A だけが動き、「利用者が最上位にした」印が付く', () => {
    const under = move(S1, ['A'], parentExisting(fid('E')), 1000);
    expect(rows(under, 1500, 'A', 'X', 'A 直轄領', 'Z', 'E')).toEqual(
      ['A 直轄領（直）→A', 'A＊→E', 'E＊→最上位', 'X→A', 'Z→E'].sort(),
    );
    expect(issues(under)).toEqual([]);
    const top = move(under, ['A'], parentNone, 2000);
    expect(rows(top, 1500, 'A')).toEqual(['A＊→E']);
    expect(rows(top, 2500, 'A', 'X', 'A 直轄領')).toEqual(['A 直轄領（直）→A', 'A＊→最上位', 'X→A'].sort());
    expect(isTopLevelByUser(featuresAt(top, Y(2500)).find((f) => f.id === fid('A'))!)).toBe(true);
    expect(issues(top)).toEqual([]);
  });

  it('A と W を、新しく作る上位領域「連邦」の下へ。続けて連邦ごと E の下へ', () => {
    const fed = move(S0, ['A', 'W'], parentCreate({ name: '連邦' }, parentNone), 500);
    expect(rows(fed, 800, 'A', 'W', 'X', '連邦')).toEqual(['A＊→連邦', 'W→連邦', 'X→A', '連邦＊→最上位'].sort());
    expect(issues(fed)).toEqual([]);
    const s = move(fed, [idNamed(fed, '連邦', 800)], parentExisting(fid('E')), 1000);
    expect(rows(s, 1500, 'A', 'W', 'X', '連邦', 'E')).toEqual(
      ['A＊→連邦', 'E＊→最上位', 'W→連邦', 'X→A', '連邦＊→E'].sort(),
    );
    expect(issues(s)).toEqual([]);
  });

  it('元の上位領域が A しか持たなければ、A を移した年から存在しない', () => {
    const fed = move(S0, ['A'], parentCreate({ name: '連合' }, parentNone), 500);
    const s = move(fed, ['A'], parentExisting(fid('E')), 1000);
    expect(rows(s, 800, '連合', 'A')).toEqual(['A＊→連合', '連合＊→最上位'].sort());
    expect(rows(s, 1500, '連合', 'A', 'X')).toEqual(['A＊→E', 'X→A']);
    expect(issues(s)).toEqual([]);
  });

  it('別の国の州も一緒に渡すと、A と州が並んで行き先の下に入る', () => {
    const s = move(S1, ['A', 'Z'], parentExisting(fid('W')), 1000);
    expect(rows(s, 1500, 'A', 'X', 'Z', 'E', 'W')).toEqual(['A＊→W', 'E＊→最上位', 'W＊→最上位', 'X→A', 'Z→W'].sort());
    expect(issues(s)).toEqual([]);
  });

  it('A の州も一緒に渡すと、州は A と一緒に移るので A の下のまま（順番を問わない）', () => {
    for (const ids of [['A', 'X'], ['X', 'A']]) {
      const s = move(S0, ids, parentExisting(fid('W')), 1000);
      expect(rows(s, 1500, 'A', 'X', 'A 直轄領')).toEqual(['A 直轄領（直）→A', 'A＊→W', 'X→A'].sort());
      expect(anchorsOf(s, 'X')).toEqual([0]);
      expect(issues(s)).toEqual([]);
    }
  });

  it('その年にその国の下に居る地物や、その国自身の下へは移せない', () => {
    expect(tryMove(S0, ['A'], parentExisting(fid('X')), 1000).refused).toBe(MSG_AFFILIATION_CYCLE);
    expect(tryMove(S0, ['A'], parentExisting(fid('A')), 1000).refused).toBe(MSG_AFFILIATION_SAME);
  });
});

describe('国を移した後の年: 州の出入りは記録どおりで、国は行き先の下のまま', () => {
  it('1500 年に X が Z の下へ、1700 年に W が A に加わる記録が先にあっても、A はずっと E の下', () => {
    let s = move(S0, ['X'], parentExisting(fid('Z')), 1500);
    s = move(s, ['W'], parentExisting(fid('A')), 1700);
    s = move(s, ['A'], parentExisting(fid('E')), 1000);
    expect(rows(s, 500, 'A', 'X', 'W')).toEqual(['A＊→最上位', 'W→最上位', 'X→A']);
    expect(rows(s, 1200, 'A', 'X', 'W', 'A 直轄領')).toEqual(['A 直轄領（直）→A', 'A＊→E', 'W→最上位', 'X→A'].sort());
    expect(rows(s, 1600, 'A', 'X', 'W', 'A 直轄領')).toEqual(['A 直轄領（直）→A', 'A＊→E', 'W→最上位', 'X→Z'].sort());
    expect(rows(s, 1800, 'A', 'X', 'W', 'A 直轄領')).toEqual(['A 直轄領（直）→A', 'A＊→E', 'W→A', 'X→Z'].sort());
    expect(issues(s)).toEqual([]);
  });

  it('1800 年に A を W の下へ移した記録があれば、1800 年からは W の下', () => {
    let s = move(S0, ['A'], parentExisting(fid('W')), 1800);
    s = move(s, ['A'], parentExisting(fid('E')), 1500);
    expect(rows(s, 1600, 'A', 'X')).toEqual(['A＊→E', 'X→A']);
    expect(rows(s, 1900, 'A', 'X')).toEqual(['A＊→W', 'X→A']);
    expect(issues(s)).toEqual([]);
  });
});

describe('後の年に行き先が国の下へ入る記録があるとき', () => {
  it('その年に国の歴史の錨があれば、そこで引き継ぎが止まる（その年からは記録どおり）', () => {
    const before = move(S0, ['E'], parentExisting(fid('A')), 2000);
    const s = move(before, ['A'], parentExisting(fid('E')), 1000);
    expect(rows(s, 1500, 'A', 'E', 'X')).toEqual(['A＊→E', 'E＊→最上位', 'X→A'].sort());
    expect(rows(s, 2500, 'A', 'E', 'X')).toEqual(['A＊→最上位', 'E→A', 'X→A'].sort());
    expect(issues(s)).toEqual([]);
  });

  /** 2000 年に E が、A の州 X の下へ入る。A の歴史の錨は 0 年の 1 本のまま（孫の出入りでは割れない）。 */
  const grandchild = (from: DomainProject): DomainRoot =>
    move(move(from, ['W'], parentExisting(fid('X')), 0), ['E'], parentExisting(fid('X')), 2000);

  it('その年に国の歴史の錨が無ければ、確定せずに年と名前を言う（行き先が集約地物）', () => {
    const before = grandchild(S1);
    expect(anchorsOf(before, 'A')).toEqual([0]);
    expect(tryMove(before, ['A'], parentExisting(fid('E')), 1000).refused).toBe(
      '2000年から「E」は「A」の下に入るので、「A」を「E」の下へは移せません。別の上位領域を選んでください。',
    );
  });

  it('行き先が 1 枚の面でも同じ理由を言う（直轄領を作れない断りより先に見る）', () => {
    expect(tryMove(grandchild(S0), ['A'], parentExisting(fid('E')), 1000).refused).toContain('2000年から「E」は「A」の下に入る');
  });

  it('新しく作る上位領域を E の下に置くときも、置き場の E で同じように断る', () => {
    expect(
      tryMove(grandchild(S1), ['A'], parentCreate({ name: '連邦' }, parentExisting(fid('E'))), 1000).refused,
    ).toContain('2000年から「E」は「A」の下に入る');
  });

  it('行き先が国の下へ入った後の年（別の国の下）や、国と関係の無い行き先は断らない', () => {
    const before = grandchild(S1);
    const s = move(before, ['A'], parentCreate({ name: '連邦' }, parentNone), 1000);
    expect(rows(s, 2500, 'A', 'X', 'E')).toEqual(['A＊→連邦', 'E＊→X', 'X＊→A'].sort());
    expect(issues(s)).toEqual([]);
  });
});

describe('すでに行き先の直下に居る地物は移さない', () => {
  const under = move(S1, ['A'], parentExisting(fid('E')), 1000);

  it('国: 理由を言って断り、歴史の錨は増えない', () => {
    expect(tryMove(under, ['A'], parentExisting(fid('E')), 1500).refused).toBe('「A」はすでに「E」の下位領域です。');
  });

  it('末端地物: 同じように断る', () => {
    expect(tryMove(under, ['Z'], parentExisting(fid('E')), 1500).refused).toBe('「Z」はすでに「E」の下位領域です。');
  });

  it('まだ行き先の下に居ない地物と一緒なら、その地物だけを移す', () => {
    const s = move(under, ['A', 'W'], parentExisting(fid('E')), 1500);
    expect(rows(s, 2000, 'A', 'W')).toEqual(['A＊→E', 'W→E']);
    expect(anchorsOf(s, 'A')).toEqual([0, 1000]);
    expect(anchorsOf(s, 'W')).toEqual([0, 1500]);
    expect(issues(s)).toEqual([]);
  });

  it('最上位へ: 利用者が最上位にした地物なら断り、印の無い最上位の地物なら印を付ける', () => {
    const marked = move(S0, ['W'], parentNone, 1000);
    expect(isTopLevelByUser(featuresAt(marked, Y(1000)).find((f) => f.id === fid('W'))!)).toBe(true);
    expect(tryMove(marked, ['W'], parentNone, 1500).refused).toBe('「W」はすでに最上位の地物です。');
  });
});

describe('行き先が 1 枚の面で、国の土地を含んでいるとき', () => {
  // U = A ∪ X ∪ 南の帯（A を集約地物にした後で U の歴史を足す）。
  const U_RING = ['u0', 'u1', 'x1', 'x2', 'a2', 'a3', 'a0'];
  const ringsOf = (root: DomainProject, name: string, year: number): readonly (readonly string[])[] => {
    const f = featuresAt(root, Y(year)).find((x) => x.attributes.name === name)!;
    return f.kind === 'leaf' ? f.shape.rings.map((r) => [...r.vertexIds].map(String).sort()) : [];
  };

  it('「U 直轄領」は U の形から国の土地（州と直轄領）を引いた残りになる', () => {
    const s = move(withHistory(S0, history(leaf('U', U_RING))), ['A'], parentExisting(fid('U')), 1000);
    expect(rows(s, 1500, 'A', 'X', 'A 直轄領', 'U', 'U 直轄領')).toEqual(
      ['A 直轄領（直）→A', 'A＊→U', 'U 直轄領（直）→U', 'U＊→最上位', 'X→A'].sort(),
    );
    expect(ringsOf(s, 'U 直轄領', 1500)).toEqual([['a0', 'a1', 'u0', 'u1', 'x1']]);
  });

  it('後の年に州の形が変わると、「U 直轄領」の形もその年から変わる。国の歴史の錨は増えない', () => {
    // X は 2000 年から南の帯の東の角（a1・u1・x1）まで広がる。
    const grown = withHistory(
      START,
      historyOf([[0, leaf('X', ['a1', 'x1', 'x2', 'a2'])], [2000, leaf('X', ['a1', 'u1', 'x1', 'x2', 'a2'])]]),
    );
    const before = withHistory(move(grown, ['X'], parentExisting(fid('A')), 0), history(leaf('U', U_RING)));
    const s = move(before, ['A'], parentExisting(fid('U')), 1000);
    expect(ringsOf(s, 'U 直轄領', 1500)).toEqual([['a0', 'a1', 'u0', 'u1', 'x1']]);
    expect(ringsOf(s, 'U 直轄領', 2500)).toEqual([['a0', 'a1', 'u0', 'u1']]);
    expect(anchorsOf(s, idNamed(s, 'U 直轄領', 1500))).toEqual([1000, 2000]);
    expect(anchorsOf(s, 'X')).toEqual([0, 2000]);
  });

  it('行き先が後の年にも 1 枚の面の記録を持っていれば、その年も集約地物と直轄領になる', () => {
    const e = leaf('E', ['e0', 'e1', 'e2', 'e3']);
    const s = move(
      withHistory(S0, historyOf([[0, e], [3000, withAttributes(e, withName(e.attributes, '新E'))]])),
      ['A'],
      parentExisting(fid('E')),
      1000,
    );
    expect(rows(s, 1500, 'A', 'E', 'E 直轄領')).toEqual(['A＊→E', 'E 直轄領（直）→E', 'E＊→最上位'].sort());
    expect(rows(s, 3500, 'A', '新E', '新E 直轄領')).toEqual(['A＊→新E', '新E 直轄領（直）→新E', '新E＊→最上位'].sort());
    expect(issues(s)).toEqual([]);
  });
});

describe('国が後の年に別の地物の下へ入る記録があり、その前の年に両方を合体する', () => {
  /** A と `other` を合体する（名前などは A から、最上位に置く）。 */
  const mergeWithA = (before: DomainProject, other: string, year: number): { readonly state: DomainRoot; readonly resultId: string } => {
    const t = Y(year);
    let n = 0;
    const ids = {
      nextFeatureId: () => fid(`m-${String((n += 1))}`),
      nextVertexId: () => asVertexId(`mv-${String((n += 1))}`),
      nextRingId: () => asRingId(`mr-${String((n += 1))}`),
    };
    const built = buildMergeProposal({
      features: featuresAt(before, t),
      vertices: verticesAt(before, t),
      targetIds: [fid('A'), fid(other)],
      parentDecision: parentNone,
      propertyDecision: propertyInherit(fid('A')),
      ids,
    });
    if (built.status !== MERGE_STATUS.Proposal) throw new Error('合体の提案が断られた');
    const result = createLiveMergeBinding({ getRoot: () => before, ...ids }).startProcess(toMergeEditProposal(built.proposal, t));
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(`合体が確定しない: ${result.status}`);
    return { state: result.state, resultId: String(built.proposal.resultFeatureId) };
  };

  it('末端地物と合体すると、残った末端地物の後の年の下位領域の一覧から、消えた国が外れる', () => {
    // 1500 年から A は W の下（W はその年から集約地物）。
    const { state, resultId } = mergeWithA(move(S0, ['A'], parentExisting(fid('W')), 1500), 'W', 1000);
    expect(issues(state)).toEqual([]);
    const later = state.histories.find((h) => h.featureId === fid('W'))!.series.entries.at(-1)!;
    const w = later.anchor.snapshot.features.find((f) => f.id === fid('W'))!;
    expect(String(w.parentId)).toBe(resultId);
    expect(w.kind === 'aggregate' ? w.childIds.map(String) : null).not.toContain('A');
  });

  it('国と合体すると、後の年に A だけを抱えて戻るはずだった国は戻らない', () => {
    // E は 1200 年まで（下位領域 Z・「E 直轄領」も）で、1500 年に A を抱えて戻る。
    const e = featuresAt(S1, Y(0)).find((f) => f.id === fid('E'))!;
    let before: DomainProject = S1;
    for (const id of ['E', 'Z', idNamed(S1, 'E 直轄領', 0)]) before = ended(before, id, 1200);
    const own = before.histories.find((h) => h.featureId === fid('E'))!;
    const back = e.kind === 'aggregate' ? withAggregateChildIds(e, []) : e;
    before = withHistory(before, {
      ...own,
      series: { entries: [...own.series.entries, ...historyOf([[1500, back]]).series.entries] },
    });
    before = move(before, ['A'], parentExisting(fid('E')), 1500);
    expect(rows(before, 1600, 'A', 'E')).toEqual(['A＊→E', 'E＊→最上位'].sort());
    expect(issues(before)).toEqual([]);
    const { state } = mergeWithA(before, 'E', 1000);
    expect(issues(state)).toEqual([]);
    expect(anchorsOf(state, 'E')).toEqual([0]);
  });
});

describe('下位領域が途中で終わる国', () => {
  const domainOfA = idNamed(S0, 'A 直轄領', 0);
  /** 2000 年に X と「A 直轄領」が終わる。 */
  const emptied = ended(ended(S0, 'X', 2000), domainOfA, 2000);

  it('国が後の年に 1 枚の面として続くなら、その年の記録も行き先の下になる', () => {
    const own = emptied.histories.find((h) => h.featureId === fid('A'))!;
    const before = withHistory(emptied, {
      featureId: own.featureId,
      series: { entries: [...own.series.entries, ...historyOf([[2000, leaf('A', ['a0', 'a1', 'a2', 'a3'])]]).series.entries] },
    });
    expect(issues(before)).toEqual([]);
    const s = move(before, ['A'], parentExisting(fid('E')), 1000);
    expect(rows(s, 1500, 'A', 'X')).toEqual(['A＊→E', 'X→A']);
    expect(rows(s, 2500, 'A', 'E')).toEqual(['A→E', 'E＊→最上位'].sort());
    expect(issues(s)).toEqual([]);
  });

  it('その年に存在しない集約地物 R の下へ移すと、R は国が存在する年だけ存在する', () => {
    const absent = createAggregateFeature(fid('R'), createBasicAttributes('R', 0, 0), COLOR, []);
    const before = withHistory(ended(emptied, 'A', 2000), history(absent));
    expect(rows(before, 1500, 'R')).toEqual([]);
    const s = move(before, ['A'], parentExisting(fid('R')), 1000);
    expect(rows(s, 500, 'A', 'R')).toEqual(['A＊→最上位']);
    expect(rows(s, 1500, 'A', 'X', 'R')).toEqual(['A＊→R', 'R＊→最上位', 'X→A'].sort());
    expect(rows(s, 2500, 'A', 'X', 'R')).toEqual([]);
  });
});
