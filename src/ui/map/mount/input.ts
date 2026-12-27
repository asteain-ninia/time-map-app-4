// UI 層の地図マウントにおける入力処理の結線である。U40 の PointerDispatcher を実際のカメラと当たり
// 判定に接続し、DOM のイベントリスナーを登録する。ツールのオーバーレイへ渡すカメラ専用の
// 入口もここで公開する。
//
// パンおよびズームの経路は 1 本だけに統一している（教訓 5.29）。
// 背景のリスナーとツールのオーバーレイのどちらも、同じディスパッチャの同じ `toSurface` を通る。
// 破棄処理も全経路で行う（教訓 5.2）。

import type { MutableRefObject } from 'react';

import type { AddHostPorts } from '../../add/host-ports';
import {
  CURSOR_READOUT_INTERVAL_MS,
  CursorPositionStore,
} from '../../shell/cursor-position';
import { BROWSER_CLOCK, throttleTrailing } from '../../shell/map-resize';
import { toolPansFromEmptyPress, toolPansFromFeaturePress } from '../../shell/tools';
import { timePointKey } from '../../../domain/anchor-id';
import { TIME_CHANGE_SOURCE } from '../../state/store';
import { POINTER_BUTTON, pointerButtonFromCode } from '../dispatch';
import { DRAG_CANCEL_CAUSE, type DragCancelCause, type DragYearHost } from '../drag-year';
import { PointerDispatcher, type NormalizedPointer } from '../PointerDispatcher';
import type { ZoomDirection } from '../keyboard-zoom';
import type { ZoomRange } from '../../../render/camera';
import {
  NOOP_ADD_PORT,
  type CameraPort,
  type ContextMenuPort,
  type EditSessionPort,
  type HitTester,
  type MapCameraInput,
  type SelectionPort,
} from '../ports';
import {
  createVertexCandidateGesture,
  watchCandidateStaleness,
  type DescribedVertexCandidate,
  type VertexCandidateStore,
} from '../vertex-candidates';
import type { FeatureId } from '../../../domain/ids';
import type { MountStore, MountTransients } from './shared';

/** `PointerEvent.buttons` の左ボタンのビット。 */
const LEFT_BUTTON_MASK = 1;

/** {@link createMountInput} の入力。 */
export interface MountInputOptions {
  /** モードおよび選択中ツールの現在値を読む唯一の U16 セッションストア。 */
  readonly store: MountStore;
  /** カメラの唯一の読み書き用ポート。描画側と同じ実体を使う。 */
  readonly ports: AddHostPorts;
  /** pointer、wheel、contextmenu のリスナーを登録する地図入力層。 */
  readonly hookTarget: HTMLElement;
  /**
   * FR-111 のカーソル座標用リスナーを登録する地図セル。ツールのオーバーレイ上の移動も取得できる。
   */
  readonly mapCell: HTMLElement;
  /** 複数モジュール間で共有する可変の参照。押下前の保留中再描画のフラッシュなどに使う。 */
  readonly transients: MountTransients;
  /** ステータスバーのカーソル座標を保持する React 外のストア。 */
  readonly cursorPositionStore: CursorPositionStore;
  /** ツールのオーバーレイへ渡すカメラ専用の入口を格納する参照。この関数内で値を設定する。 */
  readonly cameraInputRef: MutableRefObject<MapCameraInput | null>;
  /** クリック位置の当たり判定を行うオブジェクト。 */
  readonly hitTester: HitTester;
  /** 選択状態を書き込むポート。 */
  readonly selectionPort: SelectionPort;
  /** 編集ドラッグ操作を受け付けるポート。 */
  readonly editSession: EditSessionPort;
  /** 右クリックメニューを開くためのポート。 */
  readonly contextMenu: ContextMenuPort;
  /**
   * 頂点の候補一覧に関する設定（設計書 §B.5 の台帳 #12 / V9）。
   * 押下位置の選択可能な距離内に頂点が 2 つ以上あり、ポインタを動かさずに離したときだけ一覧を
   * 表示し、それ以外の場合は閉じる（増分 8A）。省略した場合は何もしない。
   * 未実装の機能を有るように見せない方針に従う。
   */
  readonly vertexCandidates?: {
    readonly store: VertexCandidateStore;
    readonly probe: (point: {
      readonly x: number;
      readonly y: number;
    }) => readonly DescribedVertexCandidate[];
    readonly nameOf: (featureId: FeatureId) => string;
  };
  /**
   * 確認ダイアログが開いたことを通知するコールバックの参照。
   * この関数内で設定し、呼び出し元がダイアログを開いた直後に呼ぶ。
   * 押下中にダイアログが開いた場合はその押下を取り消す。
   */
  readonly boardOpenedRef: MutableRefObject<(() => void) | null>;
  /**
   * 読み込み開始を通知するコールバックの参照。この関数内で設定し、呼び出し元が読み込みを開始した
   * 直後に呼ぶ。実行中の編集ドラッグは履歴に記録せず取り消す。
   */
  readonly loadStartedRef?: MutableRefObject<(() => void) | null>;
  /** 編集ドラッグ中の作中年の扱いを呼び出し元へ通知するポート（{@link DragYearHost}）。 */
  readonly dragYearHostRef?: MutableRefObject<DragYearHost | null>;
  /**
   * ホイールの 1 ノッチごとに、ズーム倍率を更新する前に呼ぶコールバックの参照（増分 8E の手直し /
   * G-21）。呼び出し元が上下限に達した際の拒否表示を出すために使う。省略した場合は何もしない。
   */
  readonly wheelZoomNoticeRef?: MutableRefObject<
    ((direction: ZoomDirection, zoomBefore: number, range: ZoomRange) => void) | null
  >;
}

/** {@link createMountInput} の戻り値。 */
export interface MountInput {
  /**
   * リソースを解放する。モード購読の解除、DOM リスナーの削除、カーソル読み取りの停止を順に行う。
   */
  readonly dispose: () => void;
}

/** U40 ディスパッチャを実際のカメラおよび当たり判定へ接続し、DOM のリスナーを登録する。 */
export function createMountInput(options: MountInputOptions): MountInput {
  const {
    store,
    ports,
    hookTarget,
    mapCell,
    transients,
    cursorPositionStore,
    cameraInputRef,
    hitTester,
    selectionPort,
    editSession,
    contextMenu,
    vertexCandidates,
  } = options;

  // HB-1 の根本修正として、U40 の PointerDispatcher を実際のカメラ（U17）に接続する。
  // ディスパッチャとパン・ズームの計算（PointerDispatcher / pan / VTransform）は既に
  // 存在していたが、組み立て元が実際の表示領域へ接続していなかったため、ドラッグやホイールで何も
  // 動かなかった（教訓 5.7「ロジックがあっても UI から呼ばれず機能しない」）。
  //
  // U40 の CameraPort には、描画で使う唯一のカメラ（教訓 5.29）であるレンダラーの実カメラをホストの
  // ポート経由で割り当て、DOM リスナーは地図入力層に登録する（教訓 5.14）。
  // 閲覧モードでの左ドラッグと中ドラッグはパンとなり、ホイールは全モードでカーソル位置を基準に
  // ズームする。追加は専用の入力コントローラが担当するため、追加のポートはここでは何もしない
  // 実装とする。選択には、渡された `selectionPort` を使う。
  const cameraPort: CameraPort = {
    read: () => ports.readCamera(),
    write: (camera) => {
      // レンダラーのカメラが描画で使う実体である。ここへ書き込むとホストの onCameraChange
      // （publishCameraHooks）が呼ばれる。この関数だけが、実カメラを U16 セッションストア
      // （技術方針 2.5: カメラ状態はセッションストアが所有する）と観測フックの両方へ反映する。
      //
      // ストアへの反映をここに重複実装せず onCameraChange に集約することで、パンや
      // ホイールだけでなく FR-11 の全体表示の初期カメラやサイズ 0 からの再調整もストアへ届く。
      // その結果、購読側（FR-12 中心経度、FR-13 経緯線・座標の格子、U26 分割ツールの固定円
      // ズーム）が古い DEFAULT_CAMERA の初期値を見ることがなくなる（二重真実源を作らない、
      // 教訓 5.29）。
      ports.writeCamera(camera);
    },
  };

  const dispatcher = new PointerDispatcher({
    getMode: () => store.getState().mode,
    getLeftPan: () => {
      const tool = store.getState().activeTool;
      return {
        fromEmpty: toolPansFromEmptyPress(tool),
        fromFeature: toolPansFromFeaturePress(tool),
      };
    },
    camera: cameraPort,
    hitTester,
    selection: selectionPort,
    editSession,
    add: NOOP_ADD_PORT,
    contextMenu,
    // FR-10 即時反映 / Codex medium #6: ホイールのズーム倍率を、プロジェクト設定の上下限と
    // レンダラーの世界全体表示の下限から成る現在の有効範囲で制限する。ノッチごとに最新値を読み
    // 込むため設定変更が即座に反映され、下限によって FR-11 の全体表示の初期カメラも範囲内に収まる
    // （レンダラー側の制限を唯一の正本としてそのまま使い、ここには複製しない）。
    getZoomRange: () => ports.effectiveZoomRange(),
    // 増分 8E の手直し（G-21）: ホイール操作でもズーム上下限に達した理由を表示する。
    // ここでは呼び出し元のコールバックへ渡すだけである。
    onWheelZoom: (direction, zoomBefore, range) =>
      options.wheelZoomNoticeRef?.current?.(direction, zoomBefore, range),
  });

  // DOM イベントのクライアント座標を描画領域の左上を基準とした CSS ピクセル座標に変換する。
  // ディスパッチャはレンダラーの変換と同じこの座標空間で動作する（教訓 5.29）。
  const toSurface = (clientX: number, clientY: number): { x: number; y: number } => {
    const box = hookTarget.getBoundingClientRect();
    return { x: clientX - box.left, y: clientY - box.top };
  };

  // 頂点の候補一覧（#12 / V9）の押下、移動、解放を管理する。
  // 世界、歴上点、ツール、表示状態、カメラのいずれかが変わったら、表示中の一覧と保留中の候補を
  // 破棄する（教訓 5.2）。
  const candidateGesture =
    vertexCandidates === undefined
      ? undefined
      : createVertexCandidateGesture({
          store: vertexCandidates.store,
          probe: vertexCandidates.probe,
          activeFeature: () => store.getState().selection.activeFeature,
          nameOf: vertexCandidates.nameOf,
        });
  const unwatchCandidates =
    candidateGesture === undefined
      ? (): void => {}
      : watchCandidateStaleness(store, () => candidateGesture.cancel());
  // 候補一覧でホバー中の頂点を地図上で円形の印で囲む（増分 8A の手直し・設計適合 2-3）。
  // ストアの値を描画側の一時状態へ反映し、1 フレーム再描画する。
  const unwatchHover =
    vertexCandidates === undefined
      ? (): void => {}
      : vertexCandidates.store.subscribeHover((hover) => {
          transients.candidateHover = hover;
          transients.scheduleEditPreviewRedraw();
        });

  // FR-111 ステータスバーのカーソル座標を更新する。地図のポインタ処理から React 外のカーソル
  // ストアへ間引いて渡す。地図のリサイズと同じ `throttleTrailing` を使い、新しい間引き実装は
  // 作らない。一定間隔ごとに最大 1 回だけ更新し、連続移動の最後の位置も必ず反映する。
  // これにより表示を最新に保ちつつ、60Hz の移動が毎秒 60 回の React 再描画を引き起こすのを防ぐ（再
  // レンダー爆発の抑止。値が変わらない更新はストア側でも無視する）。
  //
  // 末尾実行型の間引きには 2 つの問題がある。1 つ目は、地図のアンマウント後に最後のタイマーが
  // 発火し、`ports.screenToWorld` が破棄済みのレンダラーやキャンバスを参照するおそれがある点である
  // （教訓 5.2 全経路で破棄）。`cursorReadoutDisposed` フラグで遅れて届いた呼び出しを何もしない
  // 処理にし、後始末で表示も消去して古い座標を残さない。
  //
  // 2 つ目は、より短時間に起きるが頻繁に発生する問題である（レビュー修正）。
  // 間引き間隔の途中でポインタが地図外へ出た場合、保留中の呼び出しが `clear()` の後に実行され、
  // 既に地図外にあるカーソルの座標が再表示される。実際のマウスは 100Hz を超えるため、
  // 「素早く地図外へ抜ける」操作で常に競合していた。離脱時と破棄時に
  // `publishCursorPosition.cancel()` を呼んで保留中の実行を破棄し、地図外では必ず非
  // 表示になるようにする。
  let cursorReadoutDisposed = false;
  // 直近のポインタ位置。ポインタが地図上にあるときだけ保持する。
  // 拡大縮小などでカメラだけが変わると同じ画面座標が指す世界座標も変わるため、
  // カメラ変更時にこの位置からカーソル座標を再計算する（BH1-26）。地図外へ出たら破棄する。
  let lastCursorClient: { readonly x: number; readonly y: number } | null = null;
  const publishCursorPosition = throttleTrailing(
    (clientX: number, clientY: number): void => {
      if (cursorReadoutDisposed) return;
      cursorPositionStore.set(ports.screenToWorld(clientX, clientY));
    },
    CURSOR_READOUT_INTERVAL_MS,
    BROWSER_CLOCK,
  );

  // カメラの更新は、ホイール、キー操作、視点合わせ、ウィンドウサイズ変更のいずれであっても、
  // ホストの onCameraChange を通じて単一の経路でセッションストアへ反映される。
  // ストアのカメラが変わったら、直近のポインタ位置からカーソル座標を再計算する。
  let prevCamera = store.getState().camera;
  const unwatchCursorCamera = store.subscribe((s) => {
    if (s.camera === prevCamera) return;
    prevCamera = s.camera;
    if (lastCursorClient !== null) publishCursorPosition(lastCursorClient.x, lastCursorClient.y);
  });
  // 解放通知を取りこぼした押下は、履歴に記録せず取り消す（2026-11-01。
  // `docs/ui-redesign/README.md` の B-3）。別ウィンドウ上でボタンを離すと `pointerup` はこの
  // ウィンドウへ届かない。押下状態が残ると歴上点が変更できないままになり、次のクリックが既に押下
  // 中として無視され、そのボタン解放が古いドラッグの確定として扱われてしまう。
  // パン操作も終了するが、履歴に記録がないため通知は出さない。
  const cancelledFor = (heldEdit: boolean, cause: DragCancelCause): void => {
    if (!heldEdit) return;
    options.dragYearHostRef?.current?.cancelled(cause, store.getState().currentTime);
  };
  const dropLostPress = (pointerId: number): void => {
    const heldEdit = dispatcher.holdsEditPressOf(pointerId);
    dispatcher.pointerCancel(pointerId);
    candidateGesture?.cancel(pointerId);
    cancelledFor(heldEdit, DRAG_CANCEL_CAUSE.LostRelease);
  };
  /**
   * マウスは押下中に別のボタンを押しても新たな `pointerdown` を発生させないため、離すまで同じ押下の
   * 移動として扱われる。したがって同じポインタ ID の `pointerdown` が再度届いた場合は、前回の
   * 解放通知を取りこぼしている。別ポインタ（2 本目の指など）は同時押しであるため、ディスパッチャの
   * 単一ポインタ検査に任せる。
   */
  const dropPressBeforeNewPress = (pointerId: number): void => {
    if (dispatcher.isTracking(pointerId)) dropLostPress(pointerId);
  };
  const dropPressIfReleaseLost = (sample: NormalizedPointer): void => {
    if (dispatcher.lostRelease(sample)) dropLostPress(sample.pointerId);
  };
  const dropPressesOnWindowLeft = (): void => {
    const heldEdit = dispatcher.holdsEditPress;
    dispatcher.pointerLeave();
    candidateGesture?.cancel();
    cancelledFor(heldEdit, DRAG_CANCEL_CAUSE.WindowLeft);
  };
  const onDocumentVisibility = (): void => {
    if (hookTarget.ownerDocument.visibilityState === 'hidden') dropPressesOnWindowLeft();
  };

  const onPointerDown = (e: PointerEvent): void => {
    dropPressBeforeNewPress(e.pointerId);
    // 古いフレームに対する当たり判定を防ぐ修正（bughunt round-2）。当たり判定を実行する前に、
    // 間引きで保留中の再描画を即座に実行し、画面の描画内容と現在のストア状態を一致させる。当たり
    // 判定（hitTester.hitTest）は現在のストア状態と実カメラを読む一方、再描画は FPS で
    // 制限されている。上限によってフレームが待機している間は、ストアが更新されていても利用者には
    // 古いフレームが見えているため、押下が表示中の地物ではなく新しい地物集合に対して
    // 判定されてしまう（「見える ≠ 掴める」）。先にフラッシュすることで、押下時点での描画と状態の
    // 一致（clip ⊇ draw ⊇ hit）を回復する。保留中の描画は 1 回だけ実行して消化されるため余分な
    // 描画は発生せず（受け入れ基準 5）、保留がなければ何もしないため通常の経路では
    // コストがかからない。
    transients.flushRedraw();
    const { x, y } = toSurface(e.clientX, e.clientY);
    // 頂点の候補一覧（#12 / V9）は押下するたびに閉じ、必要なときだけ再表示する。
    // 「地図の別の場所をクリックしたら必ず消える」という性質を条件分岐ではなくこの順序で保証する。
    // 閉じ方が経路ごとに分かれると、閉じたつもりでも表示が残りやすくなる（教訓 5.56）。
    // 一覧を表示するのはポインタを動かさずに離したときだけである（増分 8A。下の pointerup）。
    candidateGesture?.press(
      { x, y },
      pointerButtonFromCode(e.button) === POINTER_BUTTON.Left,
      e.pointerId,
    );
    // ポインタキャプチャの対象要素をディスパッチャへ渡し、パン操作のキャプチャ管理をディスパッチャ
    // 側に一元化する。パン開始時に取得し、解放、キャンセル、モード変更による中断のすべての終了
    // 経路で解放する。`hookTarget` は安定した背景要素だが、ディスパッチャ経由で統一することで、
    // 通常経路とオーバーレイ経路で個別に `setPointerCapture` や解放処理を実装せずに済む（教訓 5.2 /
    // 5.29）。
    const heldBefore = dispatcher.holdsEditPress;
    dispatcher.pointerDown(PointerDispatcher.normalize(e, x, y), hookTarget);
    if (heldBefore || !dispatcher.holdsEditPress) return;
    // 読み込み中は編集ドラッグを開始させない（離すまで動いたように見えてから消える挙動を防ぐため。
    // B120）。選択とパン操作は拒否しない。
    if (store.getState().refuseEditDuringLoad()) {
      dispatcher.pointerCancel(e.pointerId);
      candidateGesture?.cancel(e.pointerId);
      return;
    }
    // 押下した時点の歴上点が、ドラッグの結果を記録する歴上点になる。
    // 以降は自動再生によって歴上点を進めない。
    options.dragYearHostRef?.current?.pressBegan();
  };
  const onPointerMove = (e: PointerEvent): void => {
    const { x, y } = toSurface(e.clientX, e.clientY);
    const sample = PointerDispatcher.normalize(e, x, y, true);
    dropPressIfReleaseLost(sample);
    dispatcher.pointerMove(sample);
    candidateGesture?.move({ x, y }, e.pointerId);
  };
  // FR-111 のステータスバー用カーソル座標を処理する。地図セル（前述の `mapCell`）に
  // 登録しているため、入力層だけでなくツールのオーバーレイ上の移動も取得できる。
  // React 外のカーソルストアへ間引いて書き込むため、60Hz の移動で毎秒 60 回の React 再描画は
  // 起きない。購読するのは小さな表示ノードだけであり、イベントが何層バブリングしても間引きによって
  // 処理量が抑えられる。逆投影にはレンダラーの矩形補正付き screen→world 変換（当たり判定と
  // 同じもの。教訓 5.29）を再利用し、表示される座標と選択できる座標を一致させる。
  const onCursorMove = (e: PointerEvent): void => {
    lastCursorClient = { x: e.clientX, y: e.clientY };
    publishCursorPosition(e.clientX, e.clientY);
  };
  const onCursorLeave = (): void => {
    // 地図外では座標を非表示にし、表示を既定のステータスラベルへ戻す。
    // 先に保留中の末尾実行を破棄しないと、消去後に古い座標が再設定される（前述の間引きに関する
    // 注記を参照）。
    publishCursorPosition.cancel();
    lastCursorClient = null;
    cursorPositionStore.clear();
  };
  const onPointerUp = (e: PointerEvent): void => {
    const { x, y } = toSurface(e.clientX, e.clientY);
    // パン操作のポインタキャプチャはディスパッチャ自身が解放する（上の pointerDown で設定したため
    // 管理はディスパッチャが担う）。ここでは手動で解放しない。
    dispatcher.pointerUp(PointerDispatcher.normalize(e, x, y));
    // 解放処理の後に候補一覧を表示する。クリックによる最寄り頂点の選択が確定した後に一覧が出る
    // 順序にする。
    candidateGesture?.release({ x, y }, e.pointerId);
  };
  const onPointerCancel = (e: PointerEvent): void => {
    dispatcher.pointerCancel(e.pointerId);
    candidateGesture?.cancel(e.pointerId);
  };
  const onPointerLeave = (): void => {
    dispatcher.pointerLeave();
    // 地図外で離した押下を次の押下まで保留状態にしない。既に表示されている候補一覧はそのまま残す。
    candidateGesture?.leave();
  };
  // ドラッグ中に Escape キーが押されたら、元の位置へ戻して何も確定しない（増分 8A の手直し / 設計書
  // §E.1 V9）。以前は Escape が届いても編集ポートが作成中の形を保持したままで、
  // 離すと移動後の位置で確定していた。ウィンドウのキャプチャフェーズで受け取るのは、
  // 他の Escape 処理（キーボード操作の所有規則、`use-dismissable`、グローバルのショートカット）より
  // 先に処理するためである。ドラッグを取り消した Escape はここで伝播を止め、
  // 選択解除などの後続処理へ渡さない。取り消す操作がなければ何もしない。
  const keyWindow = hookTarget.ownerDocument.defaultView;
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    if (!dispatcher.cancelSelectEdit()) return;
    candidateGesture?.cancel();
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  // BUGHUNT2 の根本修正（FR-96）。地図上ではブラウザや OS 標準のコンテキストメニューを抑止し、
  // 上の pointerdown から開くアプリ独自の右クリックメニューだけを表示する。
  // 抑止しないと標準メニューが独自メニューに重なって表示される。
  // 右クリックメニューの表示要求自体はディスパッチャが pointerdown で発行済みであり、
  // ここでは既定動作を止めるだけである。
  const onContextMenu = (e: MouseEvent): void => e.preventDefault();
  const onWheel = (e: WheelEvent): void => {
    // ページのスクロールを抑止し、ホイール操作をズームとして扱う。
    e.preventDefault();
    const { x, y } = toSurface(e.clientX, e.clientY);
    dispatcher.wheel({ x, y, deltaY: e.deltaY, deltaMode: e.deltaMode });
  };

  hookTarget.addEventListener('pointerdown', onPointerDown);
  hookTarget.addEventListener('pointermove', onPointerMove);
  hookTarget.addEventListener('pointerup', onPointerUp);
  hookTarget.addEventListener('pointercancel', onPointerCancel);
  hookTarget.addEventListener('pointerleave', onPointerLeave);
  hookTarget.addEventListener('contextmenu', onContextMenu);
  // `preventDefault` によるホイール時のページスクロール抑止を有効にするため、
  // `passive: false` を指定する。
  hookTarget.addEventListener('wheel', onWheel, { passive: false });
  keyWindow?.addEventListener('keydown', onKeyDown, true);
  keyWindow?.addEventListener('blur', dropPressesOnWindowLeft);
  hookTarget.ownerDocument.addEventListener('visibilitychange', onDocumentVisibility);
  // カーソル座標のリスナーは、DOM ツリー上で入力層やツールオーバーレイより上位にある地図セルに
  // 登録する。これによりツールのオーバーレイが表面を覆っても座標取得を継続できる。
  mapCell.addEventListener('pointermove', onCursorMove);
  mapCell.addEventListener('pointerleave', onCursorLeave);

  // 追加や分割ツールの描画中に中ボタンのパンとホイールズームが効かない不具合の根本修正。
  // このディスパッチャのカメラ専用入口をツールのオーバーレイへ公開する。
  // ツールの入力オーバーレイは地図の上にあるため（教訓 5.14）、通常はホイールや中ボタンのイベントが
  // 地図へ届かない。ここへ転送することで、背景のリスナーと同じディスパッチャを通るようにする（単一
  // 真実源としてパンとズームの経路を 1 本に保ち、ずれを防ぐ）。
  //
  // クライアント座標は通常リスナーと同じ `toSurface`（`hookTarget` の矩形基準）で変換し、
  // カーソル位置基準のズームが 2 つの入力面でずれないようにする（教訓 5.29）。
  // 左ボタンの入力はツール側が扱うためここへは通さず、ホイールと左ボタン以外のポインタ操作だけを
  // 通す。左ボタン以外のどのボタンでパンするかはディスパッチャのモード×ボタン対応表で判定する。
  cameraInputRef.current = {
    wheel: (clientX, clientY, deltaY, deltaMode): void => {
      const { x, y } = toSurface(clientX, clientY);
      dispatcher.wheel({ x, y, deltaY, deltaMode });
    },
    pointerDown: (e, clientX, clientY): void => {
      // 左ボタンは配置や分割の入力としてツール側が扱うため、ここでパン操作は開始しない。
      // 中ボタンと右ボタンの押下だけをディスパッチャへ渡し、モード×ボタン対応表に従ってパンと
      // コンテキストメニューを切り替える。
      if (e.button === 0) return;
      dropPressBeforeNewPress(e.pointerId);
      // 右ボタン押下ではコンテキストメニュー用の当たり判定を行うため、背景の pointerdown と同じ
      // 「見える＝掴める」の原則に従い、判定前に保留中の再描画をフラッシュする。
      transients.flushRedraw();
      const { x, y } = toSurface(clientX, clientY);
      // イベントが発生したオーバーレイ要素をパン操作のポインタキャプチャ対象としてディスパッチャへ
      // 渡し、オーバーレイ外へ出ても中ボタンのパンを追跡し続けられるようにする（受け入れ基準 3:
      // 押下、移動、解放の連続性保証）。
      //
      // すべての終了経路でディスパッチャがキャプチャの解放を担う点が重要である。
      // パン中のツールやモードの切り替えでは `onModeChange` から `abortAll` が呼ばれ、
      // オーバーレイがアンマウントされる前にキャプチャが解放される。
      // BUGHUNT2 の修正前はキャプチャが残ったままになり、要素削除時のブラウザの暗黙的な解放や次の
      // pointerup に依存していた。
      dispatcher.pointerDown(
        PointerDispatcher.normalize(e, x, y),
        e.currentTarget as Element | null ?? undefined,
      );
    },
    pointerMove: (e, clientX, clientY): void => {
      // 左ボタンを押したままの移動はツールによる描画でありパンではない。
      // ディスパッチャは自身が開始したポインタだけを追跡するため、左押下で開始されていない移動は
      // 何もしない処理として安全に無視される。実行中の中ボタンのパンを更新し続けるために、
      // すべての移動イベントを転送している。
      const { x, y } = toSurface(clientX, clientY);
      const sample = PointerDispatcher.normalize(e, x, y, true);
      dropPressIfReleaseLost(sample);
      dispatcher.pointerMove(sample);
    },
    pointerUp: (e, clientX, clientY): void => {
      const { x, y } = toSurface(clientX, clientY);
      // オーバーレイのポインタキャプチャはディスパッチャ自身が解放する（上の pointerDown で
      // 設定したため管理はディスパッチャが担う）。ここでは手動で解放しない。
      dispatcher.pointerUp(PointerDispatcher.normalize(e, x, y));
    },
    pointerCancel: (pointerId): void => {
      dispatcher.pointerCancel(pointerId);
    },
    // survey F1: 測量中の左ドラッグをパン操作へ委譲する強制パン入口である。
    // 測量用オーバーレイは移動量のしきい値で左ボタンのクリックとドラッグを区別し、クリックは測量、
    // しきい値を超えたドラッグはこの関数へ委譲してパンにする。
    //
    // 正規化したサンプルのボタン種別を中ボタンへ書き換えることで、decideDispatch の単一の
    // PAN_BUTTONS 表に従って全モードで中ボタンと同じパン処理を開始する（単一真実源。
    // オーバーレイ側に別のパン実装を作らない。教訓 5.29）。
    // 基準位置は最初の押下位置とし、しきい値分の移動量は次の move イベントで吸収される。
    // キャプチャ対象はオーバーレイ要素で、すべての終了経路での解放は上の pointerDown と同じく
    // ディスパッチャが担う。以降の move と up は通常の転送経路を通る。
    beginPan: (e, pressClientX, pressClientY): void => {
      dropPressBeforeNewPress(e.pointerId);
      transients.flushRedraw();
      const { x, y } = toSurface(pressClientX, pressClientY);
      const n = PointerDispatcher.normalize(e, x, y);
      dispatcher.pointerDown(
        // 実際に押しているのは左ボタンのままなので、解放判定には左ボタンのビットマスクを使う。
        { ...n, button: POINTER_BUTTON.Middle, pressMask: LEFT_BUTTON_MASK },
        (e.currentTarget as Element | null) ?? undefined,
      );
    },
  };

  // モードまたは選択中ツールが変わったら、進行中のパンや選択を中断し、前のモードやツールの古い
  // 参照が次へ持ち越されないようにする（教訓 5.2、受け入れ基準 6）。
  // ツール切り替え（`store.setActiveTool`）は `setMode` と同じく選択コンテキストを消去するが、
  // `mode` の値は変えない。そのため `mode` だけを監視していると、ドラッグ中のツールバー切り替え後も
  // 編集ドラッグが継続し、離した時点で確定してしまう不具合が起きていた。
  let prevMode = store.getState().mode;
  let prevActiveTool = store.getState().activeTool;
  // 測量モードの開始と終了も入力の切り替えである（B114 の検証）。
  // 測量のオーバーレイが地図を覆ったり外れたりしても、ツールが `null` のままだと `mode` も
  // `activeTool` も変わらないため、以前は明示的な「選択」からのみ破棄されていた。
  // 「読むだけ」の場合も同様である（B117）。破棄しないと、押下したまま測量へ入って離したときに
  // 選択が解除されてしまう。
  let prevSurveyActive = store.getState().survey.active;
  let prevTime = store.getState().currentTime;
  let prevDomain = store.getState().domain;
  let prevLoadNonce = store.getState().projectLoadNonce;
  const unsubscribeMode = store.subscribe((s) => {
    // 制止できずに歴上点や書類が変わった場合は、実行中の編集ドラッグを履歴に記録せず取り消す。
    // 変化後の状態で判定するため、設定値の補正、読み込み、新規作成、元に戻すのいずれが原因でも
    // 同じように扱える（教訓 5.6）。
    if (dispatcher.holdsEditPress) {
      let cause: DragCancelCause | null = null;
      if (s.projectLoadNonce !== prevLoadNonce) cause = DRAG_CANCEL_CAUSE.Project;
      else if (timePointKey(s.currentTime) !== timePointKey(prevTime)) cause = DRAG_CANCEL_CAUSE.Time;
      else if (s.domain !== prevDomain) cause = DRAG_CANCEL_CAUSE.Document;
      if (cause !== null) {
        dispatcher.cancelSelectEdit();
        candidateGesture?.cancel();
        options.dragYearHostRef?.current?.cancelled(cause, s.currentTime);
      }
    }
    prevTime = s.currentTime;
    prevDomain = s.domain;
    prevLoadNonce = s.projectLoadNonce;
    const surveySwitched = s.survey.active !== prevSurveyActive;
    prevSurveyActive = s.survey.active;
    if (s.mode === prevMode && s.activeTool === prevActiveTool && !surveySwitched) return;
    prevMode = s.mode;
    prevActiveTool = s.activeTool;
    dispatcher.onModeChange();
  });

  // 編集ドラッグ中は歴上点を変更しない（所有者の方針 2026-11-01。
  // `docs/ui-redesign/README.md` の B-3）。描画系の 4 ツールと同じ `setCurrentTime` の検査機構を
  // 使うため、自動再生、キーボード操作、時間スライダー、一覧の行選択のいずれからの変更も
  // 止められる。押下状態はこの層が持つため、検査側は状態を読むだけである。
  // 設定値の補正は戻り値が参照されず制止できないため、上記の監視処理で編集ドラッグを取り消す。
  const removeTimeGate = store.getState().addTimeChangeGate((time, source) => {
    if (source === TIME_CHANGE_SOURCE.RangeClamp || !dispatcher.holdsEditPress) return false;
    // 同じ歴上点への書き込みは変更とみなさない。
    if (timePointKey(time) === timePointKey(store.getState().currentTime)) return false;
    options.dragYearHostRef?.current?.timeMoveRefused(source);
    return true;
  });

  // 確認ダイアログが開いた直後に、左ボタンの押下を終了する（B114 の検証）。
  // 「読むだけ」の場合も同様である（B117。Ctrl+P のダイアログ）。
  options.boardOpenedRef.current = (): void => {
    if (dispatcher.holdsEditPress) {
      // 地図を覆う表示が出ると、後続の `pointerleave` が通知なしで終了させてしまうため、
      // 先に明示的に取り消して通知する。
      dispatcher.cancelSelectEdit();
      candidateGesture?.cancel();
      options.dragYearHostRef?.current?.cancelled(
        DRAG_CANCEL_CAUSE.Board,
        store.getState().currentTime,
      );
      return;
    }
    // 地物を押下していない矩形選択なども終了する。ポインタをキャプチャしているため、
    // 地図を覆う表示が出ても `pointerleave` は届かない（B119）。
    const foldedPan = dispatcher.foldPressedLeftPans();
    const foldedSelect = dispatcher.cancelSelectEdit();
    if (foldedPan || foldedSelect) candidateGesture?.cancel();
  };

  // 読み込みを開始したら、状態の反映を待たず即座に取り消す。
  // 反映を待つと、その前にボタンを離した操作が古い書類へ記録され、読み込み完了時に履歴ごと
  // 消去される。実機では OS のダイアログが先にフォーカスを奪う（`dropPressesOnWindowLeft`）が、
  // フォーカス移動には依存しない設計とする。
  if (options.loadStartedRef !== undefined) {
    options.loadStartedRef.current = (): void => {
      if (!dispatcher.holdsEditPress) return;
      dispatcher.cancelSelectEdit();
      candidateGesture?.cancel();
      cancelledFor(true, DRAG_CANCEL_CAUSE.LoadStarted);
    };
  }

  const dispose = (): void => {
    options.boardOpenedRef.current = null;
    if (options.loadStartedRef !== undefined) options.loadStartedRef.current = null;
    removeTimeGate();
    unsubscribeMode();
    unwatchCandidates();
    unwatchHover();
    transients.candidateHover = null;
    candidateGesture?.cancel();
    hookTarget.removeEventListener('pointerdown', onPointerDown);
    hookTarget.removeEventListener('pointermove', onPointerMove);
    hookTarget.removeEventListener('pointerup', onPointerUp);
    hookTarget.removeEventListener('pointercancel', onPointerCancel);
    hookTarget.removeEventListener('pointerleave', onPointerLeave);
    hookTarget.removeEventListener('contextmenu', onContextMenu);
    hookTarget.removeEventListener('wheel', onWheel);
    keyWindow?.removeEventListener('keydown', onKeyDown, true);
    keyWindow?.removeEventListener('blur', dropPressesOnWindowLeft);
    hookTarget.ownerDocument.removeEventListener('visibilitychange', onDocumentVisibility);
    mapCell.removeEventListener('pointermove', onCursorMove);
    mapCell.removeEventListener('pointerleave', onCursorLeave);
    // ホストを破棄する前にカーソル座標の更新を停止する。間引きの末尾実行が破棄済みのレンダラーへ
    // 届くことや、存在しない地図の最後の座標がステータスバーに残り続けることを防ぐためである。
    // 保留中の呼び出しをキャンセルしたうえでフラグも立てておく。
    // キャンセルは既知のタイマーを破棄し、フラグはすでに実行待ちの呼び出しに対する二重の防御として
    // 機能する（教訓 5.2 全経路で破棄）。
    unwatchCursorCamera();
    publishCursorPosition.cancel();
    cursorReadoutDisposed = true;
    cursorPositionStore.clear();
    cameraInputRef.current = null;
  };

  return { dispose };
}
