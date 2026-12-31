// 性能の測定に使う、大きいプロジェクトを作る。既定は 5,000 地物、歴史の錨は平均 10。
//
// 面どうしが重ならないよう、升目に 1 つずつ置く。本物の作成関数で作るので、
// 正しいプロジェクトになる。同じ種からは、いつも同じものができる。

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, normalizeSeries, type AnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../attributes';
import { storedCoordinate } from '../geo/seam';
import {
  createAggregateFeature,
  createLeafFeature,
  createLineFeature,
  createPointFeature,
  type Feature,
} from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing, createHoleRing, type Ring } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore } from '../vertex';
import { DEFAULT_UI_SETTINGS } from '../persistence/default-ui-settings';
import type { DomainProject, FeatureHistory, ProjectSettings } from '../persistence/serialize';
import { PRESET_BASEMAP_ID, FULL_WORLD_META } from '../basemap/preset';

import { PERF_SCALE } from './thresholds';

const CAL = getCalendar('gregorian');

/** 種から決まる乱数。 */
function makeRng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

const STYLE = createColorInfo(true, '#3366cc', '#00e5ff', '#1a3366', 0.6, 0.9);

/** {@link generateSyntheticProject} の引数。 */
export interface SyntheticParams {
  readonly objectCount: number;
  readonly meanAnchorsPerFeature: number;
  readonly distribution: typeof PERF_SCALE.distribution;
  readonly holeRatio: number;
  readonly enclaveRatio: number;
  readonly seed: number;
}

/** 既定の引数（`./thresholds`）。 */
export const DEFAULT_SYNTHETIC_PARAMS: SyntheticParams = {
  objectCount: PERF_SCALE.objectCount,
  meanAnchorsPerFeature: PERF_SCALE.meanAnchorsPerFeature,
  distribution: PERF_SCALE.distribution,
  holeRatio: PERF_SCALE.holeRatio,
  enclaveRatio: PERF_SCALE.enclaveRatio,
  seed: 1,
};

// 世界を升目に分け、1 つの面を 1 つの升に、余白を付けて置く。

interface Cell {
  readonly cx: number;
  readonly cy: number;
  readonly half: number; // 面の幅の半分。
}

function gridCells(count: number): Cell[] {
  const cols = Math.max(1, Math.ceil(Math.sqrt(count)));
  const rows = Math.max(1, Math.ceil(count / cols));
  const cellW = 360 / cols;
  const cellH = 180 / rows;
  // 升の 6 割の大きさにして、隣の面と触れないようにする。
  const half = Math.min(cellW, cellH) * 0.3;
  const cells: Cell[] = [];
  for (let i = 0; i < count; i += 1) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    cells.push({
      cx: -180 + (col + 0.5) * cellW,
      cy: -90 + (row + 0.5) * cellH,
      half,
    });
  }
  return cells;
}

/** `i` 番目の地物の、歴史の錨の数。平均が `mean` になる。 */
function anchorCountFor(i: number, mean: number): number {
  // `mean` の前後 3 の範囲で、7 件ごとに平均が `mean` になるように変える。
  const spread = [0, 1, -1, 2, -2, 3, -3];
  const v = mean + spread[i % spread.length]!;
  return Math.max(1, v);
}

function squareRingVertices(prefix: string, cx: number, cy: number, half: number) {
  return [
    createVertex(asVertexId(`${prefix}-0`), storedCoordinate({ lon: cx - half, lat: cy - half })),
    createVertex(asVertexId(`${prefix}-1`), storedCoordinate({ lon: cx + half, lat: cy - half })),
    createVertex(asVertexId(`${prefix}-2`), storedCoordinate({ lon: cx + half, lat: cy + half })),
    createVertex(asVertexId(`${prefix}-3`), storedCoordinate({ lon: cx - half, lat: cy + half })),
  ];
}

/** 升の中に面を 1 つ作る。穴と飛び地も付けられる。 */
function buildLeaf(
  id: string,
  cell: Cell,
  withHole: boolean,
  withEnclave: boolean,
): { feature: Feature; vertices: ReturnType<typeof createVertex>[] } {
  const outer = squareRingVertices(`${id}-o`, cell.cx, cell.cy, cell.half);
  const outerRing = createTerritoryRing(
    asRingId(`${id}-ro`),
    outer.map((v) => v.id),
  );
  const verts = [...outer];
  const rings: Ring[] = [outerRing];

  if (withHole) {
    const holeHalf = cell.half * 0.4;
    const hole = squareRingVertices(`${id}-h`, cell.cx, cell.cy, holeHalf);
    const holeRing = createHoleRing(
      asRingId(`${id}-rh`),
      hole.map((v) => v.id),
      asRingId(`${id}-ro`),
    );
    verts.push(...hole);
    rings.push(holeRing);

    if (withEnclave) {
      const encHalf = holeHalf * 0.4;
      const enc = squareRingVertices(`${id}-e`, cell.cx, cell.cy, encHalf);
      const encRing = createTerritoryRing(
        asRingId(`${id}-re`),
        enc.map((v) => v.id),
        asRingId(`${id}-rh`),
      );
      verts.push(...enc);
      rings.push(encRing);
    }
  }

  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 3000),
    STYLE,
    createShape(rings),
  );
  return { feature, vertices: verts };
}

/** 同じ中身の歴史の錨を、時期を変えて並べる。 */
function multiAnchorHistory(
  featureId: string,
  features: readonly Feature[],
  vertices: ReturnType<typeof createVertexStore>,
  anchorCount: number,
): FeatureHistory {
  const entries: AnchorEntry[] = [];
  for (let a = 0; a < anchorCount; a += 1) {
    const anchor = createAnchor(
      asAnchorId(`${featureId}-anc-${a}`),
      createAnchorSnapshot(features, vertices),
    );
    // 最後の歴史の錨は、終了なしにする。
    entries.push(createAnchorEntry(anchor, timePointYear(a * 2), null));
  }
  return {
    featureId: asFeatureId(featureId),
    series: normalizeSeries(entries, CAL),
  };
}

const SETTINGS: ProjectSettings = {
  calendarId: 'gregorian',
  gridSpacingDeg: 10,
  snapDistancePx: 50,
  autoColorDefault: true,
};

/**
 * 測定に使うプロジェクトを作る。種類の割合は `./thresholds` のとおりで、穴のある面・飛び地のある
 * 面・集約地物も入る。
 */
export function generateSyntheticProject(
  params: Partial<SyntheticParams> = {},
): DomainProject {
  const p: SyntheticParams = { ...DEFAULT_SYNTHETIC_PARAMS, ...params };
  const rng = makeRng(p.seed);
  const cells = gridCells(p.objectCount);

  const histories: FeatureHistory[] = [];

  // 後で集約地物の下位領域にする面を覚えておく。
  const leafIds: string[] = [];
  const leafCells = new Map<string, Cell>();

  const dist = p.distribution;
  const cumPoint = dist.point;
  const cumLine = cumPoint + dist.line;
  const cumLeaf = cumLine + dist.leaf;

  for (let i = 0; i < p.objectCount; i += 1) {
    const cell = cells[i]!;
    const r = rng();
    const anchors = anchorCountFor(i, p.meanAnchorsPerFeature);

    if (r < cumPoint) {
      const id = `pt-${i}`;
      const v = createVertex(asVertexId(`${id}-v`), storedCoordinate({ lon: cell.cx, lat: cell.cy }));
      const feature = createPointFeature(
        asFeatureId(id),
        createBasicAttributes(id, 0, 3000),
        pointLineColorOf(STYLE),
        v.id,
        { kindLabel: '都市' },
      );
      histories.push(multiAnchorHistory(id, [feature], createVertexStore([v]), anchors));
    } else if (r < cumLine) {
      const id = `ln-${i}`;
      const a = createVertex(
        asVertexId(`${id}-a`),
        storedCoordinate({ lon: cell.cx - cell.half, lat: cell.cy }),
      );
      const b = createVertex(
        asVertexId(`${id}-b`),
        storedCoordinate({ lon: cell.cx + cell.half, lat: cell.cy }),
      );
      const feature = createLineFeature(
        asFeatureId(id),
        createBasicAttributes(id, 0, 3000),
        pointLineColorOf(STYLE),
        [a.id, b.id],
      );
      histories.push(multiAnchorHistory(id, [feature], createVertexStore([a, b]), anchors));
    } else if (r < cumLeaf) {
      const id = `leaf-${i}`;
      const withHole = rng() < p.holeRatio;
      const withEnclave = withHole && rng() < p.enclaveRatio;
      const { feature, vertices } = buildLeaf(id, cell, withHole, withEnclave);
      histories.push(
        multiAnchorHistory(id, [feature], createVertexStore(vertices), anchors),
      );
      leafIds.push(id);
      leafCells.set(id, cell);
    } else {
      // まだ上位領域の無い面を 2 つまで、下位領域にする。無ければ、数を合わせるために末端地物を
      // 作る。
      const id = `agg-${i}`;
      const freeChildren = leafIds.splice(0, Math.min(2, leafIds.length));
      if (freeChildren.length === 0) {
        const { feature, vertices } = buildLeaf(id, cell, false, false);
        histories.push(
          multiAnchorHistory(id, [feature], createVertexStore(vertices), anchors),
        );
        leafIds.push(id);
        leafCells.set(id, cell);
        continue;
      }
      // 歴史の錨には、持ち主の地物だけを入れる（技術方針 §6.15）。下位領域は、自分の歴史の錨を
      // 持ったまま上位領域を指す。
      for (const childId of freeChildren) {
        const childCell = leafCells.get(childId)!;
        const built = buildLeaf(childId, childCell, false, false);
        const reparented = { ...built.feature, parentId: asFeatureId(id) } as Feature;
        const idx = histories.findIndex((h) => h.featureId === asFeatureId(childId));
        const childAnchors = histories[idx]!.series.entries.length;
        histories[idx] = multiAnchorHistory(
          childId,
          [reparented],
          createVertexStore(built.vertices),
          childAnchors,
        );
      }
      const aggregate = createAggregateFeature(
        asFeatureId(id),
        createBasicAttributes(id, 0, 3000),
        STYLE,
      );
      histories.push(multiAnchorHistory(id, [aggregate], createVertexStore([]), anchors));
    }
  }

  return {
    histories,
    settings: SETTINGS,
    baseMap: { source: PRESET_BASEMAP_ID, meta: FULL_WORLD_META },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

/** 歴史の錨の総数。 */
export function totalAnchorCount(project: DomainProject): number {
  let total = 0;
  for (const h of project.histories) total += h.series.entries.length;
  return total;
}
