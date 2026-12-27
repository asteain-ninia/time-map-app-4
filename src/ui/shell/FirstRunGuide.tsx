// UI layer (U20 / shell): 初回起動の案内（FR-118 / 設計書 §H.3）。
//
// **器は共有の `GuidePanel`**（重なり解決の使い方と同じ形）。
//
// **「今後表示しない」はアプリ側（userData）に覚える**（司令塔の決定 (2)、2026-09-07）。
// 旧版はプロジェクトの設定（保存ファイルの `uiSettings`）にしか書いていなかったので、
// **押しても次の起動でまた出た** ―― 起動直後は新規プロジェクトなので、押した印の
// 行き先がどこにも無い。いまは店の `appSettings.showFirstRunGuide` を書くだけで、アプリ側の
// 設定ファイルとの読み書きは `ui/settings/app-settings-sync.ts` がほかのアプリ全体設定と一緒に
// 受け持つ（バグ狩り 2026-11-08-3 の 1-3。以前はここが自分で読み書きしていた）。設定ダイアログの
// 項目は「またこのアプリで出す」の入口として残る。
//
// **置き場は右パネルの列の中**（地図には重ねない）。K-2 が禁じているのは地図の押下を
// 奪う DOM の覆いなので、地図セルの外に置けばその型の事故は構造的に起こらない。
// 旧版は幅 320px を右から 12px に置いていたので、280px の右パネルから **地図セルへ
// 52px はみ出し**、地図の中のズーム 3 ボタンを 5 つの窓の大きさすべてで覆っていた（実測）。
//
// **右サイドバーで入力している間は出さない**（B740）。案内は右サイドバーの列に重なるので、出したままだと
// 入力した内容の［保存］を隠す。一覧で名前を直している間も出さない（B915）。入力中かどうかは、部品を探さず、入力を持つ側の店（`pendingInputs`）に聞く。
//
// **地物を選んでいる間も出さない**（B599）。右サイドバーの「選んだ地物」に重なるためで、閉じたことにはしない。選択を外せば
// また出る。Esc は、選択を外した次の段で案内を閉じる（`escape-ladder.ts`）。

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
  /** 右サイドバーと一覧の確定前の入力（どれかが入力中の間は案内を出さない）。毎回同じ配列を渡す。 */
  readonly pendingInputs: readonly PendingInputSource[];
  /** 案内が見えている間だけ、閉じる関数を入れておく（Esc が呼ぶ）。 */
  readonly closeRef?: MutableRefObject<(() => void) | null>;
  /** U15 の型付き IPC。既定は `window.timeMapApi`（無ければアプリ側には覚えない）。 */
  readonly api?: TimeMapApi;
}

/** 生きている U15 の口を読む（無ければ null ―― jsdom の単体テストがそれ）。 */
function liveApi(injected?: TimeMapApi): TimeMapApi | null {
  if (injected !== undefined) return injected;
  const w = globalThis as { timeMapApi?: TimeMapApi };
  return w.timeMapApi ?? null;
}

export function FirstRunGuide<S>(props: FirstRunGuideProps<S>): JSX.Element | null {
  const { store, pendingInputs, closeRef } = props;
  const api = liveApi(props.api);
  const show = useStore(store, (s) => s.appSettings.showFirstRunGuide);
  // 今回だけ閉じる（設定は書かない）。**設定が真に戻れば次の起動でまた出る。**
  const [closed, setClosed] = useState(false);
  // アプリ側の設定を読み終えたか。読み終わるまで表示しないので「一瞬出てから消える」ちらつきが
  // 起きない。API が無ければ（jsdom の単体テスト）読み終えた扱いにする。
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
          // 店へ書けば、`app-settings-sync` がアプリ側の設定ファイルへも書く（書き口は 1 つ）。
          store.getState().updateAppSetting('showFirstRunGuide', false);
        }}
      />
    </div>
  );
}
