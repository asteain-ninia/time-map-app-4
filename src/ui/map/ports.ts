// U40: 依存先への境界ポート（アダプター）を定義する（教訓 5.33 / 5.34）。
//
// ディスパッチャーは他が所有する 4 つの機能に依存する。これらを型付きの小さなポートとしてここで
// 表現することで、具体的な依存関係の接続を待たずに独立してコンパイルおよびテストできる。
// また、層をまたぐ契約が偶然の構造的一致ではなく型によって固定される。
// アプリ全体の配線では各ポートに実体を接続し、テストでは偽の実装を接続する（受け入れ基準 8）。
//
// - CameraPort (U16/U17): 現在のカメラと表示領域を読み取り、新しいカメラを書き込む。
//   カメラの正本は U16 のストアにある。U40 はこのポートを通じて読み書きするだけで、
//   正本を保持しない（技術方針 2.5、受け入れ基準 7）。
// - HitTester (U17/U22): 画面上の点に当たった対象を解決する。
//   U40 はその結果を使うだけで、当たり判定の幾何計算を再実装しない（仕様の「やらないこと」）。
// - SelectionPort (U22): 編集モードにおける左ボタンの押下 → 移動 → 解放（選択、頂点ドラッグ、
//   ラバーバンド）の入り口である。U40 は一連の操作を転送するだけで、選択のロジックは U22 が
//   所有する。
// - ContextMenuPort と AddPort (U20 / 追加機能): 右ボタンのコンテキストメニュー要求と、
//   追加モードの左ボタン操作である。U40 は要求するだけにとどめ、実際の処理は各所有先が行う。

import type { Camera, ScreenPoint, Viewport } from '../../render';
import { EMPTY_HIT, type HitResult } from '../../domain/selection';

/**
 * カメラの読み書きポートである（U16 のストアと U17 の表示領域ソース）。
 * `read` は呼び出し時点の最新のカメラと表示領域を返すため、パン計算は常に最新の表示領域に対して
 * 行われる。`write` は新しいカメラの値を保存し、購読を通じて U16 から U17 の再描画を起動する。
 * パンの更新は React の再描画を経由しない（技術方針 2.3 / 受け入れ基準 7）。
 */
export interface CameraPort {
  read(): { readonly camera: Camera; readonly viewport: Viewport };
  write(camera: Camera): void;
}

/** 当たり判定のポートである（U17/U22）。画面座標を受け取り、当たり判定の結果を返す。 */
export interface HitTester {
  hitTest(point: ScreenPoint): HitResult;
}

/**
 * 編集モードでの左ボタン操作において U22 へ渡す各段階のインターフェースである。
 * `start` は当たり判定の結果を渡し、U22 が選択、頂点ドラッグ、ラバーバンドのどれかを選ぶ。
 * `move` は世界座標での現在のドラッグ量を渡し、`end` は操作を終了する。
 * U40 は start→move→end の順序が正しく守られることと、移動を伴わないクリックであっても `end` が必ず
 * 実行されることを保証する（教訓 5.8）。これにより、U22 の押下→移動→解放の流れがパン処理と整合する
 * （受け入れ基準 4 / 5）。
 */
export interface SelectionPort {
  /** 編集モードでの当たり判定結果に対する左ボタンの押下である。`isDrag` は解放時に確定する。 */
  start(hit: HitResult, point: ScreenPoint, modifiers: PointerModifiers): void;
  /** 編集操作中のポインター移動である。現在の画面座標を渡す。 */
  move(point: ScreenPoint): void;
  /** 編集操作の終了である。`wasDrag` でドラッグとクリックを区別する。 */
  end(point: ScreenPoint, wasDrag: boolean): void;
  /** 操作の中断（pointercancel やモード切り替え）である。一時状態を破棄する。 */
  cancel(): void;
}

/**
 * 編集セッションのポートである（U24）。編集モードでのハンドルドラッグ（頂点移動、辺への頂点追加、
 * 地物移動）において、押下→移動→解放の完了トリガーを担う。
 * これは仕様の受け入れ基準 9 および教訓 5.7 が求める「UI からの呼び出しで確定が実際に走る」ための
 * 接続である。ディスパッチャーがこの 3 つの呼び出しで U24 のドラッグセッションを駆動することで、
 * 確定時の整合性チェック（`confirmRelease` → U13）がドメインのバレルからだけでなく、
 * 実際のポインター入力からも実行される（教訓 5.7「ロジックがあっても UI から呼ばれず機能しない
 * 状態を作らない」）。
 *
 * ディスパッチャーはジェスチャーの順序を制御するだけにとどめ、ドラッグとクリックのどちらでも
 * `release` が必ず実行されることを保証する（教訓 5.8 / 5.2）。
 * ドメイン側の詳細は、このポートの裏にあるアダプターが担当する。
 * `begin` で当たり判定結果から U24 の {@link DragSession} を構築し（`beginDrag`）、
 * `update` で一時プレビューを更新する（`updateDrag` とエッジ滑り・吸着の軽量処理）。
 * `release` ではスナップショットを組み立てて U24 の `confirmRelease`（完了トリガー）を呼び出し、
 * `cancel` では一時状態を破棄する（`discardDrag`）。`begin` が false を返した場合（ハンドル
 * ドラッグではなく通常の選択だった場合）、ディスパッチャーは操作を U22 のみに委ねる。
 */
export interface EditSessionPort {
  /**
   * 編集モードでの当たり判定結果に対する左ボタンの押下である。
   * この押下で U24 のハンドルドラッグのセッションが開始された場合（頂点、辺、
   * 地物移動のハンドルに当たった場合）に限り true を返し、対応する `release` で完了トリガーを
   * 実行する必要がある。通常の選択押下（U22 のみで、確定する編集セッションが無い場合）は false を
   * 返す。
   */
  begin(hit: HitResult, point: ScreenPoint, modifiers: PointerModifiers): boolean;
  /**
   * 実行中の編集セッションにおけるポインター移動である。一時プレビュー、エッジ滑り、
   * 吸着を更新する。
   */
  update(point: ScreenPoint): void;
  /**
   * 編集セッションの終了時に完了トリガー（U24 の `confirmRelease` → U13）を実行する。
   * `wasDrag` で実際のドラッグとクリックを区別し、何もしない操作を防ぐ保護（教訓 5.24）を
   * 機能させる。`begin` が true を返した場合にのみ呼ばれる。
   */
  release(point: ScreenPoint, wasDrag: boolean): void;
  /** セッションの中断（キャンセルやモード切り替え）である。一時状態を破棄する（教訓 5.2）。 */
  cancel(): void;
}

/** 地物追加のポートである（追加機能）。追加モードにおける指定位置での左ボタン操作を扱う。 */
export interface AddPort {
  /** 追加モードでの左ボタンの押下である（例: 頂点の配置）。 */
  press(point: ScreenPoint, hit: HitResult, modifiers: PointerModifiers): void;
}

/**
 * コンテキストメニューのポートである（U20）。当たり判定結果に対し、指定した画面座標でメニュー表示を
 * 要求する。
 */
export interface ContextMenuPort {
  request(point: ScreenPoint, hit: HitResult): void;
}

/**
 * パン操作に必要な最小限の DOM ポインターキャプチャ機能である（ディスパッチャーが触れる `Element`
 * の一部）。押下ごとに渡すことで、ディスパッチャーはパン開始時にポインターをキャプチャし、
 * 解放・キャンセル・モード変更による中断のすべての終了経路で確実に解放できる。
 * これにより、キャプチャの生存期間を一時状態の破棄規則（教訓 5.2 全経路破棄）と対称に保つ。
 *
 * BUGHUNT2 の原因: ツールオーバーレイの入力ブリッジ経由で始めた中ボタンパンは、
 * ブリッジ要素上でポインターをキャプチャする。パン中にツールやモードを切り替えるとパンの一時状態は
 * 中断される（`onModeChange` → `abortAll`）が、以前は DOM のキャプチャが残ったままだった。
 * 切り替えでブリッジ要素がアンマウントされると、後続の `pointerup` の送り先がなくなり、
 * 要素削除に伴うブラウザーの暗黙の解放に依存していた。現在はディスパッチャーが解放を担い、
 * パンの記録にこのハンドルを保持して、要素がアンマウントされる前にすべての終了経路で
 * `releasePointerCapture` を呼ぶ。そのためキャプチャが未解放のまま残らない。
 */
export interface PointerCaptureTarget {
  setPointerCapture(pointerId: number): void;
  releasePointerCapture(pointerId: number): void;
}

/** 押下時に伴う修飾キーの状態である。Shift は U22 の選択切り替えや追加に使われる。 */
export interface PointerModifiers {
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}

export const NO_MODIFIERS: PointerModifiers = {
  shift: false,
  ctrl: false,
  alt: false,
  meta: false,
};

// --- パンとズームのみの構成向けの中立ポート (HB-1) --------------------------
//
// 構成ルートは、レンダラーのカメラに接続された {@link PointerDispatcher} を通じて、
// 実際のパンおよびホイールズームを駆動する。編集・追加モードでの選択、追加、
// コンテキストメニューは、地図の上にあるそれぞれの入力コントローラー（AddToolController /
// KnifeToolController）とオーバーレイが所有する（教訓 5.14）。
// したがって、パンとズーム用のディスパッチャーでは CameraPort だけに実体を接続すればよく、
// ほかのポートは何もしない実装で足りる。配線側とテスト側が空の関数を個別に書き直さず 1 つの共通
// 実装を共有できるよう、単一の真実源としてここに公開する（教訓 5.30 過少共有の戒め）。

/** 常に空の結果を返す当たり判定ポートである。パンとズームでは地物への当たり判定を必要としない。 */
export const EMPTY_HIT_TESTER: HitTester = {
  hitTest(): HitResult {
    return EMPTY_HIT;
  },
};

/** 何もしない選択ポートである。選択処理は別の箇所が所有する（教訓 5.14）。 */
export const NOOP_SELECTION_PORT: SelectionPort = {
  start(): void {},
  move(): void {},
  end(): void {},
  cancel(): void {},
};

/** 何もしない追加ポートである。追加操作の入力は AddToolController が所有する。 */
export const NOOP_ADD_PORT: AddPort = {
  press(): void {},
};

/**
 * 何もしないコンテキストメニューポートである。ここにはまだコンテキストメニューを接続していない。
 */
export const NOOP_CONTEXT_MENU_PORT: ContextMenuPort = {
  request(): void {},
};

// --- ツールオーバーレイからカメラへの転送ポート (bughunt: 追加/ナイフ描画中のパン/ズーム) ---
//
// このポートが解決する問題: 追加および分割ツールの描画フェーズでは、ツールコントローラーが地図の
// 上の兄弟要素として全面を覆う入力ブリッジをマウントする（教訓 5.14）。
// このブリッジが頂点配置のためにポインターとホイールのイベントを捕捉するため、
// イベントが背面の兄弟要素である map-input-layer に付いた {@link PointerDispatcher} の DOM
// リスナーへ届かなくなる。その結果、描画中は中ボタンパンとホイールズームが動作しなくなっていた。
// 一方で、オーバーレイなしでディスパッチャーを直接呼ぶ単体テストは成功していた。
//
// 教訓 5.7「ロジックがあっても UI から呼ばれず機能しない状態を作らない」と教訓 5.29 単一真実源に
// 基づく方針: オーバーレイ側にパンやズームを再実装すると、動作がずれうる第 2 のカメラ入力経路が
// 生まれる。そのため、ツールブリッジはカメラ操作に関するイベントだけをこのポート経由で同じ
// ディスパッチャーへ転送する。このポートはクライアント座標を受け取り、ディスパッチャー自身の
// リスナーと同じ矩形を使ってサーフェス座標へ変換する。これによりコントローラー側は座標計算を
// 持たずに済み、両経路が 1 つの変換を共有して乖離しない。
//
// 左ボタンの操作（頂点配置や分断線の入力）は引き続きツール側が所有する。
// 転送するのはホイール（全モードでズーム）と左ボタン以外のポインター操作（中ボタン
// パン）だけであるため、転送がツール本来の左ボタン入力を奪うことはない。

/**
 * ツールオーバーレイの入力ブリッジから、カメラ操作に関係する生の DOM イベントを
 * {@link PointerDispatcher} へ転送するポートである。座標はクライアント座標で受け取り、
 * ポート内部でサーフェス座標へ変換する。ホイールはすべてのモードでズームを行い、
 * ポインター系のメソッドは追加・分割ツールの描画中に中ボタンパンを駆動する。
 * 左ボタン以外のどのボタンが実際にパンするかは、ディスパッチャーのモード×ボタンの表が判定する。
 * 左ボタンの入力はここを通らない。ツールコントローラーが所有するためである（受け入れ基準: 転送が
 * ツールの入力を奪わない）。
 */
export interface MapCameraInput {
  /**
   * 指定したクライアント座標でのホイール操作である。カーソル位置を基準にズームする（全モード）。
   */
  wheel(clientX: number, clientY: number, deltaY: number, deltaMode: number): void;
  /**
   * 指定したクライアント座標での左ボタン以外のポインター押下である。条件を満たせばパンを開始する。
   */
  pointerDown(e: PointerEvent, clientX: number, clientY: number): void;
  /** ポインター移動である（押下中のボタンは `buttons` で渡す）。パンが進行中であれば更新する。 */
  pointerMove(e: PointerEvent, clientX: number, clientY: number): void;
  /** ポインターの解放である。そのポインターで操作していたパンを確定または破棄する。 */
  pointerUp(e: PointerEvent, clientX: number, clientY: number): void;
  /** ポインターのキャンセルである。このポインターに関するパンの一時状態を破棄する。 */
  pointerCancel(pointerId: number): void;
  /**
   * survey F1: 進行中の左ボタン操作をディスパッチャーのパン機構へ委譲する。
   * ブリッジ側に第 2 のカメラ操作経路を作らず、単一のパン実装を使う（教訓 5.29）。
   * 移動量のしきい値でクリックとパンを区別するブリッジ（測量レイヤーなど、クリックで測量し
   * ドラッグでパンするもの）は、しきい値を超えた瞬間にこのメソッドを呼ぶ。
   * 引数には現在の移動イベント `e`（その pointerId がパンを識別する）と、元の押下位置のクライアント
   * 座標を渡す。パンは押下位置を基準にするため、しきい値を超えるまでの移動分も次の移動で反映され、
   * 不感帯による跳びが起きない。実装側は押下イベントを中ボタンとして扱い直すことで、
   * ディスパッチャーの PAN_BUTTONS 表がすべてのモードでパンへ振り分けるようにし、
   * キャプチャ対象としてブリッジ要素を渡す。解放処理はディスパッチャーがすべての終了経路で担う。
   * その後の移動と解放は通常の pointerMove / pointerUp の転送経路を流れる。
   * 任意メソッドであり、左ボタンのパンにヒステリシス（しきい値判定）を持つブリッジだけが実装する。
   * 分割ツールや追加ツールのブリッジは左ボタンを単独で所有するため不要であり、
   * 未定義の場合は委譲しない。
   */
  beginPan?(e: PointerEvent, pressClientX: number, pressClientY: number): void;
}

/** 何もしないカメラ入力ポートである。マウント前や、レンダラーを使わないテストで使用する。 */
export const NOOP_MAP_CAMERA_INPUT: MapCameraInput = {
  wheel(): void {},
  pointerDown(): void {},
  pointerMove(): void {},
  pointerUp(): void {},
  pointerCancel(): void {},
  beginPan(): void {},
};
