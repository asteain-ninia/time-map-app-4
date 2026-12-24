// U13 — adapter from U10's raw {@link OverlapPair} to U13's structured
// {@link Conflict} (spec §依存 U10: 本ユニットは検出してもらう立場). This is the
// seam between U10's geometry-only pair (id, id, overlap area) and the
// UI-facing conflict (display names + conflict time + kind). It lives in U13 so
// U10 keeps no UI concern, and the layer-crossing contract is fixed by type and
// exercised by both-side tests (教訓5.33 / 5.34).
//
// Pure: reads the pair + a name/time lookup, returns a fresh conflict.

import type { FeatureId } from '../ids';
import { idToString } from '../ids';
import type { OverlapPair } from '../spatial/overlap';
import {
  CONFLICT_KIND,
  type Conflict,
  type ConflictTime,
} from './types';

/** Resolves the display name (FR-62) for a feature id. */
export type DisplayNameLookup = (id: FeatureId) => string;

/**
 * The in-story time at which a conflict holds. The orchestrator computes this
 * from the proposal / anchor series (the time being confirmed); U10 itself is
 * time-agnostic, so the time is supplied here.
 */
export type ConflictTimeLookup = (pair: OverlapPair) => ConflictTime;

/**
 * Stable conflict id derived from the (already-normalised) id pair.
 *
 * id は任意の文字列を許すので、`__` でつなぐだけだと ('a__b', 'c') と ('a', 'b__c') が同じ id に
 * なり、確定のときの検査（`ui/consistency-overlap-detector.ts`）の組の覚えで別の組と取り違える（B137 の審査）。
 * そこで各 id の `%` と `_` を `%25`・`%5F` に書き換えてからつなぐ。書き換えた id には `_` が無いので、
 * `__` の位置で 2 つの id の境目が 1 通りに決まる。`_` も `%` も含まない id（実データの id はこの形）は
 * そのままの綴りになる。
 */
export function conflictIdFor(a: FeatureId, b: FeatureId): string {
  return `${escapeIdPart(idToString(a))}__${escapeIdPart(idToString(b))}`;
}

function escapeIdPart(s: string): string {
  return s.replace(/%/g, '%25').replace(/_/g, '%5F');
}

/**
 * Build a structured {@link Conflict} from one U10 overlap pair. The pair is
 * already in normalised (min id, max id) order, so the conflict id is stable.
 * Every overlap piece is preserved (教訓5.1).
 *
 * `belowGrid` は、重なりが座標の目盛りより細い片だけか（{@link Conflict.belowGrid}）。省略すればこの組の印
 * （`OverlapPair.belowGrid`）のまま。年ごとに重なりの形が違う行を作る呼び手は、全部の年を見た答えを渡す。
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

/** Map a list of overlap pairs to structured conflicts (片落としなし). */
export function conflictsFromOverlapPairs(
  pairs: readonly OverlapPair[],
  names: DisplayNameLookup,
  time: ConflictTimeLookup,
): Conflict[] {
  return pairs.map((p) => conflictFromOverlapPair(p, names, time));
}
