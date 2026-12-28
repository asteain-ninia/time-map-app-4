// UI layer (U20 / shell): **道具が掴んでいる面がいまの年に居なくなった・隠れて描かれなくなったら手放す**
//（B112・B134）。輪郭・穴あけが使う。残しておくと、見えない面に点を打ち、確定を押すと素性入力まで進んだり
//（穴あけ）、何も記録されず状態行にも何も出なかったりする（輪郭）。
//
// 輪郭・穴あけは対象の id を自分で持つ。年や記録が変わったら再取得する。取得する関数は
// 描画されているかの判定も行うので（隠した面は選んでいるあいだだけ描く。B134）、選択と表示条件も
// 依存配列に入れる。頂点を打つたびの再描画では再取得しない。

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
  /** 道具の下書きの見張り。この hook は見張りの後ろに置くので、捨てた知らせが先に出る。 */
  readonly guard: DraftSwitchGuard;
  /** 対象を見張る局面か（何もしていない間と、重なりで止まっている間は見ない）。 */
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
  // 道具を降りるコミットでは見ない（読み込みで対象が消えても、手放したとは言わない）。
  const watchesTarget = guard.armed && watching;
  // 板が開いているあいだは待つ（［続ける］で選択が戻り、また描かれる）。板が閉じたら見直すので、`board` も
  // 依存配列に入れる。
  const { isBoardOpen, pending: board } = guard;
  useEffect(() => {
    if (!watchesTarget || present || targetId === null || isBoardOpen()) return;
    releaseTarget();
    // **選択は外さない**（B26。2026-11-03 の所有者の裁定）。年を動かして面がその年に存在しなく
    // なっても、道具が掴んで選択へ上げた面は選んだままにし、存在しないことは素性欄が言う。
    // 昇格の控えだけを捨てる（構える前の選択へは戻さない）。分けるの見張りも選択を触らない。
    forgetOwnPromotion();
    onTargetGone?.(targetId);
  }, [watchesTarget, present, targetId, isBoardOpen, board, releaseTarget, forgetOwnPromotion, onTargetGone]);
}
