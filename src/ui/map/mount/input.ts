// 地図の入力。ディスパッチャをカメラと当たり判定につなぎ、DOM のリスナーを登録する。ツールの入力の
// 層から来るパンとズームも、同じディスパッチャを通す。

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

export interface MountInputOptions {
  readonly store: MountStore;
  /** カメラの唯一の読み書き用ポート。描画側と同じ実体を使う。 */
  readonly ports: AddHostPorts;
  /** pointer・wheel・contextmenu のリスナーを付ける、地図の入力の層。 */
  readonly hookTarget: HTMLElement;
  /** カーソルの座標を読むための、地図のセル。ツールの入力の層の上の移動も届く。 */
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
  /** 頂点の候補一覧。押した所の近くに頂点が 2 つ以上あり、動かさずに離したときだけ出す。 */
  readonly vertexCandidates?: {
    readonly store: VertexCandidateStore;
    readonly probe: (point: {
      readonly x: number;
      readonly y: number;
    }) => readonly DescribedVertexCandidate[];
    readonly nameOf: (featureId: FeatureId) => string;
  };
  /**
   * ダイアログが開いたことを受け取る関数の置き場。ここで設定し、呼び出し側が開いた直後に呼ぶ。
   * 押している途中なら、その押下を取り消す。
   */
  readonly boardOpenedRef: MutableRefObject<(() => void) | null>;
  /** 読み込みの開始を受け取る関数の置き場。編集のドラッグの途中なら、記録せずに取り消す。 */
  readonly loadStartedRef?: MutableRefObject<(() => void) | null>;
  /** 編集のドラッグの間の年の扱いを、呼び出し側へ知らせる口（{@link DragYearHost}）。 */
  readonly dragYearHostRef?: MutableRefObject<DragYearHost | null>;
  /** ホイールの 1 目盛りごとに、倍率を変える前に呼ぶ関数の置き場（上限・下限の断りに使う）。 */
  readonly wheelZoomNoticeRef?: MutableRefObject<
    ((direction: ZoomDirection, zoomBefore: number, range: ZoomRange) => void) | null
  >;
}

export interface MountInput {
  /** 後始末。購読とリスナーを外し、カーソルの座標の更新を止める。 */
  readonly dispose: () => void;
}

/** ディスパッチャを作り、リスナーを登録する。 */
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

  // カメラは描画と同じものを使う。追加は専用の入力の層が扱うので、ここでは何もしない。
  const cameraPort: CameraPort = {
    read: () => ports.readCamera(),
    write: (camera) => {
      // ここへ書くと onCameraChange が呼ばれ、ストアへも反映される。ここでストアへ直接書かない
      // （全体表示などの変更と経路を分けない）。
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
    // 設定の変更がすぐ効くよう、範囲はホイールのたびに読む。
    getZoomRange: () => ports.effectiveZoomRange(),
    onWheelZoom: (direction, zoomBefore, range) =>
      options.wheelZoomNoticeRef?.current?.(direction, zoomBefore, range),
  });

  // クライアントの座標を、地図の左上を基準にした CSS px に直す。
  const toSurface = (clientX: number, clientY: number): { x: number; y: number } => {
    const box = hookTarget.getBoundingClientRect();
    return { x: clientX - box.left, y: clientY - box.top };
  };

  // 頂点の候補一覧の、押下・移動・解放。歴上点・ツール・カメラなどが変わったら一覧を消す。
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
  // 候補一覧で行に乗せた頂点を、地図の上で囲む。
  const unwatchHover =
    vertexCandidates === undefined
      ? (): void => {}
      : vertexCandidates.store.subscribeHover((hover) => {
          transients.candidateHover = hover;
          transients.scheduleEditPreviewRedraw();
        });

  // カーソルの座標を、間を空けてステータスバーへ渡す（移動のたびに React を描き直さない）。
  // 最後の位置は必ず渡す。
  //
  // 遅れて届く最後の分は、地図の外へ出たときと後始末のときに取り消す。取り消さないと、
  // 消した座標がまた出たり、破棄したレンダラーを使ったりする。
  let cursorReadoutDisposed = false;
  // 地図の上にある間の、最後のポインターの位置。カメラだけが変わったときに、座標を計算し直すのに
  // 使う。
  let lastCursorClient: { readonly x: number; readonly y: number } | null = null;
  const publishCursorPosition = throttleTrailing(
    (clientX: number, clientY: number): void => {
      if (cursorReadoutDisposed) return;
      cursorPositionStore.set(ports.screenToWorld(clientX, clientY));
    },
    CURSOR_READOUT_INTERVAL_MS,
    BROWSER_CLOCK,
  );

  // カメラが変わったら、座標を計算し直す。
  let prevCamera = store.getState().camera;
  const unwatchCursorCamera = store.subscribe((s) => {
    if (s.camera === prevCamera) return;
    prevCamera = s.camera;
    if (lastCursorClient !== null) publishCursorPosition(lastCursorClient.x, lastCursorClient.y);
  });
  // ボタンの解放を取りこぼした押下は、記録せずに取り消す。残すと、歴上点が変えられないままになり、
  // 次のクリックの解放が古いドラッグの確定になる。パンも終えるが、断りは出さない。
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
   * 同じポインターの `pointerdown` がもう一度来たら、前の解放を取りこぼしている（押している
   * 間にほかのボタンを押しても `pointerdown` は来ない）。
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
    // 待っている描画を先に実行する。描画は間引いているので、そのままだと、見えている地物と違う
    // 地物に当たることがある。
    transients.flushRedraw();
    const { x, y } = toSurface(e.clientX, e.clientY);
    // 一覧は押すたびに閉じ、要るときだけ出し直す。
    candidateGesture?.press(
      { x, y },
      pointerButtonFromCode(e.button) === POINTER_BUTTON.Left,
      e.pointerId,
    );
    // ポインターの捕捉と解放は、ディスパッチャに任せる。
    const heldBefore = dispatcher.holdsEditPress;
    dispatcher.pointerDown(PointerDispatcher.normalize(e, x, y), hookTarget);
    if (heldBefore || !dispatcher.holdsEditPress) return;
    // 読み込み中は編集のドラッグを始めない。選択とパンはできる。
    if (store.getState().refuseEditDuringLoad()) {
      dispatcher.pointerCancel(e.pointerId);
      candidateGesture?.cancel(e.pointerId);
      return;
    }
    // 押したときの歴上点に記録するので、ここから自動再生を進めない。
    options.dragYearHostRef?.current?.pressBegan();
  };
  const onPointerMove = (e: PointerEvent): void => {
    const { x, y } = toSurface(e.clientX, e.clientY);
    const sample = PointerDispatcher.normalize(e, x, y, true);
    dropPressIfReleaseLost(sample);
    dispatcher.pointerMove(sample);
    candidateGesture?.move({ x, y }, e.pointerId);
  };
  // カーソルの座標。当たり判定と同じ変換を使う。
  const onCursorMove = (e: PointerEvent): void => {
    lastCursorClient = { x: e.clientX, y: e.clientY };
    publishCursorPosition(e.clientX, e.clientY);
  };
  const onCursorLeave = (): void => {
    // 遅れて届く分を先に取り消す。後だと、消した座標がまた出る。
    publishCursorPosition.cancel();
    lastCursorClient = null;
    cursorPositionStore.clear();
  };
  const onPointerUp = (e: PointerEvent): void => {
    const { x, y } = toSurface(e.clientX, e.clientY);
    dispatcher.pointerUp(PointerDispatcher.normalize(e, x, y));
    // クリックの選択が決まってから、一覧を出す。
    candidateGesture?.release({ x, y }, e.pointerId);
  };
  const onPointerCancel = (e: PointerEvent): void => {
    dispatcher.pointerCancel(e.pointerId);
    candidateGesture?.cancel(e.pointerId);
  };
  const onPointerLeave = (): void => {
    dispatcher.pointerLeave();
    // 地図の外で離した押下を残さない。出ている一覧はそのままにする。
    candidateGesture?.leave();
  };
  // ドラッグの途中の Escape で、元の位置へ戻す。window のキャプチャの段階で受け取り、
  // 取り消したときは伝播を止める（同じ Escape で選択まで解除されないように）。
  const keyWindow = hookTarget.ownerDocument.defaultView;
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    if (!dispatcher.cancelSelectEdit()) return;
    candidateGesture?.cancel();
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  // ブラウザの右クリックメニューを出さない。アプリのメニューは pointerdown で開いている。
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
  // `preventDefault` を効かせるため `passive: false` にする。
  hookTarget.addEventListener('wheel', onWheel, { passive: false });
  keyWindow?.addEventListener('keydown', onKeyDown, true);
  keyWindow?.addEventListener('blur', dropPressesOnWindowLeft);
  hookTarget.ownerDocument.addEventListener('visibilitychange', onDocumentVisibility);
  // 入力の層より上の地図のセルに付ける。ツールの入力の層が覆っていても届く。
  mapCell.addEventListener('pointermove', onCursorMove);
  mapCell.addEventListener('pointerleave', onCursorLeave);

  // ツールの入力の層から、パンとズームを受ける口。ツールの層が地図を覆うので、
  // ここへ渡してもらわないと、描いている間に中ボタンのパンとホイールが効かない。左ボタンはツールが
  // 使うので、受けない。
  cameraInputRef.current = {
    wheel: (clientX, clientY, deltaY, deltaMode): void => {
      const { x, y } = toSurface(clientX, clientY);
      dispatcher.wheel({ x, y, deltaY, deltaMode });
    },
    pointerDown: (e, clientX, clientY): void => {
      if (e.button === 0) return;
      dropPressBeforeNewPress(e.pointerId);
      // 当たり判定の前に、待っている描画を実行する。
      transients.flushRedraw();
      const { x, y } = toSurface(clientX, clientY);
      // 捕捉先は、イベントが起きたツールの層にする。層の外へ出ても追える。
      // 解放はディスパッチャがする。
      dispatcher.pointerDown(
        PointerDispatcher.normalize(e, x, y),
        e.currentTarget as Element | null ?? undefined,
      );
    },
    pointerMove: (e, clientX, clientY): void => {
      // 始めていないポインターの移動は、ディスパッチャが無視する。
      const { x, y } = toSurface(clientX, clientY);
      const sample = PointerDispatcher.normalize(e, x, y, true);
      dropPressIfReleaseLost(sample);
      dispatcher.pointerMove(sample);
    },
    pointerUp: (e, clientX, clientY): void => {
      const { x, y } = toSurface(clientX, clientY);
      dispatcher.pointerUp(PointerDispatcher.normalize(e, x, y));
    },
    pointerCancel: (pointerId): void => {
      dispatcher.pointerCancel(pointerId);
    },
    // 計測中の左ドラッグを、パンとして始める。計測の層が、しきい値を超えたときに呼ぶ。
    // ボタンを中ボタンに書き換えて、同じ経路に通す。基準は最初に押した位置。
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

  // モードかツールが変わったら、進行中の操作を捨てる（教訓 5.2）。ツールだけが
  // 変わることもあるので、両方を見る。
  let prevMode = store.getState().mode;
  let prevActiveTool = store.getState().activeTool;
  // 計測の開始と終了でも捨てる。モードもツールも変わらないことがあるので、別に見る。
  let prevSurveyActive = store.getState().survey.active;
  let prevTime = store.getState().currentTime;
  let prevDomain = store.getState().domain;
  let prevLoadNonce = store.getState().projectLoadNonce;
  const unsubscribeMode = store.subscribe((s) => {
    // 止められずに歴上点か書類が変わったら、編集のドラッグを記録せずに取り消す。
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

  // 編集のドラッグの間は、歴上点を変えさせない（`docs/ui-redesign/README.md` の B-3）。
  // 設定の補正だけは止められないので、上の監視が取り消す。
  const removeTimeGate = store.getState().addTimeChangeGate((time, source) => {
    if (source === TIME_CHANGE_SOURCE.RangeClamp || !dispatcher.holdsEditPress) return false;
    // 同じ歴上点への書き込みは変更とみなさない。
    if (timePointKey(time) === timePointKey(store.getState().currentTime)) return false;
    options.dragYearHostRef?.current?.timeMoveRefused(source);
    return true;
  });

  // ダイアログが開いたら、左ボタンの押下を終える。
  options.boardOpenedRef.current = (): void => {
    if (dispatcher.holdsEditPress) {
      // 先に取り消す。後だと、`pointerleave` が知らせずに終えてしまう。
      dispatcher.cancelSelectEdit();
      candidateGesture?.cancel();
      options.dragYearHostRef?.current?.cancelled(
        DRAG_CANCEL_CAUSE.Board,
        store.getState().currentTime,
      );
      return;
    }
    // 矩形選択なども終える。捕捉しているので `pointerleave` は届かない。
    const foldedPan = dispatcher.foldPressedLeftPans();
    const foldedSelect = dispatcher.cancelSelectEdit();
    if (foldedPan || foldedSelect) candidateGesture?.cancel();
  };

  // 読み込みが始まったら、反映を待たずに取り消す。待つと、その前に離した操作が、もう替わる書類へ
  // 記録される。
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
    // 後始末。遅れて届く分が、破棄したレンダラーを使わないようにする。
    unwatchCursorCamera();
    publishCursorPosition.cancel();
    cursorReadoutDisposed = true;
    cursorPositionStore.clear();
    cameraInputRef.current = null;
  };

  return { dispose };
}
