// ディスパッチャが外の機能を呼ぶ口の型。テストでは偽の実装を渡す。

import type { Camera, ScreenPoint, Viewport } from '../../render';
import { EMPTY_HIT, type HitResult } from '../../domain/selection';

/** カメラの読み書き。`read` は呼んだ時点の値を返す。書くと、React を通さずに地図が描き直される。 */
export interface CameraPort {
  read(): { readonly camera: Camera; readonly viewport: Viewport };
  write(camera: Camera): void;
}

/** 当たり判定のポートである。画面座標を受け取り、当たり判定の結果を返す。 */
export interface HitTester {
  hitTest(point: ScreenPoint): HitResult;
}

/**
 * 編集モードの左ボタンの操作を、選択処理へ渡すインターフェース。start、move、end の順に呼ばれ、
 * 動かさないクリックでも `end` は必ず呼ばれる。
 */
export interface SelectionPort {
  /** 左ボタンを押した。ドラッグかどうかは、離したときに分かる。 */
  start(hit: HitResult, point: ScreenPoint, modifiers: PointerModifiers): void;
  /** 編集操作中のポインター移動である。現在の画面座標を渡す。 */
  move(point: ScreenPoint): void;
  /** 編集操作の終了である。`wasDrag` でドラッグとクリックを区別する。 */
  end(point: ScreenPoint, wasDrag: boolean): void;
  /** 操作の中断（pointercancel やモード切り替え）である。一時状態を破棄する。 */
  cancel(): void;
}

/**
 * 編集のドラッグの口。`begin` が true を返したときは、動いていなくても `release` か
 * `cancel` が必ず呼ばれる。
 */
export interface EditSessionPort {
  /** 左ボタンを押した。ハンドルなどを掴んでドラッグが始まったら true。選択だけなら false。 */
  begin(hit: HitResult, point: ScreenPoint, modifiers: PointerModifiers): boolean;
  /** 移動した。途中の形・エッジ滑り・吸着を更新する。 */
  update(point: ScreenPoint): void;
  /** 離した。`wasDrag` は、クリックでなくドラッグだったか。`begin` が true のときだけ呼ばれる。 */
  release(point: ScreenPoint, wasDrag: boolean): void;
  /** セッションの中断（キャンセルやモード切り替え）である。一時状態を破棄する。 */
  cancel(): void;
}

/** 地物追加のポートである（追加機能）。追加モードにおける指定位置での左ボタン操作を扱う。 */
export interface AddPort {
  /** 追加モードでの左ボタンの押下である（例: 頂点の配置）。 */
  press(point: ScreenPoint, hit: HitResult, modifiers: PointerModifiers): void;
}

/** 指定した画面座標で、メニューを開くよう求める口。 */
export interface ContextMenuPort {
  request(point: ScreenPoint, hit: HitResult): void;
}

/**
 * ポインターの捕捉に使う DOM インターフェース（`Element` の一部）。ディスパッチャが保持し、すべての
 * 終了経路で解放する。ツールの切り替えで要素が消える前に解放しないと、捕捉が残る。
 */
export interface PointerCaptureTarget {
  setPointerCapture(pointerId: number): void;
  releasePointerCapture(pointerId: number): void;
}

/** 押したときの修飾キー。 */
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

// --- 何もしない実装（使わない口に渡す） ---

/** いつも何にも当たらない。 */
export const EMPTY_HIT_TESTER: HitTester = {
  hitTest(): HitResult {
    return EMPTY_HIT;
  },
};

/** 何もしない選択ポートである。選択処理は別の箇所が所有する。 */
export const NOOP_SELECTION_PORT: SelectionPort = {
  start(): void {},
  move(): void {},
  end(): void {},
  cancel(): void {},
};

export const NOOP_ADD_PORT: AddPort = {
  press(): void {},
};

export const NOOP_CONTEXT_MENU_PORT: ContextMenuPort = {
  request(): void {},
};

// --- ツールの入力の層から、カメラの操作を渡す口 ---
// ツールの入力の層が地図を覆うと、ホイールと中ボタンが地図へ届かない。層の側でパンを作り直さず、
// 同じディスパッチャへ渡す。左ボタンはツールが使うので渡さない。

/** 座標はクライアント座標で受け、中で地図の座標に直す。 */
export interface MapCameraInput {
  /** ホイール。カーソルの位置を基準にズームする。 */
  wheel(clientX: number, clientY: number, deltaY: number, deltaMode: number): void;
  /** 左以外のボタンを押した。条件に合えばパンを始める。 */
  pointerDown(e: PointerEvent, clientX: number, clientY: number): void;
  /** 移動した。パンの途中なら更新する。 */
  pointerMove(e: PointerEvent, clientX: number, clientY: number): void;
  /** ポインターの解放である。そのポインターで操作していたパンを確定または破棄する。 */
  pointerUp(e: PointerEvent, clientX: number, clientY: number): void;
  /** ポインターのキャンセルである。このポインターに関するパンの一時状態を破棄する。 */
  pointerCancel(pointerId: number): void;
  /**
   * 左ボタンの操作を、途中からパンに替える。計測の層のように、クリックとドラッグを分ける層が、
   * しきい値を超えたときに呼ぶ。`e` は現在の移動イベント、座標は最初に押した位置（しきい値までの
   * 移動も反映される）。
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
