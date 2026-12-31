// 表示状態の記録から、検索の対象になる記録を作る。

import type { FeatureId } from '../../domain/ids';

import type { DomainFeatureKind } from './axes';
import { kindAxisOf } from './axes';
import { toSearchableText } from './sanitize';
import type { SearchableFeature } from './search';

/** 検索の材料になる、地物 1 件の属性。 */
export interface FeatureReadModel {
  readonly id: FeatureId;
  readonly kind: DomainFeatureKind;
  /** 階層の深さ（最上位は 0）。面でなければ null。 */
  readonly depth: number | null;
  readonly name: string;
  /** 作業メモ（FR-98）。 */
  readonly workingMemo: string;
  /** 検索用に文字列へした属性値。 */
  readonly attributeValues: readonly string[];
}

/** 渡してよいのは、現在時刻で表示されている地物だけ。 */
export function toSearchableFeature(record: FeatureReadModel): SearchableFeature {
  return {
    id: record.id,
    kind: kindAxisOf(record.kind),
    name: record.name,
    description: toSearchableText(record.workingMemo),
    attributes: record.attributeValues,
  };
}
