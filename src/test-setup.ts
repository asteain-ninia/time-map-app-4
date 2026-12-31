// fast-check のシードを、すべてのテストで固定する。固定しないと、まれな入力で落ちる性質が、
// 実行のたびに通ったり落ちたりする。ここで決めるので、テストごとに `seed` を渡す必要は無い。
// 落ちたときは、縮めた反例を出す。
//
// シードを変えると、別の入力を試せる。

import fc from 'fast-check';

/** 固定したシード。 */
export const FAST_CHECK_SEED = 0x5eed_5eed;

fc.configureGlobal({
  // 回数は既定のままにする。毎回同じ入力になるのはシードのためで、回数を増やしても時間が
  // 延びるだけである。
  seed: FAST_CHECK_SEED,
  verbose: true,
});
