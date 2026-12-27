// UI layer (U20 / shell): **確定できる点数まで来ている下書きを、黙って捨てない**ための
// 見張り（設計書 §D.4.1 の 3 と表の 1 行目。増分 5 の手直し 2 回目）。
//
// 追加の道具（面・線・点）は増分 5 の手直し A3 でこの形になっていたが、**点列を打つ
// 残り 3 つの道具**（分ける の分断線・輪郭・穴あけ）には入っていなかった ―― 実測で
// 輪郭 4 点・穴あけ 4 点・分断線 2 点が、Escape でも道具の持ち替えでも鍵を閉じても
// **確認なしに消えた**。同じ規定を 4 通りに書き分けないよう、見張りをここ 1 本に置く。
//
// --- 「板が開いている間は切替先を構えない」（この手直しの本筋）------------------
//
// 旧版は **先に道具が切り替わってから**「捨てますか」を出し、［続ける］で元の道具へ
// 戻していた。これには 2 つの害があった:
//
//   ・板が出ているあいだ **切替先の道具が構えられている**ので、その道具の入力ブリッジが
//     地図（と板）を覆う。板のボタンの上に透明な層が乗り、マウスでは押せなかった
//     （`elementFromPoint` が `knife-input-layer` を返した）。板の外を押せば切替先が
//     対象を掴み、選択理由の板が二重に出た。
//   ・鍵を閉じる経路では **一瞬とはいえ「読むだけ」なのに下書きが生きている**状態ができ、
//     その状態から確認なしで view へ抜ける道が残っていた。
//
// そこで **遷移そのものを差し止める**: 板を出す瞬間に元の道具（と鍵）へ戻し、切替先は
// 「捨てる」と答えられて初めて構える。［続ける］は文字どおり何もしない。
//
// 見張りが「基準を進めない」のは追加の道具と同じ理由である（板が出ているあいだに基準を
// 進めると、戻した動きそのものが新しい変化に見えて板が閉じなくなる）。
//
// **年の移動も同じ 2 択**（B112。設計書 §D.2 の☆☆）。関門は `useDraftTimeGate` の 1 本で、
// 年はストアの入口で止まるので、ここには戻す動きが無い。
//
// **ファイルを開く・新規は聞かない**（B112）。読み込みは道具と鍵を同じコミットで畳むので、見張りには
// 鍵を閉じたのと同じに見える。世代の印（`projectLoadNonce`。教訓 5.96）で先に見分け、下書きを
// 捨てて状態行で言う。板を出すと、新しい書類の上で前の点列を確定できてしまう。
//
// **同じ年の別の地物を一覧で選んだときも同じ 2 択**（B118。追加の道具と同じ形）。選択は年と違って
// 入口で止めないので、動いたのを見て聞き、［続ける］で戻す。［破棄する］は年の移動と同じく下書きだけを
// 捨てて対象は掴んだまま（通史の行で別の年の地物を選んだときと同じ結果になる）。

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

/** 「捨てる」と答えられて初めて、別の地物を選んで道具を替える（右クリックから。B386）。 */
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
   * 道具を切り替える・ロックを閉じる前に確認する下書きか（確定できる点数、または形を確定して属性を
   * 入力している状態。B406 所有者裁定 2026-12-22）。
   */
  readonly asksOnToolSwitch: boolean;
  readonly drawingIdentity?: object | null | undefined;
  /** 道具が掴んでいる地物。選択を外してこれを選び直しても、描きかけを捨てるか聞かない（B424）。 */
  readonly heldTargetId?: FeatureId | null | undefined;
  /**
   * 年を変更する前に確認する下書きか。省略すると {@link asksOnToolSwitch} と同じ。年の移動でも属性を入力している
   * 状態で確認するため、道具ごとに分けて渡せる形にしてある。切った形・くり抜く形は打った年の形から作ったもので、
   * 年だけ進めると別の年の形を記録することになる。
   */
  readonly asksOnTimeMove?: boolean | undefined;
  /** 打ちかけの頂点の数（板の文言と、捨てたことの報せに出す）。 */
  readonly vertexCount: number;
  /** 構えたときに走らせる（道具の `start()`）。 */
  readonly onArm: () => void;
  /** 降りるときに走らせる（道具の `resetForSwitch()`。下書きごと捨てる）。 */
  readonly onDisarm: () => void;
  /**
   * **点列だけ**を捨てる（対象も道具も保つ）。利用者自身の Escape で「捨てる」と
   * 答えられたときに走る ―― 設計書 §D.4.1 の表の 1 行目が言う 1 段ぶんである。
   */
  readonly onDiscardPoints: () => void;
  /**
   * 年の移動の［破棄する］（B112）。Escape の 1 段戻りとは別の処理で、**どの状態からでも対象を
   * 選択したまま描き直せる状態へ戻す**。省略すると {@link onDiscardPoints}（状態が点列だけの道具）。
   */
  readonly onDiscardForTimeMove?: (() => void) | undefined;
  /**
   * いま破棄すると失うものの説明文（空文字は何も失わない）。省略すると頂点の数で表示する。確定後の
   * 段階など頂点の数で表現できない道具が渡す。
   */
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
   * いま板が表示されているか、表示すると決めたところか。選択の監視が板を開くと決めた effect と同じ
   * タイミングで実行される後続の effect は、`pending` がまだ古いのでこちらを読む。
   */
  readonly isBoardOpen: () => boolean;
  /** 板に出す頂点の数。 */
  readonly vertexCount: number;
  /**
   * 利用者自身の Escape で確認を出す。**呼ぶ前に「確定できる点数か」を判断すること**。それ未満の
   * 下書きは確認せずに破棄する（押し直せば済む＝§D.4.1 の 3）。
   */
  readonly askOnEscape: () => void;
  /** ［続ける］。切替先はもう戻してあるので、板を閉じるだけ。 */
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
  // 見張りの中から「いま板が出ているか」を読む（effect の閉包は 1 コミット古いことがある）。
  const pendingRef = useRef<DiscardReason | null>(null);
  pendingRef.current = pending;
  const intentRef = useRef<GuardIntent | null>(null);
  // 下書きの量は毎レンダー変わる。監視用の effect は依存に `armed` だけを入れるので、中で読む値は
  // ref 越しに参照する（依存に入れると入力のたびに再実行される）。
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
  // 見張りの基準（板が開いているあいだは進めない。追加の道具の `prevActiveRef` と同じ）。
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
      // 板が表示されているあいだに、道具が自ら下書きを破棄して終了した（［キャンセル］）。応答する相手はもう無いため
      // 板も閉じる。閉じないと、下の分岐が道具を戻し続け、表示されていない板がキーボード入力を受け付けたままになる。
      intentRef.current = null;
      pendingRef.current = null;
      setPending(null);
    }
    if (prev && !armed && (pendingRef.current !== null || draftRef.current.has)) {
      // **切替先を構えないまま聞く。** 戻したあとは `armed` がまた真になるので、
      // 次のコミットでこの effect は `armed === prev` で素通りする（基準は進めない）。
      //
      // **板が出ているあいだに別の切替が来ても同じ**（背面の覆いをすり抜ける経路が
      // あったときの備え）。ここで素通りさせて後片付けへ落とすと、**答える前に下書きが
      // 黙って消える** ―― 板を出した意味が無くなる。意図だけを最新の切替へ差し替える。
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
        // 素性を入力している段階（分割は継承先を選ぶ段階も）は頂点数が 0 なので、頂点の数では
        // 説明できない。確認せずに破棄する挙動はそのままに、失うものの説明文で知らせる（B406）。
        // アプリ自身が道具を解除して選び直す場合は shouldAnnounce… で除外されるため知らせない。
        const what = describeRef.current();
        if (what !== '' && shouldAnnounceUnconfirmedDrawingExit(toolId, store.getState(), 1)) {
          lostRef.current?.(what, DRAFT_LOSS_CAUSE.ToolSwitched, store.getState().currentTime);
        }
      }
      disarmRef.current();
    }
    // 依存配列は `armed`（道具 × モード）だけを見る。中で読む残りの値は ref 越しに参照するので、
    // 頂点を打つたびに再登録が走ることはない。
  }, [armed, loadNonce, store, toolId]);

  // 同じ年の別の地物を一覧で選んだ。下の `pending` は板が閉じたら見直すために鍵へ入れてある。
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
      // 年の移動の続き（通史の行の選択と視点）は描画より先に走る。もう持っていないと先に言う。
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
    // 一覧で選んだのを戻す（年の板と違って、選択はもう動いている）。
    if (intent !== null && 'restoreSelection' in intent) {
      store.getState().setActiveFeature(intent.restoreSelection);
    }
  }, [store]);

  const discard = useCallback(() => {
    const intent = intentRef.current;
    intentRef.current = null;
    setPending(null);
    // B423: 次の確認を断れる間は、道具の下書きを捨てない。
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
      // 一覧で選んだほうを残す。下書きだけ破棄して対象は選択したままにする（年の移動と同じ）。視点はここで
      // 合わせる。
      const what = describeRef.current();
      selectionBaseRef.current = store.getState().activeFeature;
      discardForTimeMoveRef.current();
      if (lost > 0) discardedRef.current?.(lost);
      else if (what !== '') lostRef.current?.(what, DRAFT_LOSS_CAUSE.SelectionMoved, store.getState().currentTime);
      focusSelectionRef.current?.();
      return;
    }
    if (intent !== null && 'moveTime' in intent) {
      // 年の移動。下書きだけ破棄して年を動かす。道具も、その年に存在する対象も保つ。Escape の 1
      // 段戻りは使わない（属性入力の状態で対象まで選択解除してしまうため）。対象が存在しない年なら
      // 親側の監視が選択を解除する。
      const what = describeRef.current();
      discardForTimeMoveRef.current();
      // 年の移動の続き（通史の行の選択と視点）は描画より先に走る。もう持っていないと先に言う。
      heldChangeRef.current?.(false);
      intent.moveTime();
      if (what !== '') {
        lostRef.current?.(what, DRAFT_LOSS_CAUSE.TimeMoved, store.getState().currentTime);
      }
      return;
    }
    const discardedDraft = intent !== null && 'switchTool' in intent ? describeRef.current() : undefined;
    // 素性を入れている局面は頂点の数で言えない。降りる前に失うものの文を取る（B406）。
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
      // 確認を挟んだ後も、失う内容を示す文で通知する（B406）。錨を作る続き（retainTool）は続きの
      // 処理の文で通知するため、ここでは通知しない。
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
