// B191: 上位領域が存在しない年にも、下位領域の記録は上位領域を参照したまま残る（所属を外す歴史の錨を追加しない。
// 所有者の答え 2026-12-10「読む側で最上位と読む。錨は増やさない」）。その上位領域がその後の操作で **どの年からも**
// 消えると、残った記録は「どの年にも存在しない上位領域」を参照することになる（読み込み時の検査 dangling-parent に
// 該当し、保存も止まる）。確定処理の最後のクリーンアップ（`affiliation/vanished-references.ts` の
// `scrubReferencesToVanished`。段階 3a）がその参照を解除する。上位領域がどの年からも消える操作の後に壊れた参照が
// 残らないことを、確定処理のバインディングを通して確認する。パターン 1・3 は、上位領域が存在しない年に分割した断片が
// 上位領域を参照したまま残るケース（段階 3 の分割の後処理で発生する）。

import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../domain/anchor-series';
import { featureIdsInAnyAnchor } from '../domain/affiliation/vanished-references';
import { parentExisting, parentNone, type ParentDecision } from '../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { PROCESS_STATUS } from '../domain/consistency/index';
import { createCoordinate } from '../domain/coordinate';
import { deleteFeatureFromHistories } from '../domain/deletion/bundle';
import { aggregate, anchorOf, fid, leafTile } from '../domain/deletion/fixtures';
import { toAffiliationEditProposal } from '../domain/editing/apply-affiliation-proposal';
import { FEATURE_KIND, type Feature } from '../domain/feature';
import { createIdGeneratorState } from '../domain/id-generator';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../domain/ids';
import { createOpenKnifeLine } from '../domain/knife/knife-line';
import { createInheritanceChoiceAt, toEditProposal } from '../domain/knife/proposal';
import { PROPERTY_DECISION } from '../domain/merge/decision';
import { MERGE_STATUS, toMergeEditProposal } from '../domain/merge/index';
import { executeSplit } from '../domain/knife/split-geometry';
import { checkConsistency, type DomainProject, type FeatureHistory } from '../domain/persistence/index';
import { checkBeforeSave, isBlockingPreSaveProblem } from '../domain/persistence/pre-save';
import { collectRawIds } from '../domain/promotion/materialize-over-time';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import type { Vertex } from '../domain/vertex';

import { createLiveAffiliationBinding, createLiveKnifeBinding, createLiveMergeBinding } from './consistency-binding';
import { previewAnchorIntervalForRoot } from './consistency-interval-binding';
import { featuresAt, verticesAt } from './live-lookup';
import { buildChangeStartIntent, buildDeleteAnchorIntent } from './property/index';
import { applyResolutionAt } from './consistency-resolution';
import { INCONSISTENCY } from '../domain/persistence/index';
import { SUBTRACT_REJECTION, subtractRepairPeriods } from './file-ops/repair-overlap-subtract';
import { mergeOnScreen, splitOnScreen } from '../test-support/screen-proposals';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const Y = timePointYear;
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');

type Rec = readonly [number, number | null, readonly Feature[], readonly Vertex[]];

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
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

/**
 * 上位領域 P（集約地物）は `pSpans` の区間だけ存在し、下位領域は C だけ。C は 1100 年から終了なしで P を指す
 * 歴史の錨を 1 本持つ（`renamedAt` があれば、その年に名前だけ変わる歴史の錨がもう 1 本）。最上位の面 Q が C
 * の東隣にある。
 */
function world(pSpans: readonly (readonly [number, number | null])[], renamedAt?: number): DomainProject {
  const c = leafTile('C', 0, 0, 10, 10, 'P');
  const renamed = { ...c.feature, attributes: { ...c.feature.attributes, name: '改名した C' } };
  const q = leafTile('Q', 10, 0, 10, 10);
  return project([
    hist('P', pSpans.map(([s, e]) => [s, e, [aggregate('P')], []] as const)),
    hist('C', renamedAt === undefined ? [[1100, null, [c.feature], c.vertices]] : [
      [1100, null, [c.feature], c.vertices],
      [renamedAt, null, [renamed], c.vertices],
    ]),
    hist('Q', [[1000, null, [q.feature], q.vertices]]),
  ]);
}

let seq = 0;

/** 面 `id` を `year` 年に縦の線 x = lon で分割する（最初の片が元の地物を継ぐ）。新しい片の id を返す。 */
function split(root: DomainProject, id: string, year: number, lon: number): { state: DomainProject; piece: FeatureId } {
  const t = Y(year);
  const feature = featuresAt(root, t).find((f) => f.id === fid(id));
  if (feature === undefined || feature.kind !== FEATURE_KIND.Leaf) throw new Error(`not-leaf ${id}`);
  const store = verticesAt(root, t);
  const result = executeSplit(feature, store, createOpenKnifeLine([createCoordinate(lon, -80), createCoordinate(lon, 80)]));
  if (result === undefined) throw new Error('cannot-split');
  const p = `s${String((seq += 1))}`;
  let n = 0;
  const ids = {
    nextFeatureId: () => asFeatureId(`${p}K${String((n += 1))}`),
    nextVertexId: () => asVertexId(`${p}kv${String((n += 1))}`),
    nextRingId: () => asRingId(`${p}kr${String((n += 1))}`),
  };
  const proposal = splitOnScreen(root, t, {
    target: feature,
    store: store.byId,
    result,
    choice: createInheritanceChoiceAt(0),
    nonInherited: { attributes: createBasicAttributes(`${p}片`, year, year), color: COLOR },
    ids,
  });
  const res = createLiveKnifeBinding({ getRoot: () => root, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId }).startProcess(
    toEditProposal(proposal, t),
  );
  if (res.status !== PROCESS_STATUS.Committed) throw new Error(`process:${res.status}`);
  return { state: res.state, piece: proposal.newFeatures[0]!.id };
}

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
  const p = `r${String((seq += 1))}`;
  let n = 0;
  const res = createLiveAffiliationBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`${p}v${String((n += 1))}`),
    nextRingId: () => asRingId(`${p}r${String((n += 1))}`),
  }).startProcess(toAffiliationEditProposal(r.proposal, t));
  if (res.status !== PROCESS_STATUS.Committed) throw new Error(`process:${res.status}`);
  return res.state;
}

function changeStart(root: DomainProject, id: string, year: number): DomainProject {
  const own = root.histories.find((h) => h.featureId === fid(id))!;
  const built = previewAnchorIntervalForRoot(root, buildChangeStartIntent(fid(id), own.series.entries[0]!.anchor.id, Y(year)));
  if (!built.ok) throw new Error(JSON.stringify(built.reason));
  return built.finalState;
}

/** `year` 年に `targetIds` を結ぶ（上位領域なし・新しい素性）。 */
function merge(root: DomainProject, year: number, targetIds: readonly string[]): DomainProject {
  const t = Y(year);
  const p = `m${String((seq += 1))}`;
  let n = 0;
  const ids = {
    nextFeatureId: () => asFeatureId(`${p}M${String((n += 1))}`),
    nextVertexId: () => asVertexId(`${p}mv${String((n += 1))}`),
    nextRingId: () => asRingId(`${p}mr${String((n += 1))}`),
  };
  const r = mergeOnScreen(root, t, {
    features: featuresAt(root, t),
    vertices: verticesAt(root, t),
    targetIds: targetIds.map(fid),
    parentDecision: parentNone,
    propertyDecision: { kind: PROPERTY_DECISION.New, properties: { attributes: createBasicAttributes(`${p}結合`, year, year), color: COLOR } },
    ids,
  });
  if (r.status !== MERGE_STATUS.Proposal) throw new Error(`proposal:${r.status}`);
  const res = createLiveMergeBinding({ getRoot: () => root, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId }).startProcess(
    toMergeEditProposal(r.proposal, t),
  );
  if (res.status !== PROCESS_STATUS.Committed) throw new Error(`process:${res.status}`);
  return res.state;
}

/** どの年にも存在しない上位領域を指す記録が無く（dangling-parent）、保存の前の確認が止めない。 */
function expectSavable(root: DomainProject): void {
  expect(
    checkConsistency(root, calendar)
      .inconsistencies.filter((i) => i.detail === 'dangling-parent')
      .map((i) => i.featureIds.map(String).join(',')),
  ).toEqual([]);
  expect(checkBeforeSave(root, calendar).filter(isBlockingPreSaveProblem)).toEqual([]);
}

const rawParentAt = (root: DomainProject, id: FeatureId | string, year: number): string | undefined => {
  const p = featuresAt(root, Y(year)).find((f) => f.id === (typeof id === 'string' ? fid(id) : id))?.parentId;
  return p === undefined ? undefined : String(p);
};

describe('B191: 上位領域がどの年からも消える操作で、記録が壊れた参照にならない', () => {
  it('1: P が居ない 1550 年に C を分割し、1100 年に C を「上位領域なし」へ移す（P が丸ごと消える）', () => {
    const { state, piece } = split(world([[1100, 1500]]), 'C', 1550, 5);
    // 分割でできた片は、P の居ない 1550 年にも P を指す（所属を外す歴史の錨を書かない。段階 3）。
    expect(rawParentAt(state, piece, 1550)).toBe('P');
    const moved = reparent(state, 1100, ['C'], parentNone);
    expect(moved.histories.some((h) => h.featureId === fid('P'))).toBe(false);
    // P がどの年からも消えたので、片の所属は外れる（段階 3a の掃除）。
    expect(rawParentAt(moved, piece, 1550)).toBeUndefined();
    expectSavable(moved);
  });

  it('2: C に 1700 年の改名の錨があり、P を全部の年から削除する', () => {
    const root = world([[1100, 1500]], 1700);
    const out = deleteFeatureFromHistories(root.histories, fid('P'), calendar);
    if (out === null) throw new Error('削除できない');
    expectSavable({ ...root, histories: out.histories });
  });

  it('3: P が居ない 1550 年に C を分割し、C の 1100 年の歴史の錨を削除する（P が丸ごと消える）', () => {
    const { state, piece } = split(world([[1100, 1500]]), 'C', 1550, 5);
    const own = state.histories.find((h) => h.featureId === fid('C'))!;
    const built = previewAnchorIntervalForRoot(state, buildDeleteAnchorIntent(fid('C'), own.series.entries[0]!.anchor.id));
    if (!built.ok) throw new Error(JSON.stringify(built.reason));
    const deleted = built.finalState;
    expect(featureIdsInAnyAnchor(deleted.histories).has(fid('P'))).toBe(false);
    expect(rawParentAt(deleted, piece, 1550)).toBeUndefined();
    expectSavable(deleted);
  });

  it('4: P が 1600 年に戻る形で、1550 年に C を Q の下へ移す（計画の D6: P が戻っても Q の下のまま）', () => {
    const moved = reparent(world([[1100, 1500], [1600, null]]), 1550, ['C'], parentExisting(fid('Q')));
    expect(rawParentAt(moved, 'C', 1650)).toBe('Q');
    expectSavable(moved);
  });

  it('5: 1550 年に始まる X を、その年に Q と結ぶ（X が丸ごと消える。結合の確定の道）', () => {
    // X は [1550, 1580) にだけ存在する末端地物。K は [1100, 1500)、L は 1600 年から存在し、どちらも X を指す（X の
    // 存在しない年なので、読み取り側は最上位として扱う）。
    const k = leafTile('K', 30, 0, 10, 10, 'X');
    const l = leafTile('L', 40, 0, 10, 10, 'X');
    const x = leafTile('X', 10, 10, 10, 10);
    const base = world([[1100, 1500]]);
    const root = {
      ...base,
      histories: [
        ...base.histories,
        hist('K', [[1100, 1500, [k.feature], k.vertices]]),
        hist('L', [[1600, null, [l.feature], l.vertices]]),
        hist('X', [[1550, 1580, [x.feature], x.vertices]]),
      ],
    };
    expectSavable(root);
    const merged = merge(root, 1550, ['X', 'Q']);
    expect(featureIdsInAnyAnchor(merged.histories).has(fid('X'))).toBe(false);
    // X がどの年からも消えたので、結んだ年より前の K も後の L も、所属が外れる（段階 3a の掃除）。
    expect(rawParentAt(merged, 'K', 1200)).toBeUndefined();
    expect(rawParentAt(merged, 'L', 1700)).toBeUndefined();
    expectSavable(merged);
  });

  // 上位領域 P の下位領域は面 Y だけ（どちらも 1000 年から）。最上位の面 Z は Y と同じ形。
  function overlapWorld(): DomainProject {
    const y = leafTile('Y', 0, 0, 10, 10, 'P');
    const z = leafTile('Z', 0, 0, 10, 10);
    return project([
      hist('P', [[1000, null, [aggregate('P')], []]]),
      hist('Y', [[1000, null, [y.feature], y.vertices]]),
      hist('Z', [[1000, null, [z.feature], z.vertices]]),
    ]);
  }

  it('6: P の開始年を 2000 年へ動かし、2000 年の重なりの解決で Y が全域を失う（P が丸ごと消える）', () => {
    const moved = changeStart(overlapWorld(), 'P', 2000);
    // Y の 1000〜2000 年の記録は P を指したまま（決まりどおり。指摘は出ない）。
    expect(rawParentAt(moved, 'Y', 1500)).toBe('P');
    expectSavable(moved);
    let n = 0;
    const resolved = applyResolutionAt(
      {
        getRoot: () => moved,
        nextVertexId: () => asVertexId(`w${String((n += 1))}`),
        nextRingId: () => asRingId(`wr${String((n += 1))}`),
      },
      Y(2000),
    )(moved, {
      id: 'c6',
      kind: 'terminal-overlap',
      time: { kind: 'range', from: Y(2000), spans: [{ from: Y(2000), until: null }] },
      slices: [Y(2000)],
      a: { featureId: fid('Z'), displayName: 'Z' },
      b: { featureId: fid('Y'), displayName: 'Y' },
      overlap: [],
    }, { conflictId: 'c6', priorityFeatureId: fid('Z'), adjustFeatureId: fid('Y') });
    if (resolved === undefined) throw new Error('解決できない');
    expect(featureIdsInAnyAnchor(resolved.histories).has(fid('P'))).toBe(false);
    // P がどの年からも消えたので、Y の前の年の記録の所属は外れる（保存が止まらない）。
    expect(rawParentAt(resolved, 'Y', 1500)).toBeUndefined();
    expectSavable(resolved);
  });

  it('7: 修復で差し引く道では、形が残らない差し引きを断り、壊れた参照のある記録を作らない', () => {
    const moved = changeStart(overlapWorld(), 'P', 2000);
    const result = subtractRepairPeriods(moved, [{
      inconsistency: {
        kind: INCONSISTENCY.TerminalExclusion,
        featureIds: [fid('Y'), fid('Z')],
        featureNames: ['Y', 'Z'],
        timeRange: { start: Y(2000), end: null },
      },
      choice: { adjust: fid('Y') },
    }], calendar);
    // 修復は形が残らない差し引きを断る（B91 の決まり）。断るので記録は元のままで保存できる。
    expect(result).toEqual({ kind: 'rejected', reason: SUBTRACT_REJECTION.FeatureGone });
    expectSavable(moved);
  });
});
