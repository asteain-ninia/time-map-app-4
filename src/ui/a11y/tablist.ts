/**
 * タブの並びで、矢印キーを押したときに移る先を返す。左・上は前、右・下は次で、端では反対へ回る。
 * ほかのキーなら `null`。
 */
export function nextTabForArrow<K>(
  order: readonly K[],
  active: K,
  key: string,
): K | null {
  const delta =
    key === 'ArrowLeft' || key === 'ArrowUp'
      ? -1
      : key === 'ArrowRight' || key === 'ArrowDown'
        ? 1
        : 0;
  if (delta === 0) return null;
  const i = order.indexOf(active);
  if (i === -1) return null;
  const n = order.length;
  const next = (((i + delta) % n) + n) % n;
  return order[next]!;
}
