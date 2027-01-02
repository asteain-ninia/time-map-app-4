// E2E の合成データ。大きなファイルをリポジトリに置かず、その場で作る。`registerE2eHarnessAction` で
// 登録するので、本番では使えない。

import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../../domain/attributes';
import { createAnchor } from '../../domain/anchor';
import { createAnchorEntry } from '../../domain/anchor-series';
import {
  createAggregateFeature,
  createLeafFeature,
  createPointFeature,
  type Feature,
} from '../../domain/feature';
import { deriveSelectedColor } from '../../domain/coloring/color-math';
import { DEFAULT_BASE_COLORS } from '../../domain/coloring/palette';
import { storedCoordinate } from '../../domain/geo/seam';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type VertexId } from '../../domain/ids';
import type { DomainProject, FeatureHistory } from '../../domain/persistence/index';
import { createHoleRing, createShape, createTerritoryRing } from '../../domain/ring';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore } from '../../domain/vertex';

/**
 * 地物の色は、配色の色から取る。配色に無い色だと、1 件消しただけで残りが全部塗り直され、
 * 歴史の錨が増える。
 */
const SYNTHETIC_FILL = DEFAULT_BASE_COLORS[0]!;
const SYNTHETIC_COLOR = createColorInfo(true, SYNTHETIC_FILL, deriveSelectedColor(SYNTHETIC_FILL), '#0d47a1');

/** 合成データの 1 件あたりの四角の一辺（度）。小さくして描画を軽くする。 */
const SIDE_DEG = 0.05;

/**
 * 末端地物を `count` 件持つプロジェクトを作る。名前は `合成地物0001` の形で、id の順に並ぶ。
 * 暦や測地の設定は、今のプロジェクトのものを使う。
 */
export function buildSyntheticProject(base: DomainProject, count: number): DomainProject {
  const color = SYNTHETIC_COLOR;
  const histories: FeatureHistory[] = [];
  for (let i = 0; i < count; i += 1) {
    const key = String(i).padStart(4, '0');
    // 100 列で折り返して並べる。
    const lon = -179 + (i % 100) * 3.5;
    const lat = -89 + Math.floor(i / 100) * 1.7;
    const corners: readonly [number, number][] = [
      [lon, lat],
      [lon + SIDE_DEG, lat],
      [lon + SIDE_DEG, lat + SIDE_DEG],
      [lon, lat + SIDE_DEG],
    ];
    const vertices = corners.map((c, j) =>
      createVertex(asVertexId(`syn-${key}-v${String(j)}`), storedCoordinate({ lon: c[0], lat: c[1] })),
    );
    const feature = createLeafFeature(
      asFeatureId(`syn-${key}`),
      createBasicAttributes(`合成地物${key}`, 0, 9999),
      color,
      createShape([createTerritoryRing(asRingId(`syn-r-${key}`), vertices.map((v) => v.id))]),
      { kindLabel: i % 2 === 0 ? '合成の州' : '合成の国' },
    );
    // 歴史の錨 1 つに、地物 1 つだけを入れる。全部の地物を入れると、読み込みに件数の
    // 2 乗の時間がかかる。
    const anchor = createAnchor(asAnchorId(`syn-a-${key}`), {
      features: [feature],
      vertices: createVertexStore(vertices),
    });
    histories.push({
      featureId: feature.id,
      series: { entries: [createAnchorEntry(anchor, timePointYear(0))] },
    });
  }
  return { ...base, histories };
}

/**
 * 1 つの地物に `count` 個の歴史の錨があるプロジェクトを作る。
 *
 * `asAggregateChild`（既定は真）なら、その地物を集約地物の下位領域にする。下位領域が `count`
 * 個、集約地物が 1 個の歴史の錨を持つ。
 */
export function buildSyntheticAnchorProject(
  base: DomainProject,
  count: number,
  options?: {
    readonly asAggregateChild?: boolean;
    /** 先頭の何個を、同じ年の別の月に置くか。12 まで。同じ日には 2 つ置けない。 */
    readonly withinOneYear?: number;
  },
): DomainProject {
  const asChild = options?.asAggregateChild ?? true;
  const withinOneYear = options?.withinOneYear ?? 0;
  const color = SYNTHETIC_COLOR;
  const childId = asFeatureId('syn-anchor-child');
  const parentId = asFeatureId('syn-anchor-parent');
  const entries = [];
  for (let i = 0; i < count; i += 1) {
    // 歴史の錨ごとに形を少し変える。同じだと、一覧の行が全部「変化なし」になる。
    const lon = -10 + (i % 1000) * 0.001;
    const lat = 10 + Math.floor(i / 1000) * 0.001;
    const vertices = [
      [lon, lat],
      [lon + SIDE_DEG, lat],
      [lon + SIDE_DEG, lat + SIDE_DEG],
      [lon, lat + SIDE_DEG],
    ].map((c, j) =>
      createVertex(asVertexId(`syn-anchor-v${String(i)}-${String(j)}`), storedCoordinate({
        lon: c[0] as number,
        lat: c[1] as number,
      })),
    );
    const child = createLeafFeature(
      childId,
      createBasicAttributes('合成の錨だらけ', 0, 9999),
      color,
      createShape([
        createTerritoryRing(asRingId(`syn-anchor-r${String(i)}`), vertices.map((v) => v.id)),
      ]),
      {
        kindLabel: '合成の州',
        ...(asChild ? { parentId } : {}),
      },
    );
    const anchor = createAnchor(asAnchorId(`syn-anchor-a${String(i)}`), {
      features: [child],
      vertices: createVertexStore(vertices),
    });
    // ふつうは 1 年に 1 個。`withinOneYear` の分は、最初の年の別の月に置く。
    const start =
      i < withinOneYear
        ? { granularity: 'yearMonth' as const, year: 1200, month: (i % 12) + 1 }
        : timePointYear(withinOneYear > 0 ? 1201 + i : i);
    entries.push(createAnchorEntry(anchor, start));
  }
  const childHistory: FeatureHistory = { featureId: childId, series: { entries } };
  const first = entries[0];
  if (!asChild || first === undefined) return { ...base, histories: [childHistory] };
  // 集約地物は自分の系列に 1 本だけ。下位領域の最初の歴史の錨と同じ時点から、終わらずに続く。
  const parent = createAggregateFeature(
    parentId,
    createBasicAttributes('合成の集約地物', 0, 9999),
    color,
    { kindLabel: '合成の国' },
  );
  const parentHistory: FeatureHistory = {
    featureId: parentId,
    series: {
      entries: [
        createAnchorEntry(
          createAnchor(asAnchorId('syn-anchor-parent-a'), {
            features: [parent],
            vertices: createVertexStore([]),
          }),
          first.start,
        ),
      ],
    },
  };
  return { ...base, histories: [parentHistory, childHistory] };
}

/** 合成した錨だらけの地物の id（E2E がそのまま選べるように公開する）。 */
export const SYNTHETIC_ANCHOR_FEATURE_ID = 'syn-anchor-child';
/** 同じく集約地物（親）の id。 */
export const SYNTHETIC_ANCHOR_PARENT_ID = 'syn-anchor-parent';

/** 合成の入れ子（集約地物 + その下位領域）の id（E2E がそのまま選べるように公開）。 */
export const SYNTHETIC_NEST_PARENT_ID = 'syn-nest-parent';
export const SYNTHETIC_NEST_PARENT_NAME = '合成の連邦';
export const SYNTHETIC_NEST_OUTSIDER_ID = 'syn-nest-outsider';
export const SYNTHETIC_NEST_OUTSIDER_NAME = '合成の外の国';
/** 子の表示名（`合成州 01` …）。E2E が名前で行を選ぶ。 */
export function syntheticNestChildName(index: number): string {
  return `合成州 ${String(index + 1).padStart(2, '0')}`;
}

/** {@link buildSyntheticNestedProject} の、省ける引数。 */
export interface SyntheticNestedOptions {
  /**
   * 集約地物を下位領域ごとこの年から始め、`years[0]` からそれまでは、下位領域を持ったままの
   * 末端地物にする。画面の編集では作れない形で、保存前の確認画面を開く E2E のために使う。
   */
  readonly leafParentFrom?: number;
}

/**
 * 集約地物 1 件と、下位領域 `childCount` 件のプロジェクトを作る。どれも自分の歴史の錨を
 * `years` の数だけ持つ。移す先として、別の面「合成の外の国」も置く。
 *
 * 下位領域は横に並べた正方形で、隣と 2 つの頂点を共有する。
 */
export function buildSyntheticNestedProject(
  base: DomainProject,
  childCount: number,
  years: readonly number[] = [1000, 1200],
  options: SyntheticNestedOptions = {},
): DomainProject {
  const color = createColorInfo(true, '#a5d6a7', '#ff7043', '#1b5e20');
  const parentId = asFeatureId(SYNTHETIC_NEST_PARENT_ID);
  const outsiderId = asFeatureId(SYNTHETIC_NEST_OUTSIDER_ID);
  const states = Array.from({ length: childCount }, (_, i) =>
    asFeatureId(`syn-nest-child-${String(i)}`),
  );

  // 頂点は格子点ごとに 1 つ。隣り合う下位領域が共有する。
  const latticeVertex = (col: number, row: number): ReturnType<typeof createVertex> =>
    createVertex(asVertexId(`v-nest-${String(col)}-${String(row)}`), storedCoordinate({
      lon: -20 + col * SIDE_DEG,
      lat: 10 + row * SIDE_DEG,
    }));
  const tile = (
    idPart: string,
    index: number,
    row: number,
  ): { vertices: ReturnType<typeof createVertex>[]; ringId: string } => {
    const vertices = [
      latticeVertex(index, row),
      latticeVertex(index + 1, row),
      latticeVertex(index + 1, row + 1),
      latticeVertex(index, row + 1),
    ];
    return { vertices, ringId: `r-${idPart}` };
  };

  const firstYear = years[0] ?? 1000;
  const parent = createAggregateFeature(
    parentId,
    createBasicAttributes(SYNTHETIC_NEST_PARENT_NAME, 0, 9999),
    color,
    { kindLabel: '合成の国' },
  );
  const leafFrom = options.leafParentFrom;
  const alongRow = Array.from({ length: childCount + 1 }, (_, col) => col);
  const landVertices = [...alongRow.map((col) => latticeVertex(col, 0)), ...alongRow.reverse().map((col) => latticeVertex(col, 1))];
  const leafParent = leafFrom === undefined ? undefined : createAnchorEntry(
    createAnchor(asAnchorId('syn-nest-a-leaf'), {
      features: [createLeafFeature(
        parentId,
        parent.attributes,
        color,
        createShape([createTerritoryRing(asRingId('r-nest-leaf'), landVertices.map((v) => v.id))]),
        { kindLabel: '合成の国' },
      )],
      vertices: createVertexStore(landVertices),
    }),
    timePointYear(leafFrom),
  );
  const parentHistory: FeatureHistory = {
    featureId: parentId,
    series: {
      entries: [...(leafParent === undefined ? [] : [leafParent]), ...years.map((year) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`syn-nest-a-${String(year)}`), {
            features: [parent],
            vertices: createVertexStore([]),
          }),
          timePointYear(year),
        ),
      )],
    },
  };
  const childHistories = states.map((childId, i): FeatureHistory => ({
    featureId: childId,
    series: {
      entries: years.map((year, k) => {
        const t = tile(`${String(i)}-${String(year)}`, i, 0);
        const child = createLeafFeature(
          childId,
          createBasicAttributes(syntheticNestChildName(i), 0, 9999),
          color,
          createShape([createTerritoryRing(asRingId(t.ringId), t.vertices.map((v) => v.id))]),
          { kindLabel: '合成の州', parentId },
        );
        return createAnchorEntry(
          createAnchor(asAnchorId(`syn-nest-a-${String(i)}-${String(year)}`), {
            features: [child],
            vertices: createVertexStore(t.vertices),
          }),
          timePointYear(k === 0 ? (leafFrom ?? year) : year),
        );
      }),
    },
  }));

  const outsiderTile = tile('outsider', 0, 4);
  const outsider = createLeafFeature(
    outsiderId,
    createBasicAttributes(SYNTHETIC_NEST_OUTSIDER_NAME, 0, 9999),
    color,
    createShape([
      createTerritoryRing(
        asRingId(outsiderTile.ringId),
        outsiderTile.vertices.map((v) => v.id),
      ),
    ]),
    { kindLabel: '合成の国' },
  );

  return {
    ...base,
    histories: [
      parentHistory,
      ...childHistories,
      {
        featureId: outsiderId,
        series: {
          entries: [
            createAnchorEntry(
              createAnchor(asAnchorId('syn-nest-a-outsider'), {
                features: [outsider],
                vertices: createVertexStore(outsiderTile.vertices),
              }),
              timePointYear(firstYear),
            ),
          ],
        },
      },
    ],
  };
}

/** 集約地物を動かす検査の合成データの id（E2E がそのまま読めるように公開）。 */
export const SYNTHETIC_MOVE_IDS = {
  federation: 'syn-move-federation',
  region: 'syn-move-region',
  stateA: 'syn-move-a',
  stateB: 'syn-move-b',
  stateC: 'syn-move-c',
  stateD: 'syn-move-d',
  neighbour: 'syn-move-neighbour',
  westLand: 'syn-move-west',
  town: 'syn-move-town',
  sealed: 'syn-move-sealed',
  sealedState: 'syn-move-sealed-state',
  sealedWest: 'syn-move-sealed-west',
  sealedEast: 'syn-move-sealed-east',
} as const;

/** 下位の末端地物の 1 辺（度）。 */
const MOVE_TILE_DEG = 20;

/**
 * 集約地物を［動かす］で引くテストのデータ。隣どうしが頂点を共有する。
 *
 *     連邦（集約。歴史の錨 1000・1500。1500 年から州 D が加わる）
 *       ├ 地方（集約。歴史の錨 1000）
 *       │   ├ 州 A（歴史の錨 1000。穴あり。西南の角を西の国と共有）
 *       │   └ 州 B（歴史の錨 1000。飛び地あり）
 *       ├ 州 C（歴史の錨 1000・1500。東の辺を隣の国と共有）
 *       └ 州 D（歴史の錨 1500）
 *     隣の国（末端）
 *     西の国（末端。州 A に、西南の角の 1 点で接する）
 *     町（点情報。州 A の上。頂点は共有しない）
 *     封じられた連合（集約）— 州の頂点を全部、西の囲みと東の囲みが共有していて、動かせない
 *
 * 点と面は頂点を共有できないので、外との共有はどれも面で作る。
 */
export function buildSyntheticAggregateMoveProject(base: DomainProject): DomainProject {
  const ids = SYNTHETIC_MOVE_IDS;
  const color = createColorInfo(true, '#a5d6a7', '#ff7043', '#1b5e20');
  const attrs = (name: string): ReturnType<typeof createBasicAttributes> =>
    createBasicAttributes(name, 0, 9999);
  const v = (id: string, lon: number, lat: number): ReturnType<typeof createVertex> =>
    createVertex(asVertexId(`mv-${id}`), storedCoordinate({ lon, lat }));
  const S = MOVE_TILE_DEG;
  const LAT = 0;
  const column = (x: number): readonly [ReturnType<typeof createVertex>, ReturnType<typeof createVertex>] => [
    v(`b${String(x)}`, -40 + x * S, LAT),
    v(`t${String(x)}`, -40 + x * S, LAT + S),
  ];
  const [b0, t0] = column(0);
  const [b1, t1] = column(1);
  const [b2, t2] = column(2);
  const [b3, t3] = column(3);
  const [b4, t4] = column(4);
  const box = (name: string, lon: number, lat: number, size: number): ReturnType<typeof createVertex>[] => [
    v(`${name}0`, lon, lat),
    v(`${name}1`, lon + size, lat),
    v(`${name}2`, lon + size, lat + size),
    v(`${name}3`, lon, lat + size),
  ];
  const idsOf = (vs: readonly ReturnType<typeof createVertex>[]): VertexId[] => vs.map((x) => x.id);
  const holeA = box('hole-a', -34, LAT + 6, 8);
  const islandB = box('island-b', -14, LAT + 30, 8);
  const boxD = box('d', -40, LAT - 30, 15);
  // 西の国は b0 から南西へ広がる。州 D とも、E2E が動かした後の形とも重ならない。
  const westBody = [v('west0', -60, LAT - 10), v('west1', -42, LAT - 10), b0, v('west3', -60, LAT)];
  // 封じられた州の角は、左下・右下・右上・左上の順。
  const [sealed0, sealed1, sealed2, sealed3] = [
    v('sealed0', 40, LAT + 30),
    v('sealed1', 55, LAT + 30),
    v('sealed2', 55, LAT + 45),
    v('sealed3', 40, LAT + 45),
  ] as const;
  const sealedBox = [sealed0, sealed1, sealed2, sealed3];
  const sealedWestBody = [v('sealed-w0', 30, LAT + 30), sealed0, sealed3, v('sealed-w3', 30, LAT + 45)];
  const sealedEastBody = [sealed1, v('sealed-e1', 65, LAT + 30), v('sealed-e2', 65, LAT + 45), sealed2];

  const federationId = asFeatureId(ids.federation);
  const regionId = asFeatureId(ids.region);
  const stateA = createLeafFeature(
    asFeatureId(ids.stateA),
    attrs('州A'),
    color,
    createShape([
      createTerritoryRing(asRingId('mv-ra'), idsOf([b0, b1, t1, t0])),
      createHoleRing(asRingId('mv-ra-hole'), idsOf(holeA), asRingId('mv-ra')),
    ]),
    { parentId: regionId },
  );
  const stateB = createLeafFeature(
    asFeatureId(ids.stateB),
    attrs('州B'),
    color,
    createShape([
      createTerritoryRing(asRingId('mv-rb'), idsOf([b1, b2, t2, t1])),
      createTerritoryRing(asRingId('mv-rb-island'), idsOf(islandB)),
    ]),
    { parentId: regionId },
  );
  const stateC = createLeafFeature(
    asFeatureId(ids.stateC),
    attrs('州C'),
    color,
    createShape([createTerritoryRing(asRingId('mv-rc'), idsOf([b2, b3, t3, t2]))]),
    { parentId: federationId },
  );
  const stateD = createLeafFeature(
    asFeatureId(ids.stateD),
    attrs('州D'),
    color,
    createShape([createTerritoryRing(asRingId('mv-rd'), idsOf(boxD))]),
    { parentId: federationId },
  );
  const neighbour = createLeafFeature(
    asFeatureId(ids.neighbour),
    attrs('隣の国'),
    color,
    createShape([createTerritoryRing(asRingId('mv-rn'), idsOf([b3, b4, t4, t3]))]),
  );
  const westLand = createLeafFeature(
    asFeatureId(ids.westLand),
    attrs('西の国'),
    color,
    createShape([createTerritoryRing(asRingId('mv-rw'), idsOf(westBody))]),
  );
  const region = createAggregateFeature(regionId, attrs('地方'), color, {
    parentId: federationId,
  });
  const federation = () =>
    createAggregateFeature(federationId, attrs('連邦'), color);
  const entry = (
    idPart: string,
    year: number,
    features: readonly Feature[],
    vertices: readonly ReturnType<typeof createVertex>[],
  ) =>
    createAnchorEntry(
      createAnchor(asAnchorId(`mv-a-${idPart}-${String(year)}`), {
        features,
        vertices: createVertexStore(vertices),
      }),
      timePointYear(year),
    );

  const townBody = v('town', -23, LAT + 15);
  const town = createPointFeature(asFeatureId(ids.town), attrs('町'), pointLineColorOf(color), townBody.id);
  const sealedId = asFeatureId(ids.sealed);
  const sealedState = createLeafFeature(
    asFeatureId(ids.sealedState),
    attrs('封じられた州'),
    color,
    createShape([createTerritoryRing(asRingId('mv-rs'), idsOf(sealedBox))]),
    { parentId: sealedId },
  );
  const sealed = createAggregateFeature(sealedId, attrs('封じられた連合'), color);
  const sealedWest = createLeafFeature(
    asFeatureId(ids.sealedWest),
    attrs('西の囲み'),
    color,
    createShape([createTerritoryRing(asRingId('mv-rsw'), idsOf(sealedWestBody))]),
  );
  const sealedEast = createLeafFeature(
    asFeatureId(ids.sealedEast),
    attrs('東の囲み'),
    color,
    createShape([createTerritoryRing(asRingId('mv-rse'), idsOf(sealedEastBody))]),
  );

  return {
    ...base,
    histories: [
      {
        featureId: federationId,
        series: {
          entries: [entry('fed', 1000, [federation()], []), entry('fed', 1500, [federation()], [])],
        },
      },
      { featureId: regionId, series: { entries: [entry('region', 1000, [region], [])] } },
      {
        featureId: stateA.id,
        series: { entries: [entry('a', 1000, [stateA], [b0, b1, t1, t0, ...holeA])] },
      },
      {
        featureId: stateB.id,
        series: { entries: [entry('b', 1000, [stateB], [b1, b2, t2, t1, ...islandB])] },
      },
      { featureId: stateD.id, series: { entries: [entry('d', 1500, [stateD], boxD)] } },
      {
        featureId: stateC.id,
        series: {
          entries: [
            entry('c', 1000, [stateC], [b2, b3, t3, t2]),
            entry('c', 1500, [stateC], [b2, b3, t3, t2]),
          ],
        },
      },
      {
        featureId: neighbour.id,
        series: { entries: [entry('n', 1000, [neighbour], [b3, b4, t4, t3])] },
      },
      { featureId: westLand.id, series: { entries: [entry('w', 1000, [westLand], westBody)] } },
      { featureId: town.id, series: { entries: [entry('t', 1000, [town], [townBody])] } },
      { featureId: sealedId, series: { entries: [entry('s', 1000, [sealed], [])] } },
      {
        featureId: sealedState.id,
        series: { entries: [entry('ss', 1000, [sealedState], sealedBox)] },
      },
      {
        featureId: sealedWest.id,
        series: { entries: [entry('sw', 1000, [sealedWest], sealedWestBody)] },
      },
      {
        featureId: sealedEast.id,
        series: { entries: [entry('se', 1000, [sealedEast], sealedEastBody)] },
      },
    ],
  };
}
