// 分割・穴あけ・輪郭の対象を、地物の選択にも反映し、手放すときに元へ戻す。
//
// ツールを使う前の選択と、自分が選んだ対象を覚えておく。元の選択を覚えるのは最初の 1 回だけで、選び
// 直すたびに覚えると前の対象に戻ってしまう。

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
   * 自分が選んだ対象がまだ選ばれているときだけ、元の選択へ戻す。別のものが選ばれていれば、利用者
   * が選び直したので触らない。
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
