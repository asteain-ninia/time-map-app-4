// FR-109 follow-up (ユーザー裁定): a default-palette change is an UNDOABLE command.
//
// WHY THIS FILE EXISTS (integration honesty, 教訓 5.7「ロジックがあっても UI から呼ばれ
// ず機能しない」): the settings dialog's palette confirm used to write ONLY the U16
// store (store.projectSettings) via updateProjectSetting, but the auto-recolor engine's
// palette SOURCE is `root.uiSettings.project` (paletteFromRoot, recolor-binding.ts) —
// which is synced from the store ONLY on save/load. So a palette change alone never
// re-coloured the map (a known residual). This module turns a palette change into a
// whole-state-swap Command<DomainRoot> that writes the two palette fields INTO
// root.uiSettings.project, so when it flows through App's recordCommand funnel the
// SAME maybeComposeAutoRecolor that fires on split/merge sees a PaletteTransition and
// rides the auto-recolor in the SAME undo unit (Ctrl+Z reverts palette + colours
// together — the ruling). It writes NOTHING but the palette; every other
// uiSettings.project field is carried unchanged (the store stays the truth for those,
// and the save-time overlay re-writes them from the store).
//
// Pure & store-independent: the root, the new palette, and a `materialize` fallback
// (used only when the root carries no uiSettings) are passed in; the composition root
// supplies `materialize` = toPersistedUiSettings(current store settings).

// バグ狩り 2026-11-08-3 の 1-4: 設定の板の［保存］は、パレットに限らずプロジェクト設定の変更を全部
// 1 つの命令にした（`ui/settings/settings-command.ts`）。ここはパレットの 2 項目だけを変える形の
// 入口として残し、中身はその命令に任せる（同じ仕様の写しを 2 つ持たない。開発ガイド §5.44）。

import type { Command } from '../../domain/command/index';
import type { DomainProject, UiSettings } from '../../domain/persistence/index';
import { fromPersistedUiSettings } from '../file-ops/ui-settings-bridge';
import { createProjectSettingsChangeCommand } from '../settings/settings-command';
import type { PaletteSelection } from '../state/settings';

/** The concrete live root the command swaps (== recolor-binding's DomainRoot). */
export type DomainRoot = DomainProject;

/**
 * Build the undoable palette-change command, or `null` when the palette is unchanged
 * (the no-op guard — the caller must NOT record a phantom undo entry, 教訓 5.24).
 *
 * @param root         the live domain root the change applies to (its undo target).
 * @param palette      the new defaultPaletteTheme + customPalette (from the dialog draft).
 * @param materialize  a fresh full {@link UiSettings} to seed from when `root.uiSettings`
 *                     is ABSENT (a pre-`ui` manifest — new projects always carry it).
 *
 * Every non-palette uiSettings field is carried unchanged; when the root has no
 * uiSettings, the undo target is the root with the MATERIALISED (pre-change) settings
 * (Codex F2 — otherwise undo would leave the store on the NEW palette).
 */
export function createPaletteChangeCommand(
  root: DomainRoot,
  palette: PaletteSelection,
  materialize: () => UiSettings,
): Command<DomainRoot> | null {
  const base: UiSettings = root.uiSettings ?? materialize();
  return createProjectSettingsChangeCommand(
    root,
    {
      ...fromPersistedUiSettings(base),
      defaultPaletteTheme: palette.defaultPaletteTheme,
      customPalette: [...palette.customPalette],
    },
    () => base,
  );
}
