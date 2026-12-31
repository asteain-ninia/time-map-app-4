// P0-A — the committed-feature → U19 render-input bridge (CONVERGE-2).
//
// Proves the render接続 that was missing: a COMMITTED feature resolved at the
// current time becomes a U19 `EvaluatedFeature`, and moving the current time
// changes which features appear. Built from the REAL domain factories via the
// persistence fixtures (教訓 5.39: instantiate, never hand-write literals).

import { afterEach, describe, expect, it, vi } from 'vitest';

import { timePointYear } from '../../domain/time/time-point';
import type { FeatureId } from '../../domain/ids';
import { createVertexStore } from '../../domain/vertex';
import type { DomainProject } from '../../domain/persistence/index';
import {
  CAL,
  pointFeature,
  squareLeaf,
  singleAnchorHistory,
  projectOf,
} from '../../domain/persistence/fixtures';
import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry, normalizeSeries } from '../../domain/anchor-series';
import { createAggregateFeature, createLineFeature, withParentId } from '../../domain/feature';
import { createCoordinate } from '../../domain/coordinate';
import { createVertex } from '../../domain/vertex';
import { asVertexId } from '../../domain/ids';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../../domain/attributes';
import { asAnchorId, asFeatureId } from '../../domain/ids';
import type { Feature } from '../../domain/feature';
import type { FeatureHistory } from '../../domain/persistence/serialize';

import type { DisplayControlInput } from '../../render/display-pipeline';
import * as displayBridge from '../../render/display-bridge';
import { buildFeaturePrimitives, DEFAULT_LABEL_THRESHOLDS, DEFAULT_SCREEN_SIZES, SELECTION_ROLE } from '../../render/feature-layer';
import { NAME_LAYOUT, type PlacedName } from '../../render/name-placement';
import {
  DEFAULT_FILTER_STATE,
  FEATURE_KIND_AXIS,
  kindAxisOf,
  searchFeatures,
  setEmphasizedIds,
  setEmphasizedKinds,
  setIndividualHidden,
  setKindVisible,
  setOpacity,
  type SearchableFeature,
} from '../discovery/index';
import {
  buildCommittedFeatures,
  clearCommittedFeaturesCache,
  drawnFeatureFills,
} from './committed-features';
import {
  clearDisplayResolutionCache,
  resolveDisplayFor,
} from './display-resolution-cache';
import { clearFilteredDisplayCache } from './filtered-display';

// Default display control: global depth 0 (top-level rollup), no focus. A root
// leaf with no children draws directly at N=0 (it IS its own top-level区).
const DISPLAY: DisplayControlInput = {
  globalDepth: 0,
  focus: { originId: null, depth: 0, emphasize: false },
};

/**
 * A project with a point existing from year 0 and a leaf existing from year 100.
 * At year 0 only the point is effective; at year 100 BOTH are — so the resolved
 * set MUST change with the current time (the property the wiring must preserve).
 */
function project(): DomainProject {
  const pt = pointFeature('pt-1', '首都', 50, 30);
  const leaf = squareLeaf('leaf-1', 'A国', 0, 0, 10);
  return projectOf([
    singleAnchorHistory('pt-1', [pt.feature], createVertexStore([pt.vertex]), 0),
    singleAnchorHistory('leaf-1', [leaf.feature], createVertexStore(leaf.vertices), 100),
  ]);
}

afterEach(() => {
  clearCommittedFeaturesCache();
  clearDisplayResolutionCache();
  clearFilteredDisplayCache();
  vi.restoreAllMocks();
});

describe('buildCommittedFeatures', () => {
  it('emits the committed point effective at the current time', () => {
    const features = buildCommittedFeatures(project(), timePointYear(0), null, DISPLAY);
    expect(features.map((f) => f.id)).toEqual(['pt-1']);
    const point = features[0];
    expect(point?.kind).toBe('point');
    if (point?.kind === 'point') {
      expect(point.at).toEqual({ lon: 50, lat: 30 });
    }
  });

  it('名前が内部 id と同じ地物は、地図に内部 id を出さない', () => {
    const pt = pointFeature('pt-1', 'pt-1', 50, 30);
    const root: DomainProject = projectOf([singleAnchorHistory('pt-1', [pt.feature], createVertexStore([pt.vertex]), 0)]);
    expect(buildCommittedFeatures(root, timePointYear(0), null, DISPLAY)[0]?.label).toBe('');
  });

  it('changes the resolved set when the current time changes', () => {
    const root = project();
    const atYear0 = buildCommittedFeatures(root, timePointYear(0), null, DISPLAY);
    const atYear100 = buildCommittedFeatures(root, timePointYear(100), null, DISPLAY);

    // At year 0 only the point exists; at year 100 the leaf has come into being.
    expect(new Set(atYear0.map((f) => f.id))).toEqual(new Set(['pt-1']));
    expect(new Set(atYear100.map((f) => f.id))).toEqual(new Set(['pt-1', 'leaf-1']));

    const leaf = atYear100.find((f) => f.id === 'leaf-1');
    expect(leaf?.kind).toBe('area');
    if (leaf && leaf.kind === 'area') {
      // The leaf resolves to a non-empty multipolygon (one territory piece).
      expect(leaf.shape.length).toBeGreaterThan(0);
      expect(leaf.shape[0]?.[0]?.length).toBe(4); // square outer ring
    }
  });

  it('rolls aggregate children up via U34 at global depth 0 (FR-42 集約形状)', () => {
    // An aggregate parent over two disjoint leaves, all in ONE anchor snapshot.
    const a = squareLeaf('leaf-a', 'A国', 0, 0, 10);
    const b = squareLeaf('leaf-b', 'B国', 20, 0, 10);
    const aggColor = createColorInfo(true, '#abcdef', '#fedcba', '#012345');
    const agg = createAggregateFeature(
      asFeatureId('agg-1'),
      createBasicAttributes('連邦', 0, 100),
      aggColor,
    );
    const aChild = { ...a.feature, parentId: asFeatureId('agg-1') } as Feature;
    const bChild = { ...b.feature, parentId: asFeatureId('agg-1') } as Feature;
    const verts = createVertexStore([...a.vertices, ...b.vertices]);
    const anchor = createAnchor(
      asAnchorId('agg-1-anc'),
      createAnchorSnapshot([aChild, bChild, agg], verts),
    );
    const history: FeatureHistory = {
      featureId: asFeatureId('agg-1'),
      series: normalizeSeries([createAnchorEntry(anchor, timePointYear(0), null)], CAL),
    };
    const root = projectOf([history]);

    const features = buildCommittedFeatures(root, timePointYear(0), null, DISPLAY);

    // At depth 0 the children roll up to the aggregate: ONE area drawn, for the
    // aggregate, NOT one per leaf (FR-42 非干渉 / 集約形状).
    const areaIds = features.filter((f) => f.kind === 'area').map((f) => f.id);
    expect(areaIds).toEqual(['agg-1']);
    const aggArea = features.find((f) => f.id === 'agg-1');
    if (aggArea && aggArea.kind === 'area') {
      expect(aggArea.label).toBe('連邦');
      expect(aggArea.style.fill).toBe('#abcdef'); // the aggregate's own color
      // The union carries BOTH leaves' pieces (教訓 5.1 全片保持).
      expect(aggArea.shape.length).toBe(2);
    }
  });

  it('HB3-13: folds a translucent fill opacity into the rendered fill color (rgba); opaque stays hex', () => {
    // A leaf whose ColorInfo carries the HB3-13 新規地物 default (fillOpacity 0.7, selected
    // opaque). The render bridge must bake the alpha into the fill color string the canvas
    // fills with — #abcdef = rgb(171,205,239) → rgba(...,0.7) — while the opaque selected
    // color stays its hex form (no rgba churn for opacity 1).
    const leaf = squareLeaf('leaf-t', 'T国', 0, 0, 10);
    const translucent = {
      ...leaf.feature,
      color: createColorInfo(true, '#abcdef', '#fedcba', '#012345', 0.7, 1),
    } as Feature;
    const root: DomainProject = projectOf([singleAnchorHistory('leaf-t', [translucent], createVertexStore(leaf.vertices), 0)]);
    const features = buildCommittedFeatures(root, timePointYear(0), null, DISPLAY);
    const area = features.find((f) => f.id === 'leaf-t');
    expect(area?.kind).toBe('area');
    if (area && area.kind === 'area') {
      expect(area.style.fill).toBe('rgba(171, 205, 239, 0.7)');
      expect(area.style.selectedColor).toBe('#fedcba'); // selectedOpacity 1 → hex unchanged
    }
  });

  it('HB-14/FR-07: unwraps a seam-crossing line into a continuous run [179,181]', () => {
    // A line whose two vertices are stored as representatives either side of the
    // antimeridian (lon 179 and lon -179, a 2° hop across +180). The render layer's
    // EvaluatedLine.points contract requires CONTINUOUS longitudes; buildCommittedFeatures
    // must unwrap them so the polyline is one short segment, not a 358° span drawn the
    // long way round (which made it vanish / misdraw on near-seam zoom-in).
    const va = createVertex(asVertexId('seam-a'), createCoordinate(179, 0));
    const vb = createVertex(asVertexId('seam-b'), createCoordinate(-179, 0));
    const lf = createLineFeature(
      asFeatureId('seam-line'),
      createBasicAttributes('日付変更線', 0, 50),
      pointLineColorOf(createColorInfo(true, '#abcdef', '#fedcba', '#012345')),
      [va.id, vb.id],
    );
    const root: DomainProject = projectOf([
      singleAnchorHistory('seam-line', [lf], createVertexStore([va, vb]), 0),
    ]);
    const features = buildCommittedFeatures(root, timePointYear(10), null, DISPLAY);
    const line = features.find((f) => f.id === 'seam-line');
    expect(line?.kind).toBe('line');
    if (line && line.kind === 'line') {
      // First vertex kept as-is; second unwrapped to +181 (the short way), not -179.
      expect(line.points.map((p) => p.lon)).toEqual([179, 181]);
      expect(line.points.map((p) => p.lat)).toEqual([0, 0]);
    }
  });

  it('does NOT emit a 1-vertex line (描画されない＝EvaluatedLine にもしない, clip⊇draw⊇hit)', () => {
    // bughunt: a degenerate single-vertex line (corrupt load / mid-edit transient) is
    // structurally valid but renders to NOTHING — feature-layer.buildLinePrimitives
    // needs ≥2 points. The bridge previously dropped a line only when raw.length===0,
    // so a 1-vertex line became an EvaluatedLine that the renderer never drew yet the
    // hit-test offered its (invisible) vertex for selection. The bridge must mirror the
    // renderer's minimum-vertex rule and emit NO line for a sub-2-vertex line.
    const v = createVertex(asVertexId('solo-v'), createCoordinate(10, 10));
    const lf = createLineFeature(
      asFeatureId('solo-line'),
      createBasicAttributes('一頂点線', 0, 50),
      pointLineColorOf(createColorInfo(true, '#abcdef', '#fedcba', '#012345')),
      [v.id],
    );
    const root: DomainProject = projectOf([
      singleAnchorHistory('solo-line', [lf], createVertexStore([v]), 0),
    ]);
    const features = buildCommittedFeatures(root, timePointYear(10), null, DISPLAY);
    // The 1-vertex line contributes NO drawable: not as a line, and not as anything.
    expect(features.find((f) => f.id === 'solo-line')).toBeUndefined();
    expect(features.filter((f) => f.kind === 'line')).toHaveLength(0);
  });

  it('emits a 2-vertex line (the minimum drawable line is still drawn)', () => {
    // Boundary parity with the predicate: exactly MIN_LINE_VERTICES (2) IS drawable.
    const va = createVertex(asVertexId('two-a'), createCoordinate(10, 10));
    const vb = createVertex(asVertexId('two-b'), createCoordinate(12, 10));
    const lf = createLineFeature(
      asFeatureId('two-line'),
      createBasicAttributes('二頂点線', 0, 50),
      pointLineColorOf(createColorInfo(true, '#abcdef', '#fedcba', '#012345')),
      [va.id, vb.id],
    );
    const root: DomainProject = projectOf([
      singleAnchorHistory('two-line', [lf], createVertexStore([va, vb]), 0),
    ]);
    const features = buildCommittedFeatures(root, timePointYear(10), null, DISPLAY);
    const line = features.find((f) => f.id === 'two-line');
    expect(line?.kind).toBe('line');
    if (line && line.kind === 'line') expect(line.points).toHaveLength(2);
  });

  // B128 / 設計案 2026-11-08 §2.2 の案 A: 選んでいる地物の上位領域は、今の深さで描かれて
  // いないときは枠線だけで示す（塗らない）。今の深さで描かれているものは選択によって覆われない。
  describe('B128: 深さで開いている上位領域は枠線だけ', () => {
    const aggColor = createColorInfo(true, '#abcdef', '#fedcba', '#012345');
    function twoLevel(): DomainProject {
      const a = squareLeaf('leaf-a', 'A州', 0, 0, 10);
      const b = squareLeaf('leaf-b', 'B州', 20, 0, 10);
      const agg = createAggregateFeature(
        asFeatureId('agg-1'),
        createBasicAttributes('共和国', 0, 100),
        aggColor,
      );
      const aChild = withParentId(a.feature, asFeatureId('agg-1'));
      const bChild = withParentId(b.feature, asFeatureId('agg-1'));
      const anchor = createAnchor(
        asAnchorId('agg-1-anc'),
        createAnchorSnapshot([aChild, bChild, agg], createVertexStore([...a.vertices, ...b.vertices])),
      );
      const history: FeatureHistory = {
        featureId: asFeatureId('agg-1'),
        series: normalizeSeries([createAnchorEntry(anchor, timePointYear(0), null)], CAL),
      };
      return projectOf([history]);
    }
    const depth = (n: number): DisplayControlInput => ({
      globalDepth: n,
      focus: { originId: null, depth: 0, emphasize: false },
    });
    const sel = (id: string) => id as unknown as FeatureId;
    const LEAF_FILL = 'rgba(16, 32, 48, 0.5)'; // 部品の色 #102030 × 塗りの不透明度 0.5
    const LEAF_SELECTED = 'rgba(64, 80, 96, 0.75)'; // #405060 × 0.75
    const TRANSPARENT = /^rgba\(\d+, \d+, \d+, 0\)$/;
    const order = (drawn: readonly { id: string }[], id: string) => drawn.findIndex((f) => f.id === id);

    it('深さ 1・州を選んでいる: 共和国は塗らずに枠線だけ、横の州は自分の色のまま、枠線は横の州より上', () => {
      const drawn = buildCommittedFeatures(twoLevel(), timePointYear(0), sel('leaf-a'), depth(1));
      const fills = drawnFeatureFills(drawn);
      expect(fills['agg-1']).toMatch(TRANSPARENT);
      expect(drawn.find((f) => f.id === 'agg-1')?.style).toMatchObject({ stroke: '#012345' });
      expect(fills['leaf-b']).toBe(LEAF_FILL);
      expect(fills['leaf-a']).toBe(LEAF_SELECTED);
      // 枠線は横の州より上、選んだ州はさらにその上（道筋の中は根が下、選んだ地物が上）。
      expect(order(drawn, 'agg-1')).toBeGreaterThan(order(drawn, 'leaf-b'));
      expect(order(drawn, 'leaf-a')).toBeGreaterThan(order(drawn, 'agg-1'));
    });

    it('深さ 1・共和国そのものを選んでいる: 共和国は枠線だけ（選択の色の枠）、州は両方とも自分の色', () => {
      const drawn = buildCommittedFeatures(twoLevel(), timePointYear(0), sel('agg-1'), depth(1));
      const fills = drawnFeatureFills(drawn);
      expect(fills['agg-1']).toMatch(TRANSPARENT);
      expect(drawn.find((f) => f.id === 'agg-1')?.style).toMatchObject({ stroke: '#fedcba' });
      expect(fills['leaf-a']).toBe(LEAF_FILL);
      expect(fills['leaf-b']).toBe(LEAF_FILL);
      expect(order(drawn, 'agg-1')).toBeGreaterThan(order(drawn, 'leaf-a'));
      expect(order(drawn, 'agg-1')).toBeGreaterThan(order(drawn, 'leaf-b'));
    });

    it('深さ 0・州を選んでいる: 共和国は今までどおり塗って描き、選んだ州を上に重ねる', () => {
      const drawn = buildCommittedFeatures(twoLevel(), timePointYear(0), sel('leaf-a'), depth(0));
      const fills = drawnFeatureFills(drawn);
      expect(fills['agg-1']).toBe('#abcdef');
      expect(fills['leaf-a']).toBe(LEAF_SELECTED);
      expect(fills['leaf-b']).toBeUndefined();
      expect(order(drawn, 'leaf-a')).toBeGreaterThan(order(drawn, 'agg-1'));
    });
  });

  // B332: 表示条件で非表示にした上位領域は、下位領域を選んでいるあいだも塗らず、枠線だけで示す。
  describe('B332: 非表示にした上位領域は枠線だけ', () => {
    const agg = asFeatureId('agg-1');
    const a = asFeatureId('leaf-a');
    function twoLevel(): DomainProject {
      const la = squareLeaf('leaf-a', 'A州', 0, 0, 10);
      const lb = squareLeaf('leaf-b', 'B州', 20, 0, 10);
      const parent = createAggregateFeature(
        agg,
        createBasicAttributes('共和国', 0, 100),
        createColorInfo(true, '#abcdef', '#fedcba', '#012345'),
      );
      const anchor = createAnchor(
        asAnchorId('agg-1-anc'),
        createAnchorSnapshot(
          [withParentId(la.feature, agg), withParentId(lb.feature, agg), parent],
          createVertexStore([...la.vertices, ...lb.vertices]),
        ),
      );
      return projectOf([
        { featureId: agg, series: normalizeSeries([createAnchorEntry(anchor, timePointYear(0), null)], CAL) },
      ]);
    }
    const drawnAs = (id: string, selected: FeatureId | null, filter = DEFAULT_FILTER_STATE) =>
      buildCommittedFeatures(twoLevel(), timePointYear(0), selected, DISPLAY, filter).filter((f) => f.id === id);

    it('非表示にした国は 1 つだけ、塗らずに国の枠の色で描く。選んだ州は塗る', () => {
      const hidden = setIndividualHidden(DEFAULT_FILTER_STATE, agg, true);
      const parent = drawnAs('agg-1', a, hidden);
      expect(parent.map((f) => f.style)).toEqual([
        { fill: 'rgba(0, 0, 0, 0)', stroke: '#012345', selectedColor: 'rgba(0, 0, 0, 0)' },
      ]);
      expect(parent[0]?.label).toBe('共和国');
      expect(drawnAs('leaf-a', a, hidden).map((f) => f.style.selectedColor)).toEqual(['rgba(64, 80, 96, 0.75)']);
      expect(drawnAs('agg-1', null, hidden)).toEqual([]);
    });

    it('非表示にしていない国は、別の地物を非表示にしていても今までどおり塗る', () => {
      const other = setIndividualHidden(DEFAULT_FILTER_STATE, asFeatureId('leaf-b'), true);
      for (const filter of [DEFAULT_FILTER_STATE, other]) {
        expect(drawnAs('agg-1', a, filter).map((f) => f.style.fill)).toEqual(['#abcdef']);
      }
    });

    it('非表示にした国そのものを選ぶと、塗って描く', () => {
      const hidden = setIndividualHidden(DEFAULT_FILTER_STATE, agg, true);
      expect(drawnAs('agg-1', agg, hidden).map((f) => f.style.selectedColor)).toEqual(['#fedcba']);
    });
  });

  it('marks the active feature selected (FR-82) without changing structure', () => {
    const root = project();
    const selected = 'pt-1' as unknown as FeatureId;
    const features = buildCommittedFeatures(root, timePointYear(0), selected, DISPLAY);
    const point = features.find((f) => f.id === 'pt-1');
    expect(point?.selected).toBe(true);

    const none = buildCommittedFeatures(root, timePointYear(0), null, DISPLAY);
    expect(none.find((f) => f.id === 'pt-1')?.selected).toBe(false);
  });
});

// 不具合（マニュアルの見本 03・04 の録画）: 選んだ面が、上の集約地物の面に隠れて色が付かない。
// 必ず描く道筋（設計書 §D.6 の規則 1）の重ね順は「本来の深さから導出した順」（規則 3）なので、
// 上位領域ほど下、選んだ地物がいちばん上でなければならない。
describe('必ず描く道筋の重ね順（設計書 §D.6 の規則 3）', () => {
  /**
   * 共同体 → 連邦 → 2 国 の 3 段。連邦は所属変更の「新しい上位領域を作る」で後から
   * 作られた形にするため、地物の並びでは 2 国より後ろに置く（見本 04 のマリ連邦と同じ）。
   */
  function nested(): DomainProject {
    const sen = squareLeaf('sen', 'セネガル', 0, 0, 10);
    const sud = squareLeaf('sud', 'スーダン', 20, 0, 10);
    const fc = createAggregateFeature(
      asFeatureId('fc'),
      createBasicAttributes('共同体', 0, 100),
      createColorInfo(true, '#aaaaaa', '#bbbbbb', '#cccccc'),
    );
    const mali = createAggregateFeature(
      asFeatureId('mali'),
      createBasicAttributes('連邦', 0, 100),
      createColorInfo(true, '#dddddd', '#eeeeee', '#ffffff'),
      { parentId: asFeatureId('fc') },
    );
    const senChild = withParentId(sen.feature, asFeatureId('mali'));
    const sudChild = withParentId(sud.feature, asFeatureId('mali'));
    const anchor = createAnchor(
      asAnchorId('fc-anc'),
      createAnchorSnapshot(
        [senChild, sudChild, fc, mali],
        createVertexStore([...sen.vertices, ...sud.vertices]),
      ),
    );
    return projectOf([
      {
        featureId: asFeatureId('fc'),
        series: normalizeSeries([createAnchorEntry(anchor, timePointYear(0), null)], CAL),
      },
    ]);
  }

  const atDepth = (globalDepth: number): DisplayControlInput => ({
    globalDepth,
    focus: { originId: null, depth: 0, emphasize: false },
  });

  it.each([0, 1, 2])('深さ %i でセネガルを選ぶと、セネガルが面の列のいちばん上で、上位領域はその下', (depth) => {
    const sen = asFeatureId('sen');
    const areas = buildCommittedFeatures(nested(), timePointYear(0), sen, atDepth(depth)).filter(
      (f) => f.kind === 'area',
    );
    const ids = areas.map((f) => f.id);
    // 選んだ面がいちばん上（列の最後）に、選択の色で描かれる。
    expect(ids[ids.length - 1]).toBe('sen');
    expect(areas[areas.length - 1]?.selected).toBe(true);
    // 手前に描くものの中は、ルートに近いほど下にする。手前に描くのは、選んだ地物そのものと、現在の
    // 深さで描かれていないために追加した経路上の地物だけである（B128 で定義を変更した。現在の深さで
    // 描かれている上位領域は、選んでいないときの元の順序のまま描き、手前には移さない）。手前に
    // 描くものは描画リストの末尾に並ぶ。
    const drawnWithoutSelection = new Set(
      buildCommittedFeatures(nested(), timePointYear(0), null, atDepth(depth)).map((f) => f.id),
    );
    const pathOrder: readonly string[] = ['fc', 'mali', 'sen'];
    const raised = pathOrder.filter((id) => id === 'sen' || !drawnWithoutSelection.has(id));
    expect(ids.slice(ids.length - raised.length)).toEqual(raised);
  });

  it.each([0, 1, 2])('深さ %i で途中の連邦を選ぶと、連邦がいちばん上で、共同体はその下', (depth) => {
    const areas = buildCommittedFeatures(
      nested(),
      timePointYear(0),
      asFeatureId('mali'),
      atDepth(depth),
    ).filter((f) => f.kind === 'area');
    const ids = areas.map((f) => f.id);
    expect(ids[ids.length - 1]).toBe('mali');
    expect(areas[areas.length - 1]?.selected).toBe(true);
    if (ids.includes('fc')) expect(ids.indexOf('fc')).toBeLessThan(ids.indexOf('mali'));
  });

  // 名前の重なり（B327）と、選んだ面の輪郭の白い線に使う印。
  it('選んだ地物と、その上位領域・下位領域にだけ印が付く', () => {
    const roles = (sel: FeatureId | null) =>
      Object.fromEntries(
        buildCommittedFeatures(nested(), timePointYear(0), sel, atDepth(2)).map((f) => [
          f.id,
          f.kind === 'area' ? f.selectionRole : null,
        ]),
      );
    expect(roles(asFeatureId('sen'))).toEqual({
      sen: SELECTION_ROLE.Selected,
      mali: SELECTION_ROLE.Ancestor,
      fc: SELECTION_ROLE.Ancestor,
      sud: undefined,
    });
    expect(roles(asFeatureId('mali'))).toEqual({
      sen: SELECTION_ROLE.Descendant,
      sud: SELECTION_ROLE.Descendant,
      mali: SELECTION_ROLE.Selected,
      fc: SELECTION_ROLE.Ancestor,
    });
    // いちばん上の地物を選んだときも付く。
    expect(roles(asFeatureId('fc'))).toEqual({
      sen: SELECTION_ROLE.Descendant,
      sud: SELECTION_ROLE.Descendant,
      fc: SELECTION_ROLE.Selected,
    });
    expect(roles(null)).toEqual({ sen: undefined, sud: undefined });
  });


  it('B327: 固定名の上下の優先は実際の経路で決め、描画順を替えても近い領域を残す', () => {
    const fs=buildCommittedFeatures(nested(),timePointYear(0),asFeatureId('sen'),atDepth(2))
      .map(f=>({...f,label:f.id==='sen'||f.id==='sud'?'':f.label}));
    const opts={camera:{centerLon:15,centerLat:5,zoom:10},viewport:{widthCss:800,heightCss:600,devicePixelRatio:1},sizes:DEFAULT_SCREEN_SIZES,thresholds:DEFAULT_LABEL_THRESHOLDS};
    for(const order of [fs,[...fs].reverse()]){
      const names=buildFeaturePrimitives(order,opts).filter(p=>p.kind==='label').map(p=>p.text);
      // 同じ2片に、共同体（祖父）と連邦（親）の名が出る。選ばれた国から近い連邦だけにする。
      expect(names).toEqual(['連邦','連邦']);
    }
  });

  it('B327: 土地に合わせた名前でも、親の名だけを残し、離れれば両方を残す', () => {
    const fs=buildCommittedFeatures(nested(),timePointYear(0),asFeatureId('sen'),atDepth(2));
    const placed=(lon:number,text:string):PlacedName=>({
      layout:NAME_LAYOUT.Level,at:{lon,lat:5},fontDeg:4,
      glyphs:[{text,x:0,y:0,angle:0,mirrored:false}],
      extent:{left:-0.6,right:0.6,top:-0.6,bottom:0.6},
    });
    const show=(order:typeof fs,far:number,hideNear=false):string[]=>{
      const names=buildFeaturePrimitives(order,{
        camera:{centerLon:15,centerLat:5,zoom:10},viewport:{widthCss:800,heightCss:600,devicePixelRatio:1},
        sizes:DEFAULT_SCREEN_SIZES,thresholds:DEFAULT_LABEL_THRESHOLDS,
        placeAreaName:f=>f.id==='mali'?(hideNear?null:placed(15,'連')):f.id==='fc'?placed(far,'共'):null,
      });
      return names.filter(p=>p.kind==='placedName').map(p=>p.uncapped.glyphs[0]!.text).sort();
    };
    for(const order of [fs,[...fs].reverse()]){
      expect(show(order,15)).toEqual(['連']);
      expect(show(order,2)).toEqual(['共','連']);
      expect(show(order,15,true)).toEqual(['共']);
    }
  });

  // ラベルの重なり（共同体と連邦のラベルが同じ位置に出る）は、上位領域と下位の地物が一緒に
  // 描かれるときだけ起きる。選んでいなければ、どの深さでも上位領域とその下位の地物は一緒に
  // 描かれない。
  it.each([
    [0, ['fc']],
    [1, ['mali']],
    [2, ['sen', 'sud']],
  ] as const)('選んでいなければ、深さ %i で描く面は %j だけ', (depth, expected) => {
    const areas = buildCommittedFeatures(nested(), timePointYear(0), null, atDepth(depth)).filter(
      (f) => f.kind === 'area',
    );
    expect(areas.map((f) => f.id)).toEqual(expected);
  });
});

// bughunt2 回帰: a camera-only frame must NOT rebuild the EvaluatedFeature[] batch.
// `ports.redraw()` re-reads the committed-features getter once per drawn frame; during a
// sustained pan/zoom (FR-110 caps the rate, not the cost) the four inputs (root / time /
// selectedId / displayControl) are all unchanged immutable store references, so the built
// batch — including the per-line `unwrapLonSequence` allocations and the presentation
// mapping (`toEvaluatedAreas`) — must be served from the memo, not re-derived. We spy on
// the presentation-mapping step that should run only on a real rebuild and assert it runs
// ONCE across many same-input calls, then re-runs only on an input identity change.
describe('buildCommittedFeatures output memo (bughunt2: camera-only frames reuse the batch)', () => {
  it('reuses the SAME batch across repeated same-input frames (no rebuild)', () => {
    const root = project();
    const time = timePointYear(100); // both the point AND the leaf area are effective
    const spy = vi.spyOn(displayBridge, 'toEvaluatedAreas');

    const first = buildCommittedFeatures(root, time, null, DISPLAY);
    // Three more camera-only frames at the SAME generation (a pan/zoom redraw burst).
    const second = buildCommittedFeatures(root, time, null, DISPLAY);
    const third = buildCommittedFeatures(root, time, null, DISPLAY);

    // The area presentation mapping built the batch exactly ONCE — the later frames hit
    // the memo and returned the SAME array object (identity reuse, not a copy).
    expect(spy).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
    expect(third).toBe(first);
  });

  it('rebuilds when the selection IDENTITY changes (FR-82, no stale batch)', () => {
    const root = project();
    const time = timePointYear(100);
    const selected = 'leaf-1' as unknown as FeatureId;
    const spy = vi.spyOn(displayBridge, 'toEvaluatedAreas');

    const unselected = buildCommittedFeatures(root, time, null, DISPLAY);
    const withSelection = buildCommittedFeatures(root, time, selected, DISPLAY);

    // A selection change is a miss → a fresh rebuild, and the new batch reflects it.
    expect(spy).toHaveBeenCalledTimes(2);
    expect(withSelection).not.toBe(unselected);
    expect(unselected.find((f) => f.id === 'leaf-1')?.selected).toBe(false);
    expect(withSelection.find((f) => f.id === 'leaf-1')?.selected).toBe(true);

    // Re-querying the FIRST (unselected) generation is a hit again (LRU capacity ≥ 2).
    const unselectedAgain = buildCommittedFeatures(root, time, null, DISPLAY);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(unselectedAgain).toBe(unselected);
  });

  it('rebuilds when the time IDENTITY changes (the resolved set changes)', () => {
    const root = project();
    const spy = vi.spyOn(displayBridge, 'toEvaluatedAreas');

    const atYear0 = buildCommittedFeatures(root, timePointYear(0), null, DISPLAY);
    const atYear100 = buildCommittedFeatures(root, timePointYear(100), null, DISPLAY);

    expect(spy).toHaveBeenCalledTimes(2);
    // The batches differ — year 0 has only the point, year 100 adds the leaf area.
    expect(new Set(atYear0.map((f) => f.id))).toEqual(new Set(['pt-1']));
    expect(new Set(atYear100.map((f) => f.id))).toEqual(new Set(['pt-1', 'leaf-1']));
  });
});

// bughunt3 回帰 (O(n) Map allocation per selection toggle): the area-presentation by-id
// lookup is SELECTION-INDEPENDENT, so it must come from the resolution cache (keyed on
// root/time/displayControl) and be REUSED across selection toggles — not re-allocated as a
// fresh O(n) Map on each toggle's draw-cache miss. With 5000 area features and a rapid
// hover cycle (a selectedId change per pointer-move) the old code built a 5000-entry Map
// every move. This proves a selection toggle re-runs the draw but shares the SAME lookup
// Map object, while still painting the new selection correctly (no degradation).
describe('buildCommittedFeatures area lookup (bughunt3: no Map rebuild per selection toggle)', () => {
  it('reuses the SAME area by-id lookup Map across a selection toggle', () => {
    const root = project();
    const time = timePointYear(100); // the leaf area is effective (it has a by-id entry)

    // Frame 1: no selection — the draw path resolves (and caches) the resolution bundle.
    buildCommittedFeatures(root, time, null, DISPLAY);
    const mapBefore = resolveDisplayFor(root, time, DISPLAY).areaFeaturesById;

    // A selection toggle: a different selectedId → the selection-keyed output memo MISSES
    // and the draw presentation re-runs (this is the path that used to rebuild the Map).
    const selected = 'leaf-1' as unknown as FeatureId;
    const withSelection = buildCommittedFeatures(root, time, selected, DISPLAY);

    // The resolution bundle (and its by-id lookup) is selection-independent, so the toggle
    // hit the resolution cache and reused the EXACT same Map object — no re-allocation.
    const mapAfter = resolveDisplayFor(root, time, DISPLAY).areaFeaturesById;
    expect(mapAfter).toBe(mapBefore);

    // ...and the selection is still applied correctly (no behaviour regression).
    expect(withSelection.find((f) => f.id === 'leaf-1')?.selected).toBe(true);

    // Toggling back is again a reuse of the same lookup, with selection cleared.
    const cleared = buildCommittedFeatures(root, time, null, DISPLAY);
    expect(resolveDisplayFor(root, time, DISPLAY).areaFeaturesById).toBe(mapBefore);
    expect(cleared.find((f) => f.id === 'leaf-1')?.selected).toBe(false);
  });
});

// FR-113 表示制御フィルタ — the draw batch culls hidden features and composes opacity, and
// the DEFAULT (inert) filter is a complete short-circuit (byte-identical batch, perf 鉄則).
describe('buildCommittedFeatures — FR-113 display filter', () => {
  const YEAR = timePointYear(100); // both pt-1 (point) and leaf-1 (area) effective

  it('DEFAULT filter draws the EXACT same batch as no filter (完全短絡, zero overhead)', () => {
    const root = project();
    const noArg = buildCommittedFeatures(root, YEAR, null, DISPLAY);
    const explicitDefault = buildCommittedFeatures(root, YEAR, null, DISPLAY, DEFAULT_FILTER_STATE);
    // Same inert key ⇒ the SAME memoized array reference — the filter path never ran.
    expect(explicitDefault).toBe(noArg);
    expect(new Set(noArg.map((f) => f.id))).toEqual(new Set(['pt-1', 'leaf-1']));
  });

  it('面オフ: the area primitive disappears; the point stays', () => {
    const root = project();
    const filter = setKindVisible(DEFAULT_FILTER_STATE, FEATURE_KIND_AXIS.Area, false);
    const drawn = buildCommittedFeatures(root, YEAR, null, DISPLAY, filter);
    const ids = new Set(drawn.map((f) => f.id));
    expect(ids.has('leaf-1')).toBe(false);
    expect(ids.has('pt-1')).toBe(true);
    expect(drawn.filter((f) => f.kind === 'area')).toHaveLength(0);
  });

  it('点オフ: the point disappears; the area stays (re-enabling restores it)', () => {
    const root = project();
    const off = setKindVisible(DEFAULT_FILTER_STATE, FEATURE_KIND_AXIS.Point, false);
    expect(new Set(buildCommittedFeatures(root, YEAR, null, DISPLAY, off).map((f) => f.id))).toEqual(
      new Set(['leaf-1']),
    );
    // Re-enabling (back to a value-equal default) draws the point again.
    const back = setKindVisible(off, FEATURE_KIND_AXIS.Point, true);
    expect(new Set(buildCommittedFeatures(root, YEAR, null, DISPLAY, back).map((f) => f.id))).toEqual(
      new Set(['pt-1', 'leaf-1']),
    );
  });

  it('個別非表示: hiding pt-1 drops exactly it from the batch', () => {
    const root = project();
    const filter = setIndividualHidden(DEFAULT_FILTER_STATE, 'pt-1' as unknown as FeatureId, true);
    const ids = new Set(buildCommittedFeatures(root, YEAR, null, DISPLAY, filter).map((f) => f.id));
    expect(ids.has('pt-1')).toBe(false);
    expect(ids.has('leaf-1')).toBe(true);
  });

  it('隠しても選んでいるあいだは、透明でなく描く（設計書 §D.6 の規則 1。数だけ見ると通り抜ける）', () => {
    const root = project();
    const base = buildCommittedFeatures(root, YEAR, null, DISPLAY, DEFAULT_FILTER_STATE);
    for (const id of ['leaf-1', 'pt-1']) {
      const fid = id as unknown as FeatureId;
      const filter = setIndividualHidden(DEFAULT_FILTER_STATE, fid, true);
      const drawn = buildCommittedFeatures(root, YEAR, fid, DISPLAY, filter).find((f) => f.id === id);
      expect(drawn?.style).toEqual(base.find((f) => f.id === id)?.style);
      // 選択を外せば描かない。
      const ids = buildCommittedFeatures(root, YEAR, null, DISPLAY, filter).map((f) => f.id);
      expect(ids).not.toContain(id);
    }
  });

  it('不透明度: folds the filter opacity into the fill alpha (× persisted fillOpacity)', () => {
    const root = project();
    // Fixture fillOpacity is 0.5 (#102030); filter 0.5 → baked alpha 0.5 × 0.5 = 0.25.
    const filter = setOpacity(DEFAULT_FILTER_STATE, 0.5);
    const leaf = buildCommittedFeatures(root, YEAR, null, DISPLAY, filter).find((f) => f.id === 'leaf-1');
    expect(leaf?.kind).toBe('area');
    expect(leaf?.style.fill).toBe('rgba(16, 32, 48, 0.25)');
  });

  it('検索母集合: a hidden feature disappears from the search corpus (drawn set = corpus)', () => {
    // The search corpus (HelpToolsController.buildSearchCorpus) is built from THIS drawn
    // batch, so culling a feature here removes it from search too (単一母集合, 教訓 5.3).
    const root = project();
    const filter = setIndividualHidden(DEFAULT_FILTER_STATE, 'pt-1' as unknown as FeatureId, true);
    // Mirror buildSearchCorpus: map the filtered drawn batch → SearchableFeature by id/name.
    const corpus: SearchableFeature[] = buildCommittedFeatures(root, YEAR, null, DISPLAY, filter).map(
      (d) => ({
        id: d.id as unknown as FeatureId,
        kind: d.kind === 'point' ? kindAxisOf('point') : d.kind === 'line' ? kindAxisOf('line') : kindAxisOf('leaf'),
        name: d.label,
        description: '',
        attributes: [],
      }),
    );
    // pt-1 (name「首都」) is hidden → not in the corpus → not a search hit.
    expect(searchFeatures(corpus, '首都').hits).toHaveLength(0);
    // The visible leaf「A国」is still found.
    expect(searchFeatures(corpus, 'A国').hits.map((h) => h.featureId)).toContain(
      'leaf-1' as unknown as FeatureId,
    );
  });

  // FR-113 Phase 2 強調の表示ルール: 「強調したものが目立ち、それ以外が淡くなる」は不透明度
  // (opacity) の低下だけで表現する。強調地物を selectedColor で塗り直すと、パネルで面を種別強調した
  // 瞬間に全ての面が選択色になり「今どれが選択中か」が分からなくなる (FR-82 と衝突)。
  it('FR-113 強調は他を淡くするだけで、強調地物を選択色に塗り替えない (FR-82 と混同しない)', () => {
    const root = project();
    const filter = setEmphasizedIds(DEFAULT_FILTER_STATE, ['leaf-1' as unknown as FeatureId]);
    const drawn = buildCommittedFeatures(root, YEAR, null, DISPLAY, filter);
    const leaf = drawn.find((f) => f.id === 'leaf-1');
    const pt = drawn.find((f) => f.id === 'pt-1');
    // 選択していないのだから、強調しても highlight フラグは立たない.
    expect(leaf?.selected).toBe(false);
    expect(pt?.selected).toBe(false);
    // 強調側は素の塗りのまま / 非強調側だけが DIM_OPACITY_FACTOR で淡くなる.
    const plain = buildCommittedFeatures(root, YEAR, null, DISPLAY);
    expect(leaf?.style.fill).toBe(plain.find((f) => f.id === 'leaf-1')?.style.fill);
    expect(pt?.style.fill).not.toBe(plain.find((f) => f.id === 'pt-1')?.style.fill);
  });

  it('種別強調で全ての面が選択色になったりしない — 選択中の地物だけが選択色 (退行ロック)', () => {
    const root = project();
    // 面を種別強調 ON + 点を選択中: 選択色を持つのは選択中の点だけ.
    const filter = setEmphasizedKinds(DEFAULT_FILTER_STATE, [FEATURE_KIND_AXIS.Area]);
    const drawn = buildCommittedFeatures(
      root,
      YEAR,
      'pt-1' as unknown as FeatureId,
      DISPLAY,
      filter,
    );
    const fills = drawnFeatureFills(drawn);
    const leaf = drawn.find((f) => f.id === 'leaf-1')!;
    const pt = drawn.find((f) => f.id === 'pt-1')!;
    expect(leaf.selected).toBe(false);
    expect(pt.selected).toBe(true);
    // 実際に塗られる色: 面は素の塗り、選択中の点だけが selectedColor.
    expect(fills['leaf-1']).toBe(leaf.style.fill);
    expect(fills['pt-1']).toBe(pt.style.selectedColor);
    expect(fills['leaf-1']).not.toBe(leaf.style.selectedColor);
  });

  // 観測フックの正直さ (E2E が空振りしないこと): style.fill ではなく実際に塗られる色を返す.
  it('drawnFeatureFills は実描画色 (activeColor) を返す — 選択地物は selectedColor', () => {
    const root = project();
    const drawn = buildCommittedFeatures(root, YEAR, 'leaf-1' as unknown as FeatureId, DISPLAY);
    const fills = drawnFeatureFills(drawn);
    const leaf = drawn.find((f) => f.id === 'leaf-1')!;
    const pt = drawn.find((f) => f.id === 'pt-1')!;
    expect(leaf.selected).toBe(true);
    expect(fills['leaf-1']).toBe(leaf.style.selectedColor);
    expect(fills['leaf-1']).not.toBe(leaf.style.fill);
    // 非選択地物は素の塗り (不透明度が焼き込まれた fill).
    expect(fills['pt-1']).toBe(pt.style.fill);
  });
});
