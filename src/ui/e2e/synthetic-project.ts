// E2E 専用の合成データ生成（増分 4。T-2「隠し観測・投入口は仕様として残し、足す一方にする」）。
//
// **なぜ要るか**: 受け入れ条件に「**5,000 行の合成データで台帳の DOM ノードが 20 個以下**」
// がある（設計書 §F.3 / 実装計画 §4）。5,000 件を画面の操作で作るのは現実的でないし、
// 5,000 件入りの `.gimoza` をリポジトリへ置くのも重い（実データ 775 件で 2MB）。
// **その場で組んでドメインへ流し込む口**を 1 つだけ開ける。
//
// **本番ビルドでは生えない。** 登録は `registerE2eHarnessAction` を通り、preload の
// E2E ブリッジ（`E2E_TEST=1` のときだけ main が積む旗）が無ければ no-op になる。
//
// 形は「1 度に全部が現在時刻に存在する末端地物」で、階層は付けない（台帳の行数と
// 仮想スクロールを測るのが目的で、階層の畳み込みは別の検査が見る）。頂点は 1 件につき
// 4 つの小さな四角で、地図の描画が重くならないよう **世界の端に等間隔で並べる**。

import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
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
 * 件数や錨の多い合成データの地物の色。アプリで描いた面と同じく、パレットの色にする。パレットに無い色だと、1 件消しただけで残りの全部が
 * 塗り直されて錨が増え、アプリで作った記録とは違う動きになる（B178）。
 */
const SYNTHETIC_FILL = DEFAULT_BASE_COLORS[0]!;
const SYNTHETIC_COLOR = createColorInfo(true, SYNTHETIC_FILL, deriveSelectedColor(SYNTHETIC_FILL), '#0d47a1');

/** 合成データの 1 件あたりの四角の一辺（度）。小さくして描画を軽くする。 */
const SIDE_DEG = 0.05;

/**
 * `count` 件の末端地物を持つプロジェクトを組む。名前は `合成地物0001` の形で、
 * **並びは id の昇順**（束の並びと通し番号の検査が読みやすい）。
 *
 * 既存のプロジェクトの設定（暦・測地・格子）はそのまま引き継ぐ ―― 設定まで作り替えると、
 * 合成データを載せたあとの画面が「別のアプリ」になってしまう。
 */
export function buildSyntheticProject(base: DomainProject, count: number): DomainProject {
  const color = SYNTHETIC_COLOR;
  const histories: FeatureHistory[] = [];
  for (let i = 0; i < count; i += 1) {
    const key = String(i).padStart(4, '0');
    // 世界を 100 列で折り返して並べる（-179 ～ +179 / -89 ～ +89 の中に収まる）。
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
    // **1 地物 = 1 スナップショット**（自分と自分の頂点だけ）。実データもこの形である
    // （錨 1 本が世界全部を持つ形にすると、`featuresAt` が 履歴数 × 地物数 になって
    // 5,000 件では二乗の仕事になり、読み込みそのものが検査の対象になってしまう）。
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
 * **1 地物が `count` 本の錨を持つ**プロジェクトを組む（増分 6）。受け入れ条件
 * （設計書 §F.2）が「選択中の 1 地物が 5 万錨を持つ合成データ」で書かれているので、
 * その形をその場で作る口を開ける。5 万錨入りの `.gimoza` はリポジトリへ置けない
 * （錨 1 本＝スナップショット 1 部なので、実データ換算で数百 MB になる）。
 *
 * `asAggregateChild`（既定は立てる）を立てると、その地物を **集約地物の下位領域** にする。記録の置き場は
 * 下位領域も自分の系列だけ（技術方針 §6.15。開くときに揃える）なので、下位領域は自分の系列に `count` 本の
 * 錨を持ち、集約地物は自分の系列に 1 本だけ錨を持つ（実データを開いて揃えた後と同じ形）。
 */
export function buildSyntheticAnchorProject(
  base: DomainProject,
  count: number,
  options?: {
    readonly asAggregateChild?: boolean;
    /**
     * **1 年の中に錨を並べる**（束の吹き出しの相手。設計書 §F.2 規則 6-2 の
     * 「1 年に複数の錨があるとき」）。開始は月日で分ける ―― 系列の不変条件 INV-1 は
     * 開始時刻が厳密に増加することを求めるので、同じ日には置けない。
     * 12 本まで（月ごと）。
     */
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
    // 形をわずかに動かして「その錨で何かが変わった」ようにする（錨の一覧の各行が「変化なし」で
    // 埋まらないようにする）。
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
    // 既定は 1 年に 1 本（0 年・1 年・…）。`withinOneYear` を渡した先頭のぶんだけは
    // **同じ年の別の月**に置き、束の吹き出しへ到達できる形にする。
    const start =
      i < withinOneYear
        ? { granularity: 'yearMonth' as const, year: 1200, month: (i % 12) + 1 }
        : timePointYear(withinOneYear > 0 ? 1201 + i : i);
    entries.push(createAnchorEntry(anchor, start));
  }
  const childHistory: FeatureHistory = { featureId: childId, series: { entries } };
  const first = entries[0];
  if (!asChild || first === undefined) return { ...base, histories: [childHistory] };
  // 集約地物は自分の系列に 1 本だけ。下位領域の最初の錨と同じ時点から、終わらずに続く。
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

/** {@link buildSyntheticNestedProject} の任意の入力。 */
export interface SyntheticNestedOptions {
  /**
   * 集約地物を、下位領域ごとこの年から始め、`years[0]` までは下位領域を持ったままの 1 枚の面（末端地物）にする。
   * 画面の編集ではこの形を作れない（確定が集約地物と直轄領に作り替える。`affiliation/leaf-parent-settle.ts`）が、
   * 保存前の確認で検出される形なので、そのダイアログを開く E2E のために合成データで直接載せる。
   */
  readonly leafParentFrom?: number;
}

/**
 * **記録の置き場の検査のための合成データ**（司令塔の決定 (1)(2)。増分 7 の手直し A）。
 *
 * 実データの「デーレ共和国 60 州」を開いて揃えた後と同じ形を作る ―― 集約地物 1 件と、その下位領域
 * `childCount` 件が、それぞれ自分の系列を持つ（記録の置き場は自分の系列だけ。技術方針 §6.15）。
 * 錨は集約地物にも下位領域にも `years` のぶんだけ並べるので、「全部の年の記録」が効いているかを画面から
 * 数えられる（集約地物の錨は中身が年で変わらない。「この年に歴史の錨を作成」で作った錨と同じ形）。
 *
 * 別の親へ移す先として、最上位の面「合成の外の国」を 1 件だけ自分の系列つきで置く。
 * 子は横に並べた正方形で、集約地物の形＝子の和になる（FR-35 を満たす）。隣り合う子は境の 2 頂点を共有する。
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

  // 頂点は格子点ごとに 1 つ（id も座標も格子点で決まる）。隣り合う子は境の 2 頂点を共有する（吸着で描いた形）。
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
 * **集約地物を［動かす］で引く検査のための合成データ**（所有者の裁定 2026-11-01）。
 * `buildSyntheticNestedProject` の子は同じ大きさの四角が並ぶだけで、外の地物とは頂点を共有しないので、共有の
 * 扱いを確かめられない。こちらは東西に並べた帯で、隣どうしが同じ頂点 id を引く。
 *
 *     連邦（集約。錨 1000・1500。1500 年から州 D が加わる）
 *       ├ 地方（集約。錨 1000）
 *       │   ├ 州 A（錨 1000。穴あり。西南の角を西の国と共有）
 *       │   └ 州 B（錨 1000。飛び地あり）
 *       ├ 州 C（錨 1000・1500。東の辺を隣の国と共有）
 *       └ 州 D（錨 1500。1500 年から居る）
 *     隣の国（最上位の末端。自分の系列）
 *     西の国（最上位の末端。州 A の西南の角だけを引き、州 A の南西に角 1 点で接する）
 *     町（点情報。州 A の上に描かれ、頂点は共有しない）
 *     封じられた連合（集約）— 州の西の辺を西の囲み、東の辺を東の囲み（どちらも外の面情報）が
 *       引き、州の頂点が全部外と共有なので何も動かせない
 *
 * どの地物も自分の系列を持つ（記録の置き場は自分の系列だけ。技術方針 §6.15）。
 * 共有頂点を作れるのは面情報どうしと線情報どうしだけなので、外との共有はどれも面情報で作る。
 * 読み込みの検査（`checkConsistency`）を通る（`synthetic-project.aggregate-move.test.ts`）。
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
  // 西の国は州 A の西南の角 b0 から南西へ広がる（x ≤ -40・y ≤ 0 の側）。州 A とは b0 の 1 点でしか
  // 接せず、1500 年の州 D とも、E2E が連邦・地方を (6,-4)・(8,6)・(26,6) だけ引いた形とも重ならない。
  const westBody = [v('west0', -60, LAT - 10), v('west1', -42, LAT - 10), b0, v('west3', -60, LAT)];
  // 封じられた州は 40〜55 の四角（左下・右下・右上・左上の順）。西の囲みは西の辺を、東の囲みは東の辺を引く。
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
  const town = createPointFeature(asFeatureId(ids.town), attrs('町'), color, townBody.id);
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
