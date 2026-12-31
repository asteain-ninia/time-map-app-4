// 「この錨の開始年を変える」の要求を、時間軸から右サイドバーへ渡す。開始年を変える処理は
// 右サイドバーの存続期間の欄にあるので、要求では、その欄を開いて開始の欄へフォーカスを
// 移すだけにする。

import type { AnchorId, FeatureId } from '../../domain/ids';
import type { SelectionState } from '../../domain/selection';
import type { TimePoint } from '../../domain/time/time-point';

export interface AnchorStartEditOrigin {
  readonly selection: SelectionState;
  readonly time: TimePoint;
  readonly projectLoadNonce: number;
}

export interface AnchorStartEditRequest {
  readonly featureId: FeatureId;
  readonly anchorId: AnchorId;
  readonly at: TimePoint;
  /** 年を移すと頂点だけの選択が変わった場合、右欄の入力を決めた後で対象を選び直す。 */
  readonly recovery?: {
    readonly origin: AnchorStartEditOrigin;
    readonly select: () => boolean;
    readonly restore: () => boolean;
  };
}

export type AnchorStartEditListener = (request: AnchorStartEditRequest) => void;

/** 歴史の錨の開始年の欄を開き、フォーカスを移すように知らせる。 */
export class AnchorStartEditStore {
  private readonly listeners = new Set<AnchorStartEditListener>();

  subscribe(listener: AnchorStartEditListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 知らせる。受け取る欄が無ければ、何も起きない。 */
  request(request: AnchorStartEditRequest): void {
    for (const l of this.listeners) l(request);
  }
}
