// 増分 3 の手直し A1（反証 #1 / GPT #1）— 動かした頂点の座標を「次に本当に動く記録」まで
// 前へ引き継ぐ。
//
// **捕まえる欠陥**: 0 年で隣り合う 2 国の角（同じ頂点 id）を動かしても、片方の国が 1500 年に
// 錨を持っていると、その錨が持つ **移動前の座標** が 1500 年から効いてしまい、境界がまた
// 裂ける。手直し前の `applyMovedVerticesToHistories` は「その時刻に存在しない履歴を読み飛ばす」
// 形だったので、隣が 1500 年から現れる場合は 1 本も直せなかった。
//
// この 1 本だけ走らせる:
//   npx vitest run src/domain/editing/vertex-carry-forward.test.ts

import { describe, expect, it } from 'vitest';

import { applyEditProposal } from './apply-proposal';
import { applyAddProposal } from './apply-add-proposal';
import { reportVertexCarryForward } from './apply-proposal';
import {
  applyVertexCarryForward,
  limitCarriesAcrossHistories,
  movedVertexCarries,
  vertexCarryForwardTargets,
} from './vertex-carry-forward';
import { createEditProposal } from '../consistency/types';
import { getCalendar } from '../time/calendar';
import { timePointYear, timePointYearMonthDay, type TimePoint } from '../time/time-point';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createLeafFeature, type LeafFeature } from '../feature';
import { createShape, createTerritoryRing } from '../ring';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../vertex';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type VertexId } from '../ids';
import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, resolveAt, type AnchorSeries } from '../anchor-series';
import { quantizedEqual } from '../geometry/quantize';
import type { AddSnapshot } from '../add/proposal';
import type { FeatureSnapshot } from './edit-flow';
import type { DomainProject } from '../persistence/serialize';
import { checkConsistency, INCONSISTENCY } from '../persistence/consistency';
import { checkVertexCoordinateInvariant } from '../vertex-coordinate-invariant';
import { DEFAULT_UI_SETTINGS } from '../persistence/fixtures';

const calendar = getCalendar('gregorian');
const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');
const SHARED: VertexId = asVertexId('sv-shared');
const OLD = { lon: 0, lat: 0 };
const NEW = { lon: 42, lat: 7 };

function emptyProject(): DomainProject {
  return {
    histories: [],
    settings: {
      calendarId: 'gregorian',
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

/** 共有の頂点 id を 1 つ目に持つ三角形（2 つ作れば 1 つの角を共有する）。 */
function sharedTriangle(
  idRaw: string,
  privA: string,
  privB: string,
  baseLon: number,
): { feature: LeafFeature; vertices: Vertex[] } {
  const shared = createVertex(SHARED, OLD);
  const a = createVertex(asVertexId(privA), { lon: baseLon + 1, lat: 0 });
  const b = createVertex(asVertexId(privB), { lon: baseLon + 1, lat: 1 });
  const ring = createTerritoryRing(asRingId(`r-${idRaw}`), [shared.id, a.id, b.id]);
  const feature = createLeafFeature(
    asFeatureId(idRaw),
    createBasicAttributes('F', 0, 0),
    color,
    createShape([ring]),
  );
  return { feature, vertices: [shared, a, b] };
}

function seedAdd(
  root: DomainProject,
  leaf: ReturnType<typeof sharedTriangle>,
  at: number | TimePoint,
): DomainProject {
  const proposal = createEditProposal(leaf.feature.id, typeof at === 'number' ? timePointYear(at) : at, {
    feature: leaf.feature,
    vertices: leaf.vertices,
    sharedCandidateIds: new Map(),
  } satisfies AddSnapshot);
  return applyAddProposal(root, proposal);
}

function featureIn(project: DomainProject, featureId: string, year: number): LeafFeature {
  const history = project.histories.find((h) => h.featureId === asFeatureId(featureId));
  const res = resolveAt(history!.series, timePointYear(year), calendar);
  if (res.kind !== 'present') throw new Error('居ない');
  return res.entry.anchor.snapshot.features.find(
    (f) => f.id === asFeatureId(featureId),
  ) as LeafFeature;
}

/** その履歴のその年で、共有頂点がどの座標に解決されるか。 */
function sharedCoordIn(
  project: DomainProject,
  featureId: string,
  year: number,
): { lon: number; lat: number } | undefined {
  const history = project.histories.find((h) => h.featureId === asFeatureId(featureId));
  if (history === undefined) return undefined;
  const res = resolveAt(history.series, timePointYear(year), calendar);
  if (res.kind !== 'present') return undefined;
  return getVertex(res.entry.anchor.snapshot.vertices, SHARED)?.coordinate;
}

/** 共有頂点を `to` へ動かす提案を `featureId` に対して `year` で適用する。 */
function moveShared(
  project: DomainProject,
  featureId: string,
  year: number,
  to: { lon: number; lat: number },
): DomainProject {
  const snapshot: FeatureSnapshot = {
    feature: featureIn(project, featureId, year),
    vertices: [createVertex(SHARED, to)],
  };
  return applyEditProposal(
    project,
    createEditProposal(asFeatureId(featureId), timePointYear(year), snapshot),
    calendar,
  );
}

describe('頂点の引き継ぎ（純粋関数）', () => {
  it('移動していない頂点は材料にならない（座標が同じなら何も引き継がない）', () => {
    const carries = movedVertexCarries(
      [createVertex(SHARED, OLD)],
      new Map([[SHARED, OLD]]),
    );
    expect(carries).toEqual([]);
  });

  it('旧座標が引けない頂点は材料にならない（比べる相手が無い）', () => {
    const carries = movedVertexCarries([createVertex(SHARED, NEW)], new Map());
    expect(carries).toEqual([]);
  });

  it('材料が空なら系列をそのまま返す（同一性を保つ）', () => {
    const seeded = seedAdd(emptyProject(), sharedTriangle('f-a', 'va-1', 'va-2', 0), 0);
    const series = seeded.histories[0]!.series;
    expect(applyVertexCarryForward(series, timePointYear(0), [], calendar)).toBe(series);
  });
});

describe('A1: 年をまたいで共有した頂点が後の年で元に戻らない', () => {
  it('隣が 1500 年から存在する場合でも、0 年の移動が 1500 年の記録に反映される', () => {
    // A は 0 年から、B は 1500 年から存在する。どちらも同じ角（SHARED）を参照する。
    let project = seedAdd(emptyProject(), sharedTriangle('f-a', 'va-1', 'va-2', 0), 0);
    project = seedAdd(project, sharedTriangle('f-b', 'vb-1', 'vb-2', 5), 1500);
    expect(sharedCoordIn(project, 'f-b', 1500)).toEqual(OLD);

    // 0 年で A の角を動かす。B は 0 年には存在しないので、手直し前は 1 本も直らなかった。
    const moved = moveShared(project, 'f-a', 0, NEW);

    expect(sharedCoordIn(moved, 'f-a', 0)).toEqual(NEW);
    // ここが欠陥だった箇所: 1500 年へ進むと B が移動前の座標を復活させていた。
    expect(sharedCoordIn(moved, 'f-b', 1500)).toEqual(NEW);
    // 同じ id が年によって別の場所を指していない（保存し直しても咎められない）。
    const divergence = checkConsistency(moved, calendar).inconsistencies.filter(
      (i) => i.kind === INCONSISTENCY.VertexCoordinateDivergence,
    );
    expect(divergence).toHaveLength(0);
  });

  it('自分の履歴が後年に持つ錨にも反映される', () => {
    let project = seedAdd(emptyProject(), sharedTriangle('f-a', 'va-1', 'va-2', 0), 0);
    // 1500 年に錨を立てる（別の頂点だけを動かす＝共有の角は動かさない）。
    const snapshot: FeatureSnapshot = {
      feature: featureIn(project, 'f-a', 0),
      vertices: [createVertex(asVertexId('va-1'), { lon: 3, lat: 3 })],
    };
    project = applyEditProposal(
      project,
      createEditProposal(asFeatureId('f-a'), timePointYear(1500), snapshot),
      calendar,
    );
    expect(sharedCoordIn(project, 'f-a', 1500)).toEqual(OLD);

    const moved = moveShared(project, 'f-a', 0, NEW);
    expect(sharedCoordIn(moved, 'f-a', 1500)).toEqual(NEW);
  });

  it('後年で本当にその頂点が動いている記録は書き換えない（そこで止まる）', () => {
    let project = seedAdd(emptyProject(), sharedTriangle('f-a', 'va-1', 'va-2', 0), 0);
    // 1500 年に共有の角を別の場所へ動かす＝「記録された歴史」。
    const genuine = { lon: -20, lat: -20 };
    project = moveShared(project, 'f-a', 1500, genuine);
    expect(sharedCoordIn(project, 'f-a', 1500)).toEqual(genuine);

    // そのあと 0 年で動かしても、1500 年の記録は残る。
    const moved = moveShared(project, 'f-a', 0, NEW);
    expect(sharedCoordIn(moved, 'f-a', 0)).toEqual(NEW);
    expect(sharedCoordIn(moved, 'f-a', 1500)).toEqual(genuine);
  });

  it('引き継ぎ先の錨は「止まる位置」まで（走査は 1 本の実装を共有する）', () => {
    let project = seedAdd(emptyProject(), sharedTriangle('f-a', 'va-1', 'va-2', 0), 0);
    project = moveShared(project, 'f-a', 2000, { lon: -20, lat: -20 });
    const history = project.histories[0]!;
    const carries = movedVertexCarries([createVertex(SHARED, NEW)], new Map([[SHARED, OLD]]));
    const targets = vertexCarryForwardTargets(
      history.series.entries,
      timePointYear(0),
      carries,
      calendar,
    );
    // 2000 年の錨はその頂点が本当に動いているので対象外（＝書き換え先は 0 本）。
    expect(targets).toHaveLength(0);
  });

  it('状態行の材料（何本の記録に反映したか）は、実際に書き換える範囲と同じ 1 本から出す', () => {
    let project = seedAdd(emptyProject(), sharedTriangle('f-a', 'va-1', 'va-2', 0), 0);
    project = seedAdd(project, sharedTriangle('f-b', 'vb-1', 'vb-2', 5), 1500);
    const proposal = createEditProposal(asFeatureId('f-a'), timePointYear(0), {
      feature: featureIn(project, 'f-a', 0),
      vertices: [createVertex(SHARED, NEW)],
    } satisfies FeatureSnapshot);

    const report = reportVertexCarryForward(project, proposal, calendar);
    expect(report.anchorCount).toBe(1);
    expect(report.firstStart).toEqual(timePointYear(1500));

    // 予告した本数と、実際に新座標へ変わった錨の本数が一致する。
    const applied = applyEditProposal(project, proposal, calendar);
    expect(sharedCoordIn(applied, 'f-b', 1500)).toEqual(NEW);
  });

  it('同じ年に始まる記録が 2 件あるときは、月日の古い方を最初の時点として言う（B540）', () => {
    const july = timePointYearMonthDay(1500, 7, 15);
    const march = timePointYearMonthDay(1500, 3, 1);
    let project = seedAdd(emptyProject(), sharedTriangle('f-a', 'va-1', 'va-2', 0), 0);
    project = seedAdd(project, sharedTriangle('f-b', 'vb-1', 'vb-2', 5), july);
    project = seedAdd(project, sharedTriangle('f-c', 'vc-1', 'vc-2', 10), march);
    const proposal = createEditProposal(asFeatureId('f-a'), timePointYear(0), {
      feature: featureIn(project, 'f-a', 0),
      vertices: [createVertex(SHARED, NEW)],
    } satisfies FeatureSnapshot);
    expect(reportVertexCarryForward(project, proposal, calendar)).toEqual({ anchorCount: 2, firstStart: march });
  });

  it('後ろに錨が無ければ何も予告しない', () => {
    const project = seedAdd(emptyProject(), sharedTriangle('f-a', 'va-1', 'va-2', 0), 0);
    const proposal = createEditProposal(asFeatureId('f-a'), timePointYear(0), {
      feature: featureIn(project, 'f-a', 0),
      vertices: [createVertex(SHARED, NEW)],
    } satisfies FeatureSnapshot);
    expect(reportVertexCarryForward(project, proposal, calendar)).toEqual({
      anchorCount: 0,
      firstStart: null,
    });
  });
});

describe('B354: 後ろの錨の体が旧座標と同じ点なら、末尾の桁や経度の表記が違っても引き継ぐ', () => {
  const T = timePointYear(1000);
  /** 共有の角を `at` に持つ錨を `year` 年に 1 本ずつ並べた系列（最後の錨は終わりが無い）。 */
  function seriesHolding(idRaw: string, bodies: ReadonlyArray<readonly [number, { lon: number; lat: number }]>): AnchorSeries {
    const leaf = sharedTriangle(idRaw, `${idRaw}-1`, `${idRaw}-2`, 0);
    return {
      entries: bodies.map(([year, at], i) =>
        createAnchorEntry(
          createAnchor(
            asAnchorId(`anc-${idRaw}-${String(year)}`),
            createAnchorSnapshot(
              [leaf.feature],
              createVertexStore([createVertex(SHARED, at), ...leaf.vertices.slice(1)]),
            ),
          ),
          timePointYear(year),
          i + 1 < bodies.length ? timePointYear(bodies[i + 1]![0]) : null,
        ),
      ),
    };
  }
  const heldAt = (series: AnchorSeries, year: number) =>
    getVertex(series.entries.find((e) => e.start.year === year)!.anchor.snapshot.vertices, SHARED)?.coordinate;

  /** 目盛りの上の体（11.13）と、同じ目盛りの点で末尾の桁だけが違う体（10 + 1.13 = 11.129999999999999）。 */
  const ON_GRID = { lon: 22.71, lat: 11.13 };
  const OFF_GRID = { lon: 22.71, lat: 10 + 1.13 };

  it.each([
    ['末尾の桁だけが違う体（目盛りの外）', ON_GRID, OFF_GRID],
    ['旧座標のほうが目盛りの外', OFF_GRID, ON_GRID],
    ['経度の表記が違う体（-180 と 180）', { lon: -180, lat: 5 }, { lon: 180, lat: 5 }],
    ['経度の表記が違う体（180 と -180）', { lon: 180, lat: 5 }, { lon: -180, lat: 5 }],
  ])('%s: 止まる年を立てず、後ろの錨を新座標に書き換える', (_label, before, heldLater) => {
    // 前提: この 2 つの体はビットでは違う。
    expect(heldLater).not.toEqual(before);
    // 履歴 a は T の錨だけ、履歴 b は 1500 年の錨で同じ点を別の書き方で持つ。
    const a = seriesHolding('f-a', [[1000, before]]);
    const b = seriesHolding('f-b', [
      [1000, before],
      [1500, heldLater],
    ]);
    const raw = movedVertexCarries([createVertex(SHARED, NEW)], new Map([[SHARED, before]]));
    const carries = limitCarriesAcrossHistories([a, b], T, raw, calendar);

    expect(carries.map((c) => c.until)).toEqual([undefined]);
    expect(vertexCarryForwardTargets(b.entries, T, carries, calendar).map((e) => e.start.year)).toEqual([1500]);
    expect(heldAt(applyVertexCarryForward(b, T, carries, calendar), 1500)).toEqual(NEW);
  });

  it('データ整合性チェックが同じ座標と読む体は、引き継ぎも動いていないと読む（同じ id の体の比べの決まり）', () => {
    // 検査は `quantizedEqual` で比べる。検査が通す記録を引き継ぎが「動いた」と読むと、移動の後に検査が落ちる。
    expect(quantizedEqual(ON_GRID, OFF_GRID)).toBe(true);
    const b = seriesHolding('f-b', [
      [1000, ON_GRID],
      [1500, OFF_GRID],
      [2000, ON_GRID],
    ]);
    const carries = limitCarriesAcrossHistories(
      [b],
      T,
      movedVertexCarries([createVertex(SHARED, NEW)], new Map([[SHARED, ON_GRID]])),
      calendar,
    );
    const carried = applyVertexCarryForward(b, T, carries, calendar);
    expect([heldAt(carried, 1500), heldAt(carried, 2000)]).toEqual([NEW, NEW]);
  });

  it('目盛り 1 つ分でも別の点へ動いている錨では止まる（記録された歴史は書き換えない）', () => {
    const oneStep = { lon: 22.71, lat: 11.1300001 };
    expect(quantizedEqual(ON_GRID, oneStep)).toBe(false);
    const a = seriesHolding('f-a', [
      [1000, ON_GRID],
      [2000, ON_GRID],
    ]);
    const b = seriesHolding('f-b', [
      [1000, ON_GRID],
      [1500, oneStep],
    ]);
    const carries = limitCarriesAcrossHistories(
      [a, b],
      T,
      movedVertexCarries([createVertex(SHARED, NEW)], new Map([[SHARED, ON_GRID]])),
      calendar,
    );

    expect(carries.map((c) => c.until)).toEqual([timePointYear(1500)]);
    expect(heldAt(applyVertexCarryForward(b, T, carries, calendar), 1500)).toEqual(oneStep);
    // 止まる年は全部の履歴で 1 つ。a の 2000 年の錨は旧座標のままだが、1500 年より後なので書き換えない。
    expect(heldAt(applyVertexCarryForward(a, T, carries, calendar), 2000)).toEqual(ON_GRID);
  });

  it('表記だけを変える移動（経度 180 から -180）も材料になり、後ろの錨の体を同じ表記に揃える', () => {
    const before = { lon: 180, lat: 5 };
    const after = { lon: -180, lat: 5 };
    const b = seriesHolding('f-b', [
      [1000, before],
      [1500, before],
    ]);
    const carries = limitCarriesAcrossHistories(
      [b],
      T,
      movedVertexCarries([createVertex(SHARED, after)], new Map([[SHARED, before]])),
      calendar,
    );
    expect(carries).toHaveLength(1);
    expect(heldAt(applyVertexCarryForward(b, T, carries, calendar), 1500)).toEqual(after);
  });
});

describe('頂点の座標の不変条件検査を現行方式の引き継ぎ結果に当てる（塊1a前半）', () => {
  it('本当に動く記録のある後の錨で止まる移動は、現行方式では一覧に出る（塊1bで付け替え方式に切り替わった経路の後条件にする）', () => {
    // 共有の角を 1500 年に別の場所へ動かした記録があるデータで、0 年の移動は 1500 年の歴史の錨の
    // 手前で止まる（上の「そこで止まる」のデータと同じ）。
    let project = seedAdd(emptyProject(), sharedTriangle('f-a', 'va-1', 'va-2', 0), 0);
    const genuine = { lon: -20, lat: -20 };
    project = moveShared(project, 'f-a', 1500, genuine);
    const moved = moveShared(project, 'f-a', 0, NEW);
    expect(sharedCoordIn(moved, 'f-a', 0)).toEqual(NEW);
    expect(sharedCoordIn(moved, 'f-a', 1500)).toEqual(genuine);

    // 現行方式では同じ番号が年によって別の点を持つため、検査で不整合として検出される。常設の
    // 後条件にはしない。付け替え方式に切り替わった経路では、ここが空になる。
    const report = checkVertexCoordinateInvariant(moved.histories);
    expect(report.divergences.map((d) => d.vertexId)).toEqual([SHARED]);
    expect(report.divergences[0]!.occurrences.map((o) => [o.start.year, o.coordinate])).toEqual([
      [0, NEW],
      [1500, genuine],
    ]);
    expect(report.notationSplits).toEqual([]);
  });
});

describe('付け替え方式の引き継ぎ（頂点不変化の後半）', () => {
  const NEW_ID: VertexId = asVertexId('sv-shared-moved');
  const carry = {
    id: SHARED,
    before: OLD,
    after: NEW,
    repointTo: createVertex(NEW_ID, NEW),
  };

  function entryAt(
    year: number,
    leaf: ReturnType<typeof sharedTriangle>,
    extra: Vertex[] = [],
  ) {
    return createAnchorEntry(
      createAnchor(
        asAnchorId(`anc-repoint-${String(year)}`),
        createAnchorSnapshot([leaf.feature], createVertexStore([...leaf.vertices, ...extra])),
      ),
      timePointYear(year),
    );
  }

  it('後の錨で旧番号を引く地物を新しい番号へ付け替え、旧番号の体を落とす', () => {
    const series: AnchorSeries = {
      entries: [
        entryAt(0, sharedTriangle('f-a', 'va-1', 'va-2', 0)),
        entryAt(1500, sharedTriangle('f-a', 'va-1', 'va-2', 0)),
      ],
    };
    const out = applyVertexCarryForward(series, timePointYear(0), [carry], calendar);
    // 確定の年の錨は触らない。
    expect(out.entries[0]).toBe(series.entries[0]);
    const snap = out.entries[1]!.anchor.snapshot;
    const ring = (snap.features[0] as LeafFeature).shape.rings[0]!;
    expect(ring.vertexIds).toContain(NEW_ID);
    expect(ring.vertexIds).not.toContain(SHARED);
    expect(getVertex(snap.vertices, SHARED)).toBeUndefined();
    expect(getVertex(snap.vertices, NEW_ID)?.coordinate).toEqual(NEW);
  });

  it('旧番号の体だけがあり引く地物が無い錨では、旧番号の体を落とし新しい体は入れない', () => {
    const leaf = sharedTriangle('f-a', 'va-1', 'va-2', 0);
    const withoutShared = {
      feature: leaf.feature,
      vertices: leaf.vertices.filter((v) => v.id !== SHARED),
    };
    // 地物は SHARED を引く形のままでは困るので、引かない地物に替える。
    const priv = createVertex(asVertexId('va-0'), { lon: 2, lat: 2 });
    const ring = createTerritoryRing(asRingId('r-priv'), [
      priv.id,
      asVertexId('va-1'),
      asVertexId('va-2'),
    ]);
    const feature = createLeafFeature(
      asFeatureId('f-a'),
      createBasicAttributes('F', 0, 0),
      color,
      createShape([ring]),
    );
    const series: AnchorSeries = {
      entries: [
        createAnchorEntry(
          createAnchor(
            asAnchorId('anc-repoint-uncited'),
            createAnchorSnapshot(
              [feature],
              createVertexStore([createVertex(SHARED, OLD), priv, ...withoutShared.vertices]),
            ),
          ),
          timePointYear(1500),
        ),
      ],
    };
    const out = applyVertexCarryForward(series, timePointYear(0), [carry], calendar);
    const snap = out.entries[0]!.anchor.snapshot;
    expect(getVertex(snap.vertices, SHARED)).toBeUndefined();
    expect(getVertex(snap.vertices, NEW_ID)).toBeUndefined();
    expect(snap.features[0]).toBe(feature);
  });

  it('付け替え先の番号の体が別の点で既にある錨では付け替えず、系列をそのまま返す', () => {
    const series: AnchorSeries = {
      entries: [
        entryAt(1500, sharedTriangle('f-a', 'va-1', 'va-2', 0), [
          createVertex(NEW_ID, { lon: -30, lat: -30 }),
        ]),
      ],
    };
    const out = applyVertexCarryForward(series, timePointYear(0), [carry], calendar);
    expect(out).toBe(series);
  });

  it('従来方式の材料と混ざっても、同じ錨で両方効く', () => {
    const other: VertexId = asVertexId('va-1');
    const series: AnchorSeries = {
      entries: [entryAt(1500, sharedTriangle('f-a', 'va-1', 'va-2', 0))],
    };
    const out = applyVertexCarryForward(
      series,
      timePointYear(0),
      [carry, { id: other, before: { lon: 1, lat: 0 }, after: { lon: 9, lat: 9 } }],
      calendar,
    );
    const snap = out.entries[0]!.anchor.snapshot;
    expect(getVertex(snap.vertices, NEW_ID)?.coordinate).toEqual(NEW);
    expect(getVertex(snap.vertices, other)?.coordinate).toEqual({ lon: 9, lat: 9 });
    expect(getVertex(snap.vertices, SHARED)).toBeUndefined();
  });

  it('付け替え方式で引き継いだ系列は、同じ番号が年によって別の点を持たない', () => {
    const movedLeaf = sharedTriangle('f-a', 'va-1', 'va-2', 0);
    const movedRing = createTerritoryRing(asRingId('r-f-a'), [
      NEW_ID,
      asVertexId('va-1'),
      asVertexId('va-2'),
    ]);
    const movedFeature = createLeafFeature(
      asFeatureId('f-a'),
      createBasicAttributes('F', 0, 0),
      color,
      createShape([movedRing]),
    );
    const series: AnchorSeries = {
      entries: [
        createAnchorEntry(
          createAnchor(
            asAnchorId('anc-repoint-0'),
            createAnchorSnapshot(
              [movedFeature],
              createVertexStore([
                createVertex(NEW_ID, NEW),
                ...movedLeaf.vertices.filter((v) => v.id !== SHARED),
              ]),
            ),
          ),
          timePointYear(0),
        ),
        entryAt(1500, sharedTriangle('f-a', 'va-1', 'va-2', 0)),
      ],
    };
    const out = applyVertexCarryForward(series, timePointYear(0), [carry], calendar);
    const report = checkVertexCoordinateInvariant([
      { featureId: asFeatureId('f-a'), series: out },
    ]);
    expect(report.divergences).toEqual([]);
    expect(report.notationSplits).toEqual([]);
  });
});

describe('より新しい年の錨が無い系列では、動かした頂点の一覧を読まない', () => {
  // 全部の系列をここへ通すので、系列ごとに一覧を読むと、頂点の多い面の移動で画面が止まる。
  it('確定の年までしか錨が無ければ 1 つも読まず、同じ系列を返す', () => {
    const project = seedAdd(emptyProject(), sharedTriangle('a', 'a1', 'a2', 0), 1000);
    const series = project.histories[0]!.series;
    let reads = 0;
    const carries = new Proxy([{ id: SHARED, before: OLD, after: NEW }], {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads += 1;
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
    expect(applyVertexCarryForward(series, timePointYear(1000), carries, calendar)).toBe(series);
    expect(reads).toBe(0);
    // より古い年を動かせば、1000 年の錨が書き換わる。
    expect(applyVertexCarryForward(series, timePointYear(500), carries, calendar)).not.toBe(series);
    expect(reads).toBeGreaterThan(0);
  });
});
