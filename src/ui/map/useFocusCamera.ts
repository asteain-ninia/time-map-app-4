// 一覧の行や編集ツールの再呼び出しから、選択中の地物へカメラを合わせる関数群を作る hook。
// 非表示の地物であればカメラを合わせ、非表示であることを通知する。
// 作成中の形を持つツールがある場合はカメラを動かさない。`App.tsx` から 1 か所だけ呼ばれる。

import { useCallback } from 'react';
import type { FeatureId } from '../../domain/ids';
import { featureByIdAt } from '../live-lookup';
import { APP_STRINGS } from '../shell/strings';
import { featureDisplayName, FEATURE_KIND } from '../../domain/feature';
import { resolveDisplayFor } from './display-resolution-cache';
import { derivedDepths, isDepthUndefined } from '../../domain/hierarchy';
import { describeForcedDraw, missingAlwaysDrawnDecisions } from './always-drawn';
import { resolveFilteredDisplay } from './filtered-display';
import type { MutableRefObject } from 'react';
import { createSessionStore } from '../state/store';
import type { DomainRoot } from '../consistency-context';

/** {@link useFocusCamera} が `App.tsx` から受け取る依存関係。 */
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
  // HB5-3: 「錨一覧」の各行に渡す、歴史の錨を起点としたカメラ移動の処理。
  // 遅延バインドされた fit の ref を参照するため関数自体は安定しており、サイドバーのキャッシュを再
  // 構築しない。行クリック時に地物を選択状態にして時間を同期したあとで呼ばれるため、
  // 錨の開始時点における地物の形状で表示範囲を求め、単一の `ports.writeCamera` 経路を通じてカメラを
  // 更新する。これを呼ぶのはこの歴史の錨の導線のみである。
  // 地図上のクリックによる選択は `live-selection-port` を通り、カメラを動かさない。
  /**
   * 地物へカメラを合わせる本体処理。作成中の形の検査のあとに呼ばれる。
   * 一覧の行（{@link focusCameraOnFeature}）と、作成中の形を破棄したツールからの再呼び出し
   * （{@link focusCameraOnSelection}）が同じ経路を通るため、［破棄する］のあとも一覧選択時と
   * 同様に、非表示であればカメラを合わせて非表示であることを通知する（B118 (1) の残り。
   * 以前はツールからの再呼び出しだけが表示条件の検査で通知なく止まっていた）。
   */
  const focusCameraOnFeatureNow = useCallback(
    (featureId: FeatureId): void => {
      const s = store.getState();
      // 非表示の地物であっても、選択中であればカメラを合わせる（2026-09-06、2 回目の手直し）。
      //
      // 旧版はここで表示条件を満たさなければ何もしない作りになっていた。
      // そのため、非表示の行を一覧で選んでもカメラは動かず状態行も更新されなかったが、
      // 地図には §D.6 規則①の「必ず描く」によってその地物だけが描かれていた。
      // 描いているにもかかわらず位置を示さない不具合だった（R1d の D-6）。
      //
      // 選択中の 1 件は必ず描画されるため、カメラを合わせる対象とする。
      // 選択していない地物に対する直接の呼び出しだけは、従来どおり表示条件の検査で止める。
      // これは FR-113 のための安全策であり、ツールの対象取得と同じ判定を使う。
      const forcedDrawn = s.activeFeature === featureId;
      const visibleUnderFilter = isToolTargetVisible(featureId);
      if (!visibleUnderFilter && !forcedDrawn) return;

      const hasBounds = fitCameraToFeatureRef.current?.(featureId) === true;
      const feature = featureByIdAt(s.domain, s.currentTime, featureId);
      if (feature === undefined) return;

      // 表示条件で非表示になっている場合は、畳み込みではなく非表示であることを通知する。
      // 階層深度によって畳み込まれた場合とは理由が異なるため、別の文言を使う。
      // 畳み込み時は非表示ではないが自身の形状は描かれない（R1d の D-6、設計書 §D.6 の規則 2 /
      // §H.5）。
      if (!visibleUnderFilter) {
        announceResult(APP_STRINGS.hiddenButDrawn(featureDisplayName(feature)));
        return;
      }

      // 選択中の地物が地図に表示されているかを確認し、表示されていなければ理由を状態行に出力する
      // （増分 4 の中身 9 / 設計書 §D.6 の規則 2）。描画自体は描画側の `committed-features` の
      // 「必ず描く」処理が担うため、ここでは例外的に描画していることを利用者に知らせる役割だけを
      // 担う。
      const resolution = resolveDisplayFor(s.domain, s.currentTime, s.displayControl);
      const drawnIds = new Set(resolution.resolved.shapes.map((sh) => sh.featureId));
      // 点情報と線情報は描画済みとみなす（増分 4 の手直し B6）。
      // `resolved.shapes` は FR-42 の畳み込み結果である面情報の配列なので、点情報と線情報は元々
      // 含まれていない。以前はこれを未描画と誤判定し、点や線を一覧で選ぶと常に誤った通知
      // （「描かれないので選んでいるあいだだけ描いています」）が出ていた。
      // 点情報と線情報は畳み込みの対象外であるため、この通知の対象ではない。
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
            // 描画側と同じ判定を使い、選択中の 1 件を枠線のみで追加描画する場合の文言を分ける。
            // 形状自体はここでは生成しない。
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
   * 現在選択中の地物へカメラを合わせる（増分 3 の手直し 2 回目 / D1）。
   * 作図中は `focusCameraOnFeature` がカメラ移動を止めるため、作成中の形を破棄したツール（追加・
   * 分割・穴あけ・輪郭）がその後にこの関数を呼び直す（設計書 §D.2「捨てる（確認つき）＋カメラを
   * 合わせる」）。ツールが作成中の形を保持しているかを示す `toolHoldsDraftRef` は再描画後に false
   * になるため、ここでは検査しない。
   */
  const focusCameraOnSelection = useCallback((): void => {
    const featureId = store.getState().activeFeature;
    if (featureId === null) return;
    focusCameraOnFeatureNow(featureId);
  }, [store, focusCameraOnFeatureNow]);

  const focusCameraOnFeature = useCallback(
    (featureId: FeatureId): void => {
      // 作図中はカメラを移動しない（増分 3 の手直し D2、バグ狩り #7）。
      // 作成中の形を保持したまま一覧の行を押すと、地図だけが反対側へ移動し、その後に打った点が
      // 世界をまたぐ形状になる不具合があった。作成中の形は残るため、利用者には何が起きたか
      // 分からなかった。地物の属性確認などがあるため一覧での選択自体は妨げない。
      // 分割・穴あけ・輪郭ツールも作成中の形を保持している間は同様に扱い、破棄したツールから呼び
      // 直す（B118）。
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
