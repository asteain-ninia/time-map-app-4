// 一覧の行や道具の呼び直しから、選んだ地物へ視点を合わせる口を作る hook。隠れている地物なら視点を合わせて
// 「隠している」と知らせる。描きかけを持つ道具があれば視点を動かさない。組み立て（App.tsx）が 1 か所で呼ぶ。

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

/** {@link useFocusCamera} が組み立て（App.tsx）から受け取るもの。 */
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
  // HB5-3 — the anchor-origin camera focus handed to the「錨一覧」rows. Stable
  // (reads the late-bound fit ref), so it never re-builds the sidebar memo. The
  // event-row click calls this AFTER promoting the feature + syncing time, so the
  // fit resolves the feature's shape at the錨の開始 time and writes the camera through
  // the single ports.writeCamera path. Only this錨導線 calls it — a map-click
  // selection routes through the live-selection-port and never moves the view.
  /**
   * 地物へ視点を合わせる本体（下書きの関門より後ろ）。一覧の行（{@link focusCameraOnFeature}）と、
   * 下書きを片付けた道具の呼び直し（{@link focusCameraOnSelection}）が同じ 1 本を通るので、
   * ［破棄する］のあとも一覧で選んだときと同じに、隠れていれば視点を合わせて「隠している」と言う
   * （B118 (1) の残り。前は片付けた道具の呼び直しだけが表示条件の門で黙って止まっていた）。
   */
  const focusCameraOnFeatureNow = useCallback(
    (featureId: FeatureId): void => {
      const s = store.getState();
      // **隠れている地物でも、選んでいるなら視点を合わせる**（2026-09-06、2 回目の手直し）。
      //
      // 旧版はここで「表示条件を通っていなければ何もしない」と門を閉じていた。すると
      // 隠れた行を一覧で選んでも **視点は動かず、状態行も黙ったまま**で、しかも地図には
      // §D.6 規則①の「必ず描く」で当人だけが描かれている ―― 描いてあるのに、どこに
      // 描いたかを教えない、という一番たちの悪い形だった（R1d の D-6）。
      //
      // 選んでいる 1 件は必ず描かれるので、視点を合わせる資格がある。**選んでいない**
      // 地物に対する直接の呼び出しだけは、従来どおり表示条件の門で止める（FR-113 の
      // 保険。道具の取得と同じ判定を使う）。
      const forcedDrawn = s.activeFeature === featureId;
      const visibleUnderFilter = isToolTargetVisible(featureId);
      if (!visibleUnderFilter && !forcedDrawn) return;

      const hasBounds = fitCameraToFeatureRef.current?.(featureId) === true;
      const feature = featureByIdAt(s.domain, s.currentTime, featureId);
      if (feature === undefined) return;

      // **表示条件で隠されている**ときは、畳み込みの話ではなく「隠している」ことを言う。
      // 深さで畳まれた（＝隠していないが自分の形は描かれない）ときとは理由が違うので、
      // 同じ文でごまかさない（R1d の D-6。設計書 §D.6 の規則 2 / §H.5）。
      if (!visibleUnderFilter) {
        announceResult(APP_STRINGS.hiddenButDrawn(featureDisplayName(feature)));
        return;
      }

      // **選んだものが地図に見えているか**を確かめ、見えていなければ理由を状態行へ出す
      // （増分 4 の中身 9 / 設計書 §D.6 の規則 2）。描くこと自体は描画側
      // （`committed-features` の「必ず描く」）が構造的に受け持つので、ここは
      // **黙って特別扱いしない**ための知らせだけを担う。
      const resolution = resolveDisplayFor(s.domain, s.currentTime, s.displayControl);
      const drawnIds = new Set(resolution.resolved.shapes.map((sh) => sh.featureId));
      // **点・線は描画済みとみなす**（増分 4 の手直し B6）。`resolved.shapes` は面の
      // 列（FR-42 の畳み込みの結果）なので、点情報・線情報は最初から入っていない。
      // それを「描かれていない」と読んでいたせいで、点や線を一覧で選ぶと **必ず**
      // 「描かれないので選んでいるあいだだけ描いています」と嘘の知らせが出ていた。
      // 点と線は畳み込みを受けないので、この知らせの対象そのものではない。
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
            // 描画と同じ判定で、選んだ 1 件を枠線だけで足す場合を言い分ける。形はここで組まない。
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
   * いま選んでいる地物へ視点を合わせる（増分 3 の手直し 2 回目 / D1）。作図中は
   * `focusCameraOnFeature` が視点を止めるので、**下書きを片付けた道具**（追加・分ける・穴あけ・輪郭）が
   * このあとで呼び直す（設計書 §D.2「捨てる（確認つき）＋カメラを合わせる」）。道具の印
   * （`toolHoldsDraftRef`）は描画のあとで下りるので、ここでは関門を見ない。
   */
  const focusCameraOnSelection = useCallback((): void => {
    const featureId = store.getState().activeFeature;
    if (featureId === null) return;
    focusCameraOnFeatureNow(featureId);
  }, [store, focusCameraOnFeatureNow]);

  const focusCameraOnFeature = useCallback(
    (featureId: FeatureId): void => {
      // **作図中は視点を飛ばさない**（増分 3 の手直し D2。バグ狩り #7）。打ちかけの下書きを
      // 抱えたまま一覧の行を押すと、地図だけが世界の反対側へ飛び、そのあと打った点が
      // **世界をまたぐ形**になった（下書きは残るので、利用者は何が起きたか分からない）。
      // 一覧で選ぶこと自体は妨げない ―― 素性を見たいだけのことがあるので。
      // 分ける・穴あけ・輪郭も、下書きを持っているあいだは同じ（B118。片付けた道具が呼び直す）。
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
