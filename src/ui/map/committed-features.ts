// UI layer (map): committed-feature → U19 render-input bridge (P0-A / CONVERGE-2).
//
// WHY THIS FILE EXISTS (the missing render接続):
// The base map + graticule are composited by the host (host-ports.ts) and the
// add / knife tools feed their PROVISIONAL primitives, but the CONFIRMED
// (committed) domain features the user added / edited / split were never turned
// into draw primitives — so a feature the user committed did not appear on the
// map. This module is the ONE place that turns the committed `DomainProject`,
// resolved at the current timeline instant, into U19 `EvaluatedFeature[]`. The
// host then runs U19's `buildFeaturePrimitives` over the result and composites it
// UNDER the tool overlays, so a committed feature draws and a time change re-draws.
//
// AREAS GO THROUGH U34 (集約形状 / depth / focus — 二重真実源を作らない, 教訓 5.29):
// 面情報 (leaf + aggregate) are NOT drawn one-leaf-at-a-time here. They flow through
// the U34 display pipeline (`buildDisplayAreas`), which applies the store's
// display-control (global depth N + individual focus M, FR-42 / FR-43) and resolves
// each drawable's集約/実形状 through U08's SINGLE `resolveFeatureArea`. So with the
// default N=0 the map shows top-level aggregates rolled up (not every leaf), the
// slider re-derives the batch (教訓 5.5), and the shape U19 fills is byte-for-byte
// what U34 resolved (受け入れ基準 5). Points and lines have NO hierarchy rollup (they
// carry no area), so they are emitted directly — they would resolve to an empty
// multipolygon through the area pipeline and never draw.
//
// SINGLE TRUTH SOURCES:
//   - "which features / vertices are effective at the current time" is U09's
//     resolution, reached through the SAME `featuresAt` / `verticesAt` helpers the
//     hit-test (live-lookup) uses, so what is drawn and what is hit cannot disagree.
//   - "a feature's resolved area" is U08's `resolveFeatureArea`, via U34's pipeline.
//   - the per-feature COLOR is the feature's own persisted `ColorInfo` (FR-100/101),
//     mapped to U19's `FeatureStyle`; the NAME label is `visibleFeatureName` (FR-40 /
//     FR-86), never the FR-40 `kindLabel` (種別) which is usually unset.
//
// PURITY: builds fresh arrays; inputs are never mutated.

import {
  FEATURE_KIND,
  isDrawableLineVertexCount,
  visibleFeatureName,
  type Feature,
} from '../../domain/feature';
import type { ColorInfo } from '../../domain/attributes';
import type { FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import type { TimePoint } from '../../domain/time/time-point';
import { getVertex } from '../../domain/vertex';
import { unwrapLonSequence } from '../../domain/geo/longitude';
import type { ResolvedDisplayShapes } from '../../domain/display';

import type { DisplayControlInput } from '../../render/display-pipeline';
import {
  toEvaluatedArea,
  toEvaluatedAreas,
  type PresentationFor,
} from '../../render/display-bridge';
import { withOpacity } from '../../render/grid-layer';
import { activeColor } from '../../render/feature-layer';
import type {
  EvaluatedFeature,
  EvaluatedLine,
  EvaluatedPoint,
  FeatureStyle,
} from '../../render/feature-layer';
import { DEFAULT_FILTER_STATE, type FilterState } from '../discovery/index';

import { raiseAlwaysDrawn, selectionPathFor } from './always-drawn';
import { resolveDisplayFor } from './display-resolution-cache';
import { resolveFilteredDisplay, type FilteredDisplay } from './filtered-display';

/**
 * Fold a persisted fill alpha (FR-97 / U33 / HB3-13) into the CSS color string the
 * renderer fills with. The renderer takes a single color string per primitive, so the
 *透過度 is baked here — the SAME place the fill color is resolved (単一真実源, 教訓 §4),
 * mirroring how `grid-layer` folds opacity into the grid color. An OPAQUE (1) color is
 * left as its `#rrggbb` form (no rgba churn for the common case); only a translucent
 * alpha (e.g. the HB3-13 新規地物既定 0.7) becomes `rgba(...)`.
 */
function withAlpha(color: string, opacity: number): string {
  return opacity >= 1 ? color : withOpacity(color, opacity);
}

/**
 * Map a domain `ColorInfo` (FR-100/101) to U19's render `FeatureStyle`, folding in the
 * FR-113 display opacity (`filterOpacity`, default 1 = no filter). The FR-113 opacity
 * MULTIPLIES into each channel's alpha BEFORE it is baked, because `withOpacity` only
 * rewrites an `#rrggbb` string — applying it to an already-`rgba(…)` fill (the persisted
 * fillOpacity case) would be a no-op. Multiplying the source alphas instead composes the
 * two opacities correctly (persisted × filter). With `filterOpacity === 1` every channel
 * reduces to the EXACT prior value (fill = withAlpha(fillColor, fillOpacity), stroke =
 * borderColor, selectedColor = withAlpha(selectedColor, selectedOpacity)), so the
 * default / inert-filter draw is byte-for-byte unchanged (perf 鉄則 完全短絡).
 */
function styleOf(color: ColorInfo, filterOpacity = 1): FeatureStyle {
  return {
    fill: withAlpha(color.fillColor, color.fillOpacity * filterOpacity),
    stroke:
      filterOpacity >= 1
        ? color.borderColor
        : withOpacity(color.borderColor, filterOpacity),
    selectedColor: withAlpha(color.selectedColor, color.selectedOpacity * filterOpacity),
  };
}

/** The display label for a feature: its name (FR-40 / FR-86), or empty. */
function labelOf(feature: Feature): string {
  return visibleFeatureName(feature) ?? '';
}

/**
 * Build the U19 area draw set from the SHARED U34-resolved display shapes (FR-42 /
 * FR-43). The geometry / verdict resolution is the cached `resolveDisplayFor` bundle —
 * the SAME single computation the live hit-test reuses (教訓 5.29: 描画と同じ単一真実源
 * is also a single COMPUTATION, not two recomputations per interaction). This step is
 * just the selection-dependent presentation mapping (style / label / selected), which
 * is why it stays here rather than in the cache: the resolved shapes do not depend on
 * `selectedId`, so caching them while mapping presentation per call keeps the memo
 * selection-independent. Presentation comes from the resolved feature's own `ColorInfo`
 * + name; the focus-emphasis verdict (FR-43) reuses the selected color so an emphasized
 * region stands out without U34 owning the palette.
 *
 * `areaFeaturesById` is the SELECTION-INDEPENDENT by-id lookup the resolution cache built
 * ONCE for this `(root, time, displayControl)` generation. Reusing it here means a
 * selection toggle — which misses the selection-keyed output memo and re-runs this draw
 * presentation — no longer re-allocates an O(n) Map over all area features on every toggle
 * (bughunt3); only the cheap per-shape presentation mapping re-runs.
 */
function buildAreas(
  resolved: ResolvedDisplayShapes,
  areaFeaturesById: ReadonlyMap<FeatureId, Feature>,
  selectedId: FeatureId | null,
  filtered: FilteredDisplay | null,
  alwaysDrawn: ReadonlySet<FeatureId>,
): EvaluatedFeature[] {
  const presentationFor: PresentationFor = (shape) => {
    const feature = areaFeaturesById.get(shape.featureId);
    const verdict = filtered === null ? undefined : filtered.displayById.get(shape.featureId);
    // FR-113 opacity (default 1 when no filter / feature visible at full opacity). The
    // verdict already dims non-emphasized features when emphasis is active (visibility.ts).
    const opacity = drawnOpacity(verdict);
    const style = feature ? styleOf(feature.color, opacity) : FALLBACK_STYLE;
    const selected = shape.featureId === selectedId;
    return {
      style,
      label: feature ? labelOf(feature) : '',
      // FR-82 selection + FR-43 focus-emphasis (shape.emphasized) paint the highlight color;
      // the ring structure never changes (教訓 5.25 — single shape resolution).
      //
      // FR-113 filter-emphasis (verdict.emphasized) deliberately does NOT: its visual
      // language is「強調したものが目立ち、それ以外が淡くなる」— carried ENTIRELY by dimming
      // the others through `opacity` above (DIM_OPACITY_FACTOR). Painting emphasized features
      // with `selectedColor` too would make 種別強調(面) repaint EVERY area in the selection
      // colour, so「今どれが選択中か」became unreadable the moment a kind axis was emphasized
      // (Phase 2 made that verdict user-reachable). Selection stays the ONE thing the
      // selection colour means.
      selected: selected || shape.emphasized,
    };
  };
  // No filter → the EXACT prior path (byte-identical draw batch, zero overhead).
  if (filtered === null) return toEvaluatedAreas(resolved, presentationFor);
  // FR-113 cull: a shape whose feature is not in the visible母集合 (kind off / depth
  // filtered / individually hidden) is dropped from the draw batch — never drawn, and
  // (single truth源) never hit / searched either (教訓 5.29). The verdict is the SAME
  // one the hit-test reads off `resolveFilteredDisplay`.
  const out: EvaluatedFeature[] = [];
  for (const shape of resolved.shapes) {
    // 設計書 §D.6 の規則 1: **選択中の地物と親までの道筋は、表示条件に関わらず必ず描く。**
    // 「選んだのに地図に何も出ない」を構造的に消す。
    if (!filtered.visibleIds.has(shape.featureId) && !alwaysDrawn.has(shape.featureId)) {
      continue;
    }
    out.push(toEvaluatedArea(shape, presentationFor(shape)));
  }
  return out;
}

/**
 * 描く地物の不透明度。**隠れた判定（`visible: false`）のまま描くのは「必ず描く」ものだけ**なので、
 * 判定の不透明度 0 を畳むと透明で描かれて、形の数は 1 のまま地図から消える（設計書 §D.6 の規則 1）。
 */
function drawnOpacity(verdict: { readonly visible: boolean; readonly opacity: number } | undefined): number {
  if (verdict === undefined || !verdict.visible) return 1;
  return verdict.opacity;
}

/**
 * 枠線だけで描く道筋の地物の色（B128）。塗りは透明にし、枠は地物の枠の色で描く。選んでいる
 * 集約地物そのものが深さで開いているときは、選んでいることが分かるよう枠を選択の色にする。
 * 塗りが透明なので `selected` が立っていても塗りは出ない（{@link activeColor} は選択の色を引く）。
 */
function outlineStyleOf(color: ColorInfo | null, selected: boolean): FeatureStyle {
  const stroke =
    color === null ? FALLBACK_STYLE.stroke : selected ? color.selectedColor : color.borderColor;
  return { fill: OUTLINE_ONLY_FILL, stroke, selectedColor: OUTLINE_ONLY_FILL };
}

/** 枠線だけで描くときの塗り（完全に透明）。 */
const OUTLINE_ONLY_FILL = 'rgba(0, 0, 0, 0)';

/** Style used only if a resolved area's source feature cannot be found (defensive). */
const FALLBACK_STYLE: FeatureStyle = {
  fill: '#888888',
  stroke: '#333333',
  selectedColor: '#00e5ff',
};

/**
 * The committed-feature draw input: the area set (leaf + aggregate, depth/focus
 * applied) via U34, PLUS every committed point / line effective at `time` resolved
 * directly. `selectedId` paints the active selection color (FR-82). The host runs
 * `buildFeaturePrimitives` over the result and composites it under the tool
 * overlays. Pure — the same root + time + selection + display-control yields the
 * same list.
 *
 * OUTPUT MEMO (bughunt2 perf): the shared `resolveDisplayFor` cache already keeps a
 * camera-only frame from re-running the U34 forest/display pipeline, but the per-frame
 * PRESENTATION rebuild (style/label/selected mapping + the per-line `unwrapLonSequence`
 * allocations below) still ran on EVERY composite — and `ports.redraw()` re-reads this
 * getter once per drawn frame, so a sustained pan/zoom at the FR-110 cap re-derived the
 * entire `EvaluatedFeature[]` each frame even though none of its four inputs changed.
 * This function is PURE over `(root, time, selectedId, displayControl)` — all four are
 * immutable U16 store references swapped wholesale, never mutated — so we memoize the
 * built batch keyed by their IDENTITY: a camera-only frame (same four references) now
 * returns the SAME already-built array instead of rebuilding it. A real change to any
 * of the four (commit / time-drag / selection / slider) is an identity miss and rebuilds
 * identically, so the result is never stale. Callers treat the array as read-only (it is
 * shared), matching the existing "builds fresh arrays; inputs never mutated" contract.
 */
export function buildCommittedFeatures(
  root: DomainProject,
  time: TimePoint,
  selectedId: FeatureId | null,
  displayControl: DisplayControlInput,
  filter: FilterState = DEFAULT_FILTER_STATE,
): EvaluatedFeature[] {
  for (let i = 0; i < outputCache.length; i += 1) {
    const entry = outputCache[i]!;
    if (
      entry.root === root &&
      entry.time === time &&
      entry.selectedId === selectedId &&
      entry.control === displayControl &&
      entry.filter === filter
    ) {
      // Promote to most-recently-used so the live generation, hit most often (every
      // camera-only frame), is the last to be evicted.
      if (i !== outputCache.length - 1) {
        outputCache.splice(i, 1);
        outputCache.push(entry);
      }
      return entry.value;
    }
  }
  const value = computeCommittedFeatures(root, time, selectedId, displayControl, filter);
  outputCache.push({ root, time, selectedId, control: displayControl, filter, value });
  if (outputCache.length > OUTPUT_CACHE_CAPACITY) outputCache.shift();
  return value;
}

/**
 * The color each drawn feature is ACTUALLY PAINTED with, keyed by feature id — the E2E
 * render-observation mapping (`window.__E2E__.getDrawnFeatureFills`), extracted here as a
 * pure function so its truthfulness is Vitest-pinned rather than living un-tested in App.
 *
 * It resolves through the renderer's OWN {@link activeColor}, not the raw `style.fill`:
 * a highlighted feature is painted in `style.selectedColor`, so a hook that reported
 * `style.fill` would be blind to any regression that repaints features with the selection
 * colour — exactly the FR-113 強調 regression this observation exists to catch (教訓 5.29).
 * The FR-113 display opacity is already baked into both channels of the style.
 */
export function drawnFeatureFills(
  drawn: readonly EvaluatedFeature[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of drawn) out[f.id] = activeColor(f.style, f.selected);
  return out;
}

/** One built-batch memo entry: the five identity keys plus the batch they produced. */
interface OutputCacheEntry {
  readonly root: DomainProject;
  readonly time: TimePoint;
  readonly selectedId: FeatureId | null;
  readonly control: DisplayControlInput;
  /** The FR-113 display-filter slice (session-only; DEFAULT is inert). */
  readonly filter: FilterState;
  readonly value: EvaluatedFeature[];
}

// A tiny bounded LRU over the BUILT batch. Capacity 2 absorbs the only realistic
// alternation — the live (root, time, selectedId, displayControl) generation served to
// the renderer every frame, occasionally interleaved with a transient generation (a
// selection toggle, the help-search corpus read) — without ever growing unbounded.
// Stale generations are never queried again (the store swaps the references forward), so
// a larger cache would only retain memory.
const OUTPUT_CACHE_CAPACITY = 2;
const outputCache: OutputCacheEntry[] = [];

/**
 * Drop every memoized batch. The memo keys on input IDENTITY, so a stale entry can never
 * be served while the store holds new references — this exists ONLY for test isolation
 * (a test that asserts the un-cached rebuild count must start clean).
 */
export function clearCommittedFeaturesCache(): void {
  outputCache.length = 0;
}

/**
 * Build the committed-feature draw batch for `(root, time, selectedId, displayControl)` —
 * the EXACT computation `buildCommittedFeatures` ran inline before the output memo.
 * Exposed for tests that want the un-cached result; production code goes through the
 * memoized {@link buildCommittedFeatures}.
 */
export function computeCommittedFeatures(
  root: DomainProject,
  time: TimePoint,
  selectedId: FeatureId | null,
  displayControl: DisplayControlInput,
  filter: FilterState = DEFAULT_FILTER_STATE,
): EvaluatedFeature[] {
  // The SHARED resolution: featuresAt / verticesAt / forest / U34-resolved shapes,
  // computed ONCE and reused by the live hit-test for this same (root, time,
  // displayControl) generation (教訓 5.29, bughunt2 perf). The selection-dependent
  // presentation mapping is applied below, so the memo stays selection-independent.
  // `areaFeaturesById` (leaf + aggregate, indexed by id) is built ONCE by the cache for
  // this generation — points / lines carry no hierarchy rollup and are emitted directly
  // below (the area pipeline would resolve them to an empty shape and never draw them).
  // Reusing the resolution's pre-built by-id map here avoids both re-filtering the whole
  // feature list AND re-allocating an O(n) Map over all area features a second time per
  // generation (bughunt3 — the cache and this draw path no longer each run the identical
  // O(n) leaf/aggregate scan, and a selection toggle no longer rebuilds the lookup Map).
  const resolution = resolveDisplayFor(root, time, displayControl);
  const { features, areaFeaturesById, vertices, resolved } = resolution;

  // **選択したものは必ず地図に見える**（設計書 §D.6 / C10）。選択中の地物と親までの
  // 道筋を集め、①表示条件で culls されても描き ②`resolved.shapes` に入っていなければ
  // 自分の形を別に解いて足し（畳まれた選択は塗る、それ以外は枠線だけ。B128）③選んだ地物と
  // 足したものを描画列の上へ、根が下・選んだ地物が上の順で重ねる。何を足すか・塗るか枠線だけかは、当たり判定と同じ
  // `selectionPathFor`（決め方は `missingAlwaysDrawnDecisions` の 1 本）を読む。
  //
  // FR-113 verdicts for THIS (resolution, filter) — the SAME single computation the
  // live hit-test reads (教訓 5.29 単一解決): `null` when the filter is inert (default),
  // in which case every branch below takes its EXACT prior path (byte-identical draw,
  // zero overhead — the perf 鉄則). When non-null it culls hidden features and folds the
  // per-feature opacity into the style.
  const filtered = resolveFilteredDisplay(resolution, filter);
  const path = selectionPathFor(resolution, selectedId, filtered === null ? null : filtered.visibleIds);
  const alwaysDrawn = path.ids;

  // Areas (面情報) through U34 —集約形状 / depth / focus honoured. The by-id presentation
  // lookup is the cache's SELECTION-INDEPENDENT `areaFeaturesById`, built once per
  // generation, so a selection toggle re-runs only the cheap per-shape mapping, not the
  // O(n) Map construction over all area features (bughunt3).
  const out: EvaluatedFeature[] = buildAreas(
    resolved,
    areaFeaturesById,
    selectedId,
    filtered,
    alwaysDrawn,
  );

  // ②`resolved.shapes` に 1 本も入っていない道筋の地物は、**自分の形を解いたものを足す**
  // （解き方はドメインの 1 本 `resolveDisplayShapes`。`selectionPathFor` が解く）。
  // 深さで畳まれた選択（深さ 0 の表示における深さ 1 の州）は塗る。上位領域と、深さで開いて
  // いる選んだ集約地物は枠線だけにする ―― 塗ると下位領域の上に和の形を塗り重ねて覆う（B128）。
  for (const shape of path.filled) {
    const feature = areaFeaturesById.get(shape.featureId);
    out.push(
      toEvaluatedArea(shape, {
        style: feature ? styleOf(feature.color) : FALLBACK_STYLE,
        label: feature ? labelOf(feature) : '',
        selected: shape.featureId === selectedId,
      }),
    );
  }
  for (const shape of path.outlined) {
    const feature = areaFeaturesById.get(shape.featureId);
    const selected = shape.featureId === selectedId;
    out.push(
      toEvaluatedArea(shape, {
        style: outlineStyleOf(feature ? feature.color : null, selected),
        label: feature ? labelOf(feature) : '',
        selected,
      }),
    );
  }

  // Points / lines directly: they have no hierarchy rollup (no own area), so the
  // area pipeline would resolve them to an empty shape and never draw them.
  for (const feature of features) {
    // FR-113 cull + opacity: a hidden point/line is dropped from the batch (never drawn /
    // hit / searched, 教訓 5.29); a visible one's per-feature opacity folds into its style.
    let filterOpacity = 1;
    if (filtered !== null) {
      const verdict = filtered.displayById.get(feature.id);
      // 設計書 §D.6 の規則 1: 選択中のもの（と道筋）は表示条件に関わらず必ず描く。
      if ((verdict === undefined || !verdict.visible) && !alwaysDrawn.has(feature.id)) {
        continue;
      }
      filterOpacity = drawnOpacity(verdict);
    }
    // FR-82 selection ALONE paints the highlight colour. FR-113 強調 is expressed by dimming
    // the OTHERS (the verdict's opacity, folded into `style` below) — never by repainting the
    // emphasized feature in the selection colour, which since Phase 2 (種別強調 点/線 is
    // reachable from the panel) would turn every point/line of an emphasized kind into a
    // look-alike of the active selection. Same rule as the area path above.
    const selected = feature.id === selectedId;
    const style = styleOf(feature.color, filterOpacity);
    const label = labelOf(feature);
    switch (feature.kind) {
      case FEATURE_KIND.Point: {
        const v = getVertex(vertices, feature.vertexId);
        if (v === undefined) break;
        const point: EvaluatedPoint = {
          kind: 'point',
          id: feature.id as string,
          at: { lon: v.coordinate.lon, lat: v.coordinate.lat },
          style,
          label,
          selected,
        };
        out.push(point);
        break;
      }
      case FEATURE_KIND.Line: {
        const raw: { lon: number; lat: number }[] = [];
        let resolvable = true;
        for (const id of feature.vertexIds) {
          const v = getVertex(vertices, id);
          if (v === undefined) {
            resolvable = false;
            break;
          }
          raw.push({ lon: v.coordinate.lon, lat: v.coordinate.lat });
        }
        // A line needs ≥2 resolved vertices to be a real polyline (FR-19). A
        // 1-vertex line (corrupt load / mid-edit transient) renders to NOTHING in
        // the renderer (`buildLinePrimitives` needs points.length≥2), so it must
        // not be emitted as an `EvaluatedLine` here either — otherwise the hit-test
        // would offer its single, invisible vertex for selection (clip ⊇ draw ⊇ hit
        // 違反). The「2頂点未満は描かない」rule is the SINGLE domain predicate
        // `isDrawableLineVertexCount` (教訓 5.30), shared with the hit-test.
        if (!resolvable || !isDrawableLineVertexCount(raw.length)) break;
        // HB-14 / FR-07: a line whose vertices straddle the antimeridian must be a
        // CONTINUOUS run, not two stored representatives [179, -179] (which the render
        // layer's continuous-longitude contract — feature-layer EvaluatedLine.points —
        // requires "U05 wrap-展開 already applied"). Without this the polyline's bbox
        // spans ~358° and its segment is drawn the long way round, and near-seam
        // zoom-in dropped/misdrew it. U04's `unwrapLonSequence` is the single source
        // of ±360° turn-counting unwrap (技術方針 R3 単一真実源) — we delegate, never
        // re-derive the rule. Latitude is never wrapped.
        const unwrappedLons = unwrapLonSequence(raw.map((p) => p.lon));
        const points = raw.map((p, i) => ({ lon: unwrappedLons[i]!, lat: p.lat }));
        const line: EvaluatedLine = {
          kind: 'line',
          id: feature.id as string,
          points,
          style,
          label,
          selected,
        };
        out.push(line);
        break;
      }
      // Leaf / aggregate areas are owned by the U34 path above.
      default:
        break;
    }
  }

  // ③**重ね順**: 選んだ地物そのものと、足した道筋の地物（塗ったもの・枠線だけのもの）を描画列の
  // 最後（＝いちばん上）へまとめて重ねる。その中では、FR-113 の導出（階層深度・親子関係）どおり
  // 上位領域が下、選んだ地物がいちばん上（設計書 §D.6 の「重ね順の 1 行決め」。並べ方は
  // `raiseAlwaysDrawn`）。今の深さで描かれている上位領域は元の場所のまま ―― 積むと「この地物の
  // 上下だけ見る」と全体の深さが違うとき、描かれている横の地物を覆う（B128）。
  // 積むものが 1 つも無ければ、`raiseAlwaysDrawn` は **同じ配列をそのまま返す**
  // （並べ替えの費用も、新しい配列の割り当ても発生しない）。
  return raiseAlwaysDrawn(out, path.raisedIds, (f) => f.id as unknown as FeatureId) as
    EvaluatedFeature[];
}
