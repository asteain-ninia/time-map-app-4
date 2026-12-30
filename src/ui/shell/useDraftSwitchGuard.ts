// 分割・輪郭・穴あけの、確定できる点数まで来た下書きを黙って捨てないための見張り。
//
// - ツールの切り替えとロックは、確認を出す前に元へ戻し、「捨てる」と答えたら切り替える。
//   先に切り替えると、切り替え先のツールの入力層が確認のボタンを覆って押せない。
// - 年の移動は `useDraftTimeGate` が動く前に止める。
// - 同じ年の別の地物を一覧で選んだときは、選択が動いてから聞き、［続ける］で戻す。［破棄する］は
//   下書きだけを捨てる。
// - ファイルを開く・新規では聞かずに捨てて知らせる。聞くと、新しい文書の上で前の点を
//   確定できてしまう。

import { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { FeatureId } from '../../domain/ids';
import { EDIT_MODE, type ToolId } from '../state/session';
import type { SessionStore } from '../state/store';

import { DISCARD_REASON, type DiscardReason } from './DraftDiscardConfirm';
import { DRAFT_DISCARD_STRINGS } from './strings';
import { useProjectDrawing } from './project-drawing';
import { selectionDisplacesDrawing, shouldAnnounceUnconfirmedDrawingExit } from './draft-selection';
import { useDraftGate } from './useDraftGate';
import { DRAFT_LOSS_CAUSE, useDraftTimeGate, type DraftLostHandler } from './useDraftTimeGate';

/** 「捨てる」と答えられて初めて実行する切替先。 */
interface ToolSwitchIntent {
  /** 鍵を閉じようとしていた（＝道具の持ち替えではない）。 */
  readonly lock: boolean;
  /** 構えようとしていた道具（`null` は「道具を外す」）。 */
  readonly tool: ToolId | null;
}

/** 「捨てる」と答えられて初めて動かす年。道具は降りない。 */
interface TimeMoveIntent {
  readonly moveTime: () => void;
}

/** 一覧で別の地物を選んだ。「続ける」で選択を戻す先を持つ。 */
interface SelectionMoveIntent {
  readonly restoreSelection: FeatureId | null;
}

/** 「捨てる」と答えたら、別の地物を選んでツールを替える（右クリックから）。 */
interface SwitchOnFeatureIntent {
  readonly switchTool: (discardedDraft?: string, approvedDiscard?: () => void) => void;
  readonly retainTool: boolean;
  readonly approvalOnly?: boolean | undefined;
}

type GuardIntent = ToolSwitchIntent | TimeMoveIntent | SelectionMoveIntent | SwitchOnFeatureIntent;

export interface DraftSwitchGuardOptions<S> {
  readonly store: StoreApi<SessionStore<S>>;
  /** この道具の id。構えているかの判定と、板を出したときに戻す先。 */
  readonly toolId: ToolId;
  /**
   * ツールの切り替えやロックの前に確認を求める下書きか。確定できる点数か、形を確定して名前などを
   * 入力しているとき。
   */
  readonly asksOnToolSwitch: boolean;
  readonly drawingIdentity?: object | null | undefined;
  /** 道具が掴んでいる地物。選択を外してこれを選び直しても、描きかけを捨てるか聞かない。 */
  readonly heldTargetId?: FeatureId | null | undefined;
  /**
   * 年を変える前に確認を求める下書きか。省略すると {@link asksOnToolSwitch} と同じ。切った形は
   * 打った年の形から作ったものなので、年だけ進めると別の年の形を記録してしまう。
   */
  readonly asksOnTimeMove?: boolean | undefined;
  /** 打ちかけの頂点の数（板の文言と、捨てたことの報せに出す）。 */
  readonly vertexCount: number;
  /** 構えたときに走らせる（道具の `start()`）。 */
  readonly onArm: () => void;
  /** 降りるときに走らせる（道具の `resetForSwitch()`。下書きごと捨てる）。 */
  readonly onDisarm: () => void;
  /** 点だけを捨てる（対象もツールも残す）。Escape の確認で「捨てる」と答えたとき。 */
  readonly onDiscardPoints: () => void;
  /**
   * 年の移動時の［破棄する］。どの段階からでも、対象を保持したまま描き直せる状態へ戻す。省略すると
   * {@link onDiscardPoints}。
   */
  readonly onDiscardForTimeMove?: (() => void) | undefined;
  /** いま捨てると失うものの説明（空文字は何も失わない）。省略すると頂点の数で言う。 */
  readonly describeDraft?: (() => string) | undefined;
  /** 捨てた頂点の数を報せる口（状態行の「直前の結果」）。 */
  readonly onDraftDiscarded?: ((count: number) => void) | undefined;
  /** 年の移動・設定の補正・読み込みで捨てたものを報せる口（状態行の言い方が理由で変わる）。 */
  readonly onDraftLost?: DraftLostHandler | undefined;
  /** 一覧で選んで下書きを片付けたあとに視点を合わせる口（板のあいだは視点を止めている）。 */
  readonly onFocusSelection?: (() => void) | undefined;
  /** 選択を動かすと聞く下書きを持っているかの変化を、宿主へ知らせる口（視点を止めるため）。 */
  readonly onDraftHeldChange?: ((held: boolean) => void) | undefined;
}

export interface DraftSwitchGuard {
  /** この道具を構えているか。 */
  readonly armed: boolean;
  /** 板を出している理由（出していなければ null）。 */
  readonly pending: DiscardReason | null;
  /**
   * 確認が表示されているか、表示が決まった状態か。同じ描画で後から動く effect は、`pending` がまだ
   * 古いのでこちらを読む。
   */
  readonly isBoardOpen: () => boolean;
  /** 板に出す頂点の数。 */
  readonly vertexCount: number;
  /** Escape の確認を出す。確定できる点数に届かない下書きでは呼ばず、聞かずに捨てる。 */
  readonly askOnEscape: () => void;
  /** ［続ける］。切り替えはもう戻してあるので、閉じるだけ。 */
  readonly keep: () => void;
  /** ［破棄する］。下書きを捨て、切替先があればそこで初めて構える。 */
  readonly discard: () => void;
}

export function useDraftSwitchGuard<S>(
  options: DraftSwitchGuardOptions<S>,
): DraftSwitchGuard {
  const { store, toolId, asksOnToolSwitch, vertexCount } = options;
  const asksOnTimeMove = options.asksOnTimeMove ?? asksOnToolSwitch;

  const mode = useStore(store, (s) => s.mode);
  const activeTool = useStore(store, (s) => s.activeTool);
  const armed = mode === EDIT_MODE.Edit && activeTool === toolId;

  useProjectDrawing(store, () => armed && asksOnTimeMove ? options.drawingIdentity ?? null : null);

  const [pending, setPending] = useState<DiscardReason | null>(null);
  // 確認が出ているか。effect が古い値を読まないように ref で持つ。
  const pendingRef = useRef<DiscardReason | null>(null);
  pendingRef.current = pending;
  const intentRef = useRef<GuardIntent | null>(null);
  // 入力のたびに effect が走らないように、ref から読む。
  const draftRef = useRef({ has: asksOnToolSwitch, count: vertexCount });
  draftRef.current = { has: asksOnToolSwitch, count: vertexCount };
  const armRef = useRef(options.onArm);
  armRef.current = options.onArm;
  const disarmRef = useRef(options.onDisarm);
  disarmRef.current = options.onDisarm;
  const discardPointsRef = useRef(options.onDiscardPoints);
  discardPointsRef.current = options.onDiscardPoints;
  const discardedRef = useRef(options.onDraftDiscarded);
  discardedRef.current = options.onDraftDiscarded;
  const discardForTimeMoveRef = useRef(options.onDiscardForTimeMove ?? options.onDiscardPoints);
  discardForTimeMoveRef.current = options.onDiscardForTimeMove ?? options.onDiscardPoints;
  const describeRef = useRef<() => string>(() => '');
  describeRef.current =
    options.describeDraft ??
    (() => (vertexCount > 0 ? DRAFT_DISCARD_STRINGS.discarded(vertexCount) : ''));
  const lostRef = useRef(options.onDraftLost);
  lostRef.current = options.onDraftLost;
  const focusSelectionRef = useRef(options.onFocusSelection);
  focusSelectionRef.current = options.onFocusSelection;
  const asksRef = useRef(asksOnTimeMove);
  asksRef.current = asksOnTimeMove;
  const heldTargetRef = useRef<FeatureId | null>(options.heldTargetId ?? null);
  heldTargetRef.current = options.heldTargetId ?? null;
  const activeFeature = useStore(store, (s) => s.activeFeature);
  // 監視の基準。確認が表示されている間は更新しない。更新すると、元へ戻した動きが新しい変化として
  // 扱われる。
  const selectionBaseRef = useRef<FeatureId | null>(activeFeature);

  const loadNonce = useStore(store, (s) => s.projectLoadNonce);
  const loadNonceRef = useRef(loadNonce);

  const prevArmedRef = useRef(false);
  useEffect(() => {
    const prev = prevArmedRef.current;
    if (loadNonceRef.current !== loadNonce) {
      // ファイルを開いた・新規にした ―― 聞かずに捨てて言う（冒頭の注記）。
      loadNonceRef.current = loadNonce;
      const what = prev ? describeRef.current() : '';
      intentRef.current = null;
      setPending(null);
      selectionBaseRef.current = store.getState().activeFeature;
      prevArmedRef.current = armed;
      if (prev) disarmRef.current();
      if (armed) armRef.current();
      if (what !== '') {
        lostRef.current?.(what, DRAFT_LOSS_CAUSE.ProjectSwitched, store.getState().currentTime);
      }
      return;
    }
    if (armed === prev) return;
    if (pendingRef.current !== null && !draftRef.current.has && !asksRef.current) {
      // 確認が出ている間にツールが下書きを捨てて終わったら、確認も閉じる。閉じないと、
      // 見えない確認がキーボードを取ったままになる。
      intentRef.current = null;
      pendingRef.current = null;
      setPending(null);
    }
    if (prev && !armed && (pendingRef.current !== null || draftRef.current.has)) {
      // ツールを元へ戻してから確認する。確認が出ている間に別の切り替えが来たら、切り替え先だけを
      // 差し替える。確認を待たずに進めると、答える前に下書きが消える。
      const st = store.getState();
      const locked = st.mode === EDIT_MODE.View;
      intentRef.current = { lock: locked, tool: st.activeTool };
      // 鍵を閉じたのなら、まず開ける（`setMode` は道具を外すので順序が要る）。
      if (locked) store.getState().setMode(EDIT_MODE.Edit);
      store.getState().setActiveTool(toolId);
      // 既に出ている板の理由は書き換えない（「なぜ聞いているか」が途中で変わらない）。
      if (pendingRef.current === null) {
        setPending(locked ? DISCARD_REASON.Lock : DISCARD_REASON.Tool);
      }
      return;
    }
    prevArmedRef.current = armed;
    if (armed) {
      armRef.current();
    } else {
      const lost = draftRef.current.count;
      if (prev && shouldAnnounceUnconfirmedDrawingExit(toolId, store.getState(), lost)) {
        discardedRef.current?.(lost);
      } else if (prev && lost === 0) {
        // 名前などを入力している段階は頂点が 0 なので、失うものの説明で知らせる。
        const what = describeRef.current();
        if (what !== '' && shouldAnnounceUnconfirmedDrawingExit(toolId, store.getState(), 1)) {
          lostRef.current?.(what, DRAFT_LOSS_CAUSE.ToolSwitched, store.getState().currentTime);
        }
      }
      disarmRef.current();
    }
    // ほかの値は ref から読む。
  }, [armed, loadNonce, store, toolId]);

  // 同じ年の別の地物を一覧で選んだ。確認が閉じたら見直すため、`pending` も鍵に入れる。
  useEffect(() => {
    const prev = selectionBaseRef.current;
    if (prev === activeFeature) return;
    if (pendingRef.current !== null) return;
    const displaced = selectionDisplacesDrawing(prev, activeFeature, heldTargetRef.current);
    if (armed && displaced && asksRef.current) {
      intentRef.current = { restoreSelection: prev };
      pendingRef.current = DISCARD_REASON.Select;
      setPending(DISCARD_REASON.Select);
      return;
    }
    selectionBaseRef.current = activeFeature;
    if (!armed || !displaced) return;
    const lost = draftRef.current.count;
    if (lost === 0) return;
    discardForTimeMoveRef.current();
    discardedRef.current?.(lost);
    focusSelectionRef.current?.();
  }, [armed, activeFeature, pending]);

  const heldChangeRef = useRef(options.onDraftHeldChange);
  heldChangeRef.current = options.onDraftHeldChange;
  const onDraftHeldChange = options.onDraftHeldChange;
  const draftHeld = armed && (asksOnTimeMove || vertexCount > 0);
  useEffect(() => {
    if (onDraftHeldChange === undefined) return;
    onDraftHeldChange(draftHeld);
    return () => onDraftHeldChange(false);
  }, [draftHeld, onDraftHeldChange]);

  useDraftTimeGate({
    store,
    isBoardOpen: () => pendingRef.current !== null,
    hasDraft: armed && (asksOnTimeMove || vertexCount > 0),
    asks: asksOnTimeMove,
    onAsk: (moveTime) => {
      intentRef.current = { moveTime };
      setPending(DISCARD_REASON.Time);
    },
    onDiscardSilently: () => {
      const what = describeRef.current();
      discardForTimeMoveRef.current();
      // 年の移動の続きは描画より先に走るので、下書きがもう無いことを先に伝える。
      heldChangeRef.current?.(false);
      return what;
    },
    onMovedAfterDiscard: (what) => {
      if (what !== '') lostRef.current?.(what, DRAFT_LOSS_CAUSE.TimeMoved, store.getState().currentTime);
    },
    onRangeClamped: (time) => {
      const what = describeRef.current();
      intentRef.current = null;
      setPending(null);
      discardForTimeMoveRef.current();
      if (what !== '') lostRef.current?.(what, DRAFT_LOSS_CAUSE.RangeClamped, time);
    },
  });

  useDraftGate(store, (proceed, retainTool, reason, approvalOnly) => {
    if (reason === DISCARD_REASON.Lock && pendingRef.current !== null) return armed;
    if (!armed || !asksOnToolSwitch) return false;
    intentRef.current = { switchTool: proceed, retainTool, approvalOnly };
    setPending(reason ?? DISCARD_REASON.Tool);
    return true;
  });

  const askOnEscape = useCallback(() => {
    intentRef.current = null;
    setPending(DISCARD_REASON.Escape);
  }, []);

  const keep = useCallback(() => {
    const intent = intentRef.current;
    intentRef.current = null;
    setPending(null);
    // 選択はもう動いているので戻す。
    if (intent !== null && 'restoreSelection' in intent) {
      store.getState().setActiveFeature(intent.restoreSelection);
    }
  }, [store]);

  const discard = useCallback(() => {
    const intent = intentRef.current;
    intentRef.current = null;
    setPending(null);
    // 次の確認を断れる間は、道具の下書きを捨てない。
    if (intent !== null && 'switchTool' in intent && intent.approvalOnly) {
      let consumed = false;
      intent.switchTool(undefined, () => {
        if (consumed) return;
        consumed = true;
        const lost = draftRef.current.count;
        const what = describeRef.current();
        discardForTimeMoveRef.current();
        heldChangeRef.current?.(false);
        if (lost > 0) discardedRef.current?.(lost);
        else if (what !== '') lostRef.current?.(what, DRAFT_LOSS_CAUSE.SelectionMoved, store.getState().currentTime);
      });
      return;
    }
    const lost = draftRef.current.count;
    if (intent !== null && 'restoreSelection' in intent) {
      // 選んだ地物を残し、下書きだけを捨てる。視点はここで合わせる。
      const what = describeRef.current();
      selectionBaseRef.current = store.getState().activeFeature;
      discardForTimeMoveRef.current();
      if (lost > 0) discardedRef.current?.(lost);
      else if (what !== '') lostRef.current?.(what, DRAFT_LOSS_CAUSE.SelectionMoved, store.getState().currentTime);
      focusSelectionRef.current?.();
      return;
    }
    if (intent !== null && 'moveTime' in intent) {
      // 下書きだけを捨てて年を動かす。Escape の 1 段戻りは、名前の入力中だと対象まで外すので
      // 使わない。
      const what = describeRef.current();
      discardForTimeMoveRef.current();
      heldChangeRef.current?.(false);
      intent.moveTime();
      if (what !== '') {
        lostRef.current?.(what, DRAFT_LOSS_CAUSE.TimeMoved, store.getState().currentTime);
      }
      return;
    }
    const discardedDraft = intent !== null && 'switchTool' in intent ? describeRef.current() : undefined;
    // 素性を入れている局面は頂点の数で言えない。降りる前に失うものの文を取る。
    const lostWhat = lost === 0 ? describeRef.current() : '';
    if (intent !== null && 'switchTool' in intent && intent.retainTool) {
      // 同じ地物に錨を作るときは、年を動かすときと同じく道具と対象を保つ。
      discardForTimeMoveRef.current();
      heldChangeRef.current?.(false);
    } else if (intent === null) {
      // 利用者自身の Escape ―― 1 段ぶん（点列だけ）を捨てる。対象も道具も保つ。
      discardPointsRef.current();
    } else {
      // 道具の持ち替え・鍵 ―― この道具から降りるので、下書きごと畳む。
      disarmRef.current();
      prevArmedRef.current = false;
    }
    if (lost > 0) discardedRef.current?.(lost);
    else if (
      intent !== null &&
      !('switchTool' in intent && intent.retainTool) &&
      lostWhat !== ''
    ) {
      // 失うものを知らせる。歴史の錨を作る続き（retainTool）は、続きの処理が知らせるのでここでは
      // 出さない。
      lostRef.current?.(lostWhat, DRAFT_LOSS_CAUSE.ToolSwitched, store.getState().currentTime);
    }
    if (intent === null) return;
    if ('switchTool' in intent) {
      intent.switchTool(discardedDraft);
      return;
    }
    const st = store.getState();
    if (intent.lock) {
      st.setMode(EDIT_MODE.View);
      return;
    }
    st.setActiveTool(intent.tool);
  }, [store]);

  const isBoardOpen = useCallback(() => pendingRef.current !== null, []);

  return { armed, pending, isBoardOpen, vertexCount, askOnEscape, keep, discard };
}
