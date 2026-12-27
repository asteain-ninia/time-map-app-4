// UI 層（U40 の結線）における、実際の右クリック用コンテキストメニューポートである（FR-96）。
//
// 背景: bughunt2 で、FR-96 の右クリックメニューが何もしないポートに接続されており、
// 実アプリで右クリックしても何も表示されない不具合が見つかった。
// U40 のディスパッチャはすべての右ボタン押下を `contextMenu` ポートへ送る（dispatch.ts の「Right
// button is always a context-menu request, never a pan」）。
// しかしコンポジションルートがそのポートに `request(){}` を持つ {@link NOOP_CONTEXT_MENU_PORT} を
// 渡していたため、右クリックの経路が行き止まりになっていた。
// U20 の {@link ContextMenu} コンポーネントと {@link CommandRegistry} の経路は存在し単体テストも
// 通っていたが、実際のポインタ入力から呼ばれていなかった（教訓 5.7「ロジックがあっても UI から
// 呼ばれず機能しない状態を作らない」）。
//
// このモジュールは欠けていた結線を実装した具体的な {@link ContextMenuPort} である。
// 右ボタンが押されると、次の 2 つを行う。
//
// - 当たった地物を、左クリックと同じ選択更新経路で実際の選択状態へ反映する。
//   これにより、削除などのメニューコマンドが右クリックした地物を対象にする（教訓 5.11）。
// - React の状態に接続したコールバックを通じて、カーソル位置に {@link ContextMenu} を開く。
//   既存のコマンド ID メニュー機構（レジストリと権限検査）を再利用し、メニューの描画・配置・
//   コマンド本体は再実装しない（単一真実源、教訓 5.13 / 5.29）。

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

/**
 * コンテキストメニューを開く要求が React マウントへ渡す内容。
 * メニューの配置先（表示領域の client px。{@link ContextMenu} が `position: fixed` を使用する）と、
 * 発生元になった当たり判定の結果を保持する。これによりメニューは当たった地物を対象にできる。
 * 当たり判定はディスパッチャの当たり判定器が事前に解決しており、描画内容と判定結果が一致する
 * （単一の真実源、教訓 5.29）。
 */
export interface ContextMenuRequest {
  /** メニューの表示位置（表示領域の client px、`position: fixed` 用）。 */
  readonly clientX: number;
  readonly clientY: number;
  /** 右クリックの当たり判定結果（地物本体 / 辺の中点 / 頂点 / 空白）。 */
  readonly hit: HitResult;
  /**
   * 右クリックした場所にある測量の線の ID を近い順に並べた配列（増分 8C / 設計書 §E.1 V15）。
   *
   * 地図からの要求にだけ設定される（{@link LiveContextMenuPortDeps.probeSurveyLines}）。
   * 一覧の行の右クリックなど地図の外から開く要求には付かないため、行の下に線が描かれていても「この
   * 線を消す」は表示されない。省略または空配列の場合は当たっていないことを意味する。
   */
  readonly surveyLineIds?: readonly number[] | undefined;
  /**
   * メニューを閉じたとき、開く前にフォーカスがあった部品へフォーカスを戻すかどうか。
   * 一覧の行など、地図の外の部品からキーボードで開いた要求だけ `true` にする。
   * 地図の右クリックでは省略して戻さない。開く前のフォーカスがオプションバーの入力欄など地図の外に
   * 残っていると、閉じたあとにそこへ戻ってしまい、地図にフォーカスがあるときだけ効くキー操作（`U`
   * での計測など）が届かなくなるためである。地図をクリックした場合、フォーカスはどこにも無い状態が
   * 正しい。
   */
  readonly returnFocusToOpener?: boolean | undefined;
}

/**
 * コンテキストメニューポートがコンポジションルートから受け取る依存。
 * 古い値を参照しないよう、すべて要求ごとに最新の状態を読み取る（教訓 5.6）。
 */
export interface LiveContextMenuPortDeps {
  /**
   * ディスパッチャが扱うサーフェス相対の画面座標を、`position: fixed` のメニュー用に表示領域の
   * client px へ変換する。ディスパッチャの `toSurface` と同じ要素の矩形を使うことで、
   * 別の変換を持たずにカーソルの真下へ正確にメニューを開く（教訓 5.29）。
   */
  readonly surfaceToClient: (point: ScreenPoint) => { x: number; y: number };
  /**
   * 右クリックした地物を現在の選択状態へ反映し、メニューから選んだコマンドがその地物に
   * 作用するようにする（教訓 5.11）。地物本体・辺の中点・頂点に当たった場合はその地物を選択する。
   * 空白に当たった場合は現在の選択を変更しない。空白の右クリックでは表示系の項目だけを提示し、
   * 既存の選択を黙って解除しないためである。
   */
  readonly promoteHit: (hit: HitResult) => void;
  /**
   * React 側でメニューを開くコールバック。解決済みの client px の表示位置と当たり判定結果を受け
   * 取る。マウント側で設定されるまでは何もしない。
   */
  readonly open: (request: ContextMenuRequest) => void;
  /**
   * 右クリックメニューを現在停止しているかどうかを返す（段階7 優先規則）。
   * 省略時は常に停止していないと扱う。`true` を返したときは要求を完全に破棄し、
   * `promoteHit` も `open` も実行しない。これにより、停止中に右クリックしても、
   * 競合する編集メニューが開かず、選択状態が勝手に変わることもない（教訓 5.2 / 5.13。
   * 作成中の形の取り消しは Esc キーが担う）。App ではモーダル表示中だけ停止する。
   * ツールが作成中の形を持つ間はメニューを開き、選択の昇格だけを止める。
   */
  readonly suspended?: () => boolean;
  /**
   * 選択の昇格を許可するかどうか（増分 5 の手直し A1）。省略時は従来どおり常に昇格する。
   *
   * `false` を返すあいだ、右クリックはメニューを開くだけで選択を変更しない。
   * 作図中（ツールが作成中の形を保持している状態）に右クリックして選択が背後の地物へ切り替わると、
   * 選択を監視していた追加ツールが作成中の形を黙って破棄し、視点まで移動させてしまう。
   * これは実データで再現した重症度 4 の不具合である。メニュー自体は開ける必要があるため（設計書
   * §I.3 の原則①）、止めるのは昇格だけにする。
   */
  readonly promotes?: () => boolean;
  /**
   * 右クリックした点に当たる測量の線を近い順に返す（増分 8C / 設計書 §E.1 V15）。
   * 省略時は従来どおり測量の線を確認しない。
   *
   * 当たった線があれば要求に `surveyLineIds` として載せ、地物の昇格は行わない。
   * 測量の線は地物より上に描画されており、利用者がクリックした対象は線だからである。
   * もし昇格すると、線を削除するつもりの右クリックで下の地物が選択されてしまい、
   * 「測っている間は地物を選べません」という仕様とも矛盾する。
   *
   * 線に当たったときのメニューには地物の項目を表示しない（増分 8C の手直し / 反証 #1。
   * `MapContextMenu` の `open` が地物のモデルを構築しない）。
   * 昇格しないまま地物の項目を並べると、項目がクリックしていない選択中の別地物を対象にしてしまい、
   * 線から数 px 離れた地物を操作したつもりで別の地物を削除したり終了させたりする事故になる。
   *
   * 頂点や辺のハンドルは測量の線より上に描画されているため、ハンドルに当たったときはこの関数を
   * 呼ばない。
   */
  readonly probeSurveyLines?: (point: ScreenPoint) => readonly number[];
}

/**
 * 現在の選択状態と当たり判定結果から、右クリックの昇格によって得られる選択状態を算出する。
 * 左クリックと同じ規則を適用する（単一の選択書き込み経路、教訓 5.11 / 5.29）。
 *
 * - 地物本体に当たった場合は、その地物を唯一のアクティブ地物にし、頂点選択をすべて解除する。
 *   U22 のリデューサーにおける本体分岐（reducer.ts の `withoutVertexSet(withActiveFeature(...))`）
 *   と同じ動作である。以前の右クリック経路ではアクティブ地物だけを設定していたため、
 *   直前の矩形選択で残った別の地物の頂点集合が消えず、直後の削除が右クリックした
 *   本体ではなくそれらの頂点を対象にしてしまう不具合があった（bughunt5 HOLE-2 のデグレード。
 *   左クリック側ではすでに解除していたため、非対称を修正した）。
 * - 辺の中点に当たった場合も、地物本体と同じ結果にする。右クリックした場所は選択中の頂点ではないので、
 *   頂点の選択を残すと、関係のない頂点の削除がメニューに出てしまう。左クリックは頂点を追加する操作の
 *   始まりなので選択を変えない（reducer.ts の Edge の枝）。
 * - 頂点に当たった場合は、その地物をアクティブ地物にし、頂点集合を当たった 1 頂点だけに置き換える。
 *   従来どおりの動作を、同じ U22 のビルダー（setActiveFeature と replaceVertexSelection）で
 *   組み立てている。
 * - 空白に当たった場合は、現在の選択状態をそのまま返す。
 *   呼び出し側は空白では昇格を行わないため、右クリックしても既存の選択が保たれる。
 *
 * ストアにアクセスしない純粋関数であり、呼び出し側が結果を `restoreSelection` で書き込む。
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

/**
 * 右ボタン押下時にディスパッチャが呼び出す実際の {@link ContextMenuPort} を生成する。
 * ディスパッチャからサーフェス座標と当たり判定結果を受け取り、座標を client px に変換して当たった
 * 地物を選択状態へ反映したあと、メニューを開く。メニューの状態は保持せず、React マウント側で
 * 管理する（技術方針 2.3 により、実際にメニューが開くまで入力経路で React の再描画を
 * 発生させない）。
 */
export function createLiveContextMenuPort(
  deps: LiveContextMenuPortDeps,
): ContextMenuPort {
  return {
    request(point: ScreenPoint, hit: HitResult): void {
      // 段階7 優先規則: 停止している（App ではモーダル表示中の）あいだは要求を完全に破棄し、
      // `promoteHit` と `open` の両方をスキップする。メニューを開かず選択状態も変えないことで、
      // 進行中のセッションが前提とする選択状態との不整合が起きるのを防ぐ（教訓 5.2 / 5.6）。
      if (deps.suspended?.() === true) return;
      // 測量の線に当たったかを確認する（増分 8C）。当たっていれば、その線がクリック対象になる。
      //
      // 頂点や辺のハンドルは測量の線より上に描画されているため（`ui/add/host-ports.ts` の重ね順）、
      // ハンドルに当たったときは線を調べない。ハンドルの当たり判定はハンドルが
      // 描画されているときにしか結果を返さないため（`mount/hit-test.ts` の `handlesDrawn`）、
      // 非表示のハンドルが線より優先されることはない。
      const handleHit = hit.kind === HIT_KIND.Vertex || hit.kind === HIT_KIND.Edge;
      const surveyLineIds = handleHit ? [] : (deps.probeSurveyLines?.(point) ?? []);
      // 最初に当たった地物を選択状態へ反映し、削除などのメニューコマンドが右クリックした地物を
      // 対象にするようにする。左クリックと同じ単一の選択書き込み経路を使う（教訓 5.11）。
      // 空白をクリックしたときは現在の選択を維持する。
      //
      // 作成中の形を保持しているあいだは昇格を行わない（増分 5 の手直し A1）。
      // メニューは開くが選択は変更しないため、作図中の右クリックで作成中の形が破棄されない。
      //
      // 測量の線に当たったときも昇格を行わない（増分 8C。`probeSurveyLines` の注記を参照）。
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
