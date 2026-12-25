// 深さの欄の「〇〇 を深掘り」が指す地物の表示名を決める（バグ狩り 2026-11-08 の 3 回目 1-9）。
// 選択した地物がいま見ている年に存在しないときは、内部の ID を出さず「存在しない」と表示する。
import { featureDisplayName } from '../../domain/feature';
import type { Feature } from '../../domain/feature';

export interface FocusTarget {
  /** 「〇〇 を深掘り」に入れる名前。選択なし・存在しない年は null。 */
  readonly label: string | null;
  /** 選んではいるが、いま見ている年にその地物が存在しない。 */
  readonly absent: boolean;
}

/** `featuresInYear` はいま見ている年に存在する地物。 */
export function resolveFocusTarget(
  activeFeatureId: string | null,
  featuresInYear: readonly Feature[],
): FocusTarget {
  if (activeFeatureId === null) return { label: null, absent: false };
  const f = featuresInYear.find((x) => (x.id as unknown as string) === activeFeatureId);
  return f === undefined ? { label: null, absent: true } : { label: featureDisplayName(f), absent: false };
}
