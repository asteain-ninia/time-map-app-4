// 地図の右クリックを受けて、当たった地物を選択し、カーソルの位置にメニューを開く（FR-96）。

import {
  HIT_KIND,
  replaceVertices,
  withActiveFeature,
  withoutVertexSet,
  type HitResult,
  type SelectionState,
} from '../../domain/selection';
import type { ContextMenuPort } from './ports';
import type { ScreenPoint } from '../../render';

/** メニューを開く要求。開く位置と、右クリックした所の当たり判定の結果を持つ。 */
export interface ContextMenuRequest {
  /** メニューの表示位置（表示領域の client px、`position: fixed` 用）。 */
  readonly clientX: number;
  readonly clientY: number;
  /** 右クリックの当たり判定結果（地物本体 / 辺の中点 / 頂点 / 空白）。 */
  readonly hit: HitResult;
  /**
   * 右クリックした所にある計測の線の ID（近い順）。地図からの要求にだけ付く。一覧の行などから
   * 開いた要求には付けず、行の下に線があっても「この線を消す」は出さない。
   */
  readonly surveyLineIds?: readonly number[] | undefined;
  /**
   * 閉じたときに、メニューを開く前の要素へフォーカスを戻すか。一覧の行など、地図の外から
   * キーボードで開いたときだけ `true`。地図の右クリックで戻すと、入力欄などにフォーカスが残り、`U`
   * での計測のようなキー操作が効かなくなる。
   */
  readonly returnFocusToOpener?: boolean | undefined;
}

/** 外から受け取る関数。どれも要求ごとに最新の状態を読む。 */
export interface LiveContextMenuPortDeps {
  /** 地図の中の座標を、表示領域の client px に直す（`position: fixed` のメニュー用）。 */
  readonly surfaceToClient: (point: ScreenPoint) => { x: number; y: number };
  /** 右クリックした地物を選択する。何も無い所では選択を変えない。 */
  readonly promoteHit: (hit: HitResult) => void;
  /** メニューを開く。React の側が用意するまでは何もしない。 */
  readonly open: (request: ContextMenuRequest) => void;
  /**
   * 右クリックメニューを止めているか。`true` の間は、メニューも開かず選択も変えない（App では
   * ダイアログが開いている間）。省略時は止めない。
   */
  readonly suspended?: () => boolean;
  /**
   * 右クリックで選択を変えてよいか。`false` の間はメニューを開くだけにする。作図中に選択が
   * 変わると、作成中の形が消えてしまう。省略時は変える。
   */
  readonly promotes?: () => boolean;
  /**
   * 右クリックした点に当たる計測の線（近い順）。省略時は調べない。
   *
   * 線に当たったときは、下の地物を選択せず、地物の項目も出さない。線は地物より上に
   * 描かれているので、押したのは線のほうである。地物の項目を並べると、いま選択中の別の地物を消す
   * 事故になる。頂点と辺のハンドルは線より上に描かれているので、ハンドルに当たったときは
   * 呼ばない。
   */
  readonly probeSurveyLines?: (point: ScreenPoint) => readonly number[];
}

/**
 * 右クリックの後の選択を求める。
 *
 * - 地物の本体と辺の中点: その地物だけを選び、頂点の選択は全部外す。残すと、メニューの削除が、
 *   右クリックした
 *   地物でなく残った頂点に効く。
 * - 頂点: その地物を選び、頂点の選択を当たった 1 つに替える。
 * - 何も無い所: 変えない。
 */
export function promoteHitToSelection(
  current: SelectionState,
  hit: HitResult,
): SelectionState {
  switch (hit.kind) {
    case HIT_KIND.FeatureBody:
    case HIT_KIND.Edge:
      return withoutVertexSet(withActiveFeature(current, hit.featureId));
    case HIT_KIND.Vertex:
      return replaceVertices(
        withActiveFeature(current, hit.featureId),
        hit.featureId,
        new Set([hit.vertexId]),
      );
    case HIT_KIND.Empty:
      return current;
  }
}

/** {@link ContextMenuPort} を作る。メニューの状態は React の側が持つ。 */
export function createLiveContextMenuPort(
  deps: LiveContextMenuPortDeps,
): ContextMenuPort {
  return {
    request(point: ScreenPoint, hit: HitResult): void {
      if (deps.suspended?.() === true) return;
      // ハンドルは計測の線より上に描かれているので、ハンドルに当たったら線は調べない。
      const handleHit = hit.kind === HIT_KIND.Vertex || hit.kind === HIT_KIND.Edge;
      const surveyLineIds = handleHit ? [] : (deps.probeSurveyLines?.(point) ?? []);
      // 作図中と、計測の線に当たったときは、選択を変えない。
      if (
        hit.kind !== HIT_KIND.Empty &&
        surveyLineIds.length === 0 &&
        deps.promotes?.() !== false
      ) {
        deps.promoteHit(hit);
      }
      const { x, y } = deps.surfaceToClient(point);
      deps.open(
        surveyLineIds.length === 0
          ? { clientX: x, clientY: y, hit }
          : { clientX: x, clientY: y, hit, surveyLineIds },
      );
    },
  };
}
