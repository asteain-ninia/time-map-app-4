// 同一性が変わらず、呼ぶといちばん新しい描画の中身が動く関数を作る hook。
//
// 描画ごとに変わる値を読むハンドラーを、大きな部品の中に `useCallback` で並べてはいけない。
// 同じ描画で作った関数は、その描画の変数を 1 つのまとまりで共有する。依存が違うと作り直す時がずれ、
// 新しい描画の関数が前の描画の関数を、それがさらに前の描画の関数を持つ形でつながって、
// 前の描画の変数（一覧の行など）が描画のたびに残り続ける（B791）。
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
 * `handler` を、描画をまたいで同じ関数として返す。中身は画面へ反映した描画のものに替わる。
 * 描画の途中で呼ぶ関数（`useMemo` の中で使うものなど）には使わない。その時点では前の描画の中身が動く。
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
