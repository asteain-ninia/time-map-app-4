// 参照が変わらず、呼ぶと最新の描画の中身が動く関数を作る hook。
//
// 描画ごとに変わる値を読む関数を、大きな部品の中に `useCallback` で並べてはいけない。
// 同じ描画で作った関数は、その描画の変数を共有する。依存が違うと作り直す時期がずれ、新しい関数が
// 前の描画の関数を、それがさらに前の関数を持つ形でつながり、前の描画の変数が残り続ける。
// ここで作る関数は最新の中身だけを持つので、つながらない。

import { useLayoutEffect, useState } from 'react';

interface LatestHandler<A extends readonly unknown[], R> {
  readonly call: (...args: A) => R;
  readonly update: (next: (...args: A) => R) => void;
}

// 部品と hook の外に置く。中に置くと、最初の描画の変数を持ち続ける。
function createLatestHandler<A extends readonly unknown[], R>(
  initial: (...args: A) => R,
): LatestHandler<A, R> {
  let current = initial;
  return {
    call: (...args) => current(...args),
    update: (next) => {
      current = next;
    },
  };
}

/**
 * `handler` を、描画をまたいで同じ関数として返す。描画の途中で呼ぶ関数（`useMemo` の中で
 * 使うものなど）には使わない。前の描画時点の処理が実行される。
 */
export function useLatestHandler<A extends readonly unknown[], R>(
  handler: (...args: A) => R,
): (...args: A) => R {
  const [latest] = useState(() => createLatestHandler(handler));
  useLayoutEffect(() => {
    latest.update(handler);
  });
  return latest.call;
}
