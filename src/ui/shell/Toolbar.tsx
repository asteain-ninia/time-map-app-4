// 左のツールバー。モードは選んだツールから決まる（`tools.ts` の `modeForTool`）。
//
// - ボタンの数やまとまりを変えると縦の寸法も変わる。根拠は `shell.css` の `.toolbar`、検査は
//   `shell-layout.test.ts`。
// - 「測る」は `ToolId` にせず `store.survey` で持つ。`ToolId` にすると、閲覧モードで使えなくなる。

import type { StoreApi } from 'zustand/vanilla';

import type { SessionStore } from '../state/store';
import { SurveyControls } from '../survey/SurveyControls';
import { Tooltip } from './Tooltip';
import { detectPlatform, formatShortcut } from './shortcuts';
import { TOOL_GROUPS, TOOL_ID, TOOL_KEY_COMMANDS } from './tools';
import { useShell } from './useShell';
import { APP_STRINGS, SHELL_TEXT, TOOL_LABELS, TOOLTIPS } from './strings';

export interface ToolbarProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
}

export function Toolbar<S>(props: ToolbarProps<S>): JSX.Element {
  const shell = useShell(props.store);

  return (
    <nav className="toolbar" aria-label={APP_STRINGS.toolbarAriaLabel} data-testid="toolbar">
      <div className="toolbar__tools" role="group" aria-label={SHELL_TEXT.toolSelectAriaLabel} data-testid="toolbar-tools">
        {TOOL_GROUPS.map((group) => (
          <div
            key={group.id}
            className="toolbar__group"
            role="group"
            aria-label={group.label}
            data-testid={`toolbar-group-${group.id}`}
          >
            {group.tools.map((tool) => {
              const label = TOOL_LABELS[tool as keyof typeof TOOL_LABELS] ?? tool;
              const keyCommand = TOOL_KEY_COMMANDS.find((c) => c.tool === tool);
              const guide =
                keyCommand === undefined
                  ? (TOOLTIPS[tool] ?? label)
                  : SHELL_TEXT.toolKeyHint(
                      TOOLTIPS[tool] ?? label,
                      formatShortcut(keyCommand.shortcut, detectPlatform()),
                    );
              // 灰色の間は、使えない理由を先に表示する。「選択」は閲覧のみでもできるので
              // 表示しない。
              const tip =
                shell.editable || tool === TOOL_ID.EditSelect
                  ? guide
                  : SHELL_TEXT.viewOnlyHint(guide);
              // ツールを外した状態（`activeTool === null`）も「選択」として見せる。
              const pressed =
                tool === TOOL_ID.EditSelect
                  ? shell.isSelectToolActive
                  : shell.activeTool === tool;
              return (
                <Tooltip key={tool} text={tip} placement="beside-rail">
                  <button
                    type="button"
                    data-testid={`tool-${tool}`}
                    data-tool={tool}
                    aria-pressed={pressed}
                    // 読むだけのときは道具を構えられない（K-6。`canEdit` 1 本で判定する）。
                    disabled={!shell.editable}
                    onClick={() =>
                      // 「選択」は押しても外れない。ほかのツールは、もう一度押すと「選択」へ戻る。
                      shell.selectTool(
                        tool === TOOL_ID.EditSelect ? tool : pressed ? null : tool,
                      )
                    }
                  >
                    {label}
                  </button>
                </Tooltip>
              );
            })}
          </div>
        ))}

        {/* 閲覧モードでも押せる。 */}
        <div
          className="toolbar__group"
          role="group"
          aria-label={SHELL_TEXT.inspectGroupAriaLabel}
          data-testid="toolbar-group-inspect"
        >
          <SurveyControls store={props.store} />
        </div>
      </div>
    </nav>
  );
}
