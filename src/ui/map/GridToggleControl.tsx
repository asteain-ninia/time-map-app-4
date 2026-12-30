// グリッドの表示切替（FR-13）。
//
// 書くのはセッション限りの上書き（`gridVisibleOverride`）だけで、保存されるプロジェクト設定
// `projectSettings.gridVisible` は変えない。だから閲覧のみでも押せて、未保存にもならない。
// 保存される既定値を変えるのは設定ダイアログだけで、そちらは編集できる状態が要る。

import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { Tooltip } from '../shell/Tooltip';
import type { SessionStore } from '../state/store';
import { GRID_TOGGLE_STRINGS } from './strings';

export interface GridToggleControlProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
}

export function GridToggleControl<S>(props: GridToggleControlProps<S>): JSX.Element {
  const { store } = props;
  // 上書きがあればそれ、無ければプロジェクト設定（`App.tsx` の gridVisible の読み方と同じ）。
  const gridVisible = useStore(
    store,
    (s) => s.gridVisibleOverride ?? s.projectSettings.gridVisible,
  );

  return (
    <div className="grid-toggle" data-testid="grid-toggle-control">
      <Tooltip text={GRID_TOGGLE_STRINGS.tooltip}>
      <button
        type="button"
        className="grid-toggle__button"
        data-testid="grid-toggle"
        aria-pressed={gridVisible}
        aria-label={GRID_TOGGLE_STRINGS.ariaLabel}
        onClick={() => {
          store.getState().setGridVisibleOverride(!gridVisible);
        }}
      >
        {GRID_TOGGLE_STRINGS.label}
      </button>
      </Tooltip>
    </div>
  );
}
