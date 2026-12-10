// F7（バグ狩り hunt6a）— 集約地物の下位領域を分割・穴あけすると、新しく生まれた地物が上位領域の下位領域の
// 一覧（`childIds`）に載らなかった。新しい地物は元の地物の上位領域を指す（`parentId` を写す。FR-44）のに、上位領域の
// 側の一覧は書き換えなかったので、読み込みの検査が child-parent-mismatch と言い、開き直すと修復を聞かれた。
//
// 画面と同じ確定の束ね（分割は `createLiveKnifeBinding`、穴あけは `createLiveDrillBinding`、所属変更は
// `createLiveAffiliationBinding`）で確定し、次を見る:
//   - 確定のあと、読み込みの検査（`checkConsistency`）が何も言わない。
//   - 新しい地物が、その年の上位領域の下位領域の一覧の末尾に載る（前からの一覧の順は変えない）。
//   - 取り消しで保存形式の文字列が確定の前と一致し、やり直しで確定の直後と一致する。
//   - 保存 → 開き直しの後も検査が何も言わず、年ごとの姿が同じ。
// 対照: 上位領域の無い面を分割しても、前から検査は何も言わない。

import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../../domain/anchor-series';
import { parentExisting, type ParentDecision } from '../../domain/affiliation/decision';
import { planAffiliationTargets } from '../../domain/affiliation/preview';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { createCoordinate } from '../../domain/coordinate';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { drillRegion, toEditProposal as toDrillEditProposal } from '../../domain/drill/index';
import { toAffiliationEditProposal } from '../../domain/editing/apply-proposal';
import { FEATURE_KIND, type Feature, type LeafFeature } from '../../domain/feature';
import { createGeoParams } from '../../domain/geo/geo-params';
import { createIdGeneratorState } from '../../domain/id-generator';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../../domain/ids';
import { createOpenKnifeLine } from '../../domain/knife/knife-line';
import { assembleSplitProposal, createInheritanceChoiceAt, toEditProposal } from '../../domain/knife/proposal';
import { executeSplit } from '../../domain/knife/split-geometry';
import {
  checkConsistency,
  manifestToProject,
  parseManifest,
  PARSE_OUTCOME,
  serialize,
  type DomainProject,
  type FeatureHistory,
} from '../../domain/persistence/index';
import { collectRawIds } from '../../domain/promotion/materialize-over-time';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import type { Vertex } from '../../domain/vertex';

import {
  createLiveAffiliationBinding,
  createLiveDrillBinding,
  createLiveKnifeBinding,
} from '../consistency-binding';
import { featuresAt, verticesAt } from '../live-lookup';

const calendar = getCalendar('gregorian');
const Y = timePointYear;
const PIECE_COLOR = createColorInfo(true, '#111111', '#222222', '#333333');

// --- 世界を組む部品 ---------------------------------------------------------------------------

type Rec = readonly [number, number | null, readonly Feature[], readonly Vertex[]];

/** 持ち主 `id` の系列。錨は `[開始年, 終わり, 地物, 頂点]` の並び。 */
function hist(id: string, records: readonly Rec[]): FeatureHistory {
  return {
    featureId: fid(id),
    series: {
      entries: records.map(([start, end, features, vertices]) =>
        createAnchorEntry(anchorOf(`anc-${id}-${String(start)}`, features, vertices), Y(start), end === null ? null : Y(end)),
      ),
    },
  };
}

function project(histories: readonly FeatureHistory[]): DomainProject {
  return {
    histories,
    settings: { calendarId: 'gregorian', geo: createGeoParams(40000, 0.0034), gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
}

/** 最上位の面 A〜F（10 度角の 3 × 2 枚）。どれも 0 年から自分の系列を持つ。 */
function flat(): DomainProject {
  return project(
    ['A', 'B', 'C', 'D', 'E', 'F'].map((id, i) => {
      const t = leafTile(id, (i % 3) * 10, Math.floor(i / 3) * 10, 10, 10);
      return hist(id, [[0, null, [t.feature], t.vertices]]);
    }),
  );
}

/** 国 P（州 A・B）。州は国の錨の中に書かれている（実データの形）。 */
function countryWithResidentStates(): DomainProject {
  const a = leafTile('A', 0, 0, 10, 10, 'P');
  const b = leafTile('B', 10, 0, 10, 10, 'P');
  return project([hist('P', [[0, null, [aggregate('P', ['A', 'B']), a.feature, b.feature], [...a.vertices, ...b.vertices]]])]);
}

// --- 見る部品 ---------------------------------------------------------------------------------

function incons(root: DomainProject): string[] {
  return checkConsistency(root, calendar).inconsistencies.map(
    (i) =>
      `${i.detail}:${i.featureIds.map(String).join(',')}@${
        i.atTime === undefined || i.atTime === null ? '-' : String((i.atTime as { year: number }).year)
      }`,
  );
}

function featureAt(root: DomainProject, id: string, year: number): Feature | undefined {
  return featuresAt(root, Y(year)).find((f) => f.id === fid(id));
}

/** その年の集約地物 `id` の下位領域の一覧（集約地物でなければ undefined）。 */
function childrenOf(root: DomainProject, id: string, year: number): string[] | undefined {
  const f = featureAt(root, id, year);
  return f?.kind === FEATURE_KIND.Aggregate ? f.childIds.map(String) : undefined;
}

/** その年の姿を 1 行で（`id<親`、集約地物は `id[子]`、直轄領は `(dd)`）。 */
function pic(root: DomainProject, year: number): string {
  return featuresAt(root, Y(year))
    .map((f) => {
      const p = f.parentId === undefined ? '' : `<${String(f.parentId)}`;
      const c = f.kind === FEATURE_KIND.Aggregate ? `[${f.childIds.map(String).join(',')}]` : '';
      const dd = f.kind === FEATURE_KIND.Leaf && f.directDomain === true ? '(dd)' : '';
      return `${String(f.id)}${c}${p}${dd}`;
    })
    .sort()
    .join(' ');
}

function reopen(root: DomainProject): DomainProject {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(`parse: ${parsed.outcome}`);
  return manifestToProject(parsed.manifest);
}

const text = (root: DomainProject): string => JSON.stringify(serialize(root));

interface Done {
  readonly before: DomainProject;
  readonly state: DomainProject;
  readonly undo: DomainProject;
  readonly redo: DomainProject;
  readonly createdIds: readonly FeatureId[];
}

/** 確定の後の共通の確かめ（検査・取り消し・やり直し・開き直し）。 */
function expectSettled(done: Done, years: readonly number[]): void {
  expect(incons(done.state)).toEqual([]);
  expect(text(done.undo)).toBe(text(done.before));
  expect(text(done.redo)).toBe(text(done.state));
  const re = reopen(done.state);
  expect(incons(re)).toEqual([]);
  for (const y of years) expect(pic(re, y)).toBe(pic(done.state, y));
}

// --- 操作（画面と同じ提案 → 本物の束ね） ----------------------------------------------------------

let seq = 0;
const nextPrefix = (): string => `s${String((seq += 1))}`;

/**
 * 面 `id` を、`year` 年に縦の線 x = lon で分割する（最初の片が元の地物を継ぐ）。競合解決のダイアログが出たら、
 * `resolveForPiece` が真のとき、全部の組で新しい地物を優先して解く（元の地物を調整する）。
 */
function split(root: DomainProject, id: string, year: number, lon: number, resolveForPiece = false): Done {
  const t = Y(year);
  const feature = featuresAt(root, t).find((f) => f.id === fid(id));
  if (feature === undefined || feature.kind !== FEATURE_KIND.Leaf) throw new Error(`not-leaf ${id}`);
  const store = verticesAt(root, t);
  const result = executeSplit(feature, store, createOpenKnifeLine([createCoordinate(lon, -80), createCoordinate(lon, 80)]));
  if (result === undefined) throw new Error('cannot-split');
  const p = nextPrefix();
  let n = 0;
  const ids = {
    nextFeatureId: () => asFeatureId(`${p}K${String((n += 1))}`),
    nextVertexId: () => asVertexId(`${p}kv${String((n += 1))}`),
    nextRingId: () => asRingId(`${p}kr${String((n += 1))}`),
  };
  const proposal = assembleSplitProposal({
    target: feature,
    store: store.byId,
    result,
    choice: createInheritanceChoiceAt(0),
    nonInherited: { attributes: createBasicAttributes(`${p}片`, year, year), color: PIECE_COLOR },
    ids,
  });
  const createdIds = proposal.newFeatures.map((f) => f.id);
  const edit = toEditProposal(proposal, t);
  const binding = createLiveKnifeBinding({ getRoot: () => root, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId });
  let res = binding.startProcess(edit);
  if (resolveForPiece) {
    if (res.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`競合解決のダイアログが出ない: ${res.status}`);
    const piece = createdIds[0]!;
    res = binding.applyResolutionsFor(edit)(
      res.conflicts.map((c) => ({
        conflictId: c.id,
        priorityFeatureId: piece,
        adjustFeatureId: c.a.featureId === piece ? c.b.featureId : c.a.featureId,
      })),
    );
  }
  if (res.status !== PROCESS_STATUS.Committed) throw new Error(`process:${res.status}:${JSON.stringify(res).slice(0, 600)}`);
  const undo = res.command.undo(res.state).state;
  const redo = res.command.redo(undo).state;
  return { before: root, state: res.state, undo, redo, createdIds };
}

/** 面 `id` の中に、`year` 年に三角の穴をあける（[x0, x0+6] × [y0, y0+6] の中）。 */
function drill(root: DomainProject, id: string, year: number, x0: number, y0: number): Done {
  const t = Y(year);
  const target = featuresAt(root, t).find((f) => f.id === fid(id));
  if (target === undefined || target.kind !== FEATURE_KIND.Leaf) throw new Error(`not-leaf ${id}`);
  const p = nextPrefix();
  let n = 0;
  const ids = {
    nextFeatureId: () => asFeatureId(`${p}D${String((n += 1))}`),
    nextVertexId: () => asVertexId(`${p}dv${String((n += 1))}`),
    nextRingId: () => asRingId(`${p}dr${String((n += 1))}`),
  };
  const drilled = drillRegion({
    target: target as LeafFeature,
    store: verticesAt(root, t),
    region: [createCoordinate(x0, y0), createCoordinate(x0 + 6, y0), createCoordinate(x0 + 3, y0 + 6)],
    editBaseTime: t,
    newProperties: { attributes: createBasicAttributes(`${p}穴`, year, year), color: PIECE_COLOR },
    ids,
  });
  if (drilled.status !== 'drilled') throw new Error(`drill:${drilled.status}`);
  const res = createLiveDrillBinding({ getRoot: () => root, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId }).startProcess(
    toDrillEditProposal(drilled.proposal, drilled.anchorTime),
  );
  if (res.status !== PROCESS_STATUS.Committed) throw new Error(`process:${res.status}`);
  const undo = res.command.undo(res.state).state;
  const redo = res.command.redo(undo).state;
  return { before: root, state: res.state, undo, redo, createdIds: [drilled.newFeatureId] };
}

/** 所属変更（画面と同じく対象を末端へ畳む）。 */
function reparent(root: DomainProject, year: number, targets: readonly string[], decision: ParentDecision): DomainProject {
  const t = Y(year);
  const features = featuresAt(root, t);
  const plan = planAffiliationTargets(features, targets.map(fid));
  const r = buildAffiliationProposalForTargets(features, plan.leafIds, decision, {
    idState: createIdGeneratorState(),
    now: () => 0,
    reservedIds: collectRawIds(root),
    vertexStore: verticesAt(root, t),
  });
  if (r.status !== 'proposal') throw new Error(`proposal:${r.status}`);
  const p = nextPrefix();
  let n = 0;
  const res = createLiveAffiliationBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`${p}v${String((n += 1))}`),
    nextRingId: () => asRingId(`${p}r${String((n += 1))}`),
  }).startProcess(toAffiliationEditProposal(r.proposal, t));
  if (res.status !== PROCESS_STATUS.Committed) throw new Error(`process:${res.status}`);
  return res.state;
}

/** その年の直轄領の id（1 つ目）。 */
function directDomainAt(root: DomainProject, year: number): string {
  const dd = featuresAt(root, Y(year)).find((f) => f.kind === FEATURE_KIND.Leaf && f.directDomain === true);
  if (dd === undefined) throw new Error('no direct domain');
  return String(dd.id);
}

// --- 単体 -------------------------------------------------------------------------------------

describe('分割で生まれた地物は、上位領域の下位領域の一覧に載る（F7）', () => {
  it('対照: 上位領域の無い面を分割しても、データ整合性チェックは何も言わない', () => {
    const done = split(flat(), 'A', 2000, 5);
    expectSettled(done, [0, 2000]);
    expect(featureAt(done.state, String(done.createdIds[0]), 2000)?.parentId).toBeUndefined();
  });

  it('国 P（州 A・B が国の錨の中に書かれている）で州 A を分割すると、P の下位領域の一覧の末尾に新しい地物が載る', () => {
    const done = split(countryWithResidentStates(), 'A', 2000, 5);
    const piece = String(done.createdIds[0]);
    expect(featureAt(done.state, piece, 2000)?.parentId).toBe(fid('P'));
    expect(childrenOf(done.state, 'P', 2000)).toEqual(['A', 'B', piece]);
    // 分割より前の年は、前の一覧のまま。
    expect(childrenOf(done.state, 'P', 1000)).toEqual(['A', 'B']);
    expectSettled(done, [1000, 2000]);
  });

  it('所属変更で作った国（州が自分の錨を持つ）で州を分割すると、国の下位領域の一覧に載る', () => {
    const s = reparent(flat(), 1500, ['A'], parentExisting(fid('B')));
    const dd = directDomainAt(s, 1500);
    expect(childrenOf(s, 'B', 1500)).toEqual(['A', dd]);
    const done = split(s, 'A', 2000, 5);
    const piece = String(done.createdIds[0]);
    expect(childrenOf(done.state, 'B', 2000)).toEqual(['A', dd, piece]);
    expect(childrenOf(done.state, 'B', 1500)).toEqual(['A', dd]);
    expectSettled(done, [1500, 2000]);
  });

  it('所属変更で作った国の直轄領を分割すると、国の下位領域の一覧に載る（新しい地物は直轄領にならない）', () => {
    const s = reparent(flat(), 1500, ['A'], parentExisting(fid('B')));
    const dd = directDomainAt(s, 1500);
    const done = split(s, dd, 2000, 15);
    const piece = String(done.createdIds[0]);
    expect(childrenOf(done.state, 'B', 2000)).toEqual(['A', dd, piece]);
    const pieceFeature = featureAt(done.state, piece, 2000);
    expect(pieceFeature?.kind === FEATURE_KIND.Leaf && pieceFeature.directDomain === true).toBe(false);
    expectSettled(done, [1500, 2000]);
  });

  it('上位領域に後の年の錨があるとき、後の年の下位領域の一覧にも新しい地物が載る', () => {
    let s = reparent(flat(), 1500, ['A'], parentExisting(fid('B')));
    s = reparent(s, 3000, ['C'], parentExisting(fid('B')));
    const dd = directDomainAt(s, 1500);
    const later = childrenOf(s, 'B', 3000) ?? [];
    expect([...later].sort()).toEqual(['A', 'C', dd].sort());
    const done = split(s, 'A', 2000, 5);
    const piece = String(done.createdIds[0]);
    expect(childrenOf(done.state, 'B', 2000)).toEqual(['A', dd, piece]);
    expect(childrenOf(done.state, 'B', 3000)).toEqual([...later, piece]);
    expectSettled(done, [1500, 2000, 3000]);
  });

  // 次の 2 本: 元の州が後の年に国の下に居ない。新しい地物は終わりが無く、その年も国を指し続ける（元の州に付いて
  // 行かない。片が元の地物の終わりで終わらない B77 の隣の課題で、この直しでは変えない）。下位領域の一覧は所属の
  // 写しなので、その年の国の一覧にも新しい地物が載る（載せないと、その年に同じ食い違いが残る）。
  it('国の錨の中の州が後の年に終わっても、新しい地物はその年も国の下位領域の一覧に載る', () => {
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const b = leafTile('B', 10, 0, 10, 10, 'P');
    const root = project([
      hist('P', [
        [0, null, [aggregate('P', ['A', 'B']), a.feature, b.feature], [...a.vertices, ...b.vertices]],
        [3000, null, [aggregate('P', ['B']), b.feature], b.vertices],
      ]),
    ]);
    expect(incons(root)).toEqual([]);
    const done = split(root, 'A', 2000, 5);
    const piece = String(done.createdIds[0]);
    expect(childrenOf(done.state, 'P', 2000)).toEqual(['A', 'B', piece]);
    expect(featureAt(done.state, 'A', 3000)).toBeUndefined();
    expect(featureAt(done.state, piece, 3000)?.parentId).toBe(fid('P'));
    expect(childrenOf(done.state, 'P', 3000)).toEqual(['B', piece]);
    expectSettled(done, [2000, 3000]);
  });

  it('国の錨の中の州が後の年に別の上位領域の下へ移っても、新しい地物はその年も元の国の下位領域の一覧に載る', () => {
    // 3000 年から、A は右半分の形で Q の下に居る（左半分の新しい地物と重ならない形にしておく）。
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const b = leafTile('B', 10, 0, 10, 10, 'P');
    // 頂点は別の id で持つ（同じ id を別の位置に置くと、新しい地物が使い回した頂点が 3000 年に動いてしまう）。
    const right = leafTile('A-right', 5, 0, 5, 10, 'Q');
    const aRight = { feature: { ...right.feature, id: fid('A') }, vertices: right.vertices };
    const root = project([
      hist('P', [
        [0, null, [aggregate('P', ['A', 'B']), a.feature, b.feature], [...a.vertices, ...b.vertices]],
        [3000, null, [aggregate('P', ['B']), b.feature], b.vertices],
      ]),
      hist('Q', [[3000, null, [aggregate('Q', ['A']), aRight.feature], aRight.vertices]]),
    ]);
    expect(incons(root)).toEqual([]);
    const done = split(root, 'A', 2000, 5);
    const piece = String(done.createdIds[0]);
    expect(childrenOf(done.state, 'P', 2000)).toEqual(['A', 'B', piece]);
    expect(featureAt(done.state, 'A', 3000)?.parentId).toBe(fid('Q'));
    expect(childrenOf(done.state, 'Q', 3000)).toEqual(['A']);
    expect(featureAt(done.state, piece, 3000)?.parentId).toBe(fid('P'));
    expect(childrenOf(done.state, 'P', 3000)).toEqual(['B', piece]);
    expectSettled(done, [2000, 3000]);
  });

  it('国の 2 つの錨に州が書かれていて分割で競合解決のダイアログが出ても、新しい地物を優先して解けば国の下位領域の一覧に載る', () => {
    // 国 P は 0 年と 3000 年に錨を持ち、どちらにも州 A・B が書かれている（実データの形）。2000 年に A を分割すると、
    // A は 3000 年から分割前の形に戻るので新しい地物と重なり、ダイアログが出る。新しい地物を優先して解く。
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const b = leafTile('B', 10, 0, 10, 10, 'P');
    const record = [aggregate('P', ['A', 'B']), a.feature, b.feature];
    const root = project([
      hist('P', [
        [0, null, record, [...a.vertices, ...b.vertices]],
        [3000, null, record, [...a.vertices, ...b.vertices]],
      ]),
    ]);
    expect(incons(root)).toEqual([]);
    const done = split(root, 'A', 2000, 5, true);
    const piece = String(done.createdIds[0]);
    expect(childrenOf(done.state, 'P', 2000)).toEqual(['A', 'B', piece]);
    expect(childrenOf(done.state, 'P', 3000)).toEqual(['A', 'B', piece]);
    expect(featureAt(done.state, 'A', 3000)?.parentId).toBe(fid('P'));
    expectSettled(done, [1000, 2000, 3000]);
  });

  it('入れ子（連合 U ＞ 国 P ＞ 州 A。どれも U の錨の中）で州 A を分割すると、P の下位領域の一覧だけが変わる', () => {
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const b = leafTile('B', 10, 0, 10, 10, 'P');
    const c = leafTile('C', 20, 0, 10, 10, 'U');
    const root = project([
      hist('U', [
        [
          0,
          null,
          [aggregate('U', ['P', 'C']), aggregate('P', ['A', 'B'], 'U'), a.feature, b.feature, c.feature],
          [...a.vertices, ...b.vertices, ...c.vertices],
        ],
      ]),
    ]);
    expect(incons(root)).toEqual([]);
    const done = split(root, 'A', 2000, 5);
    const piece = String(done.createdIds[0]);
    expect(childrenOf(done.state, 'U', 2000)).toEqual(['P', 'C']);
    expect(childrenOf(done.state, 'P', 2000)).toEqual(['A', 'B', piece]);
    expect(featureAt(done.state, 'P', 2000)?.parentId).toBe(fid('U'));
    expect(childrenOf(done.state, 'U', 1000)).toEqual(['P', 'C']);
    expect(childrenOf(done.state, 'P', 1000)).toEqual(['A', 'B']);
    expectSettled(done, [1000, 2000]);
  });

  it('上位領域が州と一緒に後の年に終わるとき、新しい地物はその年から最上位になる', () => {
    // 国 P とその錨の中の州 A・B が 2500 年で終わる。新しい地物は終わらない（B77）ので、2500 年から最上位。
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const b = leafTile('B', 10, 0, 10, 10, 'P');
    const root = project([
      hist('P', [[0, 2500, [aggregate('P', ['A', 'B']), a.feature, b.feature], [...a.vertices, ...b.vertices]]]),
    ]);
    expect(incons(root)).toEqual([]);
    const done = split(root, 'A', 2000, 5);
    const piece = String(done.createdIds[0]);
    expect(childrenOf(done.state, 'P', 2000)).toEqual(['A', 'B', piece]);
    expect(featureAt(done.state, 'P', 2500)).toBeUndefined();
    expect(featureAt(done.state, piece, 2500)?.parentId).toBeUndefined();
    expectSettled(done, [2000, 2500]);
  });
});

describe('穴あけで生まれた地物は、上位領域の下位領域の一覧に載る（F7）', () => {
  it('国 P（州 A・B が国の錨の中）で州 A の中に穴をあけると、P の下位領域の一覧の末尾に載る', () => {
    const done = drill(countryWithResidentStates(), 'A', 2000, 2, 2);
    const hole = String(done.createdIds[0]);
    expect(featureAt(done.state, hole, 2000)?.parentId).toBe(fid('P'));
    expect(childrenOf(done.state, 'P', 2000)).toEqual(['A', 'B', hole]);
    expect(childrenOf(done.state, 'P', 1000)).toEqual(['A', 'B']);
    expectSettled(done, [1000, 2000]);
  });

  it('所属変更で作った国（州が自分の錨を持つ）で州の中に穴をあけると、国の下位領域の一覧に載る', () => {
    const s = reparent(flat(), 1500, ['A'], parentExisting(fid('B')));
    const dd = directDomainAt(s, 1500);
    const done = drill(s, 'A', 2000, 2, 2);
    const hole = String(done.createdIds[0]);
    expect(childrenOf(done.state, 'B', 2000)).toEqual(['A', dd, hole]);
    expectSettled(done, [1500, 2000]);
  });
});
