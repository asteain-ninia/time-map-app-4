// 初回起動の案内（FR-118）。
//
// 「今後表示しない」はプロジェクトでなくアプリの設定に覚える。起動直後は新規プロジェクトなので、
// プロジェクトに書くと次の起動でまた出る。ファイルとの読み書きは `ui/settings/app-settings-sync.ts`
// が受け持つ。
//
// 右サイドバーの列に重ねるので、サイドバーや一覧で入力している間は出さない（［保存］を隠すため）。
// 地物を選んでいる間も出さず、選択を外せばまた出る。

import { useCallback, useLayoutEffect, useState, useSyncExternalStore, type MutableRefObject } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { TimeMapApi } from '../../shell/ipc/contract';
import type { SessionStore } from '../state/store';

import { GuidePanel } from './GuidePanel';
import { FIRST_RUN_GUIDE } from './strings';

/** 確定前の入力を持つ店。`get` が null でない間は入力中。 */
export interface PendingInputSource {
  readonly get: () => unknown;
  readonly subscribe: (listener: () => void) => () => void;
}

export interface FirstRunGuideProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  /** 右サイドバーと一覧の、未確定の入力。毎回同じ配列を渡す。 */
  readonly pendingInputs: readonly PendingInputSource[];
  /** 案内が見えている間だけ、閉じる関数を入れておく（Esc が呼ぶ）。 */
  readonly closeRef?: MutableRefObject<(() => void) | null>;
  /** IPC の口。省略すると `window.timeMapApi`。 */
  readonly api?: TimeMapApi;
}

/** 無ければ null（単体テスト）。 */
function liveApi(injected?: TimeMapApi): TimeMapApi | null {
  if (injected !== undefined) return injected;
  const w = globalThis as { timeMapApi?: TimeMapApi };
  return w.timeMapApi ?? null;
}

export function FirstRunGuide<S>(props: FirstRunGuideProps<S>): JSX.Element | null {
  const { store, pendingInputs, closeRef } = props;
  const api = liveApi(props.api);
  const show = useStore(store, (s) => s.appSettings.showFirstRunGuide);
  // 今回だけ閉じる。設定は書かない。
  const [closed, setClosed] = useState(false);
  // アプリの設定を読み終えたか。読み終わるまで出さないので、一瞬出て消えることがない。
  const hydrated = useStore(store, (s) => s.appSettingsHydrated);
  const prefsRead = api === null || hydrated;
  const subscribeInputs = useCallback((listener: () => void) => {
    const stops = pendingInputs.map((source) => source.subscribe(listener));
    return () => {
      for (const stop of stops) stop();
    };
  }, [pendingInputs]);
  const entering = useSyncExternalStore(subscribeInputs, () => pendingInputs.some((source) => source.get() !== null));
  const selecting = useStore(store, (s) => s.selection.activeFeature !== null);
  const visible = show && !closed && prefsRead && !entering && !selecting;
  useLayoutEffect(() => {
    if (closeRef === undefined || !visible) return undefined;
    closeRef.current = () => setClosed(true);
    return () => {
      closeRef.current = null;
    };
  }, [closeRef, visible]);

  if (!visible) return null;
  return (
    <div className="first-run-guide" data-testid="first-run-guide-root">
      <GuidePanel
        content={FIRST_RUN_GUIDE}
        className="first-run-guide__panel"
        testId="first-run-guide"
        onClose={() => setClosed(true)}
        onSuppress={() => {
          // 書くとアプリの設定ファイルにも保存される。
          store.getState().updateAppSetting('showFirstRunGuide', false);
        }}
      />
    </div>
  );
}
