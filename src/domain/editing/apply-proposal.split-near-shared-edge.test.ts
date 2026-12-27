// 分断線の点が、隣と共有する辺のすぐ内側（目盛り 1 つ）にあるとき、分けた後に隣の面と重ならない。
//
// 三つの面の境の頂点や共有辺をねらって打った分断線の点は、目盛り 1〜2 つ（1e-7 度）ずれて面の内側に入る
// ことがある（録画の道具は経度・緯度から押す位置を計算するので、そうなる）。その点は片の頂点になるが、元の
// 外周の辺を切った点ではない（切り口の線の上の点で、両側の片だけが引く）。これを「元の辺から目盛り 2 つ
// 以内にある新しい頂点」というだけで共有辺の切り口に数えると、隣の辺へ差し込まれ、片の外周は元の辺のまま、
// 隣の辺だけが目盛り 1 つ内側へ折れて、隣と片が細く重なる（確定が「空間的な重なりの解決」の画面で止まる）。
// 切り口に数えるのは、元の外周の上にある片の頂点だけ（`split-geometry.ts` の `computeEdgeCuts`）。
//
// 座標は見本 09（ブラジル）のマットグロッソとゴイアスの境から写した。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, normalizeSeries, resolveAt } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { createLeafFeature, type Feature, type LeafFeature } from '../feature';
import { createGeoParams } from '../geo/geo-params';
import { quantizeCoordinate } from '../geometry/quantize';
import { buildForest } from '../hierarchy/forest';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { freshIdPorts } from '../knife/fixtures';
import { createClosedKnifeLine, createOpenKnifeLine } from '../knife/knife-line';
import { assembleSplitProposal, createInheritanceChoiceAt, toEditProposal } from '../knife/proposal';
import { executeSplit, largestPieceIndex, type SplitResult } from '../knife/split-geometry';
import { parseManifest, PARSE_OUTCOME } from '../persistence';
import { checkConsistency } from '../persistence/consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
import { checkBeforeSave } from '../persistence/pre-save';
import { manifestToProject, serialize, type DomainProject, type FeatureHistory } from '../persistence/serialize';
import { createHoleRing, createShape, createTerritoryRing, type Ring } from '../ring';
import { detectTerminalOverlaps } from '../spatial/overlap';
import { extractTerminalShapes } from '../spatial/terminals';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import { createVertexReuseCheck } from '../vertex-reuse';
import { applySplitProposal } from './apply-carve-proposal';

const GEO = createGeoParams(40075, 0);
const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 'default', 1, 1);
const T = timePointYear(0);
/** 量子化の目盛り 1 つ（度）。 */
const STEP = 1e-7;

/** 目盛りの上の座標（足し算の端数を落とす。目盛りの外の体は分割が使い回さず、隣の id が付け替わる）。 */
const c = (lon: number, lat: number): WorldCoordinate => quantizeCoordinate(createCoordinate(lon, lat));

// 西の面と東の面が、北から N → M → S の 2 辺を共有する（M が三つの面の境に当たる頂点）。
const M = c(-53.053836, -18.016626);
const N = c(M.lon - 0.016046, M.lat + 0.041341);
const S = c(M.lon + 0.004547, M.lat - 0.028939);
/** 共有辺 M–N の中点（目盛りの上）。 */
const MID = c(M.lon - 0.008023, M.lat + 0.0206705);

const SHARED: readonly Vertex[] = [
  createVertex(asVertexId('s'), S),
  createVertex(asVertexId('m'), M),
  createVertex(asVertexId('n'), N),
];
const WEST_ONLY: readonly Vertex[] = [
  createVertex(asVertexId('w-n'), c(-54, -17.9)),
  createVertex(asVertexId('w-s'), c(-54, -18.1)),
];
const EAST_ONLY: readonly Vertex[] = [
  createVertex(asVertexId('e-s'), c(-52.9, -18.1)),
  createVertex(asVertexId('e-n'), c(-52.9, -17.9)),
];
const WEST_RING = ['s', 'm', 'n', 'w-n', 'w-s'];
const EAST_RING = ['n', 'm', 's', 'e-s', 'e-n'];

/**
 * 西の面の形。分割は形で通る道が違う: 輪 1 本の面と穴のある面の開いた線は外周を切片で分け（穴は後で差し引く）、
 * 飛び地のある面の開いた線と、閉じた線は、切り抜き形との交差と差で 2 つに分ける。
 */
const WEST_FORM = { Plain: 'plain', Holed: 'holed', WithExclave: 'with-exclave' } as const;
type WestForm = (typeof WEST_FORM)[keyof typeof WEST_FORM];

/** 西の面の北寄りの穴（どの分断線も通らない）。 */
const WEST_HOLE: readonly Vertex[] = [
  createVertex(asVertexId('h-0'), c(-53.8, -17.95)),
  createVertex(asVertexId('h-1'), c(-53.8, -17.93)),
  createVertex(asVertexId('h-2'), c(-53.7, -17.93)),
  createVertex(asVertexId('h-3'), c(-53.7, -17.95)),
];
/** 西の面の南西の飛び地（どの分断線も、その延長も通らない）。 */
const WEST_EXCLAVE: readonly Vertex[] = [
  createVertex(asVertexId('x-0'), c(-54.6, -18.3)),
  createVertex(asVertexId('x-1'), c(-54.5, -18.3)),
  createVertex(asVertexId('x-2'), c(-54.5, -18.2)),
  createVertex(asVertexId('x-3'), c(-54.6, -18.2)),
];

const leaf = (id: string, ids: readonly string[]): LeafFeature =>
  createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 3000),
    COLOR,
    createShape([createTerritoryRing(asRingId(`${id}-r`), ids.map((x) => asVertexId(x)))]),
  );

function westLeaf(form: WestForm): { feature: LeafFeature; vertices: readonly Vertex[] } {
  const outer = createTerritoryRing(asRingId('west-r'), WEST_RING.map((x) => asVertexId(x)));
  const rings: Ring[] = [outer];
  const vertices: Vertex[] = [...SHARED, ...WEST_ONLY];
  if (form === WEST_FORM.Holed) {
    rings.push(createHoleRing(asRingId('west-h'), WEST_HOLE.map((v) => v.id), outer.id));
    vertices.push(...WEST_HOLE);
  }
  if (form === WEST_FORM.WithExclave) {
    rings.push(createTerritoryRing(asRingId('west-x'), WEST_EXCLAVE.map((v) => v.id)));
    vertices.push(...WEST_EXCLAVE);
  }
  return {
    feature: createLeafFeature(asFeatureId('west'), createBasicAttributes('west', 0, 3000), COLOR, createShape(rings)),
    vertices,
  };
}

function history(feature: LeafFeature, vertices: readonly Vertex[]): FeatureHistory {
  return {
    featureId: feature.id,
    series: normalizeSeries(
      [
        createAnchorEntry(
          createAnchor(asAnchorId(`${String(feature.id)}-0`), createAnchorSnapshot([feature], createVertexStore(vertices))),
          T,
          null,
        ),
      ],
      CAL,
    ),
  };
}

function twoFaces(form: WestForm): DomainProject {
  const west = westLeaf(form);
  return {
    histories: [
      history(west.feature, west.vertices),
      history(leaf('east', EAST_RING), [...SHARED, ...EAST_ONLY]),
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

function world(root: DomainProject): { features: Feature[]; vertices: Vertex[] } {
  const features: Feature[] = [];
  const vertices: Vertex[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, T, CAL);
    if (r.kind !== 'present') continue;
    features.push(...r.entry.anchor.snapshot.features);
    vertices.push(...r.entry.anchor.snapshot.vertices.byId.values());
  }
  return { features, vertices };
}

/** 西の面を `line` で分ける（画面の確定と同じ順: 分割の実行 → 提案 → 適用）。`closed` は閉じた分断線。 */
function splitWest(
  line: readonly WorldCoordinate[],
  options: { readonly form?: WestForm; readonly closed?: boolean } = {},
): { result: SplitResult; after: DomainProject } {
  const root = twoFaces(options.form ?? WEST_FORM.Plain);
  const w = world(root);
  const west = w.features.find((f) => f.id === asFeatureId('west'));
  if (west?.kind !== 'leaf') throw new Error('西の面が無い');
  const store = createVertexStore(w.vertices);
  const knife = options.closed === true ? createClosedKnifeLine([...line]) : createOpenKnifeLine([...line]);
  const result = executeSplit(west, store, knife);
  if (result === undefined) throw new Error('分けられない線');
  const proposal = assembleSplitProposal({
    target: west,
    store: store.byId,
    result,
    choice: createInheritanceChoiceAt(largestPieceIndex(result, GEO)),
    nonInherited: { attributes: createBasicAttributes('新しい片', 0, 3000), color: COLOR },
    ids: freshIdPorts(),
    reusable: createVertexReuseCheck(root.histories, T, CAL),
  });
  return { result, after: applySplitProposal(root, toEditProposal(proposal, T), CAL) };
}

const key = (p: WorldCoordinate): string => `${p.lon.toFixed(7)},${p.lat.toFixed(7)}`;

/** 記録された切り口の座標。 */
function cutKeys(result: SplitResult): string[] {
  return result.edgeCuts.map((cut) => key(cut.coordinate));
}

/** 東の面の輪の頂点 id。 */
function eastRing(root: DomainProject): string[] {
  const east = world(root).features.find((f) => f.id === asFeatureId('east'));
  if (east?.kind !== 'leaf') throw new Error('東の面が無い');
  return east.shape.rings[0]!.vertexIds.map(String);
}

/** その面の輪のどれかが `p` の座標の頂点を引いていれば、その頂点 id。 */
function vertexIdAt(root: DomainProject, featureId: string, p: WorldCoordinate): string | undefined {
  const w = world(root);
  const f = w.features.find((x) => String(x.id) === featureId);
  if (f?.kind !== 'leaf') throw new Error(`${featureId} が無い`);
  const store = createVertexStore(w.vertices);
  for (const ring of f.shape.rings) {
    for (const id of ring.vertexIds) {
      const body = store.byId.get(id);
      if (body !== undefined && key(body.coordinate) === key(p)) return String(id);
    }
  }
  return undefined;
}

/** 末端どうしの重なり（確定のときの検出と同じ関数）。 */
function overlaps(root: DomainProject): string[] {
  const w = world(root);
  return detectTerminalOverlaps(extractTerminalShapes(buildForest(w.features), createVertexStore(w.vertices))).map(
    (pair) => `${String(pair.a)}/${String(pair.b)}`,
  );
}

function reopened(root: DomainProject): DomainProject {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(`parse:${parsed.outcome}`);
  return manifestToProject(parsed.manifest);
}

/** 分けた後も、保存して開き直した後も、重なり・データ整合性チェック・保存の前の確認が何も言わない。 */
function expectClean(after: DomainProject): void {
  for (const [label, root] of [
    ['分けた後', after],
    ['開き直した後', reopened(after)],
  ] as const) {
    expect(overlaps(root), `${label}の重なり`).toEqual([]);
    expect(checkConsistency(root, CAL).inconsistencies, `${label}のデータ整合性チェック`).toEqual([]);
    expect(checkBeforeSave(root, CAL), `${label}の保存の前の確認`).toEqual([]);
  }
}

/** 西の面の外（西側）の点。 */
const WEST_OUT = c(-54.2, -18);

describe('分ける — 分断線の点が共有辺のすぐ内側にあっても、隣の面と重ならない', () => {
  it('共有する頂点から目盛り 1 つ内側の点を通る線: 切り口に数えず、隣の辺は変わらない', () => {
    // 東の面の中から、頂点 M の目盛り 1 つ西（西の面の内側）の点へ入り、西へ抜ける。
    const near = c(M.lon - STEP, M.lat);
    const { result, after } = splitWest([c(M.lon + 0.045739, M.lat + 0.020197), near, c(-53.5, -18), WEST_OUT]);
    expectClean(after);
    expect(cutKeys(result)).not.toContain(key(near));
    expect(eastRing(after)).toEqual(EAST_RING);
  });

  it('共有辺の途中から目盛り 1 つ内側で折り返す線: 切り口に数えず、隣の辺は変わらない', () => {
    // 西から入り、共有辺 M–N の中点の目盛り 1 つ西で折り返して、西へ抜ける（楔の形の片）。
    const apex = c(MID.lon - STEP, MID.lat);
    const { result, after } = splitWest([c(-54.2, -18.05), apex, c(-54.2, -17.95)]);
    expectClean(after);
    expect(cutKeys(result)).not.toContain(key(apex));
    expect(eastRing(after)).toEqual(EAST_RING);
  });

  it('共有辺を横切ってすぐ内側に点がある線: 横切った点だけを隣の辺へ入れる', () => {
    // 東の面の中から共有辺 M–N の中点のあたりを横切り、その目盛り 1 つ西の点を通って、西へ抜ける。
    const inner = c(MID.lon - STEP, MID.lat);
    const { result, after } = splitWest([c(MID.lon + 0.045739, MID.lat + 0.020197), inner, c(-53.5, -18), WEST_OUT]);
    expectClean(after);
    expect(cutKeys(result)).not.toContain(key(inner));
    const ring = eastRing(after);
    expect(ring).toHaveLength(EAST_RING.length + 1);
    // 東の面へ入った点は N と M の間にあり、西の片も同じ頂点 id を引く。
    const inserted = ring[ring.indexOf('n') + 1]!;
    expect(ring[ring.indexOf('n') + 2]).toBe('m');
    const w = world(after);
    const body = createVertexStore(w.vertices).byId.get(asVertexId(inserted))!;
    expect(vertexIdAt(after, 'west', body.coordinate)).toBe(inserted);
  });

  it('共有辺の途中を横切る線（点は辺から離れている）: 横切った点を隣の辺へ入れる', () => {
    const { result, after } = splitWest([c(-53, -17.99), WEST_OUT]);
    expect(result.edgeCuts.map((cut) => `${String(cut.edgeStartVertexId)}-${String(cut.edgeEndVertexId)}`).sort()).toEqual([
      'm-n',
      'w-n-w-s',
    ]);
    const ring = eastRing(after);
    expect(ring).toHaveLength(EAST_RING.length + 1);
    const inserted = ring[ring.indexOf('n') + 1]!;
    const w = world(after);
    const body = createVertexStore(w.vertices).byId.get(asVertexId(inserted))!;
    expect(vertexIdAt(after, 'west', body.coordinate)).toBe(inserted);
    expectClean(after);
  });
});

describe('分ける — 面の形や線の閉じ方で通る道が違っても、すぐ内側の点を切り口に数えない', () => {
  /** 東の面の中から、頂点 M の目盛り 1 つ西の点へ入り、西へ抜ける線。 */
  const near = c(M.lon - STEP, M.lat);
  const throughNearVertex = [c(M.lon + 0.045739, M.lat + 0.020197), near, c(-53.5, -18), WEST_OUT];
  /** 共有辺 M–N の中点の目盛り 1 つ西。 */
  const apex = c(MID.lon - STEP, MID.lat);

  for (const form of [WEST_FORM.Holed, WEST_FORM.WithExclave]) {
    it(`西の面が ${form}: 共有する頂点から目盛り 1 つ内側の点を通る線`, () => {
      const { result, after } = splitWest(throughNearVertex, { form });
      expectClean(after);
      expect(cutKeys(result)).not.toContain(key(near));
      expect(eastRing(after)).toEqual(EAST_RING);
    });

    it(`西の面が ${form}: 共有辺の途中から目盛り 1 つ内側で折り返す線`, () => {
      const { result, after } = splitWest([c(-54.2, -18.05), apex, c(-54.2, -17.95)], { form });
      expectClean(after);
      expect(cutKeys(result)).not.toContain(key(apex));
      expect(eastRing(after)).toEqual(EAST_RING);
    });
  }

  for (const form of [WEST_FORM.Plain, WEST_FORM.Holed, WEST_FORM.WithExclave]) {
    it(`西の面が ${form}: 角の 1 つが共有辺の目盛り 1 つ内側にある閉じた線`, () => {
      const { result, after } = splitWest([apex, c(-53.5, -18.02), c(-53.5, -17.97)], { form, closed: true });
      expectClean(after);
      expect(cutKeys(result)).toEqual([]);
      expect(eastRing(after)).toEqual(EAST_RING);
    });
  }
});
