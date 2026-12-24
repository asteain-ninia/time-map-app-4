// 重なりの解決をやめて対象を選ぶ所へ戻った後、もう一度ダイアログを開いたときに入れ直す選択（B491）。対象の集合を
// 相手にする道具（結合・所属変更）が使う。

import { useCallback, useEffect, useState } from 'react';

import type { FeatureId } from '../../domain/ids';

/**
 * いまの対象に結び付けて値を持ち越す。覚えたときの対象が 1 つも残っていなければ捨てる（全部外した・別の対象に
 * 替えた・確定して選び直しへ戻った・道具を降りた・書類を入れ替えた。どれも対象が空になるか入れ替わる）。
 */
export function useCarriedWithTargets<T>(
  targetIds: readonly FeatureId[],
): readonly [T | null, (value: T) => void] {
  const [held, setHeld] = useState<{ readonly value: T; readonly targetIds: readonly FeatureId[] } | null>(null);
  const stale = held !== null && !targetIds.some((id) => held.targetIds.includes(id));
  useEffect(() => {
    if (stale) setHeld(null);
  }, [stale]);
  const carry = useCallback((value: T) => setHeld({ value, targetIds }), [targetIds]);
  return [held === null || stale ? null : held.value, carry];
}
