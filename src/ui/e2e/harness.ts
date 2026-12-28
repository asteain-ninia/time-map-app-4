// E2E の観測フックと操作口（テストハーネス）— renderer 側の登録簿（B5）。
//
// 観測（選択中の地物・描画プリミティブ数など、読むだけの鏡。所有者:
// `ui/map/mount/observation.ts`）と操作（実データの読み込みなど、状態を変える入口）
// は、同じ `window.__E2E__` に同居する。以前は観測が `__E2E__`、操作が
// `__E2E_HARNESS__` と分かれていた。観測側が mount/unmount のたびにオブジェクトごと
// 差し替え・削除していたため同居できなかったので、どちらもこの登録簿で
// 「自分のキーだけ登録・解除」する形に寄せた。
//
// 露出の門番は操作だけに掛かる: preload が E2E ブリッジ（`window.timeMapE2E`、
// src/shell/ipc/e2e-harness.ts）を公開しているときだけ操作を登録する。ブリッジは
// main が E2E_TEST=1 のときにしか旗を積まないので、本番では操作は生えない。
// 観測は従来どおり常設（T-2: 隠し観測は仕様として残す）。本番の露出は寄せる前と
// 同じ（`__E2E__` に観測だけがあり、操作は無い）。
//
// 登録簿を部品ごとの直書きにしないのは、複数の部品が同じグローバルへ書くと互いに
// 上書きし合うから。ここが唯一の書き手で、登録・解除は部品の mount/unmount に
// 揃える（教訓 5.2 一時的 UI 状態は全経路で破棄する）。

import { readE2eHarnessBridge } from '../../shell/ipc/e2e-harness';
import type { LeafReport, LeafReportQuery } from './leaf-report';
import type { ProjectStats } from './project-stats';
import type { SyntheticNestedOptions } from './synthetic-project';

/** renderer 側のグローバル名（`window.__E2E__`）。観測と操作が同居する。 */
export const E2E_GLOBAL = '__E2E__';

/**
 * `loadProject` の結果。テストはこれを await して読み込みの完了を待つ。
 * - 'loaded'     ドメインが読み込んだプロジェクトに差し替わった（reflect まで到達）
 * - 'not-loaded' 拒否・修復中止・読み取り失敗などで現状維持のまま終わった
 * - 'busy'       別の file 操作（開く/新規/D&D/終了ガード）が進行中で、落とされた
 */
export type LoadProjectOutcome = 'loaded' | 'not-loaded' | 'busy';

/** ハーネスが提供する操作の一覧。足すときはここに型を足し、所有する部品が登録する。 */
export interface E2eHarnessActions {
  /**
   * 絶対パスの .gimoza を、メニューの「開く」と同じ流れ（未保存ガード → 読み込み → 修復判定 →
   * reflect → 保存先の昇格）で読み込む。所有者: ui/file-ops/FileOpsController。
   */
  readonly loadProject: (projectPath: string) => Promise<LoadProjectOutcome>;
  /**
   * いま開いているプロジェクトの規模（錨列・錨・地物・表示名の重複・最大頂点数）を返す
   * **読むだけ**の観測。所有者: ui/App。受け入れ条件が実データの規模で書かれている
   * （775 行・重複名 12 件・2,230 頂点・錨 689 件）ので、画面から数えられないものを
   * ここで数える（T-2: 隠し観測は足す一方にする）。
   */
  readonly getProjectStats: () => ProjectStats;
  /**
   * `count` 件の合成地物を載せる（増分 4）。受け入れ条件の「**5,000 行の合成データで
   * 台帳の DOM ノードが 20 個以下**」を実アプリで測るための投入口で、`loadProject` と
   * 同じ「開いたときと同じ流れ」（reflect まで）を通る。所有者: ui/App。
   *
   * 5,000 件入りの `.gimoza` をリポジトリへ置く代わりに、その場で組む
   * （実データ 775 件で 2MB あるので、5,000 件は置きたくない）。
   */
  readonly loadSyntheticProject: (count: number) => void;
  /**
   * **1 地物が `count` 本の錨を持つ**合成データを載せる（増分 6）。設計書 §F.2 の
   * 受け入れ条件が「選択中の 1 地物が 5 万錨」で書かれているので、その規模を実アプリで
   * 作れないと測れない。`asAggregateChild`（既定は立てる）を立てると、その地物を **集約地物の
   * 下位領域** にする（下位領域も集約地物も自分の系列を持つ。技術方針 §6.15）。所有者: ui/App。
   */
  readonly loadSyntheticAnchors: (
    count: number,
    options?: {
      readonly asAggregateChild?: boolean;
      /** 先頭の何本を **同じ年の別の月**へ置くか（束の吹き出しの相手）。 */
      readonly withinOneYear?: number;
    },
  ) => void;
  /**
   * **集約地物 1 件と、その下位領域 `childCount` 件**の合成データを載せる
   * （増分 7 の手直し A / 司令塔の決定 (1)(2)）。実データの「デーレ共和国 60 州」を開いて揃えた
   * 後と同じ形で、どれも自分の系列を持つ。錨は `years` のぶんだけ並ぶ。`options` は
   * `buildSyntheticNestedProject` の任意の入力。所有者: ui/App。
   */
  readonly loadSyntheticNested: (
    childCount: number,
    years?: readonly number[],
    options?: SyntheticNestedOptions,
  ) => void;
  /**
   * **集約地物を［動かす］で引く検査の合成データ**を載せる（隣どうしが頂点を共有する。
   * `buildSyntheticAggregateMoveProject`）。所有者: ui/App。
   */
  readonly loadSyntheticAggregateMove: () => void;
  /**
   * **いま見ている年**の末端地物を、id か名前で選んで中身を返す **読むだけ** の観測
   * （増分 8B の手直し / GPT 審査の重 2）。id・名前・種別・色・錨列の開始年・面積、片どうしの
   * 重なりの面積、指定した点の持ち主を返す。分割の E2E が「片が欠けていない」「元の地物の
   * id・素性・年表が残った」「片が重ならない」「引いていない腕が切られていない」を表示と
   * 独立に確かめるために使う。所有者: ui/App。
   */
  readonly getLeafReport: (query: LeafReportQuery) => LeafReport;
}

type E2eHost = Partial<Record<typeof E2E_GLOBAL, Record<string, unknown>>>;

/** preload の E2E ブリッジがある（= E2E_TEST=1 で起動した）か。 */
export function isE2eHarnessEnabled(host: object): boolean {
  return readE2eHarnessBridge(host) !== null;
}

/**
 * 観測用の関数を 1 つ登録し、解除関数を返す（ガードなし。観測は常設）。解除は「自分が登録した
 * 関数がまだ登録されているとき」だけ外す — 別の登録に置き換わっていれば触らない。古いマウントの
 * 後始末が新しいマウントの観測や同居する操作を消すことはない。最後の関数が解除されたら
 * グローバルごと削除する。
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

/**
 * 操作を 1 つ登録し、解除関数を返す。ブリッジが無ければ何もしない（解除も no-op）。登録先は観測と
 * 同じ `window.__E2E__` で、解除の規則も観測と同じ。
 */
export function registerE2eHarnessAction<K extends keyof E2eHarnessActions>(
  host: object,
  name: K,
  action: E2eHarnessActions[K],
): () => void {
  if (!isE2eHarnessEnabled(host)) return () => undefined;
  return registerE2eObservation(host, name, action);
}
