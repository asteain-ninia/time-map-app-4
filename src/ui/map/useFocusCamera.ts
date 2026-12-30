// 選択中の地物へカメラを合わせる関数を作る hook。一覧の行と、作成中の形を捨てたツールから呼ばれる。
// 地図のクリックによる選択は `live-selection-port` を通り、カメラを動かさない。

import { useCallback } from 'react';
import type { FeatureId } from '../../domain/ids';
import { featureByIdAt } from '../live-lookup';
import { APP_STRINGS } from '../shell/strings';
import { featureDisplayName, FEATURE_KIND } from '../../domain/feature';
import { resolveDisplayFor } from './display-resolution-cache';
import { derivedDepths, isDepthUndefined } from '../../domain/hierarchy/depth';
import { describeForcedDraw, missingAlwaysDrawnDecisions } from './always-drawn';
import { resolveFilteredDisplay } from './filtered-display';
import type { MutableRefObject } from 'react';
import { createSessionStore } from '../state/store';
import type { DomainRoot } from '../consistency-context';

export interface FocusCameraDeps {
  readonly store: ReturnType<typeof createSessionStore<DomainRoot>>;
  readonly isToolTargetVisible: (featureId: FeatureId) => boolean;
  readonly fitCameraToFeatureRef: MutableRefObject<((featureId: FeatureId) => boolean) | null>;
  readonly announceResult: (text: string) => void;
  readonly addDrawing: boolean;
  readonly toolHoldsDraftRef: MutableRefObject<boolean>;
}

export interface FocusCamera {
  readonly focusCameraOnSelection: () => void;
  readonly focusCameraOnFeature: (featureId: FeatureId) => void;
}

export function useFocusCamera({
  store,
  isToolTargetVisible,
  fitCameraToFeatureRef,
  announceResult,
  addDrawing,
  toolHoldsDraftRef,
}: FocusCameraDeps): FocusCamera {
  /**
   * 地物へカメラを合わせる処理本体。作成中の形の検査のあとに呼ばれる。一覧の行
   * （{@link focusCameraOnFeature}）と、作成中の形を捨てたツール（{@link focusCameraOnSelection}）
   * のどちらもこの処理を通る。
   */
  const focusCameraOnFeatureNow = useCallback(
    (featureId: FeatureId): void => {
      const s = store.getState();
      // 選択中の地物は非表示でも必ず描かれるので、カメラを合わせる。選択していない地物は、
      // 表示条件で隠れていれば何もしない。
      const forcedDrawn = s.activeFeature === featureId;
      const visibleUnderFilter = isToolTargetVisible(featureId);
      if (!visibleUnderFilter && !forcedDrawn) return;

      const hasBounds = fitCameraToFeatureRef.current?.(featureId) === true;
      const feature = featureByIdAt(s.domain, s.currentTime, featureId);
      if (feature === undefined) return;

      // 表示条件で隠れているときと、階層の深さで畳まれているときは理由が違うので、文を分ける。
      if (!visibleUnderFilter) {
        announceResult(APP_STRINGS.hiddenButDrawn(featureDisplayName(feature)));
        return;
      }

      // 選択中の地物がふだんは描かれないものなら、選んでいる間だけ描いていることを状態行で
      // 知らせる。描くのは `committed-features`。
      const resolution = resolveDisplayFor(s.domain, s.currentTime, s.displayControl);
      const drawnIds = new Set(resolution.resolved.shapes.map((sh) => sh.featureId));
      // `resolved.shapes` は畳み込んだ面だけの配列で、点と線は入っていない。点と線は畳み込みの
      // 対象外なので、描画済みとみなす。
      for (const f of resolution.features) {
        if (f.kind === FEATURE_KIND.Point || f.kind === FEATURE_KIND.Line) {
          drawnIds.add(f.id);
        }
      }
      const depth = derivedDepths(resolution.forest).get(featureId);
      const note = describeForcedDraw(
        drawnIds,
        featureId,
        depth === undefined || isDepthUndefined(depth) ? null : depth,
        (d) => {
          const name = featureDisplayName(feature);
          if (hasBounds && forcedDrawn && feature.kind === FEATURE_KIND.Aggregate) {
            // 描画側と同じ判定を使い、枠線だけを追加で描く場合の文を分ける。
            const visibleIds = resolveFilteredDisplay(resolution, s.filter)?.visibleIds ?? null;
            const { outlined } = missingAlwaysDrawnDecisions(
              new Set([featureId]), featureId, drawnIds, visibleIds,
              resolution.areaFeaturesById, resolution.forest,
            );
            if (outlined.has(featureId)) return APP_STRINGS.forcedOutline(name);
          }
          return APP_STRINGS.forcedDraw(name, d);
        },
      );
      if (note !== null) announceResult(note);
    },
    [isToolTargetVisible, store, announceResult],
  );

  /**
   * 選択中の地物へカメラを合わせる。作図中は `focusCameraOnFeature` がカメラを止めるので、
   * 作成中の形を捨てたツールがその後に呼び直す。`toolHoldsDraftRef` が false になるのは再描画の
   * 後なので、ここでは見ない。
   */
  const focusCameraOnSelection = useCallback((): void => {
    const featureId = store.getState().activeFeature;
    if (featureId === null) return;
    focusCameraOnFeatureNow(featureId);
  }, [store, focusCameraOnFeatureNow]);

  const focusCameraOnFeature = useCallback(
    (featureId: FeatureId): void => {
      // 作図中はカメラを動かさない。作成中の形を残したまま地図だけが動くと、次に打った点が
      // 世界をまたぐ形になる。一覧での選択は止めない。
      if (addDrawing || toolHoldsDraftRef.current) return;
      focusCameraOnFeatureNow(featureId);
    },
    [addDrawing, focusCameraOnFeatureNow],
  );
  return {
    focusCameraOnSelection,
    focusCameraOnFeature,
  };
}
