// 作業メモを保存すると何が起きるかを決める。右サイドバーの保存と確定の両方が使う。空文字は、
// メモが無いことに直す。長すぎるメモは、ドメインが RangeError を投げる前にここで見つけ、
// 断りの文を出せるようにする。

import {
  type Feature,
  MAX_DETAIL_DOCUMENT_LENGTH,
  normalizeDetailDocument,
  withDetailDocument,
} from '../../domain/feature';

export const DETAIL_DOCUMENT_PLAN = {
  NoOp: 'noop',
  /** 長すぎる。確定へ渡してはいけない。 */
  TooLong: 'tooLong',
  Edit: 'edit',
} as const;

export type DetailDocumentPlan =
  | { readonly kind: typeof DETAIL_DOCUMENT_PLAN.NoOp }
  | {
      readonly kind: typeof DETAIL_DOCUMENT_PLAN.TooLong;
      readonly length: number;
      readonly max: number;
    }
  | { readonly kind: typeof DETAIL_DOCUMENT_PLAN.Edit; readonly feature: Feature };

/** 長さを先に調べる。長すぎると、次の正規化が例外を投げる。 */
export function planDetailDocumentEdit(feature: Feature, draft: string): DetailDocumentPlan {
  if (draft.length > MAX_DETAIL_DOCUMENT_LENGTH) {
    return {
      kind: DETAIL_DOCUMENT_PLAN.TooLong,
      length: draft.length,
      max: MAX_DETAIL_DOCUMENT_LENGTH,
    };
  }
  const normalized = normalizeDetailDocument(draft);
  if (normalized === feature.detailDocument) {
    return { kind: DETAIL_DOCUMENT_PLAN.NoOp };
  }
  return { kind: DETAIL_DOCUMENT_PLAN.Edit, feature: withDetailDocument(feature, draft) };
}
