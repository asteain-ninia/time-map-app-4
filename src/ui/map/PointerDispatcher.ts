// 地図のポインターとホイールの入力を振り分ける（FR-09）。
//
// - 振り分け先は {@link decideDispatch} が決める。パンは {@link panCameraTo}、ズームは
//   `zoomStepAtCursor` で
//   計算し、結果を CameraPort へ書く。
// - 操作は `pointerId` ごとに追い、解放・中断・モード変更のどの経路でも一時状態を捨てる（教訓
//   5.2・5.8）。
// - 動かさずに離したクリックではカメラを動かさない。

import {
  decideDispatch,
  exceedsDragThreshold,
  pointerButtonFromCode,
  DISPATCH_TARGET,
  POINTER_BUTTON,
  type DispatchTarget,
  type LeftPanRule,
  type PointerButton,
} from './dispatch';
import { panCameraTo, type PanReference } from './pan';
import type {
  AddPort,
  CameraPort,
  ContextMenuPort,
  EditSessionPort,
  HitTester,
  PointerCaptureTarget,
  PointerModifiers,
  SelectionPort,
} from './ports';
import { zoomStepAtCursor, type Camera, type ScreenPoint, type ZoomRange } from '../../render';
import type { EditMode } from '../state/session';

/** DOM に依存しない形にしたポインター入力（DOM 無しで単体テストできるようにする）。 */
export interface NormalizedPointer {
  /** 複数ポインターを追跡するための安定した識別子（受け入れ基準 3 末項）。 */
  readonly pointerId: number;
  /** 地図表面を基準とした画面座標（CSS px）。 */
  readonly x: number;
  readonly y: number;
  /** 状態が変化したボタン（押下・解放時）。移動時は押されているボタン。 */
  readonly button: PointerButton;
  readonly modifiers: PointerModifiers;
  /**
   * 押されているボタンのビット集合（`PointerEvent.buttons`）。
   * {@link PointerDispatcher.lostRelease} が使う。省略は不明。
   */
  readonly heldButtons?: number;
  /**
   * この押下状態を保持しているボタンのビット。省略時は {@link button} の値を使う。計測の左
   * ドラッグは中ボタンとして渡るので、実際に押されたボタンをここで指定する。
   */
  readonly pressMask?: number;
}

/** ホイールの入力。`deltaY` は負が拡大、正が縮小。行・ページ単位の量はピクセルに直してから使う。 */
export interface NormalizedWheel {
  readonly x: number;
  readonly y: number;
  readonly deltaY: number;
  /** 0: ピクセル、1: 行、2: ページ。省略時は 0。 */
  readonly deltaMode?: number;
}

/** 行 1 つ・ページ 1 つ分の、おおよその CSS px。 */
const WHEEL_LINE_PX = 16;
const WHEEL_PAGE_PX = 800;

/**
 * `WHEEL_ZOOM_FACTOR` 1 回分に当たる移動量（CSS px）。ふつうのマウスのホイールは 1 目盛りで約
 * 100px を送る。
 */
const WHEEL_NOTCH_PX = 100;

/**
 * 1 回のイベントで適用する目盛りの上限。極端な `deltaY` で倍率が無限大や 0 になり、拡大が縮小へ
 * 反転するのを防ぐ。50 あれば、1 倍から 50 倍までを 1 回で変更できる。
 */
const WHEEL_MAX_NOTCHES = 50;

export interface PointerDispatcherOptions {
  /** モードは変わるので、イベントごとに読む。 */
  readonly getMode: () => EditMode;
  readonly camera: CameraPort;
  readonly hitTester: HitTester;
  readonly selection: SelectionPort;
  /** ハンドルのドラッグの処理。省略すると、編集モードの左ボタンは選択だけをする。 */
  readonly editSession?: EditSessionPort;
  readonly add: AddPort;
  readonly contextMenu: ContextMenuPort;
  /** 編集モードの左ボタンで地図を動かす条件。押下ごとに読む。省略時は動かさない。 */
  readonly getLeftPan?: () => LeftPanRule;
  /** ズーム倍率の範囲。省略時は FR-10 の既定値。 */
  readonly zoomRange?: ZoomRange;
  /**
   * 現在のズーム倍率の範囲。設定の変更と全体表示の下限が反映されるよう、ホイール操作のたびに
   * 取得する。{@link zoomRange} より優先し、`undefined` ならそちらを使う。
   */
  readonly getZoomRange?: () => ZoomRange | undefined;
  /**
   * ホイール操作が発生したことを、倍率を更新する前に通知する（上限・下限でさらに回されたときの
   * 断りの表示に使う）。
   */
  readonly onWheelZoom?: (direction: 'in' | 'out', zoomBefore: number, range: ZoomRange) => void;
}

/** 追跡中のポインターが実行している操作列の種類（単一の振り分け先、受け入れ基準 5）。 */
type ActiveKind =
  | typeof DISPATCH_TARGET.Pan
  | typeof DISPATCH_TARGET.SelectEdit
  | typeof DISPATCH_TARGET.Add;

/** ポインターごとの一時記録。終了・中断の全経路で破棄する。 */
interface ActivePointer {
  readonly kind: ActiveKind;
  readonly button: PointerButton;
  /** この押下を保っているボタンのビット集合。 */
  readonly pressMask: number;
  /** 押下開始時の画面座標（px）。クリックとドラッグの判定、およびパンの基準点として使う。 */
  readonly originX: number;
  readonly originY: number;
  /**
   * パンの起点（Pan のときだけ）。途中でカメラが外から変わったら差し替える
   * （{@link PointerDispatcher.writePan}）。
   */
  panRef: PanReference | null;
  /** このパンで最後に書き込んだ（または押下時の）カメラ。外部からの変更を検出するために使う。 */
  panCamera: Camera | null;
  /** このパンで最後にカメラへ反映したポインター位置。基準点を差し替える際の新しい起点になる。 */
  panPoint: ScreenPoint | null;
  /**
   * ポインターを捕捉した要素。ツールの切り替えで要素が消えることがあるので、終了するすべての経路で
   * 解放する（教訓 5.2）。
   */
  readonly captureTarget: PointerCaptureTarget | null;
  /** 押下のときの修飾キー。解放のときには読み直さない。 */
  readonly modifiers: PointerModifiers;
  /** 移動量がドラッグ判定のしきい値を超えたかどうか。 */
  dragged: boolean;
  /** ハンドルのドラッグを始めたか。true なら、解放のときに確定の処理を必ず呼ぶ（教訓 5.7）。 */
  editing: boolean;
}

/**
 * ホイール 1 目盛りの倍率。キーボードのズームも、この倍率を何回分かで決める
 * （keyboard-zoom.ts）。
 */
export const WHEEL_ZOOM_FACTOR = 1.1;

export class PointerDispatcher {
  private readonly opts: PointerDispatcherOptions;
  /** 同時押下が衝突しないよう、pointerId をキーに管理する追跡中のポインター。 */
  private readonly active = new Map<number, ActivePointer>();

  constructor(opts: PointerDispatcherOptions) {
    this.opts = opts;
  }

  /** いずれかのポインターが現在パン操作を実行中かどうか（テストおよび計測用）。 */
  get isPanning(): boolean {
    for (const p of this.active.values()) {
      if (p.kind === DISPATCH_TARGET.Pan) return true;
    }
    return false;
  }

  /**
   * 頂点・辺・面を掴んでいるか（押下から解放まで）。`mount/input.ts` が、押下時の年を維持するのに
   * 使う。辺の中点は動かさずに離しても頂点が増えるので、動き出すのを待たずに true にする。
   */
  get holdsEditPress(): boolean {
    for (const p of this.active.values()) {
      if (p.kind === DISPATCH_TARGET.SelectEdit && p.editing) return true;
    }
    return false;
  }

  /** 指定したポインターが、頂点・辺・面を掴んでいるか。 */
  holdsEditPressOf(pointerId: number): boolean {
    const rec = this.active.get(pointerId);
    return rec !== undefined && rec.kind === DISPATCH_TARGET.SelectEdit && rec.editing;
  }

  /** 指定したポインターの押下が追跡中かどうか。 */
  isTracking(pointerId: number): boolean {
    return this.active.has(pointerId);
  }

  /**
   * ボタンの解放を取りこぼしたか。別の窓で離すと `pointerup` が届かないので、押しているはずの
   * ボタンが `buttons` に無いことで見つける。後の始末は呼び出し側が決める。
   */
  lostRelease(p: NormalizedPointer): boolean {
    if (p.heldButtons === undefined) return false;
    const rec = this.active.get(p.pointerId);
    return rec !== undefined && (p.heldButtons & rec.pressMask) === 0;
  }

  /** 現在追跡中のポインター数（受け入れ基準 6 のリーク確認用）。 */
  get activeCount(): number {
    return this.active.size;
  }

  /** 選択か編集の操作が進行中か。 */
  private hasActiveSelectEdit(): boolean {
    for (const p of this.active.values()) {
      if (p.kind === DISPATCH_TARGET.SelectEdit) return true;
    }
    return false;
  }

  /**
   * 押下を処理する。右ボタンはメニューへ渡すだけで、追跡しない。`captureTarget` は、
   * 要素の外へ出ても追えるようにポインターを捕捉する要素。
   */
  pointerDown(p: NormalizedPointer, captureTarget?: PointerCaptureTarget): DispatchTarget {
    const mode = this.opts.getMode();
    const point: ScreenPoint = { x: p.x, y: p.y };
    const hit = this.opts.hitTester.hitTest(point);
    const leftPan = this.opts.getLeftPan?.();
    const target = decideDispatch({
      mode,
      button: p.button,
      hit,
      ...(leftPan !== undefined ? { leftPan } : {}),
    });

    switch (target) {
      case DISPATCH_TARGET.Pan: {
        const { camera, viewport } = this.opts.camera.read();
        // 解放できるように、捕捉した要素を記録に持つ。
        const captured = captureTarget ?? null;
        captured?.setPointerCapture(p.pointerId);
        this.active.set(p.pointerId, {
          kind: DISPATCH_TARGET.Pan,
          button: p.button,
          pressMask: p.pressMask ?? pressMaskOf(p.button),
          originX: p.x,
          originY: p.y,
          panRef: { camera, viewport, origin: point },
          panCamera: camera,
          panPoint: point,
          captureTarget: captured,
          dragged: false,
          editing: false,
          modifiers: p.modifiers,
        });
        break;
      }
      case DISPATCH_TARGET.SelectEdit: {
        // 選択と編集は一時状態を 1 つしか持たないので、進行中の 2 つ目の押下は無視する。受け
        // 付けると、1 つ目の状態を上書きし、違う操作が確定するか破棄される。パンはポインターごとに
        // 独立なので、並行して動作できる。
        if (this.hasActiveSelectEdit()) {
          return DISPATCH_TARGET.Ignore;
        }
        this.opts.selection.start(hit, point, p.modifiers);
        // `begin` が true を返すのは、解放のときに確定の処理が要るドラッグが始まったときだけ。
        const editing =
          this.opts.editSession !== undefined &&
          this.opts.editSession.begin(hit, point, p.modifiers);
        // `begin` が例外を投げても捕捉だけが残らないよう、成功してから捕捉する。
        const captured = captureTarget ?? null;
        capturePointer(captured, p.pointerId);
        this.active.set(p.pointerId, {
          kind: DISPATCH_TARGET.SelectEdit,
          button: p.button,
          pressMask: p.pressMask ?? pressMaskOf(p.button),
          originX: p.x,
          originY: p.y,
          panRef: null,
          panCamera: null,
          panPoint: null,
          captureTarget: captured,
          dragged: false,
          editing,
          modifiers: p.modifiers,
        });
        break;
      }
      case DISPATCH_TARGET.Add: {
        // 追加は押下のときに実行する。後の移動と解放のために、ポインターは追跡しておく。
        this.active.set(p.pointerId, {
          kind: DISPATCH_TARGET.Add,
          button: p.button,
          pressMask: p.pressMask ?? pressMaskOf(p.button),
          originX: p.x,
          originY: p.y,
          modifiers: p.modifiers,
          panRef: null,
          panCamera: null,
          panPoint: null,
          captureTarget: null,
          dragged: false,
          editing: false,
        });
        this.opts.add.press(point, hit, p.modifiers);
        break;
      }
      case DISPATCH_TARGET.ContextMenu:
        this.opts.contextMenu.request(point, hit);
        break;
      case DISPATCH_TARGET.Ignore:
        break;
    }
    return target;
  }

  /**
   * 移動を処理する。押していないポインターは無視する。しきい値を超えたら、クリックからドラッグへ
   * 変わる。
   */
  pointerMove(p: NormalizedPointer): void {
    const rec = this.active.get(p.pointerId);
    if (rec === undefined) return;

    if (!rec.dragged && exceedsDragThreshold(rec.originX, rec.originY, p.x, p.y)) {
      rec.dragged = true;
    }

    const point: ScreenPoint = { x: p.x, y: p.y };
    if (rec.kind === DISPATCH_TARGET.Pan) {
      // しきい値を超えるまではカメラを動かさない。
      if (rec.dragged) this.writePan(rec, point);
    } else if (rec.kind === DISPATCH_TARGET.SelectEdit) {
      this.opts.selection.move(point);
      if (rec.editing && this.opts.editSession !== undefined) {
        this.opts.editSession.update(point);
      }
    }
    // 追加操作は押下時に完了しているため、移動時の処理は無い。
  }

  /** 解放を処理する。記録は必ず捨てる（教訓 5.2・5.8）。 */
  pointerUp(p: NormalizedPointer): void {
    const rec = this.active.get(p.pointerId);
    if (rec === undefined) return;
    // 途中で抜けても捨て忘れないよう、最初に消す。
    this.active.delete(p.pointerId);
    releasePointerCapture(rec, p.pointerId);

    const point: ScreenPoint = { x: p.x, y: p.y };
    // 解放時の位置でも、しきい値を判定し直す。途中の移動イベントが届かないと、離れた位置で離しても
    // クリックと見なされてしまう。
    if (!rec.dragged && exceedsDragThreshold(rec.originX, rec.originY, p.x, p.y)) {
      rec.dragged = true;
      // ここで初めて超えたと分かったパンは、下で最後の位置を書いたときに動く。
    }
    if (rec.kind === DISPATCH_TARGET.Pan) {
      // ドラッグなら最後の位置まで動かす。
      if (rec.dragged) {
        this.writePan(rec, point);
      } else if (rec.button === POINTER_BUTTON.Left) {
        // 左ボタンのパンを動かさずに離したら、クリックとして選択する。押下の時点で選択に
        // 振り分けると、左ドラッグで地図を動かせなくなる。頂点の印が出ていない場面なので、
        // 編集は始めない。
        const hit = this.opts.hitTester.hitTest(point);
        this.opts.selection.start(hit, point, rec.modifiers);
        this.opts.selection.end(point, false);
      }
    } else if (rec.kind === DISPATCH_TARGET.SelectEdit) {
      this.opts.selection.end(point, rec.dragged);
      // 動いていなくても必ず呼ぶ（教訓 5.7）。動かなかったときに何もしない判断は、確定の側がする。
      if (rec.editing && this.opts.editSession !== undefined) {
        this.opts.editSession.release(point, rec.dragged);
      }
    }
    // 追加操作では解放時に確定すべき処理は無い。
  }

  /** 中断を処理する。最後の移動は適用せず、選択・編集の一時状態も捨てる。 */
  pointerCancel(pointerId: number): void {
    const rec = this.active.get(pointerId);
    if (rec === undefined) return;
    this.active.delete(pointerId);
    releasePointerCapture(rec, pointerId);
    if (rec.kind === DISPATCH_TARGET.SelectEdit) {
      this.opts.selection.cancel();
      if (rec.editing && this.opts.editSession !== undefined) {
        this.opts.editSession.cancel();
      }
    }
  }

  /**
   * 進行中の選択・編集の押下を、何も確定せずに取り消す。パンには触れない。取り消したものがあれば
   * true を返し、呼び出し側はそのときだけ Escape キーを消費する。
   */
  cancelSelectEdit(): boolean {
    let cancelled = false;
    for (const [pointerId, rec] of this.active) {
      if (rec.kind !== DISPATCH_TARGET.SelectEdit) continue;
      this.active.delete(pointerId);
      releasePointerCapture(rec, pointerId);
      this.opts.selection.cancel();
      if (rec.editing && this.opts.editSession !== undefined) {
        this.opts.editSession.cancel();
      }
      cancelled = true;
    }
    return cancelled;
  }

  /**
   * ダイアログが開いたときに、左ボタンで始まったパンを中断する。捕捉しているポインターの解放は、
   * ダイアログが開いた後もここへ届く。中断しないと、裏で地図が動き、解放のときに選択される。
   * 中ボタンのパンは続ける。中断したものがあれば true を返す。
   *
   * 計測の左ドラッグは中ボタンとして渡るので、実際に押されているボタン（`pressMask`）で
   * 見分ける。
   */
  foldPressedLeftPans(): boolean {
    let folded = false;
    for (const [pointerId, rec] of this.active) {
      if (rec.kind !== DISPATCH_TARGET.Pan || (rec.pressMask & pressMaskOf(POINTER_BUTTON.Left)) === 0) {
        continue;
      }
      this.active.delete(pointerId);
      releasePointerCapture(rec, pointerId);
      folded = true;
    }
    return folded;
  }

  /**
   * ポインターが地図から出たときに、追跡中の操作をすべて中断する（教訓 5.2）。捕捉している操作では
   * 起きない。
   */
  pointerLeave(): void {
    this.abortAll();
  }

  /** モードが変わったときに、進行中の操作を全部捨てる（教訓 5.2・5.5）。カメラは変えない。 */
  onModeChange(): void {
    this.abortAll();
  }

  /** カーソルの位置を中心に拡大・縮小する（FR-09）。計算は `zoomStepAtCursor` がする。 */
  wheel(w: NormalizedWheel): void {
    // 0 のイベントを送る機器がある。縮小と見なさず、何もしない。
    if (!Number.isFinite(w.deltaY) || w.deltaY === 0) return;

    // 行・ページ単位の量をピクセルに直す。
    const pxPerUnit =
      w.deltaMode === 1 ? WHEEL_LINE_PX : w.deltaMode === 2 ? WHEEL_PAGE_PX : 1;
    const normalizedPx = w.deltaY * pxPerUnit;
    // 移動量に比例して倍率を決める。上回しが拡大。上限の理由は `WHEEL_MAX_NOTCHES`。
    const notches = -normalizedPx / WHEEL_NOTCH_PX;
    const saturated = Math.max(-WHEEL_MAX_NOTCHES, Math.min(WHEEL_MAX_NOTCHES, notches));
    const factor = Math.pow(WHEEL_ZOOM_FACTOR, saturated);

    const { camera, viewport } = this.opts.camera.read();
    const cursor: ScreenPoint = { x: w.x, y: w.y };
    const range = this.opts.getZoomRange?.() ?? this.opts.zoomRange;
    if (range !== undefined) this.opts.onWheelZoom?.(factor > 1 ? 'in' : 'out', camera.zoom, range);
    const next = zoomStepAtCursor(camera, viewport, cursor, factor, range);
    this.opts.camera.write(next);
  }

  /**
   * パンの途中の位置をカメラへ反映する。起点は押下時のカメラ。途中で外部から変更されたら
   * （ホイールのズームなど）、いまのカメラと最後の位置を新しい起点にする。更新しないと、次の移動で
   * 倍率と位置が元へ戻る。
   */
  private writePan(rec: ActivePointer, point: ScreenPoint): void {
    if (rec.panRef === null || rec.panPoint === null) return;
    const { camera, viewport } = this.opts.camera.read();
    if (!sameCamera(camera, rec.panCamera)) {
      rec.panRef = { camera, viewport, origin: rec.panPoint };
    }
    this.opts.camera.write(panCameraTo(rec.panRef, point));
    // 書いた値は丸められることがある（緯度の上下限）。外からの変更と見誤らないよう、読み直す。
    rec.panCamera = this.opts.camera.read().camera;
    rec.panPoint = point;
  }

  /** 有効な全ポインターの一時状態を破棄する共通の関数である。 */
  private abortAll(): void {
    let hadSelectEdit = false;
    let hadEditSession = false;
    for (const [pointerId, rec] of this.active) {
      if (rec.kind === DISPATCH_TARGET.SelectEdit) {
        hadSelectEdit = true;
        if (rec.editing) hadEditSession = true;
      }
      // ツールの切り替えで捕捉先の要素が消える前に、捕捉を解放する。
      releasePointerCapture(rec, pointerId);
    }
    this.active.clear();
    if (hadSelectEdit) this.opts.selection.cancel();
    if (hadEditSession && this.opts.editSession !== undefined) {
      this.opts.editSession.cancel();
    }
  }

  static normalize(
    e: Pick<
      PointerEvent,
      'pointerId' | 'button' | 'buttons' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'
    >,
    x: number,
    y: number,
    forMove = false,
  ): NormalizedPointer {
    // 移動では `button` が -1 なので、`buttons` から求める。
    const button = forMove
      ? pointerButtonFromCode(buttonFromButtonsMask(e.buttons))
      : pointerButtonFromCode(e.button);
    return {
      pointerId: e.pointerId,
      x,
      y,
      button,
      ...(forMove ? { heldButtons: e.buttons } : {}),
      modifiers: {
        shift: e.shiftKey,
        ctrl: e.ctrlKey,
        alt: e.altKey,
        meta: e.metaKey,
      },
    };
  }
}

function sameCamera(a: Camera, b: Camera | null): boolean {
  return (
    b !== null && a.centerLon === b.centerLon && a.centerLat === b.centerLat && a.zoom === b.zoom
  );
}

/** 押下した要素にポインター捕捉を設定する。未対応の要素や例外が発生する要素では何もしない。 */
function capturePointer(target: PointerCaptureTarget | null, pointerId: number): void {
  if (target === null || typeof target.setPointerCapture !== 'function') return;
  try {
    target.setPointerCapture(pointerId);
  } catch {
    // 捕捉に失敗しても操作は続ける。その場合だけ、地図の外へ出ると中断される。
  }
}

/** 捕捉があれば解放する。ブラウザが先に解除していると例外になるので、無視する。 */
function releasePointerCapture(rec: ActivePointer, pointerId: number): void {
  if (rec.captureTarget === null) return;
  try {
    rec.captureTarget.releasePointerCapture(pointerId);
  } catch {
    // すでに解除済み、または要素が DOM から切り離されており、後始末は不要である。
  }
}

/** ボタンを `PointerEvent.buttons` のビットに直す（{@link buttonFromButtonsMask} の逆）。 */
function pressMaskOf(button: PointerButton): number {
  switch (button) {
    case POINTER_BUTTON.Left:
      return 1;
    case POINTER_BUTTON.Right:
      return 2;
    case POINTER_BUTTON.Middle:
      return 4;
    case POINTER_BUTTON.Other:
      // 戻る・進むなどのボタン。「押されていない」とは判定しない。
      return ~0;
  }
}

/** `PointerEvent.buttons` を、代表の `button`（0 左・1 中・2 右、無ければ -1）に直す。 */
export function buttonFromButtonsMask(buttons: number): number {
  if ((buttons & 1) !== 0) return 0;
  if ((buttons & 4) !== 0) return 1;
  if ((buttons & 2) !== 0) return 2;
  return -1;
}
