// 輪郭・穴あけの対象が、いまの年に存在しなくなったか、隠れて描かれなくなったら手放す。
//
// 描かれるかどうかは選択と表示条件にも依るので、それらも依存に入れる。

import { useEffect, useMemo } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { FeatureId } from '../../domain/ids';
import type { SessionStore } from '../state/store';
import type { DraftSwitchGuard } from './useDraftSwitchGuard';

function useTargetStillThere<S>(
  store: StoreApi<SessionStore<S>>,
  targetId: FeatureId | null,
  resolveFeature: (id: FeatureId) => unknown,
): boolean {
  const time = useStore(store, (s) => s.currentTime);
  const domain = useStore(store, (s) => s.domain);
  const activeFeature = useStore(store, (s) => s.activeFeature);
  const filter = useStore(store, (s) => s.filter);
  const displayControl = useStore(store, (s) => s.displayControl);
  return useMemo(
    () => {
      // 引く関数は呼ぶときの値を読むので、読むものを鍵に入れてある。
      void time;
      void domain;
      void activeFeature;
      void filter;
      void displayControl;
      return targetId === null || resolveFeature(targetId) !== undefined;
    },
    [targetId, resolveFeature, time, domain, activeFeature, filter, displayControl],
  );
}

export interface ReleaseGoneTargetDeps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  readonly targetId: FeatureId | null;
  readonly resolveFeature: (id: FeatureId) => unknown;
  /** ツールの下書きを監視するオブジェクト。この hook はその後ろに置くので、破棄の通知が先に出る。 */
  readonly guard: DraftSwitchGuard;
  /** 対象を監視する段階か（何もしていない間と、重なりで止まっている間は監視しない）。 */
  readonly watching: boolean;
  readonly releaseTarget: () => void;
  readonly forgetOwnPromotion: () => void;
  /** 対象を手放したことを宿主へ知らせる口。 */
  readonly onTargetGone: ((targetId: FeatureId) => void) | undefined;
}

export function useReleaseGoneTarget<S>({
  store,
  targetId,
  resolveFeature,
  guard,
  watching,
  releaseTarget,
  forgetOwnPromotion,
  onTargetGone,
}: ReleaseGoneTargetDeps<S>): void {
  const present = useTargetStillThere(store, targetId, resolveFeature);
  // ツールを終了するコミットでは監視しない（読み込みで対象が消えても、手放したとは判定しない）。
  const watchesTarget = guard.armed && watching;
  // 確認が出ている間は待つ。［続ける］で選択が戻ることがある。
  const { isBoardOpen, pending: board } = guard;
  useEffect(() => {
    if (!watchesTarget || present || targetId === null || isBoardOpen()) return;
    releaseTarget();
    // 選択は外さない。覚えておいた元の選択だけを捨てる。
    forgetOwnPromotion();
    onTargetGone?.(targetId);
  }, [watchesTarget, present, targetId, isBoardOpen, board, releaseTarget, forgetOwnPromotion, onTargetGone]);
}
