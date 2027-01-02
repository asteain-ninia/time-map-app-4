// 確定済みの地物を、描画の入力（`EvaluatedFeature[]`）へ直す。
//
// - 地物と頂点は `featuresAt` と `verticesAt` で求め、当たり判定と同じ結果を使う（教訓 5.29）。
// - 面は、深さと表示の指定を適用した結果（`resolveDisplayFor`）を描く。
// - 点と線は畳まれないので、ここで直接出す。面の経路に通すと空の形になり、描かれない。

import {
  FEATURE_KIND,
  isDrawableLineVertexCount,
  visibleFeatureName,
  type AreaFeature,
  type Feature,
} from '../../domain/feature';
import { pointAppearanceFields } from '../../domain/point-appearance';
import type { ColorInfo, CommonColorInfo } from '../../domain/attributes';
import { descendantIds } from '../../domain/hierarchy/forest';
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
import { activeColor, SELECTION_ROLE } from '../../render/feature-layer';
import type {
  EvaluatedFeature,
  EvaluatedLine,
  EvaluatedPoint,
  FeatureStyle,
  PointLineStyle,
} from '../../render/feature-layer';
import { DEFAULT_FILTER_STATE, type FilterState } from '../discovery/index';
import type { Slice } from '../../domain/hierarchy/existence';
import { sliceAt } from '../live-lookup';

import { raiseAlwaysDrawn, selectionPathFor } from './always-drawn';
import { resolveDisplayFor } from './display-resolution-cache';
import { resolveFilteredDisplay, type FilteredDisplay } from './filtered-display';

/**
 * 塗りの不透明度を色の文字列へ反映する。1 なら `#rrggbb` のまま、半透明のときだけ
 * `rgba(...)` にする。
 */
function withAlpha(color: string, opacity: number): string {
  return opacity >= 1 ? color : withOpacity(color, opacity);
}

/**
 * 地物の色を描画のスタイルへ直し、表示条件の不透明度（`filterOpacity`）を掛ける。
 * `withOpacity` は `rgba(…)` になった色には効かないので、文字列にする前に掛ける。
 */
function pointLineStyleOf(color: CommonColorInfo, filterOpacity: number): PointLineStyle {
  return {
    fill: withAlpha(color.fillColor, color.fillOpacity * filterOpacity),
    selectedColor: withAlpha(color.selectedColor, color.selectedOpacity * filterOpacity),
  };
}

/** 面情報のスタイル。外周線には境界色を使う。 */
function areaStyleOf(color: ColorInfo, filterOpacity = 1): FeatureStyle {
  return { ...pointLineStyleOf(color, filterOpacity), stroke: withAlpha(color.borderColor, filterOpacity) };
}

/** 地物の表示ラベル。地物名（FR-40 / FR-86）または空文字列を返す。 */
function labelOf(feature: Feature): string {
  return visibleFeatureName(feature) ?? '';
}

/**
 * 面の描画の入力を作る。形は選択に依らないのでキャッシュを使い、ここでは色・名前・選択だけを
 * 付ける。`areaFeaturesById` もキャッシュ側で 1 回だけ作ったもの。選択のたびに作り直さない。
 */
function buildAreas(
  resolved: ResolvedDisplayShapes,
  areaFeaturesById: ReadonlyMap<FeatureId, AreaFeature>,
  selectedId: FeatureId | null,
  filtered: FilteredDisplay | null,
  paintedWhenHidden: ReadonlySet<FeatureId>,
): EvaluatedFeature[] {
  const presentationFor: PresentationFor = (shape) => {
    const feature = areaFeaturesById.get(shape.featureId);
    const verdict = filtered === null ? undefined : filtered.displayById.get(shape.featureId);
    // 表示条件の不透明度。強調が有効なとき、ほかの地物の分はすでに下げてある（visibility.ts）。
    const opacity = drawnOpacity(verdict);
    const style = feature ? areaStyleOf(feature.color, opacity) : FALLBACK_STYLE;
    const selected = shape.featureId === selectedId;
    return {
      style,
      label: feature ? labelOf(feature) : '',
      // 選択と、「この地物の上下だけ見る」の強調には選択色を使う。表示条件の強調
      // （`verdict.emphasized`）には使わない。全部が選択色になると、どれを選んでいるか
      // 分からないため、表示条件の強調はほかを薄くすることで表す。
      selected: selected || shape.emphasized,
    };
  };
  if (filtered === null) return toEvaluatedAreas(resolved, presentationFor);
  // 表示条件で隠れた地物は描かない。
  const out: EvaluatedFeature[] = [];
  for (const shape of resolved.shapes) {
    // 選んだ地物は、隠れていても塗って描く。
    if (!filtered.visibleIds.has(shape.featureId) && !paintedWhenHidden.has(shape.featureId)) {
      continue;
    }
    out.push(toEvaluatedArea(shape, presentationFor(shape)));
  }
  return out;
}

/**
 * 描く地物の不透明度。隠れているのに描くのは、選んだ地物だけ。隠れた地物の不透明度は 0 なので、
 * 1 に替える。
 */
function drawnOpacity(verdict: { readonly visible: boolean; readonly opacity: number } | undefined): number {
  if (verdict === undefined || !verdict.visible) return 1;
  return verdict.opacity;
}

/**
 * 枠線だけで描く地物の色。塗りは透明にする。選択中の集約地物が開いているときは、
 * 枠を選択色にする。
 */
function outlineStyleOf(color: ColorInfo | null, selected: boolean): FeatureStyle {
  const stroke =
    color === null ? FALLBACK_STYLE.stroke : selected ? color.selectedColor : color.borderColor;
  return { fill: OUTLINE_ONLY_FILL, stroke, selectedColor: OUTLINE_ONLY_FILL };
}

/** 枠線だけで描くときの塗り（完全に透明）。 */
const OUTLINE_ONLY_FILL = 'rgba(0, 0, 0, 0)';

/** 解決済み領域の元地物が見つからない場合だけ使う防御用のスタイル。 */
const FALLBACK_STYLE: FeatureStyle = {
  fill: '#888888',
  stroke: '#333333',
  selectedColor: '#00e5ff',
};

/**
 * 確定済みの地物の、描画の入力を作る。
 *
 * 引数の参照が全部同じなら、前に作った配列をそのまま返す。地図を動かすだけの間、作り直さない。
 * 共有しているので、呼び出し側は書き換えない。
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
      // 使ったものを先頭に戻し、最後まで残るようにする。
      if (i !== outputCache.length - 1) {
        outputCache.splice(i, 1);
        outputCache.push(entry);
      }
      return entry.value;
    }
  }
  // 年だけが違い、その年に存在する地物と頂点の表が全部同じなら、描画の入力も同じになる。再生や
  // 時間軸のドラッグで、歴史の錨の無い年を通るたびに作り直さない。
  const slice = sliceAt(root, time);
  for (let i = 0; i < outputCache.length; i += 1) {
    const entry = outputCache[i]!;
    if (
      entry.root === root &&
      entry.selectedId === selectedId &&
      entry.control === displayControl &&
      entry.filter === filter &&
      sameContents(entry.slice, slice)
    ) {
      // 同じ中身を 2 つ持たないよう、前の年の分と入れ替える。
      outputCache.splice(i, 1);
      outputCache.push({ ...entry, time, slice });
      return entry.value;
    }
  }
  const value = computeCommittedFeatures(root, time, selectedId, displayControl, filter);
  outputCache.push({ root, time, selectedId, control: displayControl, filter, slice, value });
  if (outputCache.length > OUTPUT_CACHE_CAPACITY) outputCache.shift();
  return value;
}

/** 2 つの年で、存在する地物と頂点の表が、参照まで全部同じか。 */
function sameContents(a: Slice, b: Slice): boolean {
  return (
    a.features.length === b.features.length &&
    a.entries.length === b.entries.length &&
    a.features.every((feature, i) => feature === b.features[i]) &&
    a.entries.every((entry, i) => entry.vertices === b.entries[i]!.vertices)
  );
}

/**
 * 地物ごとに、実際に塗られる色を返す（E2E の `window.__E2E__.getDrawnFeatureFills`）。描画と同じ
 * {@link activeColor} を通す。`style.fill` を返すと、選択色で塗っている間違いを見つけられない。
 */
export function drawnFeatureFills(
  drawn: readonly EvaluatedFeature[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of drawn) out[f.id] = activeColor(f.style, f.selected);
  return out;
}

/** キャッシュの 1 件。 */
interface OutputCacheEntry {
  readonly root: DomainProject;
  readonly time: TimePoint;
  readonly selectedId: FeatureId | null;
  readonly control: DisplayControlInput;
  /** 表示条件。 */
  readonly filter: FilterState;
  /** `time` の年の記録。別の年と中身が同じかを比べる。 */
  readonly slice: Slice;
  readonly value: EvaluatedFeature[];
}

// キャッシュの数。最新の 1 つと、一時的に挟まる 1 つの分。
const OUTPUT_CACHE_CAPACITY = 2;
const outputCache: OutputCacheEntry[] = [];

/** キャッシュを捨てる。別のファイルを開いたときに、古い形を解放する。 */
export function clearCommittedFeaturesCache(): void {
  outputCache.length = 0;
}

/** {@link buildCommittedFeatures} の中身（キャッシュ無し）。テストのために公開している。 */
export function computeCommittedFeatures(
  root: DomainProject,
  time: TimePoint,
  selectedId: FeatureId | null,
  displayControl: DisplayControlInput,
  filter: FilterState = DEFAULT_FILTER_STATE,
): EvaluatedFeature[] {
  // 当たり判定と共有する解決の結果（選択に依らない）。
  const resolution = resolveDisplayFor(root, time, displayControl);
  const { features, areaFeaturesById, vertices, resolved } = resolution;

  // 選んだ地物と上位領域を必ず見せる（描き方は `always-drawn.ts`）。表示条件が無いときは
  // `filtered` は null で、以下の分岐は何もしない。
  const filtered = resolveFilteredDisplay(resolution, filter);
  const path = selectionPathFor(resolution, selectedId, filtered === null ? null : filtered.visibleIds);

  const out: EvaluatedFeature[] = buildAreas(
    resolved,
    areaFeaturesById,
    selectedId,
    filtered,
    path.paintedWhenHidden,
  );

  // 元の位置に描かれていない分を足す（塗るもの・枠線だけのもの）。
  for (const shape of path.filled) {
    const feature = areaFeaturesById.get(shape.featureId);
    out.push(
      toEvaluatedArea(shape, {
        style: feature ? areaStyleOf(feature.color) : FALLBACK_STYLE,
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

  for (const feature of features) {
    // 隠れた点と線は描かず、残りには不透明度を掛ける。
    let filterOpacity = 1;
    if (filtered !== null) {
      const verdict = filtered.displayById.get(feature.id);
      // 選んだものは、隠れていても描く。
      if ((verdict === undefined || !verdict.visible) && !path.paintedWhenHidden.has(feature.id)) {
        continue;
      }
      filterOpacity = drawnOpacity(verdict);
    }
    // 選択色を使うのは、選んでいる地物だけ。
    const selected = feature.id === selectedId;
    const style = pointLineStyleOf(feature.color, filterOpacity);
    const label = labelOf(feature);
    switch (feature.kind) {
      case FEATURE_KIND.Point: {
        const v = getVertex(vertices, feature.vertexId);
        if (v === undefined) break;
        const point: EvaluatedPoint = {
          kind: 'point',
          ...pointAppearanceFields(feature),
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
        // 頂点が 2 つ無い線は描かれないので、ここでも出さない。出すと、見えない線が選べてしまう。
        if (!resolvable || !isDrawableLineVertexCount(raw.length)) break;
        // 日付変更線をまたぐ線は、経度を連続した値に直す（FR-07）。直さないと、線が反対側を
        // 遠回りする。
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
      default:
        break;
    }
  }

  // 選んだ地物とその上位・下位の領域の印。名前が重なるときにどれを残すかと、選んだ面の輪郭に敷く
  // 白い線に使う。
  const below = new Set(
    selectedId !== null && resolution.forest.byId.has(selectedId)
      ? descendantIds(resolution.forest, selectedId)
      : [],
  );
  if (selectedId !== null) {
    // 経路は根から選んだ地物までの順。描画対象の一覧の順番とは独立して近さを決める。
    const depth = new Map([...path.ids].map((id, i) => [id, path.ids.size - 1 - i] as const));
    for (const [i, f] of out.entries()) {
      if (f.kind !== 'area') continue;
      const id = f.id as unknown as FeatureId;
      if (id === selectedId) out[i] = { ...f, selectionRole: SELECTION_ROLE.Selected };
      else if (path.ids.has(id)) out[i] = { ...f, selectionRole: SELECTION_ROLE.Ancestor, ancestorDistance: depth.get(id)! };
      else if (below.has(id)) out[i] = { ...f, selectionRole: SELECTION_ROLE.Descendant };
    }
  }

  // 選んだ地物と、足した地物を、描画列のいちばん上へ重ねる。
  return raiseAlwaysDrawn(out, path.raisedIds, (f) => f.id as unknown as FeatureId) as
    EvaluatedFeature[];
}
