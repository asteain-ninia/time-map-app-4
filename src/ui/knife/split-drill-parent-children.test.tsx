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
//
// 後半は B77（分割・穴あけで新しくできた地物は、元の地物の終了年を継がない）。同じ確定の束ねと確かめ方を使う。

import { describe, expect, it } from 'vitest';

import { createAnchorEntry, resolveAt } from '../../domain/anchor-series';
import { parentExisting, type ParentDecision } from '../../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { createCoordinate, type WorldCoordinate } from '../../domain/coordinate';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { msgNewFeatureStaysDirectDomain } from '../../domain/affiliation/messages';
import { drillRegion, toEditProposal as toDrillEditProposal } from '../../domain/drill/index';
import { MSG_DRILL_OPERATION_NAME } from '../../domain/drill/messages';
import { MSG_SPLIT_OPERATION_NAME } from '../../domain/knife/messages';
import { toAffiliationEditProposal } from '../../domain/editing/apply-affiliation-proposal';
import { createLeafFeature, FEATURE_KIND, referencedVertexIds, type Feature, type LeafFeature } from '../../domain/feature';
import { effectiveParentId } from '../../domain/hierarchy/effective-parent';
import { existenceIndexOf, existenceIntervals } from '../../domain/hierarchy/existence';
import { createIdGeneratorState } from '../../domain/id-generator';
import { asFeatureId, asRingId, asVertexId, type AnchorId, type FeatureId } from '../../domain/ids';
import { createClosedKnifeLine, createOpenKnifeLine } from '../../domain/knife/knife-line';
import { assembleSplitProposal, createInheritanceChoiceAt, toEditProposal } from '../../domain/knife/proposal';
import { checkSplittable, executeSplit, SPLIT_CHECK_STATUS } from '../../domain/knife/split-geometry';
import {
  checkConsistency,
  manifestToProject,
  parseManifest,
  PARSE_OUTCOME,
  serialize,
  type DomainProject,
  type FeatureHistory,
} from '../../domain/persistence/index';
import { checkBeforeSave } from '../../domain/persistence/pre-save';
import { collectRawIds } from '../../domain/promotion/materialize-over-time';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, type Vertex } from '../../domain/vertex';

import { createLiveAffiliationBinding, createLiveDrillBinding, createLiveKnifeBinding } from '../consistency-binding';
import { createAnchorIntervalCommandForRoot } from '../consistency-interval-binding';
import { featuresAt, verticesAt } from '../live-lookup';
import { buildEndHereIntent, buildSetEndIntent, type AnchorIntervalEditIntent } from '../property/index';
import { applyToEnd } from '../../test-support/apply-to-end';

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
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
}

/** 最上位の面 A〜F（10 度角の 3 × 2 枚。隣と角の頂点を共有する）。どれも 0 年から自分の系列を持つ。 */
function flat(): DomainProject {
  const tiles: ReturnType<typeof leafTile>[] = [];
  return project(
    ['A', 'B', 'C', 'D', 'E', 'F'].map((id, i) => {
      const t = leafTile(id, (i % 3) * 10, Math.floor(i / 3) * 10, 10, 10, undefined, tiles);
      tiles.push(t);
      return hist(id, [[0, null, [t.feature], t.vertices]]);
    }),
  );
}

/** 国 P（州 A・B）。どれも 0 年から自分の歴史の錨を持つ（開いた後の形）。 */
function countryWithStates(): DomainProject {
  const a = leafTile('A', 0, 0, 10, 10, 'P');
  const b = leafTile('B', 10, 0, 10, 10, 'P', [a]);
  return project([
    hist('P', [[0, null, [aggregate('P', ['A', 'B'])], []]]),
    hist('A', [[0, null, [a.feature], a.vertices]]),
    hist('B', [[0, null, [b.feature], b.vertices]]),
  ]);
}

// --- 見る部品 ---------------------------------------------------------------------------------

function incons(root: DomainProject): string[] {
  return checkConsistency(root, calendar)
    .inconsistencies.map(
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
  expect(checkBeforeSave(done.state, calendar)).toEqual([]);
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
    res = applyToEnd(binding, edit)(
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

/**
 * 面 `id` の中に、`year` 年に三角の穴をあける（[x0, x0+6] × [y0, y0+6] の中）。競合解決のダイアログが出たら、
 * `resolveForNew` が真のとき、全部の組で新しい地物を優先して解く（元の地物を調整する）。
 */
function drill(root: DomainProject, id: string, year: number, x0: number, y0: number, resolveForNew = false): Done {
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
  const edit = toDrillEditProposal(drilled.proposal, drilled.anchorTime);
  const binding = createLiveDrillBinding({ getRoot: () => root, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId });
  let res = binding.startProcess(edit);
  if (resolveForNew) {
    if (res.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`競合解決のダイアログが出ない: ${res.status}`);
    const made = drilled.newFeatureId;
    res = applyToEnd(binding, edit)(
      res.conflicts.map((c) => ({
        conflictId: c.id,
        priorityFeatureId: made,
        adjustFeatureId: c.a.featureId === made ? c.b.featureId : c.a.featureId,
      })),
    );
  }
  if (res.status !== PROCESS_STATUS.Committed) throw new Error(`process:${res.status}:${JSON.stringify(res).slice(0, 600)}`);
  const undo = res.command.undo(res.state).state;
  const redo = res.command.redo(undo).state;
  return { before: root, state: res.state, undo, redo, createdIds: [drilled.newFeatureId] };
}

/** 所属変更（画面と同じく対象を末端へ畳む）。 */
function reparent(root: DomainProject, year: number, targets: readonly string[], decision: ParentDecision): DomainProject {
  const t = Y(year);
  const features = featuresAt(root, t);
  const r = buildAffiliationProposalForTargets(features, targets.map(fid), decision, {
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

  it('国 P（州 A・B）で州 A を分割すると、P の下位領域の一覧の末尾に新しい地物が載る', () => {
    const done = split(countryWithStates(), 'A', 2000, 5);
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

  // 元の州が後の年に国の下に居なくなる形のうち、州が終わる形は下の B77 の単体が見る（新しい地物は終わらず、
  // 国の一覧に残る）。州が別の上位領域の下で続く形でも、新しい地物は元の国を指し続ける（元の州に付いて
  // 行かない）。下位領域の一覧は所属の写しなので、その年の国の一覧にも新しい地物が載る。
  it('州が後の年に別の上位領域の下へ移っても、新しい地物はその年も元の国の下位領域の一覧に載る', () => {
    // 3000 年から、A は右半分の形で Q の下に居る（左半分の新しい地物と重ならない形にしておく）。
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const b = leafTile('B', 10, 0, 10, 10, 'P', [a]);
    // 頂点は別の id で持つ（同じ id を別の位置に置くと、新しい地物が使い回した頂点が 3000 年に動いてしまう）。
    const right = leafTile('A-right', 5, 0, 5, 10, 'Q', [b]);
    const aRight = { feature: { ...right.feature, id: fid('A') }, vertices: right.vertices };
    const root = project([
      hist('P', [
        [0, null, [aggregate('P', ['A', 'B'])], []],
        [3000, null, [aggregate('P', ['B'])], []],
      ]),
      hist('A', [
        [0, null, [a.feature], a.vertices],
        [3000, null, [aRight.feature], aRight.vertices],
      ]),
      hist('B', [[0, null, [b.feature], b.vertices]]),
      hist('Q', [[3000, null, [aggregate('Q', ['A'])], []]]),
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

  it('国と州が後の年にも錨を持ち、分割で競合解決のダイアログが出ても、新しい地物を優先して解けば国の下位領域の一覧に載る', () => {
    // 国 P と州 A・B は、どれも 0 年と 3000 年に錨を持つ。A の 3000 年の形は西へ少し広げておく。
    // 分割前の形と幾何同一だと B77 の裁定（2026-12-22）で質問は出ず、新しい地物は 3000 年で終わるので、
    // ダイアログを解いた後の年の一覧を見られないため。2000 年に A を分割すると、3000 年の A は
    // 西へ広がった形のまま新しい地物と重なり、ダイアログが出る。新しい地物を優先して解く。
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const b = leafTile('B', 10, 0, 10, 10, 'P', [a]);
    const aLater = leafTile('A', -2, 0, 12, 10, 'P', [b]);
    const root = project([
      hist('P', [
        [0, null, [aggregate('P', ['A', 'B'])], []],
        [3000, null, [aggregate('P', ['A', 'B'])], []],
      ]),
      hist('A', [
        [0, null, [a.feature], a.vertices],
        [3000, null, [aLater.feature], aLater.vertices],
      ]),
      hist('B', [
        [0, null, [b.feature], b.vertices],
        [3000, null, [b.feature], b.vertices],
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

  it('入れ子（連合 U ＞ 国 P ＞ 州 A）で州 A を分割すると、P の下位領域の一覧だけが変わる', () => {
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const b = leafTile('B', 10, 0, 10, 10, 'P', [a]);
    const c = leafTile('C', 20, 0, 10, 10, 'U', [b]);
    const root = project([
      hist('U', [[0, null, [aggregate('U', ['P', 'C'])], []]]),
      hist('P', [[0, null, [aggregate('P', ['A', 'B'], 'U')], []]]),
      hist('A', [[0, null, [a.feature], a.vertices]]),
      hist('B', [[0, null, [b.feature], b.vertices]]),
      hist('C', [[0, null, [c.feature], c.vertices]]),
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

  it('上位領域が州より先に終わるとき、新しい地物はその年から最上位と読む（所属は P のまま。B191）', () => {
    // 国 P（自分の歴史を持つ）を 2500 年に終わらせると、州 A・B はその年から実効で最上位で続く（B139・B191）。
    // 新しい地物は終わりを持たない（B77）ので、2500 年から実効で最上位。終わらせる編集は
    // 所属を外す錨（分割前の形へ戻る 2500 年の錨）を書かない（段階 4）ので、分割で競合は出ない。
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const b = leafTile('B', 10, 0, 10, 10, 'P', [a]);
    let root = project([
      hist('P', [[0, null, [aggregate('P', ['A', 'B'])], []]]),
      hist('A', [[0, null, [a.feature], a.vertices]]),
      hist('B', [[0, null, [b.feature], b.vertices]]),
    ]);
    root = endHere(root, 'P', 2500);
    // 終わらせる編集は所属を外す錨を書かない（B191 段階 4）。A の記録は P を指したまま、
    // P が存在しない 2500 年は実効で最上位と読む。
    const aAt2500 = featureAt(root, 'A', 2500)!;
    expect(aAt2500.parentId).toBe(fid('P'));
    expect(
      effectiveParentId(aAt2500, new Set(featuresAt(root, Y(2500)).map((f) => f.id))),
    ).toBeUndefined();
    expect(incons(root)).toEqual([]);
    const done = split(root, 'A', 2000, 5);
    const piece = String(done.createdIds[0]);
    expect(childrenOf(done.state, 'P', 2000)).toEqual(['A', 'B', piece]);
    expect(featureAt(done.state, 'P', 2500)).toBeUndefined();
    expect(spans(done.state, piece)).toEqual(['2000-']);
    const pieceAt2500 = featureAt(done.state, piece, 2500);
    expect(pieceAt2500?.kind).toBe(FEATURE_KIND.Leaf);
    // 記録の所属は P のまま写す（計画の D8）。P は 2500 年に存在しないので、その年は最上位と読む。
    expect(pieceAt2500?.parentId).toBe(fid('P'));
    expect(
      effectiveParentId(pieceAt2500!, new Set(featuresAt(done.state, Y(2500)).map((f) => f.id))),
    ).toBeUndefined();
    expectSettled(done, [2000, 2500]);
  });
});

describe('穴あけで生まれた地物は、上位領域の下位領域の一覧に載る（F7）', () => {
  it('国 P（州 A・B）で州 A の中に穴をあけると、P の下位領域の一覧の末尾に載る', () => {
    const done = drill(countryWithStates(), 'A', 2000, 2, 2);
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

// --- B77: 分割・穴あけで新しくできた地物は、元の地物の終了年を継がない -----------------------------------
//
// 所有者の答え（2026-12-11。2026-12-10 の「元と一緒に終わる」の見直し）: 分割・穴あけで新しくできた地物は、
// 分けた年の錨だけを持ち、終わりを持たない。終わりを持つのは、元の形を受け継ぐ側（元と同じ地物）だけ。
// 合体（結合）の結果地物は別（`src/ui/merge/merge-end-with-targets.test.tsx`）。

/** 地物 `id` の居る区間（`開始-終わり`。終わりが無ければ `開始-`）。全部の歴史を見る。 */
function spans(root: DomainProject, id: string): string[] {
  return existenceIntervals(existenceIndexOf(root.histories, calendar), fid(id)).map(
    (iv) =>
      `${String((iv.start as { year: number }).year)}-${iv.end === null ? '' : String((iv.end as { year: number }).year)}`,
  );
}

/** 地物 `id` の自分の歴史で、`year` 年に効いている錨。 */
function ownAnchorAt(root: DomainProject, id: string, year: number): AnchorId {
  const own = root.histories.find((h) => h.featureId === fid(id));
  if (own === undefined) throw new Error(`no own history ${id}`);
  const r = resolveAt(own.series, Y(year), calendar);
  if (r.kind !== 'present') throw new Error(`absent ${id}@${String(year)}`);
  return r.entry.anchor.id;
}

/** 存続期間の欄の操作（画面と同じ組み立てと確定の手続き）。 */
function editInterval(root: DomainProject, intent: AnchorIntervalEditIntent): DomainProject {
  const built = createAnchorIntervalCommandForRoot(root, intent);
  if (!built.ok) throw new Error(`interval:${JSON.stringify(built.reason)}`);
  return built.command.execute(root).state;
}

/** 「この年で終了する」。 */
const endHere = (root: DomainProject, id: string, year: number): DomainProject =>
  editInterval(root, buildEndHereIntent(fid(id), ownAnchorAt(root, id, year), Y(year)));

/** 存続期間の欄で、`anchorYear` 年に効いている錨に終わりを入れる。 */
const setEnd = (root: DomainProject, id: string, anchorYear: number, end: number): DomainProject =>
  editInterval(root, buildSetEndIntent(fid(id), ownAnchorAt(root, id, anchorYear), Y(end)));

/** 新しくできた地物（1 つ目）の id。 */
const created = (done: Done): string => String(done.createdIds[0]);

/** 地物 `id` の自分の歴史の錨の開始年の並び。 */
function ownStarts(root: DomainProject, id: string): number[] {
  const own = root.histories.find((h) => h.featureId === fid(id));
  return own === undefined ? [] : own.series.entries.map((e) => (e.start as { year: number }).year);
}

describe('分割・穴あけで新しくできた地物は、元の地物の終了年を継がない（B77）', () => {
  const operations: ReadonlyArray<
    readonly [string, (s: DomainProject, id: string, year: number, resolveForNew?: boolean) => Done]
  > = [
    ['分割', (s, id, year, resolveForNew = false) => split(s, id, year, 5, resolveForNew)],
    ['穴あけ', (s, id, year, resolveForNew = false) => drill(s, id, year, 2, 2, resolveForNew)],
  ];

  for (const [label, operate] of operations) {
    it(`${label}: 存続期間の欄で 1500 年に終わりを入れた面を 1300 年に${label}しても、新しくできた地物は終わらない（元の地物は 1500 年に終わる）`, () => {
      const s = setEnd(flat(), 'A', 0, 1500);
      expect(spans(s, 'A')).toEqual(['0-1500']);
      const done = operate(s, 'A', 1300);
      expect(spans(done.state, 'A')).toEqual(['0-1500']);
      expect(spans(done.state, created(done))).toEqual(['1300-']);
      expect(ownStarts(done.state, created(done))).toEqual([1300]);
      expect(featureAt(done.state, 'A', 1500)).toBeUndefined();
      expect(featureAt(done.state, created(done), 1500)).toBeDefined();
      expect(featureAt(done.state, created(done), 9000)).toBeDefined();
      expectSettled(done, [1300, 1499, 1500, 2000]);
    });

    it(`${label}: 「この年で終了する」で 1500 年に終わらせた面を 1300 年に${label}しても、新しくできた地物は終わらない`, () => {
      const s = endHere(flat(), 'A', 1500);
      const done = operate(s, 'A', 1300);
      expect(spans(done.state, 'A')).toEqual(['0-1500']);
      expect(spans(done.state, created(done))).toEqual(['1300-']);
      expectSettled(done, [1300, 1500, 2000]);
    });

    it(`${label}: 終わりの無い面を${label}すると、新しくできた地物も終わらない`, () => {
      const done = operate(flat(), 'A', 1300);
      expect(spans(done.state, created(done))).toEqual(['1300-']);
      expectSettled(done, [1300, 9000]);
    });

    it(`${label}: 一度終わって後の年に同じ形でまた現れる面を、終わる前の年に${label}すると、新しくできた地物はまた現れる年ではなく元の終了年で終わる`, () => {
      const a = leafTile('A', 0, 0, 10, 10);
      const root = project([
        hist('A', [
          [0, 1500, [a.feature], a.vertices],
          [1700, null, [a.feature], a.vertices],
        ]),
      ]);
      expect(incons(root)).toEqual([]);
      // また現れる 1700 年の形は分ける・あける前の形と幾何同一なので、B77 の裁定（2026-12-22）で
      // 質問は出ない。新しくできた地物の終わりは、また現れる 1700 年ではなく、元の終了年
      // 1500 年に合わせる（同日追記裁定。1500 年の錨があることが根拠）。
      const done = operate(root, 'A', 1300);
      expect(spans(done.state, created(done))).toEqual(['1300-1500']);
      expect(spans(done.state, 'A')).toEqual(['0-1500', '1700-']);
      // 元の地物が居ない 1500〜1699 年は、新しくできた地物も居ない。1700 年からは元の地物だけが居る。
      expect(featureAt(done.state, 'A', 1600)).toBeUndefined();
      expect(featureAt(done.state, created(done), 1499)).toBeDefined();
      expect(featureAt(done.state, created(done), 1600)).toBeUndefined();
      expect(featureAt(done.state, 'A', 1700)).toBeDefined();
      expect(featureAt(done.state, created(done), 1700)).toBeUndefined();
      expectSettled(done, [1300, 1600, 1700, 1800]);
    });

    it(`${label}: 州が国と一緒に 2500 年に終わっても、新しくできた地物は続き、2500 年から最上位と読む（所属は P のまま。B191）`, () => {
      const a = leafTile('A', 0, 0, 10, 10, 'P');
      const b = leafTile('B', 10, 0, 10, 10, 'P', [a]);
      const root = project([
        hist('P', [[0, 2500, [aggregate('P', ['A', 'B'])], []]]),
        hist('A', [[0, 2500, [a.feature], a.vertices]]),
        hist('B', [[0, 2500, [b.feature], b.vertices]]),
      ]);
      expect(incons(root)).toEqual([]);
      const done = operate(root, 'A', 2000);
      expect(childrenOf(done.state, 'P', 2000)).toEqual(['A', 'B', created(done)]);
      expect(spans(done.state, created(done))).toEqual(['2000-']);
      expect(spans(done.state, 'P')).toEqual(['0-2500']);
      expect(featureAt(done.state, 'P', 2500)).toBeUndefined();
      // 記録の所属は P のまま（計画の D8）。P は 2500 年に存在しないので、その年は最上位と読む。
      expect(featureAt(done.state, created(done), 2500)?.parentId).toBe(fid('P'));
      expectSettled(done, [2000, 2500]);
    });

    it(`${label}: 州が 3000 年に終わって国から居なくなっても、新しくできた地物は続き、その年の国の一覧にも載る`, () => {
      const a = leafTile('A', 0, 0, 10, 10, 'P');
      const b = leafTile('B', 10, 0, 10, 10, 'P', [a]);
      const root = project([
        hist('P', [
          [0, null, [aggregate('P', ['A', 'B'])], []],
          [3000, null, [aggregate('P', ['B'])], []],
        ]),
        hist('A', [[0, 3000, [a.feature], a.vertices]]),
        hist('B', [[0, null, [b.feature], b.vertices]]),
      ]);
      expect(incons(root)).toEqual([]);
      const done = operate(root, 'A', 2000);
      expect(spans(done.state, 'A')).toEqual(['0-3000']);
      expect(spans(done.state, created(done))).toEqual(['2000-']);
      expect(childrenOf(done.state, 'P', 2000)).toEqual(['A', 'B', created(done)]);
      expect(childrenOf(done.state, 'P', 3000)).toEqual(['B', created(done)]);
      expectSettled(done, [2000, 3000]);
    });

    // 次の 2 本: ただ 1 つの州が 1500 年に終わり、国もその年から存在しない。新しくできた地物は終わらない。国が
    // 下位領域を失って存在しないだけなら、新しくできた地物が下位領域になるので国も続く（州を終わらせるのと分割・穴あけの
    // どちらを先にしても同じ結果。所有者の答え 2026-12-11 の問 2）。国の終了年も書いてあれば、国はその年に終わったまま。
    it(`${label}: 国のただ 1 つの州（どちらも自分の歴史を持つ）を 1500 年に終わらせて国も存在しなくなった後、1300 年に${label}すると、新しくできた地物が続くので、国も 1500 年から先へ続く`, () => {
      const a = leafTile('A', 0, 0, 10, 10, 'P');
      let s = project([
        hist('P', [[0, null, [aggregate('P', ['A'])], []]]),
        hist('A', [[0, null, [a.feature], a.vertices]]),
      ]);
      expect(incons(s)).toEqual([]);
      s = endHere(s, 'A', 1500);
      expect(spans(s, 'P')).toEqual(['0-1500']);
      const done = operate(s, 'A', 1300);
      expect(childrenOf(done.state, 'P', 1300)).toEqual(['A', created(done)]);
      expect(spans(done.state, created(done))).toEqual(['1300-']);
      expect(spans(done.state, 'P')).toEqual(['0-']);
      expect(childrenOf(done.state, 'P', 1500)).toEqual([created(done)]);
      expect(featureAt(done.state, created(done), 1500)?.parentId).toBe(fid('P'));
      expectSettled(done, [1300, 1500, 2000]);
    });

    it(`${label}: ただ 1 つの州が国と一緒に 1500 年に終わる（どちらの歴史の錨にも終わりが書いてある）とき、新しくできた地物は続くが、国は書いてある終了年に終わったまま`, () => {
      const a = leafTile('A', 0, 0, 10, 10, 'P');
      const root = project([
        hist('P', [[0, 1500, [aggregate('P', ['A'])], []]]),
        hist('A', [[0, 1500, [a.feature], a.vertices]]),
      ]);
      expect(incons(root)).toEqual([]);
      const done = operate(root, 'A', 1300);
      expect(childrenOf(done.state, 'P', 1300)).toEqual(['A', created(done)]);
      expect(spans(done.state, created(done))).toEqual(['1300-']);
      expect(spans(done.state, 'P')).toEqual(['0-1500']);
      expectSettled(done, [1300, 1500, 2000]);
    });

    it(`${label}: 直轄領を持つ国の州を 1500 年に終わらせた後、1300 年に${label}すると、新しくできた地物は続き、1500 年の国の一覧にも載る`, () => {
      let s = reparent(flat(), 1000, ['A'], parentExisting(fid('B')));
      const dd = directDomainAt(s, 1000);
      s = endHere(s, 'A', 1500);
      expect(childrenOf(s, 'B', 1500)).toEqual([dd]);
      const done = operate(s, 'A', 1300);
      expect(childrenOf(done.state, 'B', 1300)).toEqual(['A', dd, created(done)]);
      expect(spans(done.state, created(done))).toEqual(['1300-']);
      expect(childrenOf(done.state, 'B', 1500)).toEqual([dd, created(done)]);
      expectSettled(done, [1000, 1300, 1500]);
    });

    // 国の終了年を、下位領域が全部終わった年より後へ延ばすと、延ばした期間の国は、最後の年の下位領域を合わせた形の
    // 末端地物として続く（B74）。新しくできた地物は終わりを持たないので、その期間も国の下位領域として居る。国の
    // その期間の記録を集約地物 ＋ 直轄領に作り替えないと、「形を持ったまま下位領域を持つ末端地物」が残り、開き直すと
    // 修復を聞かれる（所属変更で、後の年に末端地物へ戻る行き先を作り替えるのと同じ 1 本）。
    it(`${label}: ただ 1 つの州が終わった年より後へ国の終了年を延ばした後、前の年の州を${label}すると、延ばした期間の国は集約地物 ＋ 直轄領になり、新しくできた地物はその下位領域のまま`, () => {
      const a = leafTile('A', 0, 0, 10, 10, 'P');
      let s = project([
        hist('P', [[0, null, [aggregate('P', ['A'])], []]]),
        hist('A', [[0, null, [a.feature], a.vertices]]),
      ]);
      s = endHere(s, 'A', 1500);
      s = setEnd(s, 'P', 1500, 1600);
      expect(spans(s, 'P')).toEqual(['0-1600']);
      expect(featureAt(s, 'P', 1550)?.kind).toBe(FEATURE_KIND.Leaf);
      expect(incons(s)).toEqual([]);
      const done = operate(s, 'A', 1300);
      const made = created(done);
      expect(spans(done.state, made)).toEqual(['1300-']);
      expect(spans(done.state, 'A')).toEqual(['0-1500']);
      expect(spans(done.state, 'P')).toEqual(['0-1600']);
      // 1500〜1599 年: 国は集約地物で、下位領域は直轄領（元の州の残りの形）と新しくできた地物。
      expect(featureAt(done.state, 'P', 1550)?.kind).toBe(FEATURE_KIND.Aggregate);
      const dd = directDomainAt(done.state, 1550);
      expect([...(childrenOf(done.state, 'P', 1550) ?? [])].sort()).toEqual([dd, made].sort());
      expect(featureAt(done.state, made, 1550)?.parentId).toBe(fid('P'));
      // 1600 年から: 国も直轄領も居ない。新しくできた地物は続く（所属は P のまま。その年は最上位と読む。B191）。
      expect(featureAt(done.state, 'P', 1600)).toBeUndefined();
      expect(featuresAt(done.state, Y(1600)).map((f) => String(f.id))).toEqual([made]);
      expectSettled(done, [1300, 1499, 1500, 1550, 1600]);
    });

    // 元の地物が直轄領のとき。面 A は 1500 年から別の国 Q の下位領域になる記録を持ち、面 B は 1500 年に名前だけ
    // 変えた歴史の錨を持つ。1000 年に A を B の下へ移すと、B は 1000 年から集約地物 ＋ 直轄領になるが、1500 年
    // からは A が Q の下へ移る（前からの記録）ので、B は末端地物へ戻り、直轄領は 1500 年で居なくなる。その直轄領を
    // 1300 年に分割・穴あけすると、
    // 新しくできた地物は 1500 年より後も B の下位領域として居るので、B は 1500 年からも集約地物 ＋ 直轄領のままに
    // なる。直轄領は同じ地物を使い回す（直轄領を 1 つに保つ。所有者の裁定 2026-11-03）ので、**元の地物（直轄領）の
    // 居る期間が 1500 年より後へ延びる**。「元の形を受け継ぐ側は元の終了年を持つ」（B77 の答え）に対して、
    // 直轄領は上位領域が下位領域を持つ間ずっと居る、という決まりの方が効く形。
    it(`${label}: 国が後の年に末端地物へ戻るとき、その直轄領を前の年に${label}すると、国は集約地物のまま続き、直轄領（元の地物）の居る期間も延びる`, () => {
      const a = leafTile('A', 0, 0, 10, 10);
      const b = leafTile('B', 10, 0, 10, 10, undefined, [a]);
      const renamedLater = (f: Feature, name: string): Feature => ({ ...f, attributes: createBasicAttributes(name, 0, 1) });
      const s = reparent(
        project([
          hist('A', [
            [0, null, [a.feature], a.vertices],
            [1500, null, [{ ...a.feature, parentId: fid('Q') }], a.vertices],
          ]),
          hist('B', [
            [0, null, [b.feature], b.vertices],
            [1500, null, [renamedLater(b.feature, '改名後の B')], b.vertices],
          ]),
          hist('Q', [[1500, null, [aggregate('Q', ['A'])], []]]),
        ]),
        1000,
        ['A'],
        parentExisting(fid('B')),
      );
      const dd = directDomainAt(s, 1000);
      expect(featureAt(s, 'B', 1500)?.kind).toBe(FEATURE_KIND.Leaf);
      expect(spans(s, dd)).toEqual(['1000-1500']);
      expect(incons(s)).toEqual([]);
      // 直轄領（面 B の元の形。経度 10〜20・緯度 0〜10）の中を分ける・穴をあける。
      const done = label === '分割' ? split(s, dd, 1300, 15) : drill(s, dd, 1300, 12, 2);
      const made = created(done);
      expect(spans(done.state, made)).toEqual(['1300-']);
      expect(spans(done.state, dd)).toEqual(['1000-']);
      for (const year of [1300, 1500, 2000]) {
        expect(featureAt(done.state, 'B', year)?.kind, `${String(year)} 年の B`).toBe(FEATURE_KIND.Aggregate);
        expect(featureAt(done.state, made, year)?.parentId, `${String(year)} 年の新しくできた地物`).toBe(fid('B'));
      }
      expect([...(childrenOf(done.state, 'B', 1300) ?? [])].sort()).toEqual(['A', dd, made].sort());
      expect([...(childrenOf(done.state, 'B', 1500) ?? [])].sort()).toEqual([dd, made].sort());
      expect(featureAt(done.state, 'A', 1500)?.parentId).toBe(fid('Q'));
      expectSettled(done, [1000, 1300, 1500, 2000]);
    });

    it(`${label}: 後の年に末端地物として続く国の形から直轄領を作れないときは、年と国の名前を言って${label}を断る`, () => {
      // 国 P は 1500〜1599 年に、下位領域を持たない末端地物として続く。その記録は頂点を 1 つ失っている（壊れた
      // データ。読み込みの検査が止める形）ので、新しくできた地物のぶんを引いた直轄領を作れない。
      const a = leafTile('A', 0, 0, 10, 10, 'P');
      const pLeaf = leafTile('P', 0, 0, 10, 10);
      const root = project([
        hist('P', [
          [0, 1500, [aggregate('P', ['A'])], []],
          [1500, 1600, [pLeaf.feature], pLeaf.vertices.slice(0, 3)],
        ]),
        hist('A', [[0, 1500, [a.feature], a.vertices]]),
      ]);
      const operation = label === '分割' ? MSG_SPLIT_OPERATION_NAME : MSG_DRILL_OPERATION_NAME;
      const expected = msgNewFeatureStaysDirectDomain('1500年', pLeaf.feature.attributes.name, operation);
      expect(expected).not.toContain('別の上位領域');
      expect(() => operate(root, 'A', 1300)).toThrow(expected);
    });
  }

  it('分割: 1400 年に名前を変えた後で 1500 年に終わらせた面（錨が 2 本）を 1300 年に分割すると、新しくできた地物は 1400 年で終わる', () => {
    // 1400 年の錨は名前だけ違う（形は分割前と幾何同一）。B77 の裁定（2026-12-22）で質問は出ず、
    // 新しくできた地物は 1400 年で終わり、1400 年の錨は書き換えない。元の終了年 1500 年を継ぐのではなく、
    // 形同一の錨の年で終わる形。
    const a = leafTile('A', 0, 0, 10, 10);
    const renamed = { ...a.feature, attributes: createBasicAttributes('改名', 0, 1) };
    let s = project([
      hist('A', [
        [0, null, [a.feature], a.vertices],
        [1400, null, [renamed], a.vertices],
      ]),
    ]);
    s = endHere(s, 'A', 1500);
    const done = split(s, 'A', 1300, 5);
    expect(spans(done.state, 'A')).toEqual(['0-1500']);
    expect(spans(done.state, created(done))).toEqual(['1300-1400']);
    expect(featureAt(done.state, created(done), 1399)).toBeDefined();
    expect(featureAt(done.state, created(done), 1400)).toBeUndefined();
    expect(featureAt(done.state, 'A', 1400)?.attributes.name).toBe('改名');
    expectSettled(done, [1300, 1399, 1400, 1500]);
  });

  it('分割: 新しくできた地物が使い回した頂点が、元の地物の終わりより後の年に動くと、新しくできた地物もその年から一緒に動く', () => {
    // A（1500 年に終わる）の下の辺を、三角形 Z が共有する。Z は 1600 年にその辺の両端を下へ動かす。新しくできた
    // 地物は 1600 年にも居るので、使い回した角は Z と一緒に動く（吸着と同じ。B154）。
    const a = leafTile('A', 0, 0, 10, 10);
    const [v0, v1] = a.vertices;
    if (v0 === undefined || v1 === undefined) throw new Error('tile');
    const zTip = createVertex(asVertexId('v-Z-2'), createCoordinate(5, -10));
    const z = createLeafFeature(
      fid('Z'),
      createBasicAttributes('Z', 0, 1),
      PIECE_COLOR,
      createShape([createTerritoryRing(asRingId('r-Z'), [v0.id, zTip.id, v1.id])]),
    );
    const moved = [
      createVertex(v0.id, createCoordinate(0, -1)),
      createVertex(v1.id, createCoordinate(10, -1)),
      zTip,
    ];
    const root = project([
      hist('A', [[0, 1500, [a.feature], a.vertices]]),
      hist('Z', [
        [0, null, [z], [v0, v1, zTip]],
        [1600, null, [z], moved],
      ]),
    ]);
    expect(incons(root)).toEqual([]);
    const done = split(root, 'A', 1300, 5);
    const piece = created(done);
    expect(spans(done.state, piece)).toEqual(['1300-']);
    expect(ownStarts(done.state, piece)).toEqual([1300, 1600]);
    // 1600 年の新しくできた地物は、Z と同じ頂点を、Z と同じ座標で引く。
    const pieceAt1600 = featureAt(done.state, piece, 1600);
    const zAt1600 = featureAt(done.state, 'Z', 1600);
    if (pieceAt1600 === undefined || zAt1600 === undefined) throw new Error('1600 年に居ない');
    const sharedIds = referencedVertexIds(pieceAt1600).filter((id) => referencedVertexIds(zAt1600).includes(id));
    expect(sharedIds.length).toBeGreaterThan(0);
    const store = verticesAt(done.state, Y(1600)).byId;
    for (const id of sharedIds) {
      if (id === v0.id) expect(store.get(id)?.coordinate).toEqual(createCoordinate(0, -1));
      if (id === v1.id) expect(store.get(id)?.coordinate).toEqual(createCoordinate(10, -1));
    }
    expect(sharedIds.some((id) => id === v0.id || id === v1.id)).toBe(true);
    expectSettled(done, [1300, 1500, 1600]);
  });
});

it.each([false, true])('B36: 幅広い面の分割で上下の境と隣の共有を保つ (薄い帯=%s)', (thin) => {
  const xs = [-160, -80, 0, 80, 160];
  const outer = [...xs.map((x) => createCoordinate(x, (x + 160) / 1024)), ...[...xs].reverse().map((x) => createCoordinate(x, thin ? (x + 160) / 1024 + 0.0000002 : 20))];
  const vertices = outer.map((p, i) => createVertex(asVertexId(`b36-old-${i}`), p));
  const feature = createLeafFeature(fid('wide'), createBasicAttributes('wide', 0, 0), PIECE_COLOR,
    createShape([createTerritoryRing(asRingId('b36-original'), vertices.map((v) => v.id))]));
  const neighbor = (name: string, start: number) => {
    const shared = [vertices[start]!, vertices[start + 1]!];
    const corner = createVertex(asVertexId(`b36-${name}-south`),
      createCoordinate((shared[0]!.coordinate.lon + shared[1]!.coordinate.lon) / 2, -2));
    const bodies = [...shared, corner];
    const f = createLeafFeature(fid(name), createBasicAttributes(name, 0, 0), PIECE_COLOR,
      createShape([createTerritoryRing(asRingId(`b36-${name}`), bodies.map((v) => v.id))]));
    return hist(name, [[0, null, [f], bodies]]);
  };
  const root = project([hist('wide', [[0, null, [feature], vertices]]), neighbor('west-shared', 1), neighbor('east-shared', 3)]);
  expect(incons(root)).toEqual([]);
  const t = Y(100);
  const store = verticesAt(root, t);
  const knife = createClosedKnifeLine([
    createCoordinate(71, -1), createCoordinate(170, -1), createCoordinate(170, 21), createCoordinate(71, 21),
  ]);
  const preview = checkSplittable(feature, store, knife);
  if (preview.status !== SPLIT_CHECK_STATUS.Splittable) throw new Error(preview.reason);
  const result = executeSplit(feature, store, knife);
  expect(result?.pieces).toEqual(preview.pieces);
  let next = 0;
  const ids = {
    nextFeatureId: () => fid(`b36-piece-${++next}`),
    nextVertexId: () => asVertexId(`b36-point-${++next}`),
    nextRingId: () => asRingId(`b36-ring-${++next}`),
  };
  const proposal = assembleSplitProposal({
    target: feature, store: store.byId, result: result!, choice: createInheritanceChoiceAt(0),
    nonInherited: { attributes: createBasicAttributes('east', 100, 100), color: PIECE_COLOR }, ids,
  });
  const done = createLiveKnifeBinding({ getRoot: () => root, ...ids }).startProcess(toEditProposal(proposal, t));
  if (done.status !== PROCESS_STATUS.Committed) throw new Error(done.status);
  for (const name of ['west-shared', 'east-shared']) {
    const neighborAfter = featureAt(done.state, name, 100)!;
    const neighborIds = referencedVertexIds(neighborAfter);
    expect([feature.id, ...proposal.newFeatures.map((f) => f.id)].some((id) => {
      const piece = featureAt(done.state, String(id), 100);
      return piece !== undefined && referencedVertexIds(piece).filter((v) => neighborIds.includes(v)).length === 2;
    })).toBe(true);
  }
  const undo = done.command.undo(done.state).state;
  const redo = done.command.redo(undo).state;
  expectSettled({ before: root, state: done.state, undo, redo, createdIds: proposal.newFeatures.map((f) => f.id) }, [0, 100, 300]);
});
it.each([
  { blade: [[10, 0.3124999], [42, 1.312502], [42, 8.3125], [10, 7.3125]], cut: [11.5238095, 0.360119] },
  { blade: [[-15, -0.4687521], [41, 1.2812543], [41, 8.28125], [-15, 6.53125]], cut: [3.375, 0.1054687] },
  { blade: [[3.375, -5], [3.375, 10]], cut: [3.375, 0.1054688] },
])('B36: ほぼ平行な刃でも元の共有辺と切り口を隣へ引き継ぐ ($cut)', ({ blade, cut: [cutLon, cutLat] }) => {
  const xs = [-40, -20, 0, 20, 40];
  const outer = [...xs.map((x) => createCoordinate(x, x / 32)), ...[...xs].reverse().map((x) => createCoordinate(x, x / 32 + 5))];
  const vertices = outer.map((p, i) => createVertex(asVertexId(`b36-old-${i}`), p));
  const exclave = blade.length !== 2 ? [] : [[45, 7], [47, 7], [47, 9], [45, 9]].map(([x, y], i) =>
    createVertex(asVertexId(`b36-exclave-${i}`), createCoordinate(x!, y!)));
  const rings = [createTerritoryRing(asRingId('b36-original'), vertices.map((v) => v.id))];
  if (exclave.length > 0) rings.push(createTerritoryRing(asRingId('b36-exclave'), exclave.map((v) => v.id)));
  const feature = createLeafFeature(fid('wide'), createBasicAttributes('wide', 0, 0), PIECE_COLOR,
    createShape(rings));
  const neighbor = (name: string, start: number) => {
    const shared = vertices.slice(start, start + (name === 'east-shared' ? 3 : 2));
    const corner = createVertex(asVertexId(`b36-${name}-south`),
      createCoordinate((shared[0]!.coordinate.lon + shared.at(-1)!.coordinate.lon) / 2, -2));
    const bodies = [...shared, corner];
    const f = createLeafFeature(fid(name), createBasicAttributes(name, 0, 0), PIECE_COLOR,
      createShape([createTerritoryRing(asRingId(`b36-${name}`), bodies.map((v) => v.id))]));
    return hist(name, [[0, null, [f], bodies]]);
  };
  const root = project([hist('wide', [[0, null, [feature], [...vertices, ...exclave]]]), neighbor('west-shared', 1), neighbor('east-shared', 2)]);
  expect(incons(root)).toEqual([]);
  const t = Y(100);
  const store = verticesAt(root, t);
  const points = blade.map(([lon, lat]) => createCoordinate(lon!, lat!));
  const knife = blade.length === 2 ? createOpenKnifeLine(points) : createClosedKnifeLine(points);
  const preview = checkSplittable(feature, store, knife);
  if (preview.status !== SPLIT_CHECK_STATUS.Splittable) throw new Error(preview.reason);
  const result = executeSplit(feature, store, knife);
  expect(result?.pieces).toEqual(preview.pieces);
  let next = 0;
  const ids = {
    nextFeatureId: () => fid(`b36-piece-${++next}`),
    nextVertexId: () => asVertexId(`b36-point-${++next}`),
    nextRingId: () => asRingId(`b36-ring-${++next}`),
  };
  const proposal = assembleSplitProposal({
    target: feature, store: store.byId, result: result!, choice: createInheritanceChoiceAt(0),
    nonInherited: { attributes: createBasicAttributes('east', 100, 100), color: PIECE_COLOR }, ids,
  });
  const done = createLiveKnifeBinding({ getRoot: () => root, ...ids }).startProcess(toEditProposal(proposal, t));
  if (done.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(done));
  const eastNeighbor = featureAt(done.state, 'east-shared', 100)!;
  const originalPiece = featureAt(done.state, String(feature.id), 100)!;
  const newPiece = featureAt(done.state, String(proposal.newFeatures[0]!.id), 100)!;
  const finalStore = verticesAt(done.state, t).byId;
  const ordered = (f: Feature, coords: readonly WorldCoordinate[]) =>
    referencedVertexIds(f).filter((id) => coords.some((p) => {
      const actual = finalStore.get(id)?.coordinate;
      return actual?.lon === p.lon && actual.lat === p.lat;
    }));
  const cut = createCoordinate(cutLon!, cutLat!);
  const x20 = createCoordinate(20, 0.625);
  const x40 = createCoordinate(40, 1.25);
  const neighborIds = ordered(eastNeighbor, [cut, x20, x40]);
  expect(neighborIds.map((id) => finalStore.get(id)?.coordinate)).toEqual([cut, x20, x40]);
  expect(neighborIds.slice(1)).toEqual([vertices[3]!.id, vertices[4]!.id]);
  expect(ordered(newPiece, [cut, x20, x40])).toEqual(neighborIds);
  expect(ordered(originalPiece, [cut])).toEqual([neighborIds[0]]);
  const undo = done.command.undo(done.state).state;
  const redo = done.command.redo(undo).state;
  expectSettled({ before: root, state: done.state, undo, redo, createdIds: proposal.newFeatures.map((f) => f.id) }, [0, 100, 300]);
});

it('B36: 丸めで自己交差する補正を採らず、飛び地のある面を確定できる', () => {
  const xy = [[0, 0], [4, 0.5], [8, 1], [8, 2], [0, 1], [12, 3], [13, 3], [13, 4], [12, 4]];
  const vertices = xy.map(([x, y], i) => createVertex(asVertexId(`near-old-${i}`), createCoordinate(x!, y!)));
  const feature = createLeafFeature(fid('near'), createBasicAttributes('near', 0, 0), PIECE_COLOR,
    createShape([
      createTerritoryRing(asRingId('near-main'), vertices.slice(0, 5).map((v) => v.id)),
      createTerritoryRing(asRingId('near-exclave'), vertices.slice(5).map((v) => v.id)),
    ]));
  const root = project([hist('near', [[0, null, [feature], vertices]])]);
  expect(incons(root)).toEqual([]);
  const t = Y(100);
  const store = verticesAt(root, t);
  const knife = createOpenKnifeLine([createCoordinate(-1.0000001, 0.25), createCoordinate(11.9999999, 0.9)]);
  const preview = checkSplittable(feature, store, knife);
  if (preview.status !== SPLIT_CHECK_STATUS.Splittable) throw new Error(preview.reason);
  const result = executeSplit(feature, store, knife);
  expect(result?.pieces).toEqual(preview.pieces);
  let next = 0;
  const ids = {
    nextFeatureId: () => fid(`near-piece-${++next}`),
    nextVertexId: () => asVertexId(`near-point-${++next}`),
    nextRingId: () => asRingId(`near-ring-${++next}`),
  };
  const proposal = assembleSplitProposal({
    target: feature, store: store.byId, result: result!, choice: createInheritanceChoiceAt(0),
    nonInherited: { attributes: createBasicAttributes('other', 100, 100), color: PIECE_COLOR }, ids,
  });
  const done = createLiveKnifeBinding({ getRoot: () => root, ...ids }).startProcess(toEditProposal(proposal, t));
  if (done.status !== PROCESS_STATUS.Committed) throw new Error(done.status);
  expect(verticesAt(done.state, Y(0)).byId.get(vertices[1]!.id)?.coordinate).toEqual(vertices[1]!.coordinate);
  expect([...verticesAt(done.state, t).byId.values()].some((v) => v.coordinate.lon === 4.0000001 && v.coordinate.lat === 0.5)).toBe(true);
  const undo = done.command.undo(done.state).state;
  const redo = done.command.redo(undo).state;
  expectSettled({ before: root, state: done.state, undo, redo, createdIds: proposal.newFeatures.map((f) => f.id) }, [0, 100, 300]);
});
