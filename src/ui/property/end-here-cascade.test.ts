// 「この年で終了する」の確定が、上位領域と直轄領を正しく動かすこと（バグ狩り hunt6 の F4・F8）。
//
// F4: 下位領域を終わらせると、上位領域は、下位領域が居ない間だけ存在せず、下位領域が戻る年からまた存在する。上位領域の記録は
//     切らず、存在しないことは読む側が決める（問 2 の段 Q2-7）。終了年を消せば、上位領域もその上も一緒に戻る。押す前の
//     ダイアログもその年を言う。
// F8: 終わらせる地物の直轄領が、後の年に別の上位領域から移ってきたものだと、移ってくる前の年の分まで消えていた。
//     直轄領を切るのは、その直轄領が終わらせる地物を指している年だけにする。
//
// 操作は画面と同じ道（所属変更・合体の提案 → 本物の束ね、終わらせるは `createLiveIntervalBinding`）で確定し、
// 確定の後に、読み込みの検査・取り消し・やり直し・保存して開き直す、を見る。
//
//   npx vitest run src/ui/property/end-here-cascade.test.ts

import { describe, expect, it } from 'vitest';

import { parentCreate, parentExisting, parentNone, type ParentDecision } from '../../domain/affiliation/decision';
import { planEnding, type CascadedEnd } from '../../domain/affiliation/interval-edit';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { createAnchorEntry } from '../../domain/anchor-series';
import { createBasicAttributes } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { toAffiliationEditProposal } from '../../domain/editing/apply-affiliation-proposal';
import type { Feature } from '../../domain/feature';
import { createIdGeneratorState } from '../../domain/id-generator';
import { asFeatureId, asRingId, asVertexId, type ShapeToolIdPorts } from '../../domain/ids';
import { MERGE_STATUS, toMergeEditProposal } from '../../domain/merge/index';
import { PROPERTY_DECISION } from '../../domain/merge/decision';
import {
  autoRepairOnLoad,
  checkConsistency,
  manifestToProject,
  parseManifest,
  PARSE_OUTCOME,
  serialize,
  type DomainProject,
  type FeatureHistory,
} from '../../domain/persistence/index';
import { effectiveParentId } from '../../domain/hierarchy/effective-parent';
import { deleteFeatureFromHistories } from '../../domain/deletion/bundle';
import { collectRawIds } from '../../domain/promotion/materialize-over-time';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import type { Vertex } from '../../domain/vertex';
import { createLiveAffiliationBinding, createLiveMergeBinding } from '../consistency-binding';
import { createLiveIntervalBinding } from '../consistency-interval-binding';
import { existingFeaturesAt, featuresAt, verticesAt } from '../live-lookup';

import { cascadedDoneStatus, cascadedImpactLines, cascadedImpactsFrom } from './end-here-impact';
import { buildChangeStartIntent, buildDeleteAnchorIntent, buildEndHereIntent, buildSetEndIntent, endHereTargetOf } from './interval-edit';
import { applyToEnd } from '../../test-support/apply-to-end';
import { childIdsIn } from '../../domain/hierarchy/fixtures-existence';
import { mergeOnScreen } from '../../test-support/screen-proposals';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const Y = timePointYear;

// --- 道具 ---------------------------------------------------------------------------

function project(histories: readonly FeatureHistory[]): DomainProject {
  return {
    histories,
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

function own(id: string, records: ReadonlyArray<readonly [number, readonly Feature[], readonly Vertex[]]>): FeatureHistory {
  return {
    featureId: fid(id),
    series: {
      entries: records.map(([start, features, vertices]) =>
        createAnchorEntry(anchorOf(`anc-${id}-${String(start)}`, features, vertices), Y(start), null),
      ),
    },
  };
}

/** 最上位の面 A〜F（形を持つ末端地物。隣と角の頂点を共有する）。 */
function flat(): DomainProject {
  const tiles: ReturnType<typeof leafTile>[] = [];
  return project(
    ['A', 'B', 'C', 'D', 'E', 'F'].map((id, i) => {
      const t = leafTile(id, (i % 3) * 10, Math.floor(i / 3) * 10, 10, 10, undefined, tiles);
      tiles.push(t);
      return own(id, [[0, [t.feature], t.vertices]]);
    }),
  );
}

function incons(root: DomainProject): string[] {
  return checkConsistency(root, calendar).inconsistencies.map(
    (i) => `${i.detail ?? ''}:${i.featureIds.map(String).join(',')}@${i.atTime == null ? '-' : String(i.atTime.year)}`,
  );
}

function reopen(root: DomainProject): DomainProject {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(`parse: ${parsed.outcome}`);
  return manifestToProject(parsed.manifest);
}

const byId = (root: DomainProject, year: number): Map<string, Feature> =>
  new Map(featuresAt(root, Y(year)).map((f) => [String(f.id), f]));

/**
 * その年に `id` が存在すれば **実効の**親（最上位とみなされるなら null）、存在しなければ undefined
 * を返す。B191 段階 4 以後は上位領域が存在しない年も記録は指したままなので、その年の状態に参照先が
 * 存在するかで判定する（存在しなければ最上位）。
 */
function parentAt(root: DomainProject, id: string, year: number): string | null | undefined {
  const present = byId(root, year);
  const f = present.get(id);
  if (f === undefined) return undefined;
  const parent = effectiveParentId(f, new Set([...present.values()].map((x) => x.id)));
  return parent === undefined ? null : String(parent);
}

/** その年に集約地物 `id` の下位領域として存在する地物（並べ替え済み）。`id` が居なければ undefined。 */
function childrenAt(root: DomainProject, id: string, year: number): string[] | undefined {
  const present = byId(root, year);
  if (present.get(id)?.kind !== 'aggregate') return undefined;
  return [...present.values()].filter((f) => f.parentId === fid(id)).map((f) => String(f.id)).sort();
}

function idOf(root: DomainProject, year: number, pred: (f: Feature) => boolean): string {
  const f = featuresAt(root, Y(year)).find(pred);
  if (f === undefined) throw new Error('not found');
  return String(f.id);
}

interface Done {
  readonly state: DomainProject;
  readonly undo: DomainProject;
  readonly redo: DomainProject;
}

function undoRedo(res: { status: string; state?: DomainProject; command?: { undo: (s: DomainProject) => { state: DomainProject }; redo: (s: DomainProject) => { state: DomainProject } } }): Done {
  if (res.status !== PROCESS_STATUS.Committed || res.state === undefined || res.command === undefined) {
    throw new Error(`確定しなかった: ${JSON.stringify(res).slice(0, 300)}`);
  }
  const undo = res.command.undo(res.state).state;
  return { state: res.state, undo, redo: res.command.redo(undo).state };
}

let seq = 0;

/** 所属変更（画面と同じく対象を末端へ畳む）。 */
function reparent(root: DomainProject, year: number, targets: readonly string[], decision: ParentDecision): DomainProject {
  const t = Y(year);
  const features = existingFeaturesAt(root, t);
  const r = buildAffiliationProposalForTargets(features, targets.map(fid), decision, {
    idState: createIdGeneratorState(),
    now: () => 1,
    reservedIds: collectRawIds(root),
    vertexStore: verticesAt(root, t),
  });
  if (r.status !== 'proposal') throw new Error(`所属変更の提案が断られた: ${JSON.stringify(r).slice(0, 300)}`);
  const p = `r${String((seq += 1))}`;
  let n = 0;
  const res = createLiveAffiliationBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`${p}v${String((n += 1))}`),
    nextRingId: () => asRingId(`${p}r${String((n += 1))}`),
  }).startProcess(toAffiliationEditProposal(r.proposal, t));
  return undoRedo(res as Parameters<typeof undoRedo>[0]).state;
}

/** 合体（結合）。結果の地物の id は `m<連番>R<n>`。 */
function merge(root: DomainProject, year: number, targets: readonly string[], decision: ParentDecision): DomainProject {
  const t = Y(year);
  const features = featuresAt(root, t);
  const p = `m${String((seq += 1))}`;
  let n = 0;
  const ids: ShapeToolIdPorts = {
    nextFeatureId: () => asFeatureId(`${p}R${String((n += 1))}`),
    nextVertexId: () => asVertexId(`${p}v${String((n += 1))}`),
    nextRingId: () => asRingId(`${p}r${String((n += 1))}`),
  };
  const m = mergeOnScreen(root, t, {
    features,
    vertices: verticesAt(root, t),
    targetIds: targets.map(fid),
    parentDecision: decision,
    propertyDecision: { kind: PROPERTY_DECISION.New, properties: { attributes: createBasicAttributes(`${p}R`, 0, 1), color: features[0]!.color } },
    ids,
  } as Parameters<typeof mergeOnScreen>[2]);
  if (m.status !== MERGE_STATUS.Proposal) throw new Error(`合体の提案が断られた: ${JSON.stringify(m).slice(0, 300)}`);
  const res = createLiveMergeBinding({ getRoot: () => root, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId }).startProcess(
    toMergeEditProposal(m.proposal, t),
  );
  return undoRedo(res as Parameters<typeof undoRedo>[0]).state;
}

/** 存続期間の欄の操作を画面と同じ入口（`createLiveIntervalBinding.start`）で確定する。 */
function live(
  root: DomainProject,
  intent: Parameters<ReturnType<typeof createLiveIntervalBinding>['start']>[0],
): Done & { readonly cascaded: readonly CascadedEnd[] } {
  let n = 0;
  const begun = createLiveIntervalBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`iv${String((n += 1))}`),
    nextRingId: () => asRingId(`ir${String((n += 1))}`),
  }).start(intent);
  if (!begun.ok) throw new Error(`断られた: ${JSON.stringify(begun.reason)}`);
  return { ...undoRedo(begun.result as Parameters<typeof undoRedo>[0]), cascaded: begun.cascaded };
}

/** 「この年で終了する」（画面の入口の断りも通す）。押す前の板の材料（`planEnding`）も返す。 */
function endHere(root: DomainProject, id: string, year: number): Done & { readonly plan: ReturnType<typeof planEnding> } {
  const t = Y(year);
  const target = endHereTargetOf(root, fid(id), t, calendar);
  if (target.kind === 'refused') throw new Error(target.message);
  const plan = planEnding(root.histories, fid(id), t, calendar);
  return { ...live(root, buildEndHereIntent(fid(id), target.entry.anchor.id, t)), plan };
}

/** `id` の、その年に効いている錨の終わりを外す（存続期間の欄の「終わり」を空にする）。 */
function clearEnd(root: DomainProject, id: string, year: number): Done {
  const history = root.histories.find((h) => h.featureId === fid(id));
  const entry = history?.series.entries.filter((e) => e.start.year <= year && (e.end === null || e.end.year >= year)).at(-1);
  if (entry === undefined) throw new Error('錨が無い');
  return live(root, buildSetEndIntent(fid(id), entry.anchor.id, null));
}

/** 確定の後の共通の確かめ（検査・取り消し・やり直し・開き直し）。 */
function expectSound(
  before: DomainProject,
  done: Done,
  years: readonly number[],
): void {
  expect(incons(done.state)).toEqual([]);
  expect(JSON.stringify(serialize(done.undo))).toBe(JSON.stringify(serialize(before)));
  expect(JSON.stringify(serialize(done.redo))).toBe(JSON.stringify(serialize(done.state)));
  const re = reopen(done.state);
  expect(incons(re)).toEqual([]);
  expect(autoRepairOnLoad(re, calendar).project).toBe(re);
  for (const year of years) {
    expect([...byId(re, year).keys()].sort()).toEqual([...byId(done.state, year).keys()].sort());
  }
}

/** 押す前の板の材料の「一緒に終わるもの」（id@年→戻る年）。 */
function cascadedOf(plan: ReturnType<typeof planEnding> | { readonly cascaded: readonly CascadedEnd[] }): string[] {
  return (plan?.cascaded ?? []).map(
    (c) =>
      `${String(c.featureId)}@${String(c.at.year)}${c.returnsAt == null ? '' : `→${String(c.returnsAt.year)}`}${c.returnsAsLeaf ? '(leaf)' : ''}${c.whole ? '(whole)' : ''}`,
  );
}

/** 押す前のダイアログの「一緒に終わるもの」の行と、確定した後の画面の一番下の行（画面と同じ 1 本で組む）。 */
function noticeOf(root: DomainProject, cascaded: readonly CascadedEnd[]): { readonly lines: readonly string[]; readonly status: string } {
  const impacts = cascadedImpactsFrom(cascaded, (id, at) => byId(root, at.year).get(String(id))?.attributes.name ?? '');
  return { lines: cascadedImpactLines(impacts), status: cascadedDoneStatus(impacts, calendar) };
}

/** 所属変更で新しく作った集約地物（最上位の面 A〜F でないもの）。 */
const isNewAggregate = (f: Feature): boolean => f.kind === 'aggregate' && !['A', 'B', 'C', 'D', 'E', 'F'].includes(String(f.id));

// --- F4 ------------------------------------------------------------------------------

describe('F4 下位領域を終わらせると、上位領域は下位領域が居ない間だけ居なくなり、戻る年に戻る', () => {
  it('例の形: 1500 年に A の上位領域 N を作り、2000 年に A と B を合体して N の下に置く。A を 1500 年で終わらせる', () => {
    let s = flat();
    s = reparent(s, 1500, ['A'], parentCreate({ name: 'N' }, parentNone));
    const n = idOf(s, 1500, isNewAggregate);
    s = merge(s, 2000, ['A', 'B'], parentExisting(fid(n)));
    const r = idOf(s, 2000, (f) => f.parentId === fid(n));
    expect(incons(s)).toEqual([]);

    const done = endHere(s, 'A', 1500);
    expectSound(s, done, [1499, 1500, 1999, 2000]);
    expect(parentAt(done.state, n, 1499)).toBeUndefined(); // N は 1500 年に作った
    expect(parentAt(done.state, n, 1500)).toBeUndefined();
    expect(parentAt(done.state, n, 1999)).toBeUndefined();
    expect(childrenAt(done.state, n, 2000)).toEqual([r]);
    // 押す前の板: N は 1500 年から居なくなり、2000 年に戻る。
    expect(cascadedOf(done.plan)).toEqual([`${n}@1500→2000`]);
  });

  it('存続期間の欄で終わりを打つ（A の 1500 年の記録の終わりを 1600 年にする）ときも、N は 1600〜2000 年だけ居なくなる', () => {
    let s = flat();
    s = reparent(s, 1500, ['A'], parentCreate({ name: 'N' }, parentNone));
    const n = idOf(s, 1500, isNewAggregate);
    s = merge(s, 2000, ['A', 'B'], parentExisting(fid(n)));
    const entry = s.histories.find((h) => h.featureId === fid('A'))?.series.entries.find((e) => e.start.year === 1500);
    if (entry === undefined) throw new Error('A の 1500 年の記録が無い');

    const done = live(s, buildSetEndIntent(fid('A'), entry.anchor.id, Y(1600)));
    expectSound(s, done, [1599, 1600, 1999, 2000]);
    expect(childrenAt(done.state, n, 1599)).toEqual(['A']);
    expect(parentAt(done.state, n, 1600)).toBeUndefined();
    expect(childrenAt(done.state, n, 2000)).toHaveLength(1);
  });

  it('入れ子: 連合 U ＞ 国 N ＞ 州 A。N が途中だけ空になると U も途中だけ空になり、どちらも戻る年に戻る', () => {
    let s = flat();
    s = reparent(s, 1500, ['A'], parentCreate({ name: 'N' }, parentCreate({ name: 'U' }, parentNone)));
    const n = idOf(s, 1500, (f) => f.kind === 'aggregate' && f.parentId !== undefined);
    const u = idOf(s, 1500, (f) => f.kind === 'aggregate' && f.parentId === undefined);
    s = merge(s, 2000, ['A', 'B'], parentExisting(fid(n)));
    expect(incons(s)).toEqual([]);

    const done = endHere(s, 'A', 1500);
    expectSound(s, done, [1500, 1999, 2000]);
    for (const id of [n, u]) expect(parentAt(done.state, id, 1700)).toBeUndefined();
    expect(parentAt(done.state, n, 2000)).toBe(u);
    expect(childrenAt(done.state, u, 2000)).toEqual([n]);
    expect(cascadedOf(done.plan).sort()).toEqual([`${n}@1500→2000`, `${u}@1500→2000`].sort());
  });

  it('連合 U ＞ 国 N（州 A・後の年に州 R）。U は国 V も持つので、N が途中だけ空になっても U は残る', () => {
    const a = leafTile('A', 0, 0, 10, 10, 'N');
    const r = leafTile('R', 10, 0, 10, 10, 'N', [a]);
    const v = leafTile('V', 20, 0, 10, 10, 'U', [r]);
    const s = project([
      own('U', [[0, [aggregate('U')], []]]),
      own('N', [
        [0, [aggregate('N', 'U')], []],
        [2000, [aggregate('N', 'U')], []],
      ]),
      own('V', [[0, [v.feature], v.vertices]]),
      own('A', [[0, [a.feature], a.vertices]]),
      own('R', [[2000, [r.feature], r.vertices]]),
    ]);
    expect(incons(s)).toEqual([]);

    const done = endHere(s, 'A', 1500);
    expectSound(s, done, [1499, 1500, 1999, 2000]);
    expect(childrenAt(done.state, 'N', 1499)).toEqual(['A']);
    expect(parentAt(done.state, 'N', 1700)).toBeUndefined();
    expect(childrenAt(done.state, 'U', 1700)).toEqual(['V']);
    expect(childrenAt(done.state, 'N', 2000)).toEqual(['R']);
    expect(childrenAt(done.state, 'U', 2000)).toEqual(['N', 'V']);
    expect(cascadedOf(done.plan)).toEqual(['N@1500→2000']);
  });

  it('下位領域が戻らない形（後ろ側が全部空）は、上位領域もその年から存在しない', () => {
    let s = flat();
    s = reparent(s, 1000, ['A', 'B'], parentCreate({ name: 'N' }, parentNone));
    const n = idOf(s, 1000, isNewAggregate);
    s = endHere(s, 'B', 1200).state;
    expect(incons(s)).toEqual([]);

    const done = endHere(s, 'A', 1500);
    expectSound(s, done, [1499, 1500, 3000]);
    expect(childrenAt(done.state, n, 1499)).toEqual(['A']);
    expect(parentAt(done.state, n, 1500)).toBeUndefined();
    expect(parentAt(done.state, n, 3000)).toBeUndefined();
    expect(cascadedOf(done.plan)).toEqual([`${n}@1500`]);
  });

  it('確定の年には空にならない形（B239 の「終わらせる」版）: N に A・B。B は 1700 年に終わり、C が 1800 年に入る。A を 1500 年で終わらせる', () => {
    let s = flat();
    s = reparent(s, 1500, ['A', 'B'], parentCreate({ name: 'N' }, parentNone));
    const n = idOf(s, 1500, isNewAggregate);
    s = endHere(s, 'B', 1700).state;
    s = reparent(s, 1800, ['C'], parentExisting(fid(n)));
    expect(incons(s)).toEqual([]);

    const done = endHere(s, 'A', 1500);
    expectSound(s, done, [1500, 1700, 1799, 1800]);
    expect(childrenAt(done.state, n, 1600)).toEqual(['B']);
    expect(parentAt(done.state, n, 1750)).toBeUndefined();
    expect(childrenAt(done.state, n, 1800)).toEqual(['C']);
    expect(cascadedOf(done.plan)).toEqual([`${n}@1700→1800`]);
  });
});

// --- F4 と「終わりを外す」 ----------------------------------------------------------------

// 終了年を外すと、終了させたときに最上位になった下位領域は、延ばした期間だけ元の上位領域の下へ戻る（裁定
// 2026-11-08）。一緒に存在しなくなった上位領域（ここでは U）も、さらに上の上位領域も戻る（B259。所有者の答え
// 2026-12-11、問 2）。
describe('F4 の形で終わらせた後に、終わりを外す（2026-11-08 の裁定: 延ばした期間だけ下位領域を元の上位領域の下へ戻す）', () => {
  /** 連合 U ＞ 国 N ＞ 州 A を 1000 年に作る。 */
  function union(): { readonly s: DomainProject; readonly n: string; readonly u: string } {
    const s = reparent(flat(), 1000, ['A'], parentCreate({ name: 'N' }, parentCreate({ name: 'U' }, parentNone)));
    return {
      s,
      n: idOf(s, 1000, (f) => f.kind === 'aggregate' && f.parentId !== undefined),
      u: idOf(s, 1000, (f) => f.kind === 'aggregate' && f.parentId === undefined),
    };
  }

  it('集約地物を終わらせる形: U には 2000 年から国 C が入る。N を 1500 年で終わらせると U は 1500〜2000 年だけ居ない。N の終わりを外すと A は N の下へ戻る', () => {
    const { s: s0, n, u } = union();
    const s = reparent(s0, 2000, ['C'], parentExisting(fid(u)));
    expect(incons(s)).toEqual([]);

    const ended = endHere(s, n, 1500);
    expectSound(s, ended, [1499, 1500, 2000]);
    expect(ended.plan?.promoted).toEqual([fid('A')]);
    expect(cascadedOf(ended.plan)).toEqual([`${u}@1500→2000`]);
    expect(parentAt(ended.state, u, 1700)).toBeUndefined();
    expect(childrenAt(ended.state, u, 2000)).toEqual(['C']);

    const done = clearEnd(ended.state, n, 1000);
    expectSound(ended.state, done, [1499, 1500, 1999, 2000]);
    expect(parentAt(done.state, 'A', 1500)).toBe(n);
    expect(parentAt(done.state, 'A', 2000)).toBe(n);
    expect(parentAt(done.state, u, 1700)).toBeNull();
    expect(parentAt(done.state, n, 1700)).toBe(u);
    expect(parentAt(done.state, n, 2000)).toBe(u);
    expect(childrenAt(done.state, u, 2000)).toEqual(['C', n].sort());
  });

  it('対照: 後ろ側が全部空になる形（U ＞ N ＞ A だけ）。N を終わらせてから終わりを外すと、A は N の下へ、N は U の下へ戻る', () => {
    const { s, n, u } = union();
    const ended = endHere(s, n, 1500);
    expectSound(s, ended, [1499, 1500, 2000]);
    expect(cascadedOf(ended.plan)).toEqual([`${u}@1500`]);

    const done = clearEnd(ended.state, n, 1000);
    expectSound(ended.state, done, [1499, 1500, 2000]);
    expect(parentAt(done.state, 'A', 1500)).toBe(n);
    expect(parentAt(done.state, u, 1500)).toBeNull();
    expect(parentAt(done.state, n, 1500)).toBe(u);
  });

  it('いちばん下の州を終わらせる形: A を 1500 年で終わらせると N も U もその年から存在せず、A の終わりを外すと両方戻る', () => {
    const { s, n, u } = union();
    const ended = endHere(s, 'A', 1500);
    expectSound(s, ended, [1499, 1500, 2000]);
    expect(cascadedOf(ended.plan).sort()).toEqual([`${n}@1500`, `${u}@1500`].sort());
    expect([parentAt(ended.state, n, 1700), parentAt(ended.state, u, 1700)]).toEqual([undefined, undefined]);

    const done = clearEnd(ended.state, 'A', 1000);
    expectSound(ended.state, done, [1499, 1500, 2000]);
    expect([parentAt(done.state, 'A', 1700), parentAt(done.state, n, 1700), parentAt(done.state, u, 1700)]).toEqual([n, u, null]);
  });

  /** 1000 年からの連合 U ＞ 国 N ＞ 州 A（A のほかに下位領域は無く、どれにも終わりが無い）。`shapelessFrom` の年から A は形を無くす。 */
  function lone(shapelessFrom?: number): DomainProject {
    const a = leafTile('A', 0, 0, 10, 10, 'N');
    return project([
      own('U', [[1000, [aggregate('U')], []]]),
      own('N', [
        [1000, [aggregate('N', 'U')], []],
        ...(shapelessFrom === undefined ? [] : [[shapelessFrom, [aggregate('N', 'U')], []] as const]),
      ]),
      own('A', [[1000, [a.feature], a.vertices], ...(shapelessFrom === undefined ? [] : [[shapelessFrom, [], []] as const])]),
    ]);
  }
  const lineage = (root: DomainProject, year: number) => [year, ...['A', 'N', 'U'].map((id) => parentAt(root, id, year))];

  it('ただ 1 つの州の開始年を新しいほうへ動かし、保存して開き直してから元の年へ戻すと、国と連合も戻る（B378）', () => {
    const s = lone();
    const id = s.histories[2]!.series.entries[0]!.anchor.id;
    const moved = live(s, buildChangeStartIntent(fid('A'), id, Y(1500)));
    expectSound(s, moved, [999, 1000, 1499, 1500]);
    expect(lineage(moved.state, 1200)).toEqual([1200, undefined, undefined, undefined]);
    const back = live(reopen(moved.state), buildChangeStartIntent(fid('A'), id, Y(1000)));
    for (const year of [999, 1000, 1200, 1499, 1500, 2000]) expect(lineage(back.state, year)).toEqual(lineage(s, year));
  });

  it('ただ 1 つの州の終了年を書き、保存して開き直してから消すと、国と連合も戻る（B378 と同じ形の終わりの側）', () => {
    const s = lone();
    const id = s.histories[2]!.series.entries[0]!.anchor.id;
    const ended = live(s, buildSetEndIntent(fid('A'), id, Y(1500)));
    expectSound(s, ended, [999, 1000, 1499, 1500]);
    const back = live(reopen(ended.state), buildSetEndIntent(fid('A'), id, null));
    for (const year of [999, 1000, 1499, 1500, 2000]) expect(lineage(back.state, year)).toEqual(lineage(s, year));
  });

  it('形を無くした年の記録を持つ州: その開始年を古いほうへ動かしてから歴史の錨を削除すると、州も国も連合も続けて存在する', () => {
    const s = lone(1500);
    const id = s.histories[2]!.series.entries[1]!.anchor.id;
    const moved = live(s, buildChangeStartIntent(fid('A'), id, Y(1200)));
    expect(lineage(moved.state, 1300)).toEqual([1300, undefined, undefined, undefined]);
    const done = live(moved.state, buildDeleteAnchorIntent(fid('A'), id));
    expectSound(moved.state, done, [1199, 1200, 1499, 1500]);
    for (const year of [1100, 1300, 1700]) expect(lineage(done.state, year)).toEqual([year, 'N', 'U', null]);
  });

  it('途中の年だけ州の居ない国 A が並ぶ連合 U: 国 B の終了年を 1400 年にしてから消すと、U は 1400〜1600 年も戻る', () => {
    const a1 = leafTile('A1', 0, 0, 10, 10, 'A');
    const b1 = leafTile('B1', 20, 0, 10, 10, 'B');
    const a2 = leafTile('A2', 0, 0, 10, 10, 'A');
    const s = project([
      own('U', [[0, [aggregate('U')], []]]),
      own('A', [
        [0, [aggregate('A', 'U')], []],
        [1300, [aggregate('A', 'U')], []],
        [1600, [aggregate('A', 'U')], []],
      ]),
      own('B', [[0, [aggregate('B', 'U')], []]]),
      { featureId: fid('A1'), series: { entries: [createAnchorEntry(anchorOf('anc-A1-0', [a1.feature], a1.vertices), Y(0), Y(1300))] } },
      own('A2', [[1600, [a2.feature], a2.vertices]]),
      own('B1', [[0, [b1.feature], b1.vertices]]),
    ]);
    expect(incons(s)).toEqual([]);
    const anchor = s.histories[2]!.series.entries[0]!.anchor.id;
    const ended = live(s, buildSetEndIntent(fid('B'), anchor, Y(1400)));
    expect(cascadedOf(ended)).toEqual(['U@1400→1600']);
    const done = clearEnd(ended.state, 'B', 0);
    expectSound(ended.state, done, [1299, 1399, 1400, 1599, 1600]);
    for (const year of [1350, 1450, 1700]) {
      expect([year, parentAt(done.state, 'U', year), parentAt(done.state, 'B', year)]).toEqual([year, null, 'U']);
    }
  });

  it('直轄領を持つ国のただ 1 つの州を終わらせると、国は直轄領と同じ形の末端地物になる', () => {
    const { s, db } = bWithDirectDomain();
    const ended = endHere(s, 'A', 2000);
    expectSound(s, ended, [1999, 2000, 2500]);
    expect(cascadedOf(ended.plan)).toEqual([]);
    const domain = byId(s, 2500).get(db);
    expect(domain?.kind).toBe('leaf');
    expect(byId(ended.state, 2500).get('B')).toMatchObject({ kind: 'leaf', shape: domain?.kind === 'leaf' && domain.shape });
    expect(byId(ended.state, 2500).has(db)).toBe(false);
  });

  it('下位領域の居なくなった国の終了年に年を書くと、その年まで 1 枚の面になる。その土地に別の地物 X が置かれていれば、競合解決のダイアログで止まる', () => {
    const ended = live(lone(), buildEndHereIntent(fid('A'), lone().histories[2]!.series.entries[0]!.anchor.id, Y(1500))).state;
    const lastOfN = ended.histories.find((h) => h.featureId === fid('N'))!.series.entries.at(-1)!;
    expect([lastOfN.start.year, lastOfN.end]).toEqual([1000, null]);
    const intent = buildSetEndIntent(fid('N'), lastOfN.anchor.id, Y(1800));

    const extended = live(ended, intent);
    expectSound(ended, extended, [1499, 1500, 1799, 1800]);
    for (const [year, kind] of [[1499, 'aggregate'], [1500, 'leaf'], [1799, 'leaf'], [1800, undefined]] as const) {
      expect([year, byId(extended.state, year).get('N')?.kind]).toEqual([year, kind]);
      expect(parentAt(extended.state, 'U', year)).toBe(year < 1800 ? null : undefined);
    }

    const x = leafTile('X', 2, 2, 6, 6);
    const placed = project([...ended.histories, own('X', [[1600, [x.feature], x.vertices]])]);
    expect(incons(placed)).toEqual([]);
    let n = 0;
    const begun = createLiveIntervalBinding({
      getRoot: () => placed,
      nextVertexId: () => asVertexId(`iv${String((n += 1))}`),
      nextRingId: () => asRingId(`ir${String((n += 1))}`),
    }).start(intent);
    if (!begun.ok) throw new Error(`断られた: ${JSON.stringify(begun.reason)}`);
    if (begun.result.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`競合で止まらなかった: ${begun.result.status}`);
    expect(begun.result.conflicts.map((c) => [String(c.a.featureId), String(c.b.featureId)].sort())).toEqual([['N', 'X']]);
  });

  /**
   * 連合 U の終了年の編集 `intent` を、面 X（`from`〜`until` 年）を置いた記録に適用し、確認された重なり（相手と、
   * 重なり始める年）を返す。
   */
  function askedWithX(root: DomainProject, intent: ReturnType<typeof buildSetEndIntent>, from: number, until: number | null): unknown[] {
    const x = leafTile('X', 2, 2, 6, 6);
    const placed = project([
      ...root.histories,
      { featureId: fid('X'), series: { entries: [createAnchorEntry(anchorOf('anc-X', [x.feature], x.vertices), Y(from), until === null ? null : Y(until))] } },
    ]);
    expect(incons(placed)).toEqual([]);
    let n = 0;
    const begun = createLiveIntervalBinding({
      getRoot: () => placed,
      nextVertexId: () => asVertexId(`iv${String((n += 1))}`),
      nextRingId: () => asRingId(`ir${String((n += 1))}`),
    }).start(intent);
    if (!begun.ok) throw new Error(`断られた: ${JSON.stringify(begun.reason)}`);
    if (begun.result.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`競合で止まらなかった: ${begun.result.status}`);
    return begun.result.conflicts.map((c) => [
      [String(c.a.featureId), String(c.b.featureId)].includes('X'),
      c.time.kind === 'range' ? c.time.from.year : c.time.at.year,
    ]);
  }
  const lastOf = (root: DomainProject, id: string) => root.histories.find((h) => h.featureId === fid(id))!.series.entries.at(-1)!;

  it('州が終わって国も連合も存在しなくなった後に、連合の終了年に年を書くと、最後に存在した年からその年まで連合が 1 枚の面で続く。その土地に別の地物 X が置かれていれば、競合解決のダイアログで止まる', () => {
    const ended = live(lone(), buildEndHereIntent(fid('A'), lone().histories[2]!.series.entries[0]!.anchor.id, Y(1500))).state;
    const intent = buildSetEndIntent(fid('U'), lastOf(ended, 'U').anchor.id, Y(1800));

    const extended = live(ended, intent);
    expectSound(ended, extended, [1499, 1500, 1799, 1800]);
    // 国 N の記録は連合を指すが、その年に存在しないので数えない。
    for (const [year, kind] of [[1499, 'aggregate'], [1500, 'leaf'], [1799, 'leaf'], [1800, undefined]] as const) {
      expect([year, byId(extended.state, year).get('U')?.kind]).toEqual([year, kind]);
    }
    expect(childrenAt(extended.state, 'U', 1600)).toBeUndefined();
    // 重なりを確認し始める年と自動配色を合わせる年は、連合が最後に存在した年（設定した終了年の 1800
    // 年ではない）。
    let n = 0;
    const prepared = createLiveIntervalBinding({
      getRoot: () => ended,
      nextVertexId: () => asVertexId(`iv${String((n += 1))}`),
      nextRingId: () => asRingId(`ir${String((n += 1))}`),
    }).prepare([intent]);
    expect(prepared.ok && [prepared.proposal.anchorTime.year, prepared.recolorAt.year]).toEqual([1500, 1500]);

    // X が居るのは 1600〜1700 年だけ。書いた終了年（1800 年）より前に終わる面とも、重なりを確認する。
    expect(askedWithX(ended, intent, 1600, 1700)).toEqual([[true, 1600]]);
    expect(askedWithX(ended, intent, 1600, null)).toEqual([[true, 1600]]);
  });

  it('連合の終了年が、連合が最後に存在した年より新しい年に書いてある形: より新しい年へ変更すると、最後に存在した年から先の重なりを確認する。終了年を消すと、何も現れないので重なりを聞かない', () => {
    // 連合 U に終了年 1700 を書いてから、州 A を 1500 年で終わらせる。1500〜1700 年は、連合の記録はあるが存在しない。
    const written = live(lone(), buildSetEndIntent(fid('U'), lastOf(lone(), 'U').anchor.id, Y(1700))).state;
    const ended = live(written, buildEndHereIntent(fid('A'), written.histories.find((h) => h.featureId === fid('A'))!.series.entries[0]!.anchor.id, Y(1500))).state;
    expect([1499, 1500, 1699].map((year) => byId(ended, year).get('U')?.kind)).toEqual(['aggregate', undefined, undefined]);
    const anchorId = ended.histories.find((h) => h.featureId === fid('U'))!.series.entries.find((e) => e.end?.year === 1700)!.anchor.id;

    // X が居るのは 1550〜1650 年だけ（元の終了年 1700 年より前）。
    expect(askedWithX(ended, buildSetEndIntent(fid('U'), anchorId, Y(1800)), 1550, 1650)).toEqual([[true, 1550]]);
    const cleared = live(ended, buildSetEndIntent(fid('U'), anchorId, null));
    expectSound(ended, cleared, [1499, 1500, 1699, 1700]);
    expect([1499, 1500, 1800].map((year) => byId(cleared.state, year).get('U')?.kind)).toEqual(['aggregate', undefined, undefined]);
  });
});

// --- F4 の審査（GPT の 1 回目）: 一緒に終わるものの一覧を、全部の処理が終わった後の記録から組む --------------

describe('F4 の審査: 一緒に終わる上位領域の一覧と文は、確定の後の記録と合う', () => {
  it('指摘 1: U ＞ N ＞ A（A は 1000 年から）。2000 年に A を U の直下へ移し、A の 1000 年の錨を削除する。N は「記録ごと無くなる」、U は 2000 年に再び現れると言う', () => {
    const a = leafTile('A', 0, 0, 10, 10);
    let s = project([own('A', [[1000, [a.feature], a.vertices]])]);
    s = reparent(s, 1000, ['A'], parentCreate({ name: 'N' }, parentCreate({ name: 'U' }, parentNone)));
    const n = idOf(s, 1000, (f) => f.kind === 'aggregate' && f.parentId !== undefined);
    const u = idOf(s, 1000, (f) => f.kind === 'aggregate' && f.parentId === undefined);
    s = reparent(s, 2000, ['A'], parentExisting(fid(u)));
    expect(incons(s)).toEqual([]);
    const entry = s.histories.find((h) => h.featureId === fid('A'))?.series.entries.find((e) => e.start.year === 1000);
    if (entry === undefined) throw new Error('A の 1000 年の錨が無い');

    const done = live(s, buildDeleteAnchorIntent(fid('A'), entry.anchor.id));
    expectSound(s, done, [1000, 2000]);
    expect([1000, 2000].map((year) => parentAt(done.state, u, year))).toEqual([undefined, null]);
    expect(cascadedOf(done).sort()).toEqual([`${n}@1000(whole)`, `${u}@1000→2000`].sort());
  });

  it('指摘 2: N に A・B。B は 1700 年に終わり、C が 1800 年に入る。A を 1500 年で終わらせると、N が終わる年は 1700 年と言う', () => {
    let s = flat();
    s = reparent(s, 1500, ['A', 'B'], parentCreate({ name: 'N' }, parentNone));
    const n = idOf(s, 1500, isNewAggregate);
    const name = byId(s, 1500).get(n)?.attributes.name ?? '';
    s = endHere(s, 'B', 1700).state;
    s = reparent(s, 1800, ['C'], parentExisting(fid(n)));

    const done = endHere(s, 'A', 1500);
    const { lines, status } = noticeOf(s, done.plan?.cascaded ?? []);
    expect(lines).toEqual([
      `集約地物「${name}」は下位領域がなくなるため、1700年で終了します`,
      `同時に終了する集約地物「${name}」は、1800年から再び存在します`,
    ]);
    expect(status).toBe(`下位領域がなくなった「${name}」も、1700年で終了しました。同時に終了した「${name}」は、1800年から再び存在します。`);
  });

  it('指摘 3 の 1: 切った区間の後にもともと居ない年があっても、戻る年を拾う（N は 1700〜1800 年に一緒に終わり、2000 年に戻る）', () => {
    let s = flat();
    s = reparent(s, 1500, ['A'], parentCreate({ name: 'N' }, parentNone));
    const n = idOf(s, 1500, isNewAggregate);
    s = merge(s, 2000, ['A', 'B'], parentExisting(fid(n)));
    s = reparent(s, 1800, ['A'], parentNone);
    expect(incons(s)).toEqual([]);
    expect(parentAt(s, n, 1900)).toBeUndefined();

    const done = endHere(s, 'A', 1700);
    expectSound(s, done, [1699, 1700, 2000]);
    expect(cascadedOf(done.plan)).toEqual([`${n}@1700→2000`]);
  });

  it('指摘 3 の 2: 戻るときに形を持つ末端地物として戻るなら、そう言う（B は 1700〜2000 年に一緒に終わり、2000 年に末端地物として戻る）', () => {
    let s = endHere(flat(), 'A', 2000).state;
    s = reparent(s, 1500, ['A'], parentExisting(fid('B')));
    const db = idOf(s, 1500, (f) => f.kind === 'leaf' && f.directDomain === true);
    s = reparent(s, 1600, [db], parentNone);
    expect(incons(s)).toEqual([]);

    const done = endHere(s, 'A', 1700);
    expectSound(s, done, [1699, 1700, 2000]);
    expect(byId(done.state, 2000).get('B')?.kind).toBe('leaf');
    expect(cascadedOf(done.plan)).toEqual(['B@1700→2000(leaf)']);
    expect(noticeOf(s, done.plan?.cascaded ?? []).lines).toEqual([
      '集約地物「leaf-B」は下位領域がなくなるため、1700年で終了します',
      '同時に終了する集約地物「leaf-B」は、2000年から末端地物として再び存在します',
    ]);
  });
});

// --- F8 ------------------------------------------------------------------------------

/** ① 1500 年に A を B の下へ移す（B は集約地物＋直轄領 DB）。DB の id も返す。 */
function bWithDirectDomain(): { readonly s: DomainProject; readonly db: string } {
  const s = reparent(flat(), 1500, ['A'], parentExisting(fid('B')));
  return { s, db: idOf(s, 1500, (f) => f.kind === 'leaf' && f.directDomain === true) };
}

// 直轄領を別の上位領域の下へ移すと、移動を確定した時点で直轄領の印が外れ、通常の末端地物になる（B-2 の仮決定 30）。C
// を終わらせても DB は C の直轄領ではないので一緒には消えず、C の下位領域として最上位に残る（解散）。DB が B の
// 直轄領だった年は B の下に残る。
describe('F8 終わらせる地物の直轄領は、その地物を指している年だけ一緒に消える', () => {
  it('例の形: ② 3000 年に DB を C の下へ移す ③ C を 2000 年で終わらせる。DB は 2000〜3000 年は B の下に残り、C が再び存在する 3000 年から C の下に入る', () => {
    const { s: s1, db } = bWithDirectDomain();
    const s = reparent(s1, 3000, [db], parentExisting(fid('C')));
    expect(incons(s)).toEqual([]);

    const done = endHere(s, 'C', 2000);
    expectSound(s, done, [1999, 2000, 2999, 3000]);
    expect(parentAt(done.state, db, 2500)).toBe('B');
    expect(childrenAt(done.state, 'B', 2500)).toEqual(['A', db].sort());
    expect(parentAt(done.state, 'C', 2999)).toBeUndefined();
    expect(parentAt(done.state, 'C', 3000)).toBeNull();
    expect(parentAt(done.state, db, 3000)).toBe('C');
    expect(done.plan?.promoted).toEqual([]);
    expect(cascadedOf(done.plan)).toEqual([]);
  });

  it('移ってくる前の年に直轄領が最上位だった形: ② 2000 年に DB を最上位へ ③ 3000 年に DB を C の下へ ④ C を 2000 年で終わらせる', () => {
    const { s: s1, db } = bWithDirectDomain();
    let s = reparent(s1, 2000, [db], parentNone);
    s = reparent(s, 3000, [db], parentExisting(fid('C')));
    expect(incons(s)).toEqual([]);
    expect(parentAt(s, db, 2500)).toBeNull();

    const done = endHere(s, 'C', 2000);
    expectSound(s, done, [2000, 2999, 3000]);
    expect(parentAt(done.state, db, 2500)).toBeNull();
    expect(parentAt(done.state, db, 3000)).toBe('C');
  });

  it('直轄領が後の年にまた別の上位領域へ移る形: ② 3000 年に DB を C の下へ ③ 4000 年に DB を D の下へ ④ C を 2000 年で終わらせる', () => {
    const { s: s1, db } = bWithDirectDomain();
    let s = reparent(s1, 3000, [db], parentExisting(fid('C')));
    s = reparent(s, 4000, [db], parentExisting(fid('D')));
    expect(incons(s)).toEqual([]);

    const done = endHere(s, 'C', 2000);
    expectSound(s, done, [2500, 3000, 3999, 4000]);
    expect(parentAt(done.state, db, 2500)).toBe('B');
    expect(parentAt(done.state, db, 3500)).toBe('C');
    expect(parentAt(done.state, db, 4000)).toBe('D');
    expect(childrenAt(done.state, 'D', 4000)).toContain(db);
  });
});

// --- B284（バグ狩り hunt7a の F6） ---------------------------------------------------------
//
// 「この年で終了する」で一緒に終わった直轄領が、終わりを外しても戻らないと、上位領域の土地が下位領域の分だけに
// なり、直轄領だった土地がどの地物のものでもなくなる。所有者の裁定（2026-11-08。終わりを外すと、終わらせる前の姿に
// 戻る）のとおり戻る。上位領域を終わらせても直轄領の記録は切らず、上位領域の居ない年には存在しないと読む。

/** その年の姿（id・上位領域・下位領域・直轄領の印）。終わらせる前と、終わりを外した後を比べる。 */
function picture(root: DomainProject, year: number): string {
  const features = featuresAt(root, Y(year));
  return features
    .map((f) => `${String(f.id)}${f.kind === 'aggregate' ? `[${childIdsIn(features, f.id).map(String).sort().join(',')}]` : ''}<${String(f.parentId ?? '')}${f.kind === 'leaf' && f.directDomain === true ? '(dd)' : ''}`)
    .sort()
    .join(' ');
}

/** その年に居る地物の、id・種類・実効の上位領域。 */
function existing(root: DomainProject, year: number): string[] {
  return [...byId(root, year)].map(([id, f]) => `${id}:${f.kind}<${String(parentAt(root, id, year))}`).sort();
}

/** `id` の自分の系列の、`year` 年に始まる錨の id。 */
function anchorStartingAt(root: DomainProject, id: string, year: number) {
  const entry = root.histories.find((h) => h.featureId === fid(id))?.series.entries.find((e) => e.start.year === year);
  if (entry === undefined) throw new Error(`${id} に ${String(year)} 年に始まる錨が無い`);
  return entry.anchor.id;
}

describe('B284 上位領域が終わった後の直轄領は最上位の地物として残り、終わりを外すと直轄領に戻る', () => {
  const YEARS = [1499, 1500, 1999, 2000, 2499, 2500, 3000, 4000];

  it('例の形: ① 1500 年に A を B の下へ ② B を 2000 年で終わらせる ③ B の終わりを外す。どの年も終わらせる前の姿に戻る', () => {
    const { s, db } = bWithDirectDomain();
    const ended = endHere(s, 'B', 2000);
    expect([1999, 2000, 4000].map((year) => parentAt(ended.state, db, year))).toEqual(['B', null, null]);

    const done = live(ended.state, buildSetEndIntent(fid('B'), anchorStartingAt(ended.state, 'B', 1500), null));
    expectSound(ended.state, done, YEARS);
    expect(parentAt(done.state, db, 2000)).toBe('B');
    expect(childrenAt(done.state, 'B', 2000)).toEqual(['A', db].sort());
    for (const year of YEARS) expect(picture(done.state, year)).toBe(picture(s, year));
  });

  it('終わりを後ろへ延ばす形: B を 2000 年で終わらせてから、終わりを 2500 年にする。直轄領は 2500 年まで B の下、そこからは最上位', () => {
    const { s, db } = bWithDirectDomain();
    const ended = endHere(s, 'B', 2000);

    const done = live(ended.state, buildSetEndIntent(fid('B'), anchorStartingAt(ended.state, 'B', 1500), Y(2500)));
    expectSound(ended.state, done, YEARS);
    expect(parentAt(done.state, db, 2499)).toBe('B');
    expect(childrenAt(done.state, 'B', 2499)).toEqual(['A', db].sort());
    expect(parentAt(done.state, db, 2500)).toBeNull();
    expect(parentAt(done.state, 'A', 2500)).toBeNull();
  });

  it('直轄領に後の記録がある形: ② 3000 年に DB を C の下へ ③ B を 2000 年で終わらせる ④ B の終わりを外す。DB は 2000〜3000 年は B の下、3000 年から C の下', () => {
    const { s: s1, db } = bWithDirectDomain();
    const s = reparent(s1, 3000, [db], parentExisting(fid('C')));
    expect(incons(s)).toEqual([]);
    const ended = endHere(s, 'B', 2000);
    expect(parentAt(ended.state, db, 2500)).toBeNull();
    expect(parentAt(ended.state, db, 3000)).toBe('C');

    const done = live(ended.state, buildSetEndIntent(fid('B'), anchorStartingAt(ended.state, 'B', 1500), null));
    expectSound(ended.state, done, YEARS);
    for (const year of YEARS) expect(picture(done.state, year)).toBe(picture(s, year));
  });

  it('下位領域が戻らない形: B を終わらせた後に A を 2000 年に C の下へ移してから終わりを外すと、B は 1 枚の面で続く（終わらせずに A を移したときと同じ姿）', () => {
    const { s, db } = bWithDirectDomain();
    const ended = endHere(s, 'B', 2000);
    const moved = reparent(ended.state, 2000, ['A'], parentExisting(fid('C')));
    const done = live(moved, buildSetEndIntent(fid('B'), anchorStartingAt(moved, 'B', 1500), null));
    expectSound(moved, done, YEARS);
    expect(byId(done.state, 2000).get('B')?.kind).toBe('leaf');
    expect(byId(done.state, 2000).has(db)).toBe(false);
    const withoutEnding = reparent(s, 2000, ['A'], parentExisting(fid('C')));
    for (const year of YEARS) expect(existing(done.state, year)).toEqual(existing(withoutEnding, year));
  });

  it('直轄領を国と同じ年に終わらせた形: ② DB を 2000 年で終わらせる ③ B も 2000 年で終わらせる ④ B の終わりを外すと、DB も一緒に続く（B292。国の終わりに合わせて終えた記録と見分けない）', () => {
    const { s, db } = bWithDirectDomain();
    const domainEnded = endHere(s, db, 2000).state;
    const ended = endHere(domainEnded, 'B', 2000).state;
    const done = live(ended, buildSetEndIntent(fid('B'), anchorStartingAt(ended, 'B', 1500), null));
    expectSound(ended, done, YEARS);
    expect(parentAt(ended, db, 2000)).toBeUndefined();
    for (const year of YEARS) expect(picture(done.state, year)).toBe(picture(s, year));
  });

  it('直轄領を 2500 年で終わらせてから B を 2000 年で終わらせ、B の終わりを外すと、直轄領は 2500 年まで（B313）', () => {
    const { s, db } = bWithDirectDomain();
    const domainEnded = endHere(s, db, 2500).state;
    const ended = endHere(domainEnded, 'B', 2000).state;
    expect([2000, 2499, 2500].map((year) => parentAt(ended, db, year))).toEqual([null, null, undefined]);
    const done = live(ended, buildSetEndIntent(fid('B'), anchorStartingAt(ended, 'B', 1500), null));
    expectSound(ended, done, YEARS);
    expect(parentAt(done.state, db, 2499)).toBe('B');
    expect(parentAt(done.state, db, 2500)).toBeUndefined();
    for (const year of YEARS) expect(picture(done.state, year)).toBe(picture(domainEnded, year));
  });

  it('延ばした期間の途中で下位領域が途切れる間だけ国は 1 枚の面に戻る: A を 2200〜2500 年だけ C の下へ移してから B の終わりを外す（B284）', () => {
    const { s, db } = bWithDirectDomain();
    const away = (root: DomainProject): DomainProject =>
      reparent(reparent(root, 2200, ['A'], parentExisting(fid('C'))), 2500, ['A'], parentExisting(fid('B')));
    const before = away(s);
    const ended = endHere(before, 'B', 2000).state;
    const done = live(ended, buildSetEndIntent(fid('B'), anchorStartingAt(ended, 'B', 1500), null));
    expectSound(ended, done, YEARS);
    for (const year of [2000, 2199, 2200, 2300, 2499, 2500, 3000]) {
      const alone = year >= 2200 && year < 2500;
      expect(byId(done.state, year).get('B')?.kind).toBe(alone ? 'leaf' : 'aggregate');
      expect(parentAt(done.state, db, year), String(year)).toBe(alone ? undefined : 'B');
      expect(picture(done.state, year), String(year)).toBe(picture(before, year));
    }
  });

  it('終わりのある国の中に作った直轄領は、国の終わりを延ばすと一緒に続き、縮めるとそこから最上位の地物として残る', () => {
    const closed = endHere(flat(), 'B', 3000).state;
    const s = reparent(closed, 1500, ['A'], parentExisting(fid('B')));
    const db = idOf(s, 1500, (f) => f.kind === 'leaf' && f.directDomain === true);
    expect(parentAt(s, db, 2999)).toBe('B');
    expect(parentAt(s, db, 3000)).toBeUndefined();
    const longer = live(s, buildSetEndIntent(fid('B'), anchorStartingAt(s, 'B', 1500), Y(4000)));
    expectSound(s, longer, [...YEARS, 3999]);
    expect(parentAt(longer.state, db, 3999)).toBe('B');
    expect(parentAt(longer.state, db, 4000)).toBeUndefined();
    const shorter = live(longer.state, buildSetEndIntent(fid('B'), anchorStartingAt(longer.state, 'B', 1500), Y(2000)));
    expect(parentAt(shorter.state, db, 1999)).toBe('B');
    expect([2000, 3999, 4000].map((year) => parentAt(shorter.state, db, year))).toEqual([null, null, undefined]);
  });

  it('B を終わらせて、延ばして、縮めて、終わりを外しても、直轄領の記録は変わらない', () => {
    const { s, db } = bWithDirectDomain();
    const seriesOf = (root: DomainProject) => root.histories.find((h) => h.featureId === fid(db))?.series;
    let root = endHere(s, 'B', 2000).state;
    expect(seriesOf(root)).toEqual(seriesOf(s));
    for (const end of [Y(2500), Y(1800), null]) {
      root = live(root, buildSetEndIntent(fid('B'), anchorStartingAt(root, 'B', 1500), end)).state;
      expect(seriesOf(root)).toEqual(seriesOf(s));
    }
    for (const year of YEARS) expect(picture(root, year)).toBe(picture(s, year));
  });

  it('B を終わらせた後の年に、直轄領の土地が別の操作で黙って消えない: 終わらせた B を削除する・直轄領や B を別の所へ移す・合体する', () => {
    const { s, db } = bWithDirectDomain();
    const ended = endHere(s, 'B', 2000).state;
    // 直轄領の土地の真ん中（15, 5）を持つ面が、どの年にもちょうど 1 つ居る。
    const holders = (root: DomainProject, year: number): string[] =>
      [...byId(root, year)].flatMap(([id, f]) => {
        if (f.kind !== 'leaf') return [];
        const at = verticesAt(root, Y(year)).byId;
        const inside = f.shape.rings.filter((ring) => {
          const p = ring.vertexIds.map((v) => at.get(v)!.coordinate);
          return p.reduce((acc, a, i) => {
            const b = p[(i + 1) % p.length]!;
            return a.lat > 5 !== b.lat > 5 && 15 < a.lon + ((5 - a.lat) / (b.lat - a.lat)) * (b.lon - a.lon) ? !acc : acc;
          }, false);
        });
        return inside.length % 2 === 1 ? [id] : [];
      });
    for (const year of YEARS) expect(holders(ended, year)).toHaveLength(1);
    const landKept = (root: DomainProject): string[] => {
      expect(incons(root)).toEqual([]);
      return [2000, 2500, 4000].map((year) => {
        const here = holders(root, year);
        expect(here, String(year)).toHaveLength(1);
        return `${here[0]!}<${String(parentAt(root, here[0]!, year))}`;
      });
    };
    const stays = [`${db}<null`, `${db}<null`, `${db}<null`];
    const deleted = deleteFeatureFromHistories(ended.histories, fid('B'), calendar);
    if (deleted === null) throw new Error('削除できなかった');
    expect(landKept({ ...ended, histories: deleted.histories })).toEqual(stays);
    expect(landKept(reparent(ended, 1500, [db], parentExisting(fid('C'))))).toEqual([`${db}<C`, `${db}<C`, `${db}<C`]);
    expect(landKept(reparent(ended, 1500, [db], parentNone))).toEqual(stays);
    expect(landKept(reparent(ended, 1500, ['B'], parentExisting(fid('C'))))).toEqual(stays);
    landKept(merge(ended, 1500, [db, 'E'], parentNone));
    landKept(merge(ended, 1500, ['B', 'E'], parentNone));
  });

  it('直轄領の終わりを B の終わりより新しい年にすると、B の居ない間は最上位の地物として続く。B の居る年より古い年には終わらせられない', () => {
    const { s, db } = bWithDirectDomain();
    const ended = endHere(s, 'B', 2000).state;
    const done = live(ended, buildSetEndIntent(fid(db), anchorStartingAt(ended, db, 1500), Y(2500)));
    expectSound(ended, done, YEARS);
    expect([1999, 2000, 2499].map((year) => parentAt(done.state, db, year))).toEqual(['B', null, null]);
    expect(parentAt(done.state, db, 2500)).toBeUndefined();
  });

  it('戻る直轄領の土地に、終わらせた後に別の地物 X が置かれていれば、終わりを外す確定は競合解決のダイアログで止まり、X を優先すれば確定する', () => {
    const { s, db } = bWithDirectDomain();
    // 直轄領も B と同じ 2000 年で終わらせてあるので、2000 年からその土地は空いている。
    const ended = endHere(endHere(s, db, 2000).state, 'B', 2000);
    const x = leafTile('X', 12, 2, 6, 6);
    const placed = project([...ended.state.histories, own('X', [[2500, [x.feature], x.vertices]])]);
    expect(incons(placed)).toEqual([]);
    let n = 0;
    const binding = createLiveIntervalBinding({
      getRoot: () => placed,
      nextVertexId: () => asVertexId(`iv${String((n += 1))}`),
      nextRingId: () => asRingId(`ir${String((n += 1))}`),
    });
    const begun = binding.start(buildSetEndIntent(fid('B'), anchorStartingAt(placed, 'B', 1500), null));
    if (!begun.ok) throw new Error(`断られた: ${JSON.stringify(begun.reason)}`);
    if (begun.result.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`競合で止まらなかった: ${begun.result.status}`);
    const conflicts = begun.result.conflicts;
    expect(conflicts.map((c) => [String(c.a.featureId), String(c.b.featureId)].sort())).toEqual([[db, 'X'].sort()]);

    const done = undoRedo(
      applyToEnd(binding, begun.proposal)(
        conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: fid('X'), adjustFeatureId: fid(db) })),
      ) as Parameters<typeof undoRedo>[0],
    );
    expectSound(placed, done, YEARS);
    // 2000〜2500 年は終わらせる前の姿のまま。2500 年からは X が居て、直轄領は X の分だけ削れて B の下に残る。
    for (const year of [2000, 2499]) expect(picture(done.state, year)).toBe(picture(s, year));
    const shapeOf = (root: DomainProject, year: number): string => {
      const f = byId(root, year).get(db);
      return f?.kind === 'leaf' ? JSON.stringify(f.shape) : '';
    };
    expect(shapeOf(done.state, 2499)).toBe(shapeOf(s, 2499));
    expect(shapeOf(done.state, 2500)).not.toBe(shapeOf(s, 2500));
    expect(parentAt(done.state, db, 2500)).toBe('B');
    expect(parentAt(done.state, 'X', 2500)).toBeNull();
  });
});

// --- B288（バグ狩り hunt7a の F2） ---------------------------------------------------------
//
// 「この年で終了する」の押す前のダイアログの「下位領域 N 件（…）は、この年から最上位になります」が、その年には
// まだ下位領域でない地物（後の年に加わる地物）まで数えていた。確定は後の年の所属も外すが、その年の姿は変わらない。
// その年にこの地物を上位領域にしている下位領域だけを数える（`planEnding` の `promoted`）。

describe('B288 終わらせる前のダイアログの「この年から最上位になる下位領域」は、その年の下位領域だけ', () => {
  it('国 P（州 A・B）に 2000 年から州 C が加わる。P を 1500 年で終わらせると、最上位になるのは A・B', () => {
    let s = reparent(flat(), 1000, ['A', 'B'], parentCreate({ name: 'P' }, parentNone));
    const p = idOf(s, 1000, isNewAggregate);
    s = reparent(s, 2000, ['C'], parentExisting(fid(p)));
    expect(incons(s)).toEqual([]);

    const done = endHere(s, p, 1500);
    expectSound(s, done, [1499, 1500, 2000]);
    expect(done.plan?.promoted.map(String).sort()).toEqual(['A', 'B']);
    expect(parentAt(done.state, 'A', 1500)).toBeNull();
    expect(parentAt(done.state, 'C', 1500)).toBeNull();
  });

  it('州 C は 1500 年には国 Q の下に居て、2000 年に P へ移る。P を 1500 年で終わらせると、最上位になるのは A・B（C は Q の下のまま）', () => {
    let s = reparent(flat(), 1000, ['A', 'B'], parentCreate({ name: 'P' }, parentNone));
    const p = idOf(s, 1000, (f) => isNewAggregate(f) && childIdsIn(featuresAt(s, Y(1000)), f.id).includes(fid('A')));
    s = reparent(s, 1000, ['C', 'F'], parentCreate({ name: 'Q' }, parentNone));
    const q = idOf(s, 1000, (f) => isNewAggregate(f) && childIdsIn(featuresAt(s, Y(1000)), f.id).includes(fid('C')));
    s = reparent(s, 2000, ['C'], parentExisting(fid(p)));
    expect(incons(s)).toEqual([]);

    const done = endHere(s, p, 1500);
    expectSound(s, done, [1499, 1500, 2000]);
    expect(done.plan?.promoted.map(String).sort()).toEqual(['A', 'B']);
    expect(parentAt(done.state, 'C', 1500)).toBe(q);
  });

  it('末端地物のうちに終わらせる形: B を 1200 年で終わらせる。A が B の下へ入るのは 1500 年なので、1200 年に最上位になる下位領域は無い', () => {
    const { s } = bWithDirectDomain();
    const done = endHere(s, 'B', 1200);
    expectSound(s, done, [1199, 1200, 1500]);
    expect(done.plan?.promoted).toEqual([]);
    expect(parentAt(done.state, 'A', 1500)).toBe('B');
  });
});

// --- B191 の確認 -----------------------------------------------------------------------------
//
// 終わらせると、より新しい年にこの地物の下位領域になる地物が、下位領域にならず最上位の地物として存在する。押す前に
// その名前と年を言う（所有者の裁定。`planEnding` の `laterChildren`）。

describe('B191 終わらせる地物の下位領域により新しい年になる地物を、押す前に言う', () => {
  /** 押す前の材料の、より新しい年に下位領域になる地物（id@年）。 */
  const laterOf = (done: { readonly plan: ReturnType<typeof planEnding> }): string[] =>
    (done.plan?.laterChildren ?? []).map((c) => `${String(c.featureId)}@${String(c.from.year)}`).sort();

  /** 材料と、確定の前後の所属が合うこと: 確定で `id` の下から最上位になる年のある地物を、過不足なく挙げる。 */
  function expectNamed(before: DomainProject, done: ReturnType<typeof endHere>, id: string, years: readonly number[]): void {
    const actual = new Set<string>();
    for (const year of years) {
      for (const child of byId(before, year).keys()) {
        if (parentAt(before, child, year) === id && parentAt(done.state, child, year) === null) actual.add(child);
      }
    }
    const named = new Set([
      ...(done.plan?.promoted ?? []),
      ...(done.plan?.laterChildren ?? []).map((c) => c.featureId),
      ...(done.plan?.releasedDirectDomains ?? []).map((r) => r.featureId),
    ].map(String));
    expect([...named].sort()).toEqual([...actual].sort());
    for (const c of done.plan?.laterChildren ?? []) {
      expect(parentAt(before, String(c.featureId), c.from.year)).toBe(id);
      expect(parentAt(done.state, String(c.featureId), c.from.year)).toBeNull();
    }
  }

  it('B がまだ末端地物の 1200 年に終わらせる: B は 1500 年の歴史の錨から再び存在し、A と直轄領はその下に入るので、何も言わない', () => {
    const { s, db } = bWithDirectDomain();
    const done = endHere(s, 'B', 1200);
    expectSound(s, done, [1199, 1200, 1500]);
    expect([parentAt(done.state, 'A', 1500), parentAt(done.state, db, 1500)]).toEqual(['B', 'B']);
    expect(done.plan?.reappearsAt).toEqual(Y(1500));
    expect(done.plan?.releasedDirectDomains).toEqual([]);
    expect(laterOf(done)).toEqual([]);
    expectNamed(s, done, 'B', [1200, 1500, 2000]);
  });

  it('2 つ以上: A と C は 1500 年、D は 1700 年から', () => {
    let s = reparent(flat(), 1000, ['B'], parentCreate({ name: 'P' }, parentNone));
    const p = idOf(s, 1000, isNewAggregate);
    s = reparent(s, 1500, ['A', 'C'], parentExisting(fid(p)));
    s = reparent(s, 1700, ['D'], parentExisting(fid(p)));
    expect(incons(s)).toEqual([]);
    const done = endHere(s, p, 1200);
    expectSound(s, done, [1200, 1500, 1700]);
    expect(laterOf(done)).toEqual(['A@1500', 'C@1500', 'D@1700']);
    expectNamed(s, done, p, [1200, 1500, 1700]);
  });

  it('A が入る先が B の下位領域: C は B の下位領域で、A は 1500 年から C の下。B を終わらせても A は C の下に入るので、言わない', () => {
    let s = reparent(flat(), 1000, ['C', 'D'], parentExisting(fid('B')));
    s = reparent(s, 1500, ['A'], parentExisting(fid('C')));
    expect(incons(s)).toEqual([]);
    const done = endHere(s, 'B', 1200);
    expectSound(s, done, [1200, 1500]);
    expect(parentAt(done.state, 'A', 1500)).toBe('C');
    expect(done.plan?.promoted.map(String).sort()).toEqual(['C', 'D']);
    expect(laterOf(done)).toEqual([]);
    expectNamed(s, done, 'B', [1200, 1500]);
  });

  it('A の所属が途中で変わる: 1000 年から Q の下、1500 年から P の下、2000 年から D の下', () => {
    let s = reparent(flat(), 1000, ['B'], parentCreate({ name: 'P' }, parentNone));
    const p = idOf(s, 1000, isNewAggregate);
    s = reparent(s, 1000, ['A', 'C'], parentCreate({ name: 'Q' }, parentNone));
    const q = idOf(s, 1000, (f) => childIdsIn(featuresAt(s, Y(1000)), f.id).includes(fid('A')));
    s = reparent(s, 1500, ['A'], parentExisting(fid(p)));
    s = reparent(s, 2000, ['A'], parentExisting(fid('D')));
    expect(incons(s)).toEqual([]);
    const done = endHere(s, p, 1200);
    expectSound(s, done, [1200, 1500, 2000]);
    expect(parentAt(done.state, 'A', 1499)).toBe(q);
    expect(parentAt(done.state, 'A', 1500)).toBeNull();
    expect(parentAt(done.state, 'A', 2000)).toBe('D');
    expect(done.plan?.promoted.map(String)).toEqual(['B']);
    expect(laterOf(done)).toEqual(['A@1500']);
    expectNamed(s, done, p, [1200, 1500, 2000]);
  });

  it('P が既に集約地物の年で、途中で名前だけが変わる下位領域は、加わる地物に数えない', () => {
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const cTop = leafTile('C', 10, 0, 10, 10, undefined, [a]);
    const cIn = leafTile('C', 10, 0, 10, 10, 'P', [a]);
    const s = project([
      own('P', [[0, [aggregate('P')], []]]),
      own('A', [
        [0, [a.feature], a.vertices],
        [1400, [{ ...a.feature, attributes: { ...a.feature.attributes, name: '後の A' } }], a.vertices],
      ]),
      own('C', [[0, [cTop.feature], cTop.vertices], [1500, [cIn.feature], cIn.vertices]]),
    ]);
    expect(incons(s)).toEqual([]);
    const done = endHere(s, 'P', 1200);
    expectSound(s, done, [1200, 1400, 1500]);
    expect(done.plan?.promoted.map(String)).toEqual(['A']);
    expect(laterOf(done)).toEqual(['C@1500']);
    expectNamed(s, done, 'P', [1200, 1400, 1500]);
  });

  it.each([[1500], [1600]])('終わらせる年が A の入る年以後（%i 年）なら、その年から最上位になる下位領域としてだけ言う', (year) => {
    const { s } = bWithDirectDomain();
    const done = endHere(s, 'B', year);
    expect(done.plan?.promoted.map(String)).toEqual(['A']);
    expect(laterOf(done)).toEqual([]);
    expectNamed(s, done, 'B', [year, 2000]);
  });

  it('A が 1500 年に B の下位領域として始まる形: 終わらせる年が A の開始より古くても言う', () => {
    const a = leafTile('A', 10, 0, 10, 10, 'P');
    const c = leafTile('C', 0, 0, 10, 10, 'P', [a]);
    const s = project([
      own('P', [[0, [aggregate('P')], []]]),
      own('A', [[1500, [a.feature], a.vertices]]),
      own('C', [[0, [c.feature], c.vertices]]),
    ]);
    const done = endHere(s, 'P', 1200);
    expectSound(s, done, [1200, 1500]);
    expect(parentAt(done.state, 'A', 1499)).toBeUndefined();
    expect(laterOf(done)).toEqual(['A@1500']);
    expectNamed(s, done, 'P', [1200, 1500]);
  });

  it('一度離れてより新しい年に戻る下位領域: 戻る年も言う', () => {
    let s = reparent(flat(), 1000, ['A', 'B'], parentCreate({ name: 'P' }, parentNone));
    const p = idOf(s, 1000, isNewAggregate);
    s = reparent(s, 1500, ['A'], parentExisting(fid('C')));
    s = reparent(s, 1800, ['A'], parentExisting(fid(p)));
    expect(incons(s)).toEqual([]);
    const done = endHere(s, p, 1200);
    expectSound(s, done, [1200, 1500, 1800]);
    expect(done.plan?.promoted.map(String).sort()).toEqual(['A', 'B']);
    expect(laterOf(done)).toEqual(['A@1800']);
  });

  it('途切れの後に P が再び存在する形: 途切れより前に加わる C は言い、P が戻る年に P の下位領域になる件数も分かる。戻った後に加わる D は言わない', () => {
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const cTop = leafTile('C', 10, 0, 10, 10, undefined, [a]);
    const cIn = leafTile('C', 10, 0, 10, 10, 'P', [a]);
    const dTop = leafTile('D', 20, 0, 10, 10, undefined, [cIn]);
    const dIn = leafTile('D', 20, 0, 10, 10, 'P', [cIn]);
    const entry = (start: number, end: number | null) =>
      createAnchorEntry(anchorOf(`anc-P-${String(start)}`, [aggregate('P')], []), Y(start), end === null ? null : Y(end));
    const s = project([
      {
        featureId: fid('P'),
        series: { entries: [entry(0, 1600), entry(1700, null), entry(1800, null)] },
      },
      own('A', [[0, [a.feature], a.vertices]]),
      own('C', [[0, [cTop.feature], cTop.vertices], [1500, [cIn.feature], cIn.vertices]]),
      own('D', [[0, [dTop.feature], dTop.vertices], [1800, [dIn.feature], dIn.vertices]]),
    ]);
    expect(incons(s)).toEqual([]);
    const done = endHere(s, 'P', 1200);
    expectSound(s, done, [1200, 1500, 1700, 1800]);
    expect(done.plan?.reappearsAt?.year).toBe(1700);
    expect(laterOf(done)).toEqual(['C@1500']);
    expect(done.plan?.returningLaterChildCount).toBe(1);
    expect(parentAt(done.state, 'C', 1700)).toBe('P');
    expect(parentAt(done.state, 'D', 1800)).toBe('P');
    expectNamed(s, done, 'P', [1200, 1500, 1700, 1800]);
  });
});
