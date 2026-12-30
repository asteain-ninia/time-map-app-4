// 重なりの組を、名前と時期を付けた競合（{@link Conflict}）に直す。

import type { FeatureId } from '../ids';
import { idToString } from '../ids';
import type { OverlapPair } from '../spatial/overlap';
import {
  CONFLICT_KIND,
  type Conflict,
  type ConflictTime,
} from './types';

/** 地物の表示名を引く関数。 */
export type DisplayNameLookup = (id: FeatureId) => string;

/** 重なりの時期を引く関数。重なりの検出は時期を知らない。 */
export type ConflictTimeLookup = (pair: OverlapPair) => ConflictTime;

/**
 * 2 つの地物の id から作る、競合の id。
 *
 * `__` でつなぐだけでは、('a__b', 'c') と ('a', 'b__c') が同じになる。`%` と
 * `_` を書き換えてからつなぎ、2 つの id の境目が 1 通りに決まるようにする。
 */
export function conflictIdFor(a: FeatureId, b: FeatureId): string {
  return `${escapeIdPart(idToString(a))}__${escapeIdPart(idToString(b))}`;
}

function escapeIdPart(s: string): string {
  return s.replace(/%/g, '%25').replace(/_/g, '%5F');
}

/**
 * 重なりの組から競合を作る。
 *
 * `belowGrid` は、重なりが座標の目盛りより細い断片だけか（{@link Conflict.belowGrid}）。
 * 省略すれば、この組の値を使う。年ごとに重なりの形が違うときは、全部の年を見た値を渡す。
 */
export function conflictFromOverlapPair(
  pair: OverlapPair,
  names: DisplayNameLookup,
  time: ConflictTimeLookup,
  belowGrid: boolean = pair.belowGrid === true,
): Conflict {
  return {
    id: conflictIdFor(pair.a, pair.b),
    kind: CONFLICT_KIND.TerminalOverlap,
    time: time(pair),
    a: { featureId: pair.a, displayName: names(pair.a) },
    b: { featureId: pair.b, displayName: names(pair.b) },
    overlap: pair.overlap,
    ...(belowGrid ? { belowGrid: true as const } : {}),
  };
}
