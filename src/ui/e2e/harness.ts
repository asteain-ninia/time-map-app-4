// E2E が使う `window.__E2E__` の登録先。値を読む関数（観測）と、状態を変える関数（操作）が入る。
// 書くのはここだけにし、部品は自分のキーだけを登録・解除する。部品がオブジェクトごと差し替えると、
// ほかの部品のものが消える。
//
// 操作は、preload が `window.timeMapE2E` を公開しているとき（E2E_TEST=1）だけ登録する。
// 観測は本番でも登録する。

import { readE2eHarnessBridge } from '../../shell/ipc/e2e-harness';
import type { LeafReport, LeafReportQuery } from './leaf-report';
import type { ProjectStats } from './project-stats';
import type { SyntheticNestedOptions } from './synthetic-project';

/** `window` に置く名前。 */
export const E2E_GLOBAL = '__E2E__';

/**
 * `loadProject` の結果。
 * - 'loaded': 読み込んで、画面に反映した。
 * - 'not-loaded': 断られた・修復をやめた・読めなかったので、前のまま。
 * - 'busy': ほかのファイルの操作の途中で、受け付けなかった。
 */
export type LoadProjectOutcome = 'loaded' | 'not-loaded' | 'busy';

/** ハーネスが提供する操作の一覧。追加するときはここに型を足し、所有するコンポーネントが登録する。 */
export interface E2eHarnessActions {
  /**
   * 絶対パスの .gimoza を、メニューの「開く」と同じ手順で読み込む。
   * ui/file-ops/FileOpsController が登録する。
   */
  readonly loadProject: (projectPath: string) => Promise<LoadProjectOutcome>;
  /**
   * 開いているプロジェクトの規模（地物・歴史の錨・同じ名前・頂点の数）。
   * 画面からは数えられないものを返す。ui/App が登録する。
   */
  readonly getProjectStats: () => ProjectStats;
  /**
   * `count` 件の合成の地物を載せる。大きなファイルをリポジトリに置かずに、行の多い一覧を
   * 試すため。開いたときと同じ手順で反映する。ui/App が登録する。
   */
  readonly loadSyntheticProject: (count: number) => void;
  /**
   * 1 つの地物に `count` 個の歴史の錨がある合成データを載せる。`asAggregateChild`（既定は
   * 真）なら、その地物を集約地物の下位領域にする。ui/App が登録する。
   */
  readonly loadSyntheticAnchors: (
    count: number,
    options?: {
      readonly asAggregateChild?: boolean;
      /** 先頭の何個を、同じ年の別の月に置くか。 */
      readonly withinOneYear?: number;
    },
  ) => void;
  /**
   * 集約地物 1 件と、下位領域 `childCount` 件の合成データを載せる。歴史の錨は `years` の年に
   * 置く。`options` は `buildSyntheticNestedProject` のもの。ui/App が登録する。
   */
  readonly loadSyntheticNested: (
    childCount: number,
    years?: readonly number[],
    options?: SyntheticNestedOptions,
  ) => void;
  /**
   * 集約地物を［動かす］で引くテストの合成データを載せる
   * （`buildSyntheticAggregateMoveProject`）。ui/App が登録する。
   */
  readonly loadSyntheticAggregateMove: () => void;
  /**
   * 今の年の末端地物を id か名前で選び、中身を返す。面積・重なり・指定した点の持ち主も返す。
   * 分割で欠けや重なりが無いことを、表示とは別に確かめるため。ui/App が登録する。
   */
  readonly getLeafReport: (query: LeafReportQuery) => LeafReport;
}

type E2eHost = Partial<Record<typeof E2E_GLOBAL, Record<string, unknown>>>;

/** preload の E2E ブリッジがある（= E2E_TEST=1 で起動した）か。 */
export function isE2eHarnessEnabled(host: object): boolean {
  return readE2eHarnessBridge(host) !== null;
}

/**
 * 観測の関数を登録し、解除する関数を返す。解除は、自分の関数がまだ登録されているときだけ行う。古い
 * 部品の後処理が、新しい部品の登録を消さないため。最後の 1 つを外したら、`window` からも消す。
 */
export function registerE2eObservation(
  host: object,
  name: string,
  fn: unknown,
): () => void {
  const h = host as E2eHost;
  h[E2E_GLOBAL] = { ...(h[E2E_GLOBAL] ?? {}), [name]: fn };
  return () => {
    const live = h[E2E_GLOBAL];
    if (live === undefined || live[name] !== fn) return;
    const rest: Record<string, unknown> = { ...live };
    delete rest[name];
    if (Object.keys(rest).length === 0) {
      delete h[E2E_GLOBAL];
    } else {
      h[E2E_GLOBAL] = rest;
    }
  };
}

/** 操作の関数を登録し、解除する関数を返す。preload の印が無ければ何もしない。 */
export function registerE2eHarnessAction<K extends keyof E2eHarnessActions>(
  host: object,
  name: K,
  action: E2eHarnessActions[K],
): () => void {
  if (!isE2eHarnessEnabled(host)) return () => undefined;
  return registerE2eObservation(host, name, action);
}
