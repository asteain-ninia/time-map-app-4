// UI layer: **面と頂点の移動・頂点の削除・存続期間の編集の、最初の確定の計算を進める**（B490）。
//
// 離した（押した）直後の計算は、後の年に歴史の錨が多い面や大きな面では数秒かかる。追加の［保存］と同じ口
// （`startProcessWithProgress` と `ProcessRun`）で区切って進め、画面を止めない。すぐ終わる計算は離した実行の中で
// 終わり、ここは何も描かず、何も止めない。
//
// **計算が画面へ譲った後の入力は、窓の捕捉段で受ける**。選択の道具は離した時点で鍵盤を持っていないので、描画を待って
// から覆うと、その前に届いた Ctrl+Z や押下が通る。受けなかった入力は状態行で言う。焦点は動かさない（計算が終われば、
// 離した直後と同じ所に焦点がある。［キャンセル］を押しても、消えるボタンへは移さない）。

import { useCallback, useEffect, useLayoutEffect, useRef, type MutableRefObject } from 'react';
import { useStore } from 'zustand';

import type { EditProposal, ProcessResult } from '../domain/consistency/index';
import { timePointKey } from '../domain/anchor-id';
import { ACTION_STRINGS } from './conflict/strings';
import type { LiveConsistencyBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { processProgressText } from './shell/process-progress';
import { useCalculatingEdit } from './shell/project-drawing';
import type { StatusMessageStore } from './shell/status-message';
import { PROCESS_PROGRESS_STRINGS } from './shell/strings';
import { useProcessRun } from './shell/useProcessRun';
import { TIME_CHANGE_SOURCE, type createSessionStore } from './state/store';
import { captureCurrentFor } from './useConflictHandlers';

/**
 * 作成した提案を確定する計算を始める。結果は 1 度だけ `onFinished` へ渡す。すぐ終われば呼び出し元の処理の
 * 中で渡す。取りやめた場合や計算中に前提が変わった場合は `undefined` を渡し、その理由は状態行に表示する。
 */
export type StartEditProcess = <Snapshot>(
  binding: Pick<LiveConsistencyBinding<Snapshot>, 'startProcessWithProgress'>,
  proposal: EditProposal<Snapshot>,
  onFinished: (result: ProcessResult<DomainRoot> | undefined) => void,
) => void;

export interface EditProcessHostProps {
  readonly store: ReturnType<typeof createSessionStore<DomainRoot>>;
  readonly statusMessageStore: StatusMessageStore;
  /** 計算を始める口の置き場（ここへ入れる）。 */
  readonly startRef: MutableRefObject<StartEditProcess | null>;
}

/** 走っている 1 本。 */
interface Running {
  readonly isCurrent: () => boolean;
  /** 始めた時点の書類の読み込みの番号。 */
  readonly loadNonce: number;
  /** 後片付けをして、呼び手へ結果を渡す。 */
  readonly end: (result: ProcessResult<DomainRoot> | undefined) => void;
}

export function EditProcessHost({ store, statusMessageStore, startRef }: EditProcessHostProps): JSX.Element | null {
  const { progress, run } = useProcessRun<DomainRoot>();
  const running = useRef<Running | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  // 読み込みで捨てた計算を始めた時の番号。反映は状態行を消すので、その後でもう一度言う。
  const lostToLoad = useRef<number | null>(null);

  const refuse = useCallback(
    () => statusMessageStore.refusalKeepingAction(PROCESS_PROGRESS_STRINGS.busyEdit),
    [statusMessageStore],
  );
  /**
   * 計算中に前提が変わって結果を破棄したことを表示する。変更側の結果メッセージがこのあとに出るなら、その
   * 後ろへ続ける。
   */
  const sayStale = useCallback((): void => {
    const before = statusMessageStore.get();
    queueMicrotask(() => {
      if (statusMessageStore.get() === before) statusMessageStore.notice(PROCESS_PROGRESS_STRINGS.staleEdit);
      else statusMessageStore.noticeAfter(PROCESS_PROGRESS_STRINGS.staleEdit);
    });
  }, [statusMessageStore]);
  const cancel = useCallback((): void => {
    const live = running.current;
    if (live === null || !run.cancel()) return;
    live.end(undefined);
    statusMessageStore.notice(PROCESS_PROGRESS_STRINGS.cancelledEdit);
  }, [run, statusMessageStore]);

  const start = useCallback<StartEditProcess>(
    (binding, proposal, onFinished) => {
      if (run.current !== null) {
        refuse();
        onFinished(undefined);
        return;
      }
      let releaseInput: (() => void) | null = null;
      const live: Running = {
        isCurrent: captureCurrentFor(store)(),
        loadNonce: store.getState().projectLoadNonce,
        end: (result) => {
          running.current = null;
          releaseInput?.();
          // もう断っていないので、断りの文を残さない。
          if (statusMessageStore.get()?.text === PROCESS_PROGRESS_STRINGS.busyEdit) statusMessageStore.clear();
          onFinished(result);
        },
      };
      running.current = live;
      run.start(
        (request) =>
          binding.startProcessWithProgress(proposal, {
            ...request,
            onProgress: (stage) => {
              releaseInput ??= holdInput(() => panelRef.current, cancel, refuse);
              request.onProgress(stage);
            },
            onFinished: (result) => {
              if (releaseInput === null) request.onFinished(result);
              else afterDialogs(() => request.onFinished(result));
            },
          }),
        { isCurrent: live.isCurrent, onFinished: live.end },
      );
    },
    [run, store, statusMessageStore, cancel, refuse],
  );
  useLayoutEffect(() => {
    startRef.current = start;
    return () => {
      startRef.current = null;
      // コンポーネントがアンマウントされた後は結果を受け取れない。計算を止め、ウィンドウに付けた
      // 受け口を外して、引きを元へ戻す。
      run.cancel();
      running.current?.end(undefined);
    };
  }, [startRef, start, run]);

  // 根の入れ替え・読み込みの始まり・年・鍵と道具の変化は、次の区切りを待たずに計算結果を破棄して
  // 通知する。
  useEffect(
    () =>
      store.subscribe((state) => {
        const live = running.current;
        if (live !== null && (state.documentLoadActive || !live.isCurrent())) {
          if (state.documentLoadActive || state.projectLoadNonce !== live.loadNonce) lostToLoad.current = live.loadNonce;
          run.cancel();
          live.end(undefined);
          sayStale();
        } else if (!state.documentLoadActive && state.projectLoadNonce === lostToLoad.current) {
          lostToLoad.current = null; // 読み込みをやめた。言った文はそのまま残っている。
        }
      }),
    [store, run, sayStale],
  );
  const loadNonce = useStore(store, (s) => s.projectLoadNonce);
  useEffect(() => {
    if (lostToLoad.current === null || lostToLoad.current === loadNonce) return;
    lostToLoad.current = null;
    if (statusMessageStore.get()?.text.includes(PROCESS_PROGRESS_STRINGS.staleEdit) === true) return;
    statusMessageStore.noticeAfter(PROCESS_PROGRESS_STRINGS.staleEdit);
  }, [loadNonce, statusMessageStore]);

  // 計算中は年を動かさない（引いている間と同じ制御）。設定の補正は止められないので、上の監視処理が
  // 破棄する。
  useEffect(
    () =>
      store.getState().addTimeChangeGate((time, source) => {
        if (run.current === null || source === TIME_CHANGE_SOURCE.RangeClamp) return false;
        if (timePointKey(time) === timePointKey(store.getState().currentTime)) return false;
        if (source !== TIME_CHANGE_SOURCE.Playback) refuse();
        return true;
      }),
    [store, run, refuse],
  );
  useCalculatingEdit(store, () => run.current);

  if (progress === null) return null;
  return (
    <div className="edit-process" data-testid="edit-process" aria-busy="true" ref={panelRef}>
      <span role="status" data-testid="edit-process-progress">{processProgressText(progress)}</span>
      <button
        type="button"
        data-testid="edit-process-cancel"
        onMouseDown={(e) => e.preventDefault()}
        onClick={cancel}
      >
        {ACTION_STRINGS.cancel}
      </button>
    </div>
  );
}

const POINTER_EVENTS = ['pointerdown', 'mousedown', 'click', 'dblclick', 'auxclick', 'contextmenu', 'wheel'] as const;
const OPEN_DIALOG = '[aria-modal="true"]';
const DIALOG_POLL_MS = 50;
const MODIFIER_KEYS: ReadonlySet<string> = new Set(['Control', 'Shift', 'Alt', 'Meta']);

/**
 * 計算中に前面へ出た確認ダイアログ（終了・書類の入れ替え）が閉じてから渡す。表示されたまま渡すと、「計算が
 * 終わっていない変更は失われます」と確認している間に記録が完了し、重なりで止まれば画面が 2 枚になる。回答後の
 * 処理（終了・入れ替え）が先に進むよう、閉じたかどうかは次の実行時に確認する。入れ替えで破棄された計算の
 * 結果は、渡しても `ProcessRun` が受け付けない。
 */
function afterDialogs(deliver: () => void): void {
  if (document.querySelector(OPEN_DIALOG) === null) deliver();
  else setTimeout(() => afterDialogs(deliver), DIALOG_POLL_MS);
}

/**
 * 計算中のキー入力とポインター押下を、進捗表示の外側では受け付けない。戻り値は解除用の関数。ウィンドウを
 * 閉じようとしたときの確認画面のように、計算中に前面へ出た画面には、押下もキー入力（Esc を含む）もそのまま渡す。その
 * 後ろの道具とショートカットキーは、画面側で止めている。
 */
function holdInput(panel: () => HTMLElement | null, onEscape: () => void, onRefused: () => void): () => void {
  const inPanel = (e: Event): boolean => e.target instanceof Node && panel()?.contains(e.target) === true;
  const inDialog = (e: Event): boolean => e.target instanceof Element && e.target.closest(OPEN_DIALOG) !== null;
  const stop = (e: Event): void => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const onPointer = (e: Event): void => {
    if (inPanel(e) || inDialog(e)) return;
    stop(e);
    if (e.type === 'pointerdown') onRefused();
  };
  const onKey = (e: KeyboardEvent): void => {
    if (document.querySelector(OPEN_DIALOG) !== null) return;
    if (inPanel(e) && (e.key === 'Enter' || e.key === ' ')) return;
    stop(e);
    if (e.key === 'Escape') onEscape();
    else if (!e.repeat && !MODIFIER_KEYS.has(e.key)) onRefused();
  };
  for (const type of POINTER_EVENTS) window.addEventListener(type, onPointer, { capture: true, passive: false });
  window.addEventListener('keydown', onKey, true);
  return () => {
    for (const type of POINTER_EVENTS) window.removeEventListener(type, onPointer, true);
    window.removeEventListener('keydown', onKey, true);
  };
}
