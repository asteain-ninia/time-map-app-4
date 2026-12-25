// 中央地図のポインターおよびホイール入力を振り分ける U40 の手続き型ディスパッチャーである
// （FR-09）。
//
// DOM イベントと純粋な判定モジュール・パンモジュールおよび依存ポートをつなぐ薄い層であり、
// 次の 4 つの役割を持つ。
//
// - DOM の `PointerEvent` を {@link NormalizedPointer}（ボタン、座標、修飾キー）に正規化し、
//   {@link decideDispatch} で単一の振り分け先を決める。
// - パンの操作列（押下→移動→解放）を一貫して管理する。{@link panCameraTo}（U17 の VTransform）で
//   新しいカメラを計算し、CameraPort 経由で U16 へ書き戻す。
//   連続更新の途中で React の状態には触れない（技術方針 2.3、受け入れ基準 7）。
// - 選択・編集、追加、コンテキストメニューの各振り分け先を U22・追加処理・U20 へ渡す。
// - ホイール入力を U17 のカーソル基準のズーム計算へ渡し、結果を U16 へ書き戻す。
//   ここではズーム計算を再実装しない（受け入れ基準 2）。
//
// 教訓 5.8「押下→移動→解放シーケンスを全パスで保証する」を適用している。
// 操作は `pointerId` ごとに追跡し、解放・キャンセルの経路では一時状態を必ず破棄する。
// 移動のないクリック（Δ < しきい値）ではカメラを動かさず終了し、押下時の状態は破棄する
// （受け入れ基準 4 / 6）。
//
// 教訓 5.2「一時的 UI 状態は全経路で破棄する」を適用している。
// パンの一時状態（PanReference とポインターごとの記録）は解放、`pointercancel`、`pointerleave`、
// およびモード変更（`onModeChange`）のすべてで破棄し、次の操作へ漏らさない（受け入れ基準 6）。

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

/**
 * DOM に依存しない正規化済みのポインター入力。Node 上で操作列のロジックを単体テストできるように、
 * コントローラーはこの形式を受け取る（NFR 5.8、教訓 5.41）。
 * `PointerEvent` からこのオブジェクトを組み立てるのは薄い React ハンドラーの役割である。
 */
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
   * 現在押されているすべてのボタンのビット集合（`PointerEvent.buttons`）。
   * {@link PointerDispatcher.lostRelease} が参照する。省略時は不明（DOM を経由しない呼び出し）。
   */
  readonly heldButtons?: number;
  /**
   * この押下を維持しているボタンのビット（押下時のみ参照する）。
   * 省略時は {@link button} に対応するビットとなる。測量の左ドラッグは中ボタンとして地図移動へ
   * 渡されるため、実際に押されたボタンをここで伝える。
   */
  readonly pressMask?: number;
}

/**
 * 正規化済みのホイール入力。`deltaY` が負なら拡大（上スクロール）、正なら縮小、0 なら何もしない。
 * `deltaMode` は DOM の `WheelEvent.deltaMode`（0 = ピクセル、1 = 行、2 = ページ）である。
 * 行やページ単位の移動量をピクセル相当に換算することで、トラックパッドの細かい連続入力とノッチ付き
 * マウスホイールの大きな入力を、移動量に比例した同程度の速度で拡大・縮小できる。
 */
export interface NormalizedWheel {
  readonly x: number;
  readonly y: number;
  readonly deltaY: number;
  /** DOM の WheelEvent.deltaMode（0: ピクセル、1: 行、2: ページ）。省略時は 0（ピクセル）。 */
  readonly deltaMode?: number;
}

/** deltaMode の正規化に使う、ホイール 1 行および 1 ページあたりの概算 CSS px。 */
const WHEEL_LINE_PX = 16;
const WHEEL_PAGE_PX = 800;

/**
 * ホイールズームの感度。`wheelFactor` の 1 ノッチに対応する、正規化後の `deltaY` の CSS px 量を
 * 表す。一般的なノッチ付きマウスホイールは 1 ノッチあたり約 100px を送出する。
 * そのため `factor = wheelFactor ** (-normalizedPx / WHEEL_NOTCH_PX)` により、
 * 100px のイベントでは従来の 1 イベント 1 ノッチの操作感を保ちつつ、トラックパッドでも滑らかに拡
 * 縮できる。
 */
const WHEEL_NOTCH_PX = 100;

/**
 * 1 回のホイールイベントにおけるズーム変化量の飽和上限（ノッチ数）。
 * 異常なデバイスやドライバーから極端に大きな `deltaY` が届くと、ページや行の正規化（×800 / ×16）を
 * 掛けた `normalizedPx` が大きくなり、`wheelFactor ** (-normalizedPx / WHEEL_NOTCH_PX)` が
 * ±Infinity へのオーバーフローまたは 0 へのアンダーフローを起こす。
 * `factor` が有限でなくなると `camera.zoom * factor` も非有限になり、クランプ処理で意図した境界を
 * 推測せざるを得なくなる。そこで 1 イベントあたりの指数部の大きさに上限を設け、
 * 有限値に収めつつ実際のノッチより十分大きい値（約 50 ノッチで 1×〜50× の全範囲を 1 回で
 * 網羅する）に制限する。これにより極端な入力でもオーバーフローで逆方向に飛ぶことなく、
 * 正しい方向へ最大限拡大・縮小する（bughunt）。
 */
const WHEEL_MAX_NOTCHES = 50;

export interface PointerDispatcherOptions {
  /** U20 から現在のモードを取得する。モードは動的に変わるためイベントごとに呼ばれる。 */
  readonly getMode: () => EditMode;
  readonly camera: CameraPort;
  readonly hitTester: HitTester;
  readonly selection: SelectionPort;
  /**
   * U24 編集セッションの完了トリガー用ポート（受け入れ基準 9 / 教訓 5.7）。省略可能である。
   * 指定されている場合、編集モードでの左押下は U24 のハンドルドラッグのセッションを開始し、
   * 解放時に確定処理（`confirmRelease` → U13）を実行する。
   * 省略されている場合、編集モードでの左押下は U22 の選択のみを行う従来の挙動になる。
   * 確定経路を暗黙に無視するのではなく、駆動すべきセッション自体が無い状態を表す。
   */
  readonly editSession?: EditSessionPort;
  readonly add: AddPort;
  readonly contextMenu: ContextMenuPort;
  /**
   * 編集モード中の左ボタンで地図をパンする条件（{@link LeftPanRule}。「選択」「動かす」ツール用。
   * 押下ごとに参照する）。省略時はパンしない。
   */
  readonly getLeftPan?: () => LeftPanRule;
  /** ズーム倍率のクランプ範囲（U16 の設定）。省略時は U17 の FR-10 の既定値を使う。 */
  readonly zoomRange?: ZoomRange;
  /**
   * ホイールの 1 ノッチごとに参照する動的なズーム倍率のクランプ範囲（HB-1 / FR-10）。
   * 上の静的な {@link zoomRange} は生成時に固定されるため、プロジェクト設定の変更（U39 の
   * `supplyZoomRange`）やレンダラーの全体表示下限（`effectiveZoomRange`、Codex medium #6）が
   * ホイール操作に反映されない。このゲッターが指定されている場合はこちらを優先し、
   * レンダラーの描画と同じ実効範囲で常にクランプする（単一の真実源、教訓 5.29）。
   * `undefined` を返した場合は静的な範囲を使い、それも無ければ U17 の FR-10 の既定値を使う。
   */
  readonly getZoomRange?: () => ZoomRange | undefined;
  /** ホイール 1 ノッチあたりのズーム倍率。既定値は 1.1（上スクロールで拡大）。 */
  readonly wheelZoomFactor?: number;
  /**
   * ホイールの 1 ノッチが届いたことを、倍率を書き込む前に通知するコールバック（増分 8E の手直し /
   * G-21）。上下限に達している状態でさらに回されたことを、呼び出し側が理由付きで通知するために
   * 使う。読み取り専用であり、ズームの計算やクランプには関与しない。
   */
  readonly onWheelZoom?: (direction: 'in' | 'out', zoomBefore: number, range: ZoomRange) => void;
}

/** 追跡中のポインターが実行している操作列の種類（単一の振り分け先、受け入れ基準 5）。 */
type ActiveKind =
  | typeof DISPATCH_TARGET.Pan
  | typeof DISPATCH_TARGET.SelectEdit
  | typeof DISPATCH_TARGET.Add;

/** ポインターごとの一時記録。終了・中断の全経路で破棄する（教訓 5.2）。 */
interface ActivePointer {
  readonly kind: ActiveKind;
  readonly button: PointerButton;
  /** この押下を維持しているボタンのビット集合（`PointerEvent.buttons` との比較用）。 */
  readonly pressMask: number;
  /** 押下開始時の画面座標（px）。クリックとドラッグの判定、およびパンの基準点として使う。 */
  readonly originX: number;
  readonly originY: number;
  /**
   * パンの基準情報（kind === Pan のときのみ保持）。途中でホイールやキーボードによる拡大など外部から
   * カメラが変更された場合は差し替える（{@link PointerDispatcher.writePan}）。
   */
  panRef: PanReference | null;
  /** このパンで最後に書き込んだ（または押下時の）カメラ。外部からの変更を検出するために使う。 */
  panCamera: Camera | null;
  /** このパンで最後にカメラへ反映したポインター位置。基準点を差し替える際の新しい起点になる。 */
  panPoint: ScreenPoint | null;
  /**
   * 押下時にこのポインターを捕捉した DOM 要素（捕捉を行った場合のみ設定する）。
   * パン途中の中断で捕捉が解除されずに残ることを防ぐため、終了・中断の全経路で解放する。
   * 特にツールやモードの切り替えでオーバーレイの要素がアンマウントされる場合に重要となる
   * （BUGHUNT2、教訓 5.2 全経路破棄）。
   */
  readonly captureTarget: PointerCaptureTarget | null;
  /**
   * 押下時の修飾キー（裁定 N-4 の「読むだけ」における左クリック選択で使う）。
   * 押下中のキー変化によって画面表示と食い違わないよう、解放時には読み直さない。
   */
  readonly modifiers: PointerModifiers;
  /** 移動量がドラッグ判定のしきい値を超えたかどうか。 */
  dragged: boolean;
  /**
   * SelectEdit のポインターについて、押下時に U24 編集セッション（ハンドルドラッグ）を
   * 開始したかどうか。true のときは解放時に U24 の完了トリガーを必ず実行する（受け入れ基準 9 /
   * 教訓 5.7）。false のときは U22 の選択操作のみを行う。
   */
  editing: boolean;
}

/**
 * ホイール 1 ノッチあたりのズーム倍率（上スクロールで拡大）。
 * キーボードでの拡大・縮小（表示 → 拡大 / 縮小）が独自の倍率定数を持たず、このノッチ数の整数
 * 倍として変化量を表すため公開している（keyboard-zoom.ts、単一真実源）。
 */
export const WHEEL_ZOOM_FACTOR = 1.1;

export class PointerDispatcher {
  private readonly opts: PointerDispatcherOptions;
  private readonly wheelFactor: number;
  /** 同時押下が衝突しないよう、pointerId をキーに管理する追跡中のポインター。 */
  private readonly active = new Map<number, ActivePointer>();

  constructor(opts: PointerDispatcherOptions) {
    this.opts = opts;
    this.wheelFactor = opts.wheelZoomFactor ?? WHEEL_ZOOM_FACTOR;
  }

  /** いずれかのポインターが現在パン操作を実行中かどうか（テストおよび計測用）。 */
  get isPanning(): boolean {
    for (const p of this.active.values()) {
      if (p.kind === DISPATCH_TARGET.Pan) return true;
    }
    return false;
  }

  /**
   * 頂点・辺・面を掴んでいる押下が継続中かどうか（押下から解放まで）。
   * ストアの年変更を検査する処理（`mount/input.ts`）が参照する。
   * 辺の中点のクリックは動かさずに離しても履歴に記録されるため、しきい値を超えるのを待たずにこの
   * 時点で判定し、押下時の年を確定させる。地図のパンと矩形選択は記録しないため対象外である。
   */
  get holdsEditPress(): boolean {
    for (const p of this.active.values()) {
      if (p.kind === DISPATCH_TARGET.SelectEdit && p.editing) return true;
    }
    return false;
  }

  /**
   * 指定したポインターの押下が、頂点・辺・面を掴んだものかどうか（{@link holdsEditPress} の個別
   * 判定）。
   */
  holdsEditPressOf(pointerId: number): boolean {
    const rec = this.active.get(pointerId);
    return rec !== undefined && rec.kind === DISPATCH_TARGET.SelectEdit && rec.editing;
  }

  /** 指定したポインターの押下が追跡中かどうか。 */
  isTracking(pointerId: number): boolean {
    return this.active.has(pointerId);
  }

  /**
   * ボタンの解放イベントを取りこぼしていないかを、移動イベントの入力から判定する。
   * 別ウィンドウでボタンを離すとこのウィンドウには `pointerup` が届かないため、
   * 記録が残っているのに押下を維持しているボタンが `buttons` に含まれない状態になる。
   * その後の処置は呼び出し側が決める（`mount/input.ts` で {@link pointerCancel} により中断し、
   * 掴んでいた対象があれば通知する）。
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

  /**
   * いずれかのポインターで選択または編集の操作が進行中かどうか。
   * 選択と編集は SelectionPort および EditSessionPort が持つ単一の共有一時状態に依存する単一
   * ポインター操作であるため、2 つ目の同時押下は受け付けない（{@link pointerDown} の SelectEdit
   * 分岐を参照）。
   */
  private hasActiveSelectEdit(): boolean {
    for (const p of this.active.values()) {
      if (p.kind === DISPATCH_TARGET.SelectEdit) return true;
    }
    return false;
  }

  /**
   * ポインターの押下を処理する。モード、ボタン、当たり判定の結果から単一の振り分け先を決め、
   * 対応する操作列を開始する。右ボタンの押下はコンテキストメニューのポートへ直接渡し、
   * 追跡対象の操作列は開始しないため破棄処理は不要である。
   *
   * `captureTarget`（省略可能）はパン開始時にポインターを捕捉する DOM 要素である。
   * ドラッグ中にカーソルが要素外へ出ても追跡を継続するために使う（受け入れ基準 3、
   * 押下→移動→解放の連続保証）。捕捉と全終了経路での解放はこのディスパッチャーが責任を持って行う。
   * パン途中のツール・モード変更で中断する場合は、ブラウザーの要素削除時の暗黙解放に頼らず、
   * オーバーレイの要素がアンマウントされる前に捕捉を解放しなければならない（BUGHUNT2 の原因、
   * 教訓 5.2 全経路破棄）。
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
        // 要素外へ出てもパンを追跡できるよう、渡された要素でポインターを捕捉する。
        // どの終了経路からでも解放できるよう、捕捉先の要素はこの操作の記録（ポインターごと）に
        // 保持する。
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
          // 裁定 N-4 に基づき、「読むだけ」で動かさずに左クリックした場合は選択操作として扱う。
          // 押下中に Shift キーが押されたり離されたりして画面表示と食い違わないよう、
          // 押下時の修飾キーを解放時まで引き継ぐ。
          modifiers: p.modifiers,
        });
        break;
      }
      case DISPATCH_TARGET.SelectEdit: {
        // 単一ポインターの制限（Codex multi-pointer finding、教訓 5.2 / 5.9）。
        // 選択と編集は単一ポインター操作であり、SelectionPort と EditSessionPort はどちらも
        // pointerId を受け取らず、押下・セッションの一時状態（`pressed` / `session`）を 1 つだけ
        // 保持する。編集モード中に 2 つ目の左押下が同時に発生すると、`selection.start` や
        // `editSession.begin` によって 1 つ目の一時状態が上書きされ、どちらのポインターの解放・
        // キャンセルでも誤った操作が確定または破棄される（誤確定 / 取りこぼし）。
        // そのため選択・編集の操作が進行中の間、2 つ目の操作はポートを呼ばず記録も作らずにここで
        // 無視する。これにより 1 つ目の一時状態は保護され、1 つ目自身の解放・キャンセルだけがそれを
        // 処理する。なお、パンはポインターごとに独立しており一時状態を共有しないため、
        // 並行して実行できる。
        if (this.hasActiveSelectEdit()) {
          return DISPATCH_TARGET.Ignore;
        }
        this.opts.selection.start(hit, point, p.modifiers);
        // ハンドルに当たった場合は U24 編集セッションを開始する（受け入れ基準 9 / 教訓 5.7）。
        // `begin` が true を返すのは、解放時に `confirmRelease` → U13 を実行すべきハンドル
        // ドラッグのセッションが始まったときだけである。
        const editing =
          this.opts.editSession !== undefined &&
          this.opts.editSession.begin(hit, point, p.modifiers);
        // begin が例外を投げたときに記録の無い捕捉だけが残らないよう、セッションの開始が
        // 成功してからポインターを捕捉する。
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
        // 追加は押下時のみに実行される操作（点の配置）である。
        // 後続の移動・解放を同じ pointerId に対して整合的に処理するためポインター自体は追跡するが、
        // 追加処理自体は押下時に発火する。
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
   * ポインターの移動を処理する。追跡中のポインターのみを処理し、未追跡の移動（ホバー）は無視する。
   * パンでは押下時の基準に対して新しいカメラを計算し、U16 へ書き込む。
   * 移動量がドラッグ判定のしきい値を超えると、クリックからドラッグへの判定が 1 度だけ切り替わる
   * （受け入れ基準 4）。
   */
  pointerMove(p: NormalizedPointer): void {
    const rec = this.active.get(p.pointerId);
    if (rec === undefined) return;

    if (!rec.dragged && exceedsDragThreshold(rec.originX, rec.originY, p.x, p.y)) {
      rec.dragged = true;
    }

    const point: ScreenPoint = { x: p.x, y: p.y };
    if (rec.kind === DISPATCH_TARGET.Pan) {
      // ドラッグ判定のしきい値を超えるまでカメラを動かさない。
      // しきい値未満のわずかな動きはクリック扱いのままカメラを静止させる（受け入れ基準 4）。
      if (rec.dragged) this.writePan(rec, point);
    } else if (rec.kind === DISPATCH_TARGET.SelectEdit) {
      this.opts.selection.move(point);
      // この押下で U24 編集セッションが開始されている場合は、同じ移動をセッションへ渡す（一時
      // プレビュー・エッジ滑り・吸着の軽量経路、受け入れ基準 8）。
      if (rec.editing && this.opts.editSession !== undefined) {
        this.opts.editSession.update(point);
      }
    }
    // 追加操作は押下時に完了しているため、移動時の処理は無い。
  }

  /**
   * ポインターの解放を処理する。ドラッグとクリックのどちらの経路でも、追跡記録を必ず破棄する
   * （教訓 5.8 / 5.2）。パンのクリック（しきい値未満）ではカメラを変更しない。
   * 選択・編集の解放では最終的なクリック・ドラッグ判定とともに `end` を渡し、
   * U22 で整合的に終了させる。
   */
  pointerUp(p: NormalizedPointer): void {
    const rec = this.active.get(p.pointerId);
    if (rec === undefined) return;
    // 後続のコールバックから古い一時状態が見えないようにし、また早期リターンで破棄が漏れるのを
    // 防ぐため、最初に記録を削除する。
    this.active.delete(p.pointerId);
    // 保持していた DOM ポインター捕捉を解放する。押下時の捕捉と対になり、捕捉していない場合は
    // 何もしない。
    releasePointerCapture(rec, p.pointerId);

    const point: ScreenPoint = { x: p.x, y: p.y };
    // 解放位置でもしきい値を再判定する（増分 5 の手直し A8 / GPT #12）。
    //
    // 以前は `pointerMove` の受信時にしか判定していなかったため、移動イベントが届かない、
    // または間引かれて最後が落ちたまま離れた位置で解放された場合に、クリックとして誤
    // 判定されていた。「読むだけ」ではこれが「解放位置の地物を選ぶ」挙動になり、
    // `dispatch.ts` の契約（押下から解放までの総移動量で判定する）とも矛盾する。
    //
    // 判定はクリックからドラッグへの一方向のみなので、ここで再判定してもドラッグがクリックへ
    // 戻ることはない。
    if (!rec.dragged && exceedsDragThreshold(rec.originX, rec.originY, p.x, p.y)) {
      rec.dragged = true;
      // パンはしきい値を超えるまでカメラを動かさないため、ここで初めて超過が判明した押下ではまだ
      // 1 度もカメラが更新されていない。下の確定分岐で最終位置を書き込んだときに初めて視点が動く。
    }
    if (rec.kind === DISPATCH_TARGET.Pan) {
      // 確定処理。ドラッグだった場合は最後の位置を取りこぼさないようもう 1 度書き込む。
      // クリックの場合は何も動かさない。
      if (rec.dragged) {
        this.writePan(rec, point);
      } else if (rec.button === POINTER_BUTTON.Left) {
        // 左ボタンのパンが発生するのは、「読むだけ」、「選択」ツールでの押下、
        // 「動かす」ツールで何もない場所を押下した場合のみである（B114 / 裁定 2026-11-01）。
        // いずれも動かさずに離せば、ここで選択操作として解決する。
        //
        // 裁定 N-4（2026-09-03）では、「読むだけ」でも地図をクリックして地物を選べる
        // 仕様になっている。「読むだけ」では左ボタンがパンに割り当てられている
        // （`PAN_BUTTONS`）ため、押下時点では振り分け先が Pan に決まる。
        // 動かさずに離したときだけここで選択として解決し直すことで、左ドラッグでのパンを損なわずに
        // 左クリックでの選択を実現している。押下時の振り分け先を Select にしてしまうと、
        // 「読むだけ」の主要操作である左ボタンでのパンが失われる。
        //
        // 選択のみを行い、編集は開始しない。この場合はどちらの状況でも頂点ハンドルが
        // 描画されないため掴む対象が無く、`editSession.begin` は呼ばない。
        // 「読むだけ」ではプロパティ欄は閲覧のみで編集できない。
        const hit = this.opts.hitTester.hitTest(point);
        this.opts.selection.start(hit, point, rec.modifiers);
        this.opts.selection.end(point, false);
      }
    } else if (rec.kind === DISPATCH_TARGET.SelectEdit) {
      this.opts.selection.end(point, rec.dragged);
      // ハンドルドラッグの解放時に U24 の完了トリガーを実行する（受け入れ基準 9 / 教訓 5.7）。
      // これにより実際のポインター入力から確定時の整合性チェックへ到達する。
      // ドラッグとクリックの両方で必ず呼び出し（教訓 5.8）、移動量 0 のクリックは U24 の
      // confirmRelease 内のガード（教訓 5.24）で何もしない。
      if (rec.editing && this.opts.editSession !== undefined) {
        this.opts.editSession.release(point, rec.dragged);
      }
    }
    // 追加操作では解放時に確定すべき処理は無い。
  }

  /**
   * pointercancel（または単一ポインターの強制中断）を処理する。
   * 最終移動を適用せずに一時状態を破棄する（教訓 5.2）。選択・編集がキャンセルされた場合は U22 の
   * cancel も呼び出し、そちらの一時状態も破棄する。
   */
  pointerCancel(pointerId: number): void {
    const rec = this.active.get(pointerId);
    if (rec === undefined) return;
    this.active.delete(pointerId);
    // 保持していた DOM ポインター捕捉を解放する（教訓 5.2 全経路破棄）。
    releasePointerCapture(rec, pointerId);
    if (rec.kind === DISPATCH_TARGET.SelectEdit) {
      this.opts.selection.cancel();
      if (rec.editing && this.opts.editSession !== undefined) {
        this.opts.editSession.cancel();
      }
    }
  }

  /**
   * 進行中の選択・編集の押下を取り消す（増分 8A の手直し / 設計書 §E.1 V9「ドラッグ中は Escape で
   * 元の位置へ」）。頂点・辺・地物のドラッグおよび矩形選択を何も確定せずに破棄する。
   * 編集ポートには `cancel` を呼び、作成中の形を捨てて元の位置で再描画させる。
   * パン操作には触れない。この後に同じポインターの解放が届いても、記録が無いため何もしない。
   * 取り消した操作があれば true を返し、呼び出し側はそのときだけ Escape キーのイベントを消費する。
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
   * 確認ダイアログが開いた通知を受け、左ボタン押下で始まった地図のパンを中断する（B114 の検証）。
   * ダイアログの裏で地図が動くこと、解放時に選択が解決されること、ダイアログを閉じた後に同じ押下の
   * 続きで動き出すことを防ぐ。後に同じポインターのイベントが届いても、記録が無いため何もしない。
   *
   * 左ボタンのパンは押下した要素でポインターを捕捉しているため、ダイアログのオーバーレイが開いても
   * 解放イベントがここへ届く。捕捉していない押下はオーバーレイへ移った時点で `pointerLeave` が
   * 中断する。中ボタンのパンは中断しない。中断した操作があれば true を返す。
   *
   * 判定には実際に押下を維持しているボタン（`pressMask`）を使う。
   * 測量の左ドラッグは中ボタンとして渡されるが、実際に押されているのは左ボタンだからである
   * （B117）。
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
   * ポインターが地図領域から出たとき（pointerleave）の処理。
   * カーソル退出時にパンや選択が中途半端に残らないよう、追跡中のすべてのポインターをキャンセル
   * 扱いにする（教訓 5.2、受け入れ基準 6）。最終的なカメラ移動は適用しない。
   *
   * 押下要素でポインターを捕捉している操作（地図のパン・選択・頂点の操作、B119）では、
   * 解放までその要素上にある扱いとなり地図外へ出ても `pointerleave` は発生しない。
   * そのため、ここで処理されるのは捕捉できなかった押下のみである。
   */
  pointerLeave(): void {
    this.abortAll();
  }

  /**
   * モード変更時（U20）に呼ばれる。進行中の操作をすべて中止し、前のモードのパンの起点や選択状態が
   * 新しいモードへ持ち越されないようにする（教訓 5.2 / 5.5、受け入れ基準 6）。
   * カメラの位置と倍率は変更しない。
   */
  onModeChange(): void {
    this.abortAll();
  }

  /**
   * ホイールイベントを処理し、すべてのモードでカーソル位置を基準とした拡大・縮小を行う（FR-09）。
   * カーソル位置の維持と倍率の制限を含む新しいカメラの計算は U17 の `zoomStepAtCursor` が行う。
   * ここではカーソル位置とステップ方向を渡して結果を U16 に書き込むだけであり、
   * 拡大・縮小や制限の計算は持たない（受け入れ基準 2）。
   */
  wheel(w: NormalizedWheel): void {
    // `deltaY` が 0 または有限でない場合は拡大・縮小を行わない。
    // トラックパッドや一部の入力機器は `deltaY === 0` のイベントを送出することがあり、
    // 以前の符号だけで判定する分岐ではこれを縮小として扱っていた（Codex medium #5）。
    // 何もせず処理を終了し、操作を伴わないホイールイベントでカメラが動かないようにする。
    if (!Number.isFinite(w.deltaY) || w.deltaY === 0) return;

    // 行単位やページ単位の移動量を `deltaMode` に応じてピクセル単位の比較可能な大きさに換算し、
    // 機器による拡大・縮小速度の差をなくす。一定の刻み幅ではなく移動量に応じて倍率を
    // 変化させることで、トラックパッドの微細な操作ではゆっくり拡大・縮小し、
    // 1 回の大きな操作が過剰な再描画につながらないようにする（Codex medium #5）。
    const pxPerUnit =
      w.deltaMode === 1 ? WHEEL_LINE_PX : w.deltaMode === 2 ? WHEEL_PAGE_PX : 1;
    const normalizedPx = w.deltaY * pxPerUnit;
    // `deltaY < 0`（上スクロール）は拡大（倍率 > 1）、`deltaY > 0` は縮小（倍率 < 1）となる。
    // `wheelFactor ** (-notches)` により、約 100px の移動量で従来の 1 ステップ相当になり、
    // より小さい移動量では比例して小さく変化する。1 イベントあたりの移動量（`notches`）は、
    // まず ±`WHEEL_MAX_NOTCHES` の範囲に丸め込む。特にページ単位（×800）や行単位（×16）の換算後に
    // 極端な `deltaY` が入っても、倍率が ±`Infinity` へあふれないようにするためである。
    // 以前は非有限の倍率が制限処理へ渡り、極端な拡大が最大縮小へ反転する不具合があった（bughunt）。
    // 符号は保持されるため、拡大・縮小の向きは常に守られる。
    const notches = -normalizedPx / WHEEL_NOTCH_PX;
    const saturated = Math.max(-WHEEL_MAX_NOTCHES, Math.min(WHEEL_MAX_NOTCHES, notches));
    const factor = Math.pow(this.wheelFactor, saturated);

    const { camera, viewport } = this.opts.camera.read();
    const cursor: ScreenPoint = { x: w.x, y: w.y };
    // 現在の有効な倍率範囲（プロジェクト設定の上下限と、レンダラーの全体表示の下限を反映した値）を
    // 優先して使用する。設定変更や全体表示の下限がホイール操作にも反映されるようにするためである。
    // 取得できない場合は固定のオプション値、それも無ければ U17 の FR-10 既定値を代わりの値として
    // 使う（受け入れ基準 2、単一の真実源）。
    const range = this.opts.getZoomRange?.() ?? this.opts.zoomRange;
    if (range !== undefined) this.opts.onWheelZoom?.(factor > 1 ? 'in' : 'out', camera.zoom, range);
    const next = zoomStepAtCursor(camera, viewport, cursor, factor, range);
    this.opts.camera.write(next);
  }

  /**
   * パンの途中経過をカメラへ書き込む。起点は原則として押下時点のカメラだが、
   * 途中でカメラが外部から変更された場合（ホイールやキーボードによる拡大、全体表示など）は、
   * 現在のカメラと最後に反映したポインター位置を新しい起点に置き換える。
   * 押下時点のカメラを保持し続けると、次の移動で倍率と位置が元へ戻ってしまうためである。
   * 外部からの変更が無ければ起点を置き換えないため、長いドラッグでも丸め誤差が蓄積しない
   * （受け入れ基準 4）。
   */
  private writePan(rec: ActivePointer, point: ScreenPoint): void {
    if (rec.panRef === null || rec.panPoint === null) return;
    const { camera, viewport } = this.opts.camera.read();
    if (!sameCamera(camera, rec.panCamera)) {
      rec.panRef = { camera, viewport, origin: rec.panPoint };
    }
    this.opts.camera.write(panCameraTo(rec.panRef, point));
    // 書き込み後のカメラ値を読み直す。書き込み側で丸められた値（緯度の上下限など）を外部からの
    // 変更と誤判定しないようにするためである。
    rec.panCamera = this.opts.camera.read().camera;
    rec.panPoint = point;
  }

  /** 有効な全ポインターの一時状態を破棄する共通の関数である（教訓 5.2）。 */
  private abortAll(): void {
    let hadSelectEdit = false;
    let hadEditSession = false;
    for (const [pointerId, rec] of this.active) {
      if (rec.kind === DISPATCH_TARGET.SelectEdit) {
        hadSelectEdit = true;
        if (rec.editing) hadEditSession = true;
      }
      // BUGHUNT2 の根本原因への対策である。ツールやモードの切り替えでこの中断処理が呼ばれた際、
      // 捕捉先の DOM 要素（オーバーレイの入力ブリッジなど）が破棄される前に、
      // このパンが保持していたポインター捕捉を解除する。パンの途中の切り替えで、
      // 消滅する要素に捕捉が残らないようにするためである。以前は要素削除時のブラウザの暗黙的な
      // 解除や、その後の `pointerup` に任せていた。
      releasePointerCapture(rec, pointerId);
    }
    this.active.clear();
    if (hadSelectEdit) this.opts.selection.cancel();
    // 有効な U24 の編集セッションの一時状態もあわせて破棄する（教訓 5.2、全経路での破棄）。
    if (hadEditSession && this.opts.editSession !== undefined) {
      this.opts.editSession.cancel();
    }
  }

  /** DOM の PointerEvent から {@link NormalizedPointer} を組み立てる変換用の関数である。 */
  static normalize(
    e: Pick<
      PointerEvent,
      'pointerId' | 'button' | 'buttons' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'
    >,
    x: number,
    y: number,
    forMove = false,
  ): NormalizedPointer {
    // 移動イベントでは `button` が -1 になり、押下中のボタンは `buttons` ビットマスクに格納される。
    // 押下・解放イベントでは `button` をそのまま使い、移動イベントでは `buttons` から主たる押下
    // ボタンを算出する。移動イベントはすでに決定された操作を継続するだけなので、
    // 処理の振り分け先はイベントではなく追跡中の記録で決める。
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
    // 捕捉に失敗しても押下処理は継続する。この場合のみ、ポインターが地図の外へ出ると操作は
    // 中断される。
  }
}

/**
 * {@link ActivePointer} のパンが保持していた DOM のポインター捕捉があれば解除する。
 * ブラウザによる自動解除や要素の削除ですでに捕捉が失われている場合があるため、
 * `releasePointerCapture` の例外（暗黙の解除後に無効となった `pointerId` を渡した場合など）は
 * 無視する。目的は捕捉を残したままにしないことであり、捕捉がまだ存在することを
 * 検証するものではない。
 */
function releasePointerCapture(rec: ActivePointer, pointerId: number): void {
  if (rec.captureTarget === null) return;
  try {
    rec.captureTarget.releasePointerCapture(pointerId);
  } catch {
    // すでに解除済み、または要素が DOM から切り離されており、後始末は不要である。
  }
}

/**
 * ボタンを `PointerEvent.buttons` のビット値へ変換する。
 * {@link buttonFromButtonsMask} の逆変換である。
 */
function pressMaskOf(button: PointerButton): number {
  switch (button) {
    case POINTER_BUTTON.Left:
      return 1;
    case POINTER_BUTTON.Right:
      return 2;
    case POINTER_BUTTON.Middle:
      return 4;
    case POINTER_BUTTON.Other:
      // 戻る・進むなどのボタンに対応する。このボタンから押下処理を開始しないが、
      // 何らかの理由で開始された場合に「押されていない」とは判定しない。
      return ~0;
  }
}

/**
 * 移動イベント向けに、`PointerEvent.buttons` のビットマスクを代表的な `button` コード（0 / 1 /
 * 2）へ変換する純粋関数である。ビット 0 は左（0）、ビット 1 は右（2）、ビット 2 は中（1）に対応し、
 * 該当するボタンが押されていない場合は -1（Other 扱い）を返す。
 */
export function buttonFromButtonsMask(buttons: number): number {
  if ((buttons & 1) !== 0) return 0; // 左ボタン。
  if ((buttons & 4) !== 0) return 1; // 中ボタン。
  if ((buttons & 2) !== 0) return 2; // 右ボタン。
  return -1;
}
