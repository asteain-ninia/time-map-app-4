// UI 層（U18 / 地図ウィジェット）の上部バーにあるグリッド表示の簡易トグル（FR-13 の ON/OFF 切替）。
// SurveyControls と同じ構成のストア接続部品である。グリッド表示の真の値は、
// U16 のストアにあるプロジェクト設定 `projectSettings.gridVisible` である（FR-109 /
// 受け入れ基準 9、単一の真実源）。このウィジェットは現在の値を `aria-pressed` として表示し、
// クリックするとセッション限りの上書き（`setGridVisibleOverride`）で切り替える。
// 保存されるプロジェクト設定は書き換えない（後述の K-6）。
// ストアが Canvas に通知し、次回の再描画で gridVisible のゲッターが読み直されるため、
// 経緯線が即座に表示または非表示になる（FR-13 即時反映、教訓 5.35。
// enabled=false の場合は明示的に空フレームにする、教訓 5.18）。
// 上部バーの不変量（a4f6be9）に従い、これは固定幅の静的な部品である。
// 占有幅は固定ラベル（nowrap）だけで決まり、選択状態や測量の状態には依存しない。
// そのため、この部品を配置しても上部バーの行の占有幅はウィンドウ幅以外に影響されない。
// 利用者に表示する文言はすべて GRID_TOGGLE_STRINGS から取得する（教訓 5.19）。
// K-6「読むだけ」について、このボタンは保存ファイルに書き込まない（2026-09-04 の再修正）。
// 一度は「実体がプロジェクト設定 `gridVisible` の書き換えであるため、読むだけの状態では
// 押させない」としたが、それは裁定の片側しか見ていなかった。
// 所有者の裁定は「読むだけ＝選べる・読める・直せない」である。
// 起動直後は常に読むだけの状態なので、開いて眺めるだけの利用者はグリッドを一度も消せなくなり、
// 「読める」を損ねてしまう。
// そこで置き場を分けた。上部バーのこのトグルは、セッション限りの上書き
// （`SessionState.gridVisibleOverride`）だけを書く。`.gimoza` には保存されず、
// 未保存の印も立たない。保存される既定値を変えられるのは設定ダイアログの項目だけであり、
// そちらは従来どおり編集権限を要する。描画側は「上書きがあればそれ、無ければプロジェクト設定」で
// 読む（`App.tsx` の gridVisible ゲッター）。同じ形の先例として、右クリックの個別非表示・強調
// （FR-113、セッション限り）がある。

import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { Tooltip } from '../shell/Tooltip';
import type { SessionStore } from '../state/store';
import { GRID_TOGGLE_STRINGS } from './strings';

/** グリッド表示トグルで利用者に表示する文言一式（教訓 5.19、表示文言は定数を経由する）。 */
export { GRID_TOGGLE_STRINGS };

export interface GridToggleControlProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
}

/**
 * 上部バーのグリッド表示トグル（FR-13）。実効値（セッション限りの上書きがあればそれ、
 * 無ければ `projectSettings.gridVisible`）を `aria-pressed` に反映し、クリック時にはセッション
 * 限りの上書き（`setGridVisibleOverride`）だけを反転する。
 * 保存されるプロジェクト設定は書き換えず、未保存の印も立たない。
 * 固定幅の静的なボタンである（topBar 不変量 a4f6be9）。
 */
export function GridToggleControl<S>(props: GridToggleControlProps<S>): JSX.Element {
  const { store } = props;
  // 表示するかどうかを決める実効値。セッション限りの上書きがあればそれを使い、
  // 無ければプロジェクト設定を使う（描画側 `App.tsx` の gridVisible ゲッターと同じ規則）。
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
          // セッション限りの上書きだけを書く（K-6）。保存ファイルには入らないため未保存の印は
          // 立たず、「読むだけ」の状態でも押せる。保存される既定値を変えられるのは設定
          // ダイアログだけであり、そちらは従来どおり編集権限を要する。
          store.getState().setGridVisibleOverride(!gridVisible);
        }}
      >
        {GRID_TOGGLE_STRINGS.label}
      </button>
      </Tooltip>
    </div>
  );
}
