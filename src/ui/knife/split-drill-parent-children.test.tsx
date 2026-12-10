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
// 後半は B77（分割・穴あけで新しくできた地物は、元の地物と一緒に終わる）。同じ確定の束ねと確かめ方を使う。

import { describe, expect, it } from 'vitest';

import { createAnchorEntry, resolveAt } from '../../domain/anchor-series';
import { featurePresence } from '../../domain/affiliation/interval-edit';
import { parentExisting, type ParentDecision } from '../../domain/affiliation/decision';
import { planAffiliationTargets } from '../../domain/affiliation/preview';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createEditProposal, PROCESS_STATUS } from '../../domain/consistency/index';
import { createCoordinate } from '../../domain/coordinate';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { drillRegion, toEditProposal as toDrillEditProposal } from '../../domain/drill/index';
import { toAffiliationEditProposal } from '../../domain/editing/apply-proposal';
import { createLeafFeature, FEATURE_KIND, referencedVertexIds, type Feature, type LeafFeature } from '../../domain/feature';
import { createIdGeneratorState } from '../../domain/id-generator';
import { asFeatureId, asRingId, asVertexId, type AnchorId, type FeatureId } from '../../domain/ids';
import { createOpenKnifeLine } from '../../domain/knife/knife-line';
import { assembleSplitProposal, createInheritanceChoiceAt, toEditProposal } from '../../domain/knife/proposal';
import { executeSplit } from '../../domain/knife/split-geometry';
import {
  checkConsistency,
  INCONSISTENCY,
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

import {
  createAnchorIntervalCommandForRoot,
  createLiveAffiliationBinding,
  createLiveDrillBinding,
  createLiveKnifeBinding,
  createVertexDeleteBinding,
} from '../consistency-binding';
import { featuresAt, verticesAt } from '../live-lookup';
import { buildEndHereIntent, buildSetEndIntent, type AnchorIntervalEditIntent } from '../property/index';
import { buildVertexDeletePlan } from '../vertex-delete';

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

/**
 * `besidesPlacement`: 置き場の検出（B58）を除く。上位領域の歴史の錨の中に下位領域を書いた形を題にした
 * テスト（材料がその形）だけが渡す。
 */
function incons(root: DomainProject, options: { readonly besidesPlacement?: boolean } = {}): string[] {
  return checkConsistency(root, calendar)
    .inconsistencies.filter((i) => options.besidesPlacement !== true || i.kind !== INCONSISTENCY.RecordOutsideOwnSeries)
    .map(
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

  // 元の州が後の年に国の下に居なくなる形のうち、州が終わる形は下の B77 の単体が見る（新しい地物も一緒に終わり、
  // 国の一覧から外れる）。州が別の上位領域の下で続く形では、新しい地物は終わらず、元の国を指し続ける（元の州に
  // 付いて行かない）。下位領域の一覧は所属の写しなので、その年の国の一覧にも新しい地物が載る。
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
    // 国 P と州 A・B は、どれも 0 年と 3000 年に錨を持つ。2000 年に A を分割すると、A は 3000 年から分割前の形に
    // 戻るので新しい地物と重なり、ダイアログが出る。新しい地物を優先して解く。
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const b = leafTile('B', 10, 0, 10, 10, 'P', [a]);
    const root = project([
      hist('P', [
        [0, null, [aggregate('P', ['A', 'B'])], []],
        [3000, null, [aggregate('P', ['A', 'B'])], []],
      ]),
      hist('A', [
        [0, null, [a.feature], a.vertices],
        [3000, null, [a.feature], a.vertices],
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
    // 国 P（自分の歴史を持つ）を 2500 年に終わらせると、州 A・B はその年から最上位で続く（B139）。新しい地物は
    // A と一緒に続く（A が終わらないので終わらない。B77）ので、2500 年から最上位。A は 2500 年からの錨で分割前の
    // 形に戻るので新しい地物と重なり、競合解決のダイアログが出る。新しい地物を優先して解く。
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const b = leafTile('B', 10, 0, 10, 10, 'P', [a]);
    let root = project([
      hist('P', [[0, null, [aggregate('P', ['A', 'B'])], []]]),
      hist('A', [[0, null, [a.feature], a.vertices]]),
      hist('B', [[0, null, [b.feature], b.vertices]]),
    ]);
    root = endHere(root, 'P', 2500);
    expect(featureAt(root, 'A', 2500)?.parentId).toBeUndefined();
    expect(incons(root)).toEqual([]);
    const done = split(root, 'A', 2000, 5, true);
    const piece = String(done.createdIds[0]);
    expect(childrenOf(done.state, 'P', 2000)).toEqual(['A', 'B', piece]);
    expect(featureAt(done.state, 'P', 2500)).toBeUndefined();
    expect(spans(done.state, piece)).toEqual(['2000-']);
    const pieceAt2500 = featureAt(done.state, piece, 2500);
    expect(pieceAt2500?.kind).toBe(FEATURE_KIND.Leaf);
    // 記録の所属は P のまま写す（計画の D8）。P は 2500 年に存在しないので、その年は最上位と読む。
    expect(pieceAt2500?.parentId).toBe(fid('P'));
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

// GPT の審査 1 回目の指摘: 一覧を揃えるために上位領域の錨を新しい地物の年で割ると、その錨の中に書かれた別の
// 下位領域の形もその年に写される。その後、前の年でその下位領域の形を変えると、変えた形が割った年で止まり、
// その年から元の形に戻っていた。
describe('一覧を揃えても、上位領域の錨の中に書かれた別の下位領域の形の編集は、後の年まで効く（F7 の審査）', () => {
  /** 頂点の削除（画面の［頂点を削除］と同じ組み立てと確定の束ね）。 */
  function deleteVertexAt(root: DomainProject, owner: string, vertex: string, year: number): DomainProject {
    const t = Y(year);
    const plan = buildVertexDeletePlan(
      { getRoot: () => root, getTime: () => t },
      { ownerFeatureId: fid(owner), vertexIds: new Set([asVertexId(vertex)]) },
    );
    if (plan === null) throw new Error('消せない');
    let n = 0;
    const res = createVertexDeleteBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`del-v${String((n += 1))}`),
      nextRingId: () => asRingId(`del-r${String((n += 1))}`),
    }).startProcess(createEditProposal(plan.featureId, t, plan.snapshot));
    if (res.status !== PROCESS_STATUS.Committed) throw new Error(`process:${res.status}:${JSON.stringify(res).slice(0, 400)}`);
    return res.state;
  }

  const vertexIdsOf = (root: DomainProject, id: string, year: number): string[] => {
    const f = featureAt(root, id, year);
    return f === undefined ? [] : referencedVertexIds(f).map(String);
  };

  /**
   * 国 P の錨の中に州 B（屋根の頂点 `B-roof` を持つ五角形）が書かれている。面 A は自分の錨を持つ最上位で、
   * 1500 年に所属変更で P の下へ入れる（A は自分の錨のまま）。
   */
  function countryWithRoofedState(): DomainProject {
    const corners: ReadonlyArray<readonly [string, number, number]> = [
      ['B-0', 12, 0],
      ['B-1', 22, 0],
      ['B-2', 22, 10],
      ['B-roof', 17, 13],
      ['B-3', 12, 10],
    ];
    const vertices = corners.map(([id, lon, lat]) => createVertex(asVertexId(id), createCoordinate(lon, lat)));
    const b = createLeafFeature(
      fid('B'),
      createBasicAttributes('B', 0, 1),
      PIECE_COLOR,
      createShape([createTerritoryRing(asRingId('r-B'), vertices.map((v) => v.id))]),
      { parentId: fid('P') },
    );
    const a = leafTile('A', 0, 0, 10, 10);
    const root = project([
      hist('P', [[0, null, [aggregate('P', ['B']), b], vertices]]),
      hist('A', [[0, null, [a.feature], a.vertices]]),
    ]);
    return reparent(root, 1500, ['A'], parentExisting(fid('P')));
  }

  const operations: ReadonlyArray<readonly [string, (s: DomainProject) => Done]> = [
    ['穴あけ', (s) => drill(s, 'A', 2000, 2, 2)],
    ['分割', (s) => split(s, 'A', 2000, 5)],
  ];
  for (const [label, operate] of operations) {
    it(`A を 2000 年に${label}した後、1750 年に B の頂点を削除しても、2000 年に頂点が戻らない`, () => {
      const s = countryWithRoofedState();
      expect(incons(s, { besidesPlacement: true })).toEqual([]);
      const done = operate(s);
      expect(childrenOf(done.state, 'P', 2000)).toEqual([...(childrenOf(s, 'P', 2000) ?? []), String(done.createdIds[0])]);
      expectSettled(done, [1500, 2000]);
      const after = deleteVertexAt(done.state, 'B', 'B-roof', 1750);
      expect(vertexIdsOf(after, 'B', 1750)).not.toContain('B-roof');
      expect(vertexIdsOf(after, 'B', 2000)).not.toContain('B-roof');
      expect(vertexIdsOf(after, 'B', 3000)).not.toContain('B-roof');
      expect(vertexIdsOf(after, 'B', 1000)).toContain('B-roof');
      expect(incons(after, { besidesPlacement: true })).toEqual([]);
    });
  }
});

// --- B77: 分割・穴あけで新しくできた地物は、元の地物と一緒に終わる -------------------------------------
//
// 所有者の答え（2026-12-10）: 元と一緒に終わる。新しくできた地物の終わりは、元の地物が確定の年から途切れずに
// 居続ける区間の終わり（自分の歴史でも、上位領域の歴史の錨の中でも）。直す前は終わりの無い 1 本の錨で作って
// いたので、元の地物が終わった後もずっと存在した。

/** 地物 `id` の居る区間（`開始-終わり`。終わりが無ければ `開始-`）。全部の歴史を見る。 */
function spans(root: DomainProject, id: string): string[] {
  return featurePresence(root.histories, fid(id), calendar).map(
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

/** 「この年に終わったことにする」。 */
const endHere = (root: DomainProject, id: string, year: number): DomainProject =>
  editInterval(root, buildEndHereIntent(fid(id), ownAnchorAt(root, id, year), Y(year)));

/** 存続期間の欄で、`anchorYear` 年に効いている錨に終わりを入れる。 */
const setEnd = (root: DomainProject, id: string, anchorYear: number, end: number): DomainProject =>
  editInterval(root, buildSetEndIntent(fid(id), ownAnchorAt(root, id, anchorYear), Y(end)));

/** 新しくできた地物（1 つ目）の id。 */
const created = (done: Done): string => String(done.createdIds[0]);

describe('分割・穴あけで新しくできた地物は、元の地物と一緒に終わる（B77）', () => {
  const operations: ReadonlyArray<readonly [string, (s: DomainProject, id: string, year: number) => Done]> = [
    ['分割', (s, id, year) => split(s, id, year, 5)],
    ['穴あけ', (s, id, year) => drill(s, id, year, 2, 2)],
  ];

  for (const [label, operate] of operations) {
    it(`${label}: 存続期間の欄で 1500 年に終わりを入れた面を 1300 年に${label}すると、新しくできた地物も 1500 年に終わる`, () => {
      const s = setEnd(flat(), 'A', 0, 1500);
      expect(spans(s, 'A')).toEqual(['0-1500']);
      const done = operate(s, 'A', 1300);
      expect(spans(done.state, 'A')).toEqual(['0-1500']);
      expect(spans(done.state, created(done))).toEqual(['1300-1500']);
      expect(featureAt(done.state, created(done), 1499)).toBeDefined();
      expect(featureAt(done.state, created(done), 1500)).toBeUndefined();
      expectSettled(done, [1300, 1499, 1500, 2000]);
    });

    it(`${label}: 「この年に終わったことにする」で 1500 年に終わらせた面を 1300 年に${label}すると、新しくできた地物も 1500 年に終わる`, () => {
      const s = endHere(flat(), 'A', 1500);
      const done = operate(s, 'A', 1300);
      expect(spans(done.state, created(done))).toEqual(['1300-1500']);
      expectSettled(done, [1300, 1500, 2000]);
    });

    it(`${label}: 終わりの無い面を${label}すると、新しくできた地物も終わらない`, () => {
      const done = operate(flat(), 'A', 1300);
      expect(spans(done.state, created(done))).toEqual(['1300-']);
      expectSettled(done, [1300, 9000]);
    });

    it(`${label}: 一度終わって後の年にまた現れる面を、終わる前の年に${label}すると、新しくできた地物は最初の終わりで終わり、後の年に戻らない`, () => {
      const a = leafTile('A', 0, 0, 10, 10);
      const root = project([
        hist('A', [
          [0, 1500, [a.feature], a.vertices],
          [1700, null, [a.feature], a.vertices],
        ]),
      ]);
      expect(incons(root)).toEqual([]);
      const done = operate(root, 'A', 1300);
      expect(spans(done.state, created(done))).toEqual(['1300-1500']);
      // 元の地物の後の年の錨は今までどおり（元の形のまま、1700 年からまた現れる）。
      expect(spans(done.state, 'A')).toEqual(['0-1500', '1700-']);
      const later = featureAt(done.state, 'A', 1800);
      expect(later === undefined ? [] : referencedVertexIds(later).map(String)).toEqual(
        referencedVertexIds(a.feature).map(String),
      );
      expectSettled(done, [1300, 1600, 1800]);
    });

    it(`${label}: 州が国と一緒に 2500 年に終わるなら、新しくできた地物も 2500 年に終わり、一覧からも外れる`, () => {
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
      expect(spans(done.state, created(done))).toEqual(['2000-2500']);
      expect(featureAt(done.state, 'P', 2500)).toBeUndefined();
      expectSettled(done, [2000, 2500]);
    });

    it(`${label}: 州が 3000 年に終わって国から居なくなるなら、新しくできた地物も 3000 年に終わり、その年の国の一覧から外れる`, () => {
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
      expect(spans(done.state, created(done))).toEqual(['2000-3000']);
      expect(childrenOf(done.state, 'P', 2000)).toEqual(['A', 'B', created(done)]);
      expect(childrenOf(done.state, 'P', 3000)).toEqual(['B']);
      expectSettled(done, [2000, 3000]);
    });

    it(`${label}: 国のただ 1 つの州（どちらも自分の歴史を持つ）を 1500 年に終わらせて国も一緒に終わった後、1300 年に${label}すると、新しくできた地物も 1500 年に終わり、国は 1500 年に消えたまま`, () => {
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
      expect(spans(done.state, created(done))).toEqual(['1300-1500']);
      expect(spans(done.state, 'P')).toEqual(['0-1500']);
      expectSettled(done, [1300, 1500, 2000]);
    });

    it(`${label}: ただ 1 つの州が国と一緒に 1500 年に終わる（どちらの歴史の錨にも終わりが書いてある）なら、新しくできた地物も 1500 年に終わり、国は 1500 年に消えたまま`, () => {
      const a = leafTile('A', 0, 0, 10, 10, 'P');
      const root = project([
        hist('P', [[0, 1500, [aggregate('P', ['A'])], []]]),
        hist('A', [[0, 1500, [a.feature], a.vertices]]),
      ]);
      expect(incons(root)).toEqual([]);
      const done = operate(root, 'A', 1300);
      expect(childrenOf(done.state, 'P', 1300)).toEqual(['A', created(done)]);
      expect(spans(done.state, created(done))).toEqual(['1300-1500']);
      expect(spans(done.state, 'P')).toEqual(['0-1500']);
      expectSettled(done, [1300, 1500, 2000]);
    });

    it(`${label}: 直轄領を持つ国の州を 1500 年に終わらせた後、1300 年に${label}すると、新しくできた地物も 1500 年に終わり、その年の国の一覧から外れる`, () => {
      let s = reparent(flat(), 1000, ['A'], parentExisting(fid('B')));
      const dd = directDomainAt(s, 1000);
      s = endHere(s, 'A', 1500);
      expect(childrenOf(s, 'B', 1500)).toEqual([dd]);
      const done = operate(s, 'A', 1300);
      expect(childrenOf(done.state, 'B', 1300)).toEqual(['A', dd, created(done)]);
      expect(spans(done.state, created(done))).toEqual(['1300-1500']);
      expect(childrenOf(done.state, 'B', 1500)).toEqual([dd]);
      expectSettled(done, [1000, 1300, 1500]);
    });
  }

  it('分割: 1400 年に名前を変えた後で 1500 年に終わらせた面（錨が 2 本）を 1300 年に分割しても、新しくできた地物は 1500 年に終わる', () => {
    // 1400 年の錨は名前だけ違う（形は同じ）。分割の後、元の地物は 1400 年から分割前の形に戻るので新しくできた
    // 地物と重なり、競合解決のダイアログが出る。新しくできた地物を優先して解く。
    const a = leafTile('A', 0, 0, 10, 10);
    const renamed = { ...a.feature, attributes: createBasicAttributes('改名', 0, 1) };
    let s = project([
      hist('A', [
        [0, null, [a.feature], a.vertices],
        [1400, null, [renamed], a.vertices],
      ]),
    ]);
    s = endHere(s, 'A', 1500);
    // 1300 年に効いている錨は終わりを書いていない（終わりは 1400 年の錨にだけ書かれる）。
    const own = s.histories.find((h) => h.featureId === fid('A'));
    const at1300 = own === undefined ? undefined : resolveAt(own.series, Y(1300), calendar);
    expect(at1300?.kind === 'present' ? at1300.entry.end : 'absent').toBeNull();
    const done = split(s, 'A', 1300, 5, true);
    expect(spans(done.state, created(done))).toEqual(['1300-1500']);
    expectSettled(done, [1300, 1400, 1500]);
  });

  it('分割: 新しくできた地物が使い回した頂点が、元の地物の終わりより後の年に動いても、新しくできた地物はその年に現れない', () => {
    // A（1500 年に終わる）の下の辺を、三角形 Z が共有する。Z は 1600 年にその辺の両端を下へ動かす。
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
    expect(spans(done.state, piece)).toEqual(['1300-1500']);
    const pieceHistory = done.state.histories.find((h) => h.featureId === fid(piece));
    expect(pieceHistory?.series.entries.map((e) => (e.start as { year: number }).year)).toEqual([1300]);
    expectSettled(done, [1300, 1500, 1600]);
  });
});
