// 対象を選択へ上げる・戻す（分ける・穴あけ・輪郭の3道具共通）。
//
// 掴んだ対象は、ほかの選択と同じ `setActiveFeature` の道を通して選択へ上げる
// （選択の出所を2つ作らない＝教訓 5.29）。対象の強調表示は道具自身の対象から
// 引くので、選択は「選ばれている地物」としての表示・削除・素性欄の相手になる。
//
// **昇格させた対象を覚えておく**（増分 5 の手直し B1）。戻すときに「自分が
// 昇格させたものかどうか」を見分けるために要る ―― 覚えていないと、道具が
// 触っていない選択まで巻き添えに消してしまう。
//
// **道具を構える前から選ばれていたものを控える**（増分 5 の手直し 2 回目）。
// 設計書 §D.4.1 の表は「対象を離す／元からの選択: **保つ**」と定めている。
// 昇格の直前の値を控え、離すときにそこへ戻す。控えるのは最初の1回だけ
// （選び直すたびに控えると「前の対象」に戻ってしまう）。

import { useCallback, useRef } from 'react';
import type { StoreApi } from 'zustand/vanilla';

import type { FeatureId } from '../../domain/ids';

/** この部品が店に求める口（選択の読み書きだけ）。 */
export interface TargetPromotionStore {
  readonly activeFeature: FeatureId | null;
  setActiveFeature(featureId: FeatureId | null): void;
}

export interface TargetPromotion {
  /** 対象を選択へ上げる。 */
  readonly promoteTargetSelection: (fid: FeatureId) => void;
  /**
   * **自分が昇格させた対象だけを選択から戻す**（増分 5 の手直し B1 / GPT #8）。
   *
   * 旧版は `clearSelection()` ―― 頂点の選択も、道具が触っていない地物の選択も、
   * まとめて空にしていた。設計書 §D.4 の階段は「対象を離す」であって「選択を
   * 全部捨てる」ではない。自分が押し込んだ id がまだ選ばれているときに限って、
   * 元からの選択へ戻す（null へ落とさない）。別のものが選ばれていれば、
   * 利用者が道具の外で選び直したということなので触らない。
   */
  readonly unpromoteOwnTarget: () => void;
  /** 昇格の控えだけを捨てる（選択は触らない。年の移動で面を手放すとき）。 */
  readonly forgetOwnPromotion: () => void;
}

export function useTargetPromotion<S extends TargetPromotionStore>(
  store: StoreApi<S>,
): TargetPromotion {
  const promotedTargetRef = useRef<FeatureId | null>(null);
  const previousSelectionRef = useRef<FeatureId | null>(null);

  const promoteTargetSelection = useCallback(
    (fid: FeatureId) => {
      const s = store.getState();
      if (promotedTargetRef.current === null) previousSelectionRef.current = s.activeFeature;
      promotedTargetRef.current = fid;
      s.setActiveFeature(fid);
    },
    [store],
  );

  const unpromoteOwnTarget = useCallback(() => {
    const promoted = promotedTargetRef.current;
    const previous = previousSelectionRef.current;
    promotedTargetRef.current = null;
    previousSelectionRef.current = null;
    if (promoted === null) return;
    const s = store.getState();
    if (s.activeFeature !== promoted) return;
    s.setActiveFeature(previous);
  }, [store]);

  const forgetOwnPromotion = useCallback(() => {
    promotedTargetRef.current = null;
    previousSelectionRef.current = null;
  }, []);

  return { promoteTargetSelection, unpromoteOwnTarget, forgetOwnPromotion };
}
