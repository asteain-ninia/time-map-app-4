// 重なりの解決をやめて対象を選ぶ所へ戻ったとき、次に開くダイアログへ入れ直す選択。結合・所属変更が
// 使う。

import { useCallback, useEffect, useState } from 'react';

import type { FeatureId } from '../../domain/ids';

/** 値をいまの対象に結び付けて覚える。覚えたときの対象が 1 つも残っていなければ捨てる。 */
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
