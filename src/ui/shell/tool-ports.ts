// UI layer (shell): 作図の道具の画面部品と手順（use〜Tool）が組み立て（ホスト）から受け取る口のうち、
// 道具をまたいで形が同じもの。以前は道具ごとに同じ定義が置かれていたので、ここに 1 つに寄せた。
// 道具ごとの事情は各型の注記に残してある。指す側はこのファイルを直接指す（shell/index.ts には出さない）。

import type { WorldCoordinate } from '../../domain/coordinate';
import type { GeoMultiPolygon } from '../../domain/geometry/types';
import type { Feature } from '../../domain/feature';
import type { FeatureId } from '../../domain/ids';
import type { TimePoint } from '../../domain/time/time-point';
import type { VertexStore } from '../../domain/vertex';

/**
 * Convert a pointer event's client position to a world coordinate (U17 transform;
 * the same renderer inverse the click path uses).
 */
export type ScreenToWorld = (clientX: number, clientY: number) => WorldCoordinate;

/**
 * Feature id under a world point (host LEAF hit-test; U22/U10). null = miss.
 * HB3-16: this resolves an INDIVIDUAL leaf via `leafAtPoint` (not the drawn
 * aggregate) so a child inside an aggregate is pickable — as a merge target in
 * 結ぶ, and in 所属変更 so two siblings of the SAME aggregate resolve to DISTINCT
 * ids, the root of HB3-15(b)「後から選択が消える」 (both siblings used to resolve
 * to the one parent aggregate id, so the second pick toggled the first back off).
 */
export type FeatureAtPoint = (point: WorldCoordinate) => FeatureId | null;

/**
 * Resolve a target leaf id → its resolved shape (host live-lookup `leafShapeAt`),
 * or undefined when it is absent / not a leaf.
 *
 * 分ける (W3-A): the shape feeds the 対象面強調. It is the SAME live-lookup source
 * {@link FeatureAtPoint} (`leafAtPoint`) picks from, so 強調される形 ==
 * クリックで取得した対象 == 実際に切られる形 (単一真実源, 教訓 5.29).
 * 結ぶ (HB3-15(c)): resolved at the merge anchor time to highlight the picked
 * leaf on the map, so an undrawn leaf inside an aggregate is visible.
 */
export type ResolveLeafShape = (featureId: FeatureId) => GeoMultiPolygon | undefined;

/**
 * The `onCommitted` fallback when the host did not bind a commit handler:
 * nothing to swap. Shared by the tools whose commit handler is optional;
 * the handler type differs per tool, and `() => void` fits each of them.
 */
export const NOOP_COMMITTED = (): void => {
  /* host did not bind a commit handler; nothing to swap */
};

/**
 * Resolve a feature id to its domain {@link Feature} (host live-lookup from the
 * domain truth). The hook gates on LEAF-only itself (集約地物は対象外; FR-44 /
 * 教訓 5.25), so the host may return any feature. `undefined` ⇒ nothing there.
 */
export type ResolveFeature = (featureId: FeatureId) => Feature | undefined;

/** Resolve the features effective at the tool's anchor time (host live-lookup). */
export type ResolveFeatures = () => readonly Feature[];

/**
 * その年の記録の断面の地物（host live-lookup `recordedFeaturesAt`）。`ResolveFeatures` には出ない「その年に存在しない
 * 集約地物」（記録はあるが下位領域が居ない）を含む。結ぶでは結果地物の、所属変更では行き先の候補に出すのに使う
 * （問 2 の段 Q2-11a）。
 */
export type ResolveRecordedFeatures = () => readonly Feature[];

/**
 * Resolve the live vertex store effective at the tool's anchor time
 * (host-supplied; U03). 所属変更では任意で、渡されないと形状=和の検査
 * （checkAggregateShapes via validateHierarchy、基準 5 / FR-35）が黙って
 * 飛び、位相だけの検査に戻る。
 */
export type ResolveVertexStore = () => VertexStore;

/**
 * The tool's anchor time (= 現在選択時刻、UI 文脈優先; 教訓 5.3 / 5.15、穴あけは FR-57).
 */
export type ResolveAnchorTime = () => TimePoint;
