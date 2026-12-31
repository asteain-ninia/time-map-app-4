// U14 — shared test fixtures + fast-check generators for the persistence unit.
//
// 教訓5.39: fixtures are built by INSTANTIATING the real domain factories, never
// by hand-writing literals that "satisfy the type". R7: generators are derived
// from the domain invariants and reused across the property tests. Consumed only
// by *.test.ts (imports fast-check, a devDependency) — never by production code.

import fc from 'fast-check';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, normalizeSeries } from '../anchor-series';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../attributes';
import { createCoordinate } from '../coordinate';
import {
  createAggregateFeature,
  createLeafFeature,
  createLineFeature,
  createPointFeature,
  withDetailDocument,
  type Feature,
} from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing, createHoleRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear, timePointYearMonthDay } from '../time/time-point';
import { createVertex, createVertexStore } from '../vertex';
import { isParsed, parseManifest } from './boundary';
import {
  manifestToProject,
  serialize,
  type BaseMapReference,
  type DomainProject,
  type FeatureHistory,
  type ProjectSettings,
} from './serialize';
import { DEFAULT_UI_SETTINGS } from './default-ui-settings';

export { DEFAULT_UI_SETTINGS };

export const CAL = getCalendar('gregorian');

// Non-default透過度（アルファ）so the round-trip test proves alpha is persisted
// and restored verbatim (U33 spec 行23-26 / AC1・AC5), not silently reset to 1.
const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 0.5, 0.75);

/** A square territory ring (4 vertices) placed at (ox, oy) with the given size. */
export function squareVertices(prefix: string, ox: number, oy: number, size: number) {
  return [
    createVertex(asVertexId(`${prefix}-0`), createCoordinate(ox, oy)),
    createVertex(asVertexId(`${prefix}-1`), createCoordinate(ox + size, oy)),
    createVertex(asVertexId(`${prefix}-2`), createCoordinate(ox + size, oy + size)),
    createVertex(asVertexId(`${prefix}-3`), createCoordinate(ox, oy + size)),
  ];
}

/** A leaf feature whose single territory ring is a square at (ox, oy). */
export function squareLeaf(id: string, name: string, ox: number, oy: number, size = 10, parentId?: string) {
  const verts = squareVertices(id, ox, oy, size);
  const ring = createTerritoryRing(
    asRingId(`${id}-r`),
    verts.map((v) => v.id),
  );
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(name, 0, 100),
    COLOR,
    createShape([ring]),
    parentId === undefined ? {} : { parentId: asFeatureId(parentId) },
  );
  return { feature, vertices: verts };
}

/**
 * A non-empty詳細文書 (FR-98) carried by the point-feature fixture so the
 * round-trip suite PROVES the document is persisted and restored verbatim
 * (kindLabel と同じ「載せて往復させる」証拠; the alpha-opacity fixture と同じ意図).
 */
export const FIXTURE_DETAIL_DOCUMENT = '# 首都\n\n**古都**の詳細文書。\n\n- 建都 0 年';

/** The 参照名 (FR-98) carried by the rich fixture's point, for the same round-trip evidence. */
export const FIXTURE_REFERENCE_NAME = '出界百科: 首都';

/** A point feature referencing one vertex. */
export function pointFeature(id: string, name: string, lon: number, lat: number) {
  const v = createVertex(asVertexId(`${id}-v`), createCoordinate(lon, lat));
  const feature = createPointFeature(
    asFeatureId(id),
    createBasicAttributes(name, 0, 50),
    pointLineColorOf(COLOR),
    v.id,
    {
      kindLabel: '都市',
      detailDocument: FIXTURE_DETAIL_DOCUMENT,
      referenceName: FIXTURE_REFERENCE_NAME,
    },
  );
  return { feature, vertex: v };
}

/** A line feature referencing two vertices. */
export function lineFeature(id: string, name: string) {
  const a = createVertex(asVertexId(`${id}-a`), createCoordinate(0, 0));
  const b = createVertex(asVertexId(`${id}-b`), createCoordinate(5, 5));
  const feature = createLineFeature(
    asFeatureId(id),
    createBasicAttributes(name, -50, 0),
    pointLineColorOf(COLOR),
    [a.id, b.id],
  );
  return { feature, vertices: [a, b] };
}

export const DEFAULT_SETTINGS: ProjectSettings = {
  calendarId: 'gregorian',
  gridSpacingDeg: 10,
  snapDistancePx: 50,
  autoColorDefault: true,
};

export const DEFAULT_BASEMAP: BaseMapReference = {
  source: '@preset/equirectangular-world',
  meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 },
};

/** 既定の設定・背景地図・表示設定で、歴史の列だけを渡して書類を作る。 */
export const projectOf = (histories: readonly FeatureHistory[]): DomainProject => ({
  histories,
  settings: DEFAULT_SETTINGS,
  baseMap: DEFAULT_BASEMAP,
  uiSettings: DEFAULT_UI_SETTINGS,
});

/** 保存して読み直した書類（JSON を通す）。 */
export function reopen(project: DomainProject): DomainProject {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(project))));
  if (!isParsed(parsed)) throw new Error('検査の材料を読み直せない');
  return manifestToProject(parsed.manifest);
}

/** 地物の無い書類。 */
export const emptyProject = (): DomainProject => projectOf([]);

/** Wrap a snapshot's features + vertices into a single-anchor history at year. */
export function singleAnchorHistory(
  featureId: string,
  features: readonly Feature[],
  vertices: ReturnType<typeof createVertexStore>,
  startYear = 0,
): FeatureHistory {
  const anchor = createAnchor(
    asAnchorId(`${featureId}-anc`),
    createAnchorSnapshot(features, vertices),
  );
  return {
    featureId: asFeatureId(featureId),
    series: normalizeSeries([createAnchorEntry(anchor, timePointYear(startYear), null)], CAL),
  };
}

/**
 * A complete, FULLY VALID project that exercises every persisted element: a
 * point (with kindLabel + 詳細文書 FR-98), a line, two non-overlapping leaves,
 * an aggregate parent over the two leaves, a leaf with a hole + enclave,
 * multi-anchor series, year-month-day times, settings, and a base-map ref.
 *
 * 錨には、その系列の持ち主の地物だけが載る（B58。技術方針 §6.15）。下位領域 2 件は、それぞれ自分の系列を
 * 上位領域の系列の直後に持つ。
 */
export function richValidProject(): DomainProject {
  // Two disjoint leaves under an aggregate parent.
  const a = squareLeaf('leaf-a', 'A国', 0, 0);
  const b = squareLeaf('leaf-b', 'B国', 20, 0);
  const aggregate = createAggregateFeature(
    asFeatureId('agg-1'),
    createBasicAttributes('連邦', 0, 100),
    COLOR,
  );
  // Re-parent the two leaves under the aggregate.
  const aChild = { ...a.feature, parentId: asFeatureId('agg-1') } as Feature;
  const bChild = { ...b.feature, parentId: asFeatureId('agg-1') } as Feature;

  const pt = pointFeature('pt-1', '首都', 50, 30);
  const ln = lineFeature('ln-1', '街道');

  // 上位領域と下位領域 2 件は、同じ 2 本の錨（年、次に年月日）を持つ。
  const twoAnchorHistory = (
    id: string,
    features: readonly Feature[],
    vertices: ReturnType<typeof createVertexStore>,
  ): FeatureHistory => ({
    featureId: asFeatureId(id),
    series: normalizeSeries(
      [
        createAnchorEntry(
          createAnchor(asAnchorId(`${id}-anc-0`), createAnchorSnapshot(features, vertices)),
          timePointYear(0),
          timePointYear(50),
        ),
        createAnchorEntry(
          createAnchor(asAnchorId(`${id}-anc-1`), createAnchorSnapshot(features, vertices)),
          timePointYearMonthDay(50, 6, 15),
          null,
        ),
      ],
      CAL,
    ),
  });

  // Leaf with a hole + an enclave inside the hole.
  const holed = holedLeafHistory();

  return {
    histories: [
      twoAnchorHistory('agg-1', [aggregate], createVertexStore([])),
      twoAnchorHistory('leaf-a', [aChild], createVertexStore(a.vertices)),
      twoAnchorHistory('leaf-b', [bChild], createVertexStore(b.vertices)),
      singleAnchorHistory('pt-1', [pt.feature], createVertexStore([pt.vertex])),
      singleAnchorHistory('ln-1', [ln.feature], createVertexStore(ln.vertices)),
      holed,
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

/** A leaf whose shape has a territory ring, a hole ring, and an enclave ring. */
export function holedLeafHistory(): FeatureHistory {
  // Placed far from the aggregate's leaves / point / line so the combined
  // time-slice has no spatial overlap (this is a CLEAN fixture).
  const outer = squareVertices('hl-outer', 100, 0, 30);
  const hole = squareVertices('hl-hole', 110, 10, 10);
  const enclave = squareVertices('hl-enc', 112, 12, 4);

  const outerRing = createTerritoryRing(
    asRingId('hl-r-outer'),
    outer.map((v) => v.id),
  );
  const holeRing = createHoleRing(
    asRingId('hl-r-hole'),
    hole.map((v) => v.id),
    asRingId('hl-r-outer'),
  );
  const enclaveRing = createTerritoryRing(
    asRingId('hl-r-enc'),
    enclave.map((v) => v.id),
    asRingId('hl-r-hole'),
  );
  const feature = createLeafFeature(
    asFeatureId('hl-1'),
    createBasicAttributes('穴あき国', 0, 100),
    COLOR,
    createShape([outerRing, holeRing, enclaveRing]),
  );
  const verts = createVertexStore([...outer, ...hole, ...enclave]);
  return singleAnchorHistory('hl-1', [feature], verts);
}

// --- fast-check generators (R7) ---------------------------------------------

/**
 * Generate a simple valid project: N disjoint square leaves, each its own history.
 * Each leaf optionally carries an arbitrary詳細文書 (FR-98) — including the empty
 * string, which `withDetailDocument` collapses to absent (canonical empty form) —
 * so every persistence property test also proves the document round-trips.
 */
export function projectArb(): fc.Arbitrary<DomainProject> {
  return fc
    .integer({ min: 1, max: 4 })
    .chain((n) =>
      fc.tuple(
        fc.constant(n),
        fc.array(fc.option(fc.string({ maxLength: 30 }), { nil: undefined }), {
          minLength: n,
          maxLength: n,
        }),
      ),
    )
    .map(([n, documents]) => {
      const histories: FeatureHistory[] = [];
      for (let i = 0; i < n; i += 1) {
        const leaf = squareLeaf(`p-leaf-${i}`, `地物${i}`, i * 40, 0, 10);
        const feature = withDetailDocument(leaf.feature, documents[i]);
        histories.push(
          singleAnchorHistory(
            `p-leaf-${i}`,
            [feature],
            createVertexStore(leaf.vertices),
            i * 10,
          ),
        );
      }
      return {
        histories,
        settings: DEFAULT_SETTINGS,
        baseMap: DEFAULT_BASEMAP,
        uiSettings: DEFAULT_UI_SETTINGS,
      } satisfies DomainProject;
    });
}
