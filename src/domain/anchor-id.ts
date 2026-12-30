// 歴史の錨の id を、地物の id と開始の年から決める。
//
// 同じ案をもう一度実行しても同じ id になるので、取り消してやり直しても id が変わらない。
// `editing/anchor-write` と `affiliation/materialize` の両方が使う。互いに読み込むと循環するため、
// ここに分けてある。

import { asAnchorId, idToString, type AnchorId, type FeatureId } from './ids';
import type { TimePoint } from './time/time-point';

/**
 * 地物の id と開始の年から、歴史の錨の id を作る。`nextRawId` が作る `a-<番号>` とは重ならない
 * 形にする。
 */
export function deriveAnchorId(featureId: FeatureId, anchorTime: TimePoint): AnchorId {
  return asAnchorId(`anchor:${idToString(featureId)}@${timePointKey(anchorTime)}`);
}

export function timePointKey(tp: TimePoint): string {
  switch (tp.granularity) {
    case 'year':
      return `${tp.year}`;
    case 'yearMonth':
      return `${tp.year}-${tp.month}`;
    case 'yearMonthDay':
      return `${tp.year}-${tp.month}-${tp.day}`;
  }
}
