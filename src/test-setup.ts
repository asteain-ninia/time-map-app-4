// fast-check のシードを、すべてのテストで固定する。固定しないと、まれな入力で落ちる性質が、
// 実行のたびに通ったり落ちたりする。ここで決めるので、テストごとに `seed` を渡す必要は無い。
// 落ちたときは、縮めた反例を出す。
//
// 環境変数 `FC_SEED_OFFSET` に整数を付けると、固定したシードにも、テストごとに直書きした
// シードにも、その値を足す。付けなければ今までとまったく同じシードになる。別の入力を
// 試したいときは、例えば `FC_SEED_OFFSET=1 npx vitest run <ファイル>` とする。

import fc from 'fast-check';

function seedOffsetFromEnv(): number {
  const raw = process.env.FC_SEED_OFFSET?.trim();
  if (raw === undefined || raw === '') return 0;
  const offset = Number(raw);
  if (!/^-?\d+$/.test(raw) || !Number.isSafeInteger(offset)) {
    throw new Error(`FC_SEED_OFFSET は整数で指定してください: ${raw}`);
  }
  return offset;
}

/** `FC_SEED_OFFSET` の値。付けていなければ 0。 */
export const FAST_CHECK_SEED_OFFSET = seedOffsetFromEnv();

/** 直書きしたシードに `FC_SEED_OFFSET` を足す。テストごとのシードはこれを通す。 */
export function fcSeed(seed: number): number {
  return seed + FAST_CHECK_SEED_OFFSET;
}

/** 固定したシード。 */
export const FAST_CHECK_SEED = fcSeed(0x5eed_5eed);

fc.configureGlobal({
  // 回数は既定のままにする。毎回同じ入力になるのはシードのためで、回数を増やしても時間が
  // 延びるだけである。
  seed: FAST_CHECK_SEED,
  verbose: true,
});
