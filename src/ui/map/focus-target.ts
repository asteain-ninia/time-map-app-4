// 深さの欄の「〇〇 を深掘り」が指す地物の表示名を決める。選択した地物がいま見ている年に
// 存在しないときは、内部の ID を出さず「存在しない」と表示する。
import { featureDisplayName, isAreaFeature } from '../../domain/feature';
import type { Feature } from '../../domain/feature';

export interface FocusTarget {
  /** 「〇〇 を深掘り」に入れる面情報の名前。選択なし・存在しない年・点や線は null。 */
  readonly label: string | null;
  /** 選んではいるが、いま見ている年にその地物が存在しない。 */
  readonly absent: boolean;
  /** 存在はするが、点情報・線情報なので階層表示の対象にならない。 */
  readonly nonArea?: true;
}

/** `featuresInYear` はいま見ている年に存在する地物。 */
export function resolveFocusTarget(
  activeFeatureId: string | null,
  featuresInYear: readonly Feature[],
): FocusTarget {
  if (activeFeatureId === null) return { label: null, absent: false };
  const f = featuresInYear.find((x) => (x.id as unknown as string) === activeFeatureId);
  if (f === undefined) return { label: null, absent: true };
  if (!isAreaFeature(f)) return { label: null, absent: false, nonArea: true };
  return { label: featureDisplayName(f), absent: false };
}
