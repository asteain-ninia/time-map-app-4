// 面と頂点の移動・頂点の削除・存続期間の編集・穴と飛び地の追加と削除の、最初の確定の計算を進める。
//
// より新しい年に歴史の錨が多い面や大きな面では計算に数秒かかるので、`ProcessRun` で区切って進め、
// 画面を止めない。すぐ終わる計算は離した処理の中で終わり、ここは何も描かない。
//
// 計算中の入力は、ウィンドウのキャプチャ段階で受ける。描画を待ってから覆うと、その前に届いた
// Ctrl+Z やクリックが通るため。受けなかった入力は状態行で知らせる。フォーカスは動かさないので、
// 計算が終われば離した直後と同じ所にある。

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
 * 作成した提案を確定する計算を始める。結果は 1 度だけ `onFinished` へ渡す。すぐ終わった場合は呼び
 * 出し元の処理の中で渡す。取りやめた場合と、計算中に前提が変わった場合は `undefined` を渡し、理由を
 * 状態行に表示する。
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
  // 読み込みによって破棄した計算の、開始時の番号。読み込みの反映時に状態行が消えるため、その後に
  // 再度通知するために使う。
  const lostToLoad = useRef<number | null>(null);

  const refuse = useCallback(
    () => statusMessageStore.refusalKeepingAction(PROCESS_PROGRESS_STRINGS.busyEdit),
    [statusMessageStore],
  );
  /**
   * 計算中に前提が変わって結果を捨てたことを通知する。変更した側の結果の文がこの後に
   * 表示されるなら、その後ろへ続ける。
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
      // アンマウント後は結果を受け取れないので、計算を止め、ウィンドウの受け口を外す。
      run.cancel();
      running.current?.end(undefined);
    };
  }, [startRef, start, run]);

  // ルートの入れ替え・読み込みの開始・年・読み取り専用・ツールの変化時は、次の区切りを待たずに
  // 結果を破棄して通知する。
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

  // 計算中は、ドラッグ中と同じく年を動かさない。設定による年の補正は止められないため、上記の
  // 監視処理で結果を破棄する。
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
 * 計算中に前面へ表示された確認ダイアログ（終了や文書の入れ替え）が閉じてから結果を渡す。開いたまま
 * 渡すと、「終わっていない変更は失われます」の確認中に記録が済んだり、重なりの画面が 2 枚目として
 * 表示されたりする。回答後の処理が先に進むよう、閉じたかどうかは次の実行で確認する。
 */
function afterDialogs(deliver: () => void): void {
  if (document.querySelector(OPEN_DIALOG) === null) deliver();
  else setTimeout(() => afterDialogs(deliver), DIALOG_POLL_MS);
}

/**
 * 計算中は、進捗表示の外側でのキー入力とポインターの押下を受け付けない。戻り値は解除用の関数。
 * 計算中に前面に表示された画面（終了の確認など）には、Esc を含めて入力をそのまま渡す。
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
