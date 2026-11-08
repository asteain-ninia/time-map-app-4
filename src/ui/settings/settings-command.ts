// UI layer (settings): 設定の板の［保存］でのプロジェクト設定の変更を、取り消しの 1 手になる命令にする
// （バグ狩り 2026-11-08-3 の 1-4）。
//
// **なぜ要るのか**: パレットの変更は所有者の裁定（FR-109 の追記）で 1 手で戻せる命令になっていたが、
// プロジェクト名・時間軸の範囲・ズームの上下限などは店へ鍵ごとに書くだけで、取り消しの履歴に載って
// いなかった。だから設定を変えた直後の Ctrl+Z は設定を戻さず、その前の別の編集（地物の改名など）を
// 黙って戻した。FR-73「すべての編集操作」に揃えて、［保存］1 回で変わったプロジェクト設定を全部、
// 1 つの命令で `root.uiSettings.project` へ書く。店は命令の確定・取り消し・やり直しのたびに
// `root.uiSettings.project` を写し返す（`store.ts` の `readDomainProjectSettings`）ので、設定の板・
// 保存・時間軸の範囲が記録と一緒に動く。
//
// 自動配色: パレットが変わっていれば、確定の漏斗（App.tsx の `recordCommand`）の
// `maybeComposeAutoRecolor` がパレットの移り変わりを見て、塗り直しを同じ 1 手に入れる（以前の
// パレットの命令と同じ）。
//
// 純粋で店に依存しない: 根・新しい設定・`materialize`（根が uiSettings を持たないときだけ使う）を受け取る。

import {
  createCompositeCommand,
  createCommandResult,
  defineCommandKind,
  type Command,
  type CommandOutcome,
  type CommandResult,
} from '../../domain/command/index';
import type { BaseMapReference, DomainProject, UiSettings } from '../../domain/persistence/index';
import { UI_COMMAND_LABEL } from '../shell/command-result';
import { fromPersistedUiSettings, toPersistedUiSettings } from '../file-ops/ui-settings-bridge';
import { isPaletteSettingKey, type ProjectSettings } from '../state/settings';

import { changedProjectKeys } from './diff';

/** 命令が入れ替える根（`recolor-binding` の DomainRoot と同じ）。 */
export type DomainRoot = DomainProject;

const SETTINGS_COMMIT_KIND = defineCommandKind('project-settings-change');

/**
 * 根を丸ごと入れ替える命令（execute / redo は確定後、undo は確定前を返す）。設定の変更は地物の形に
 * 触らないので結果は空（選択の直しは何もしない）。ほかの確定と同じく合成命令で包み、取り消しの
 * 分けられない 1 手にする（FR-94）。
 */
function makeSwapCommand(
  label: string,
  baseline: DomainRoot,
  finalState: DomainRoot,
): Command<DomainRoot> {
  const empty: CommandResult = createCommandResult({});
  const swap: Command<DomainRoot> = {
    kind: SETTINGS_COMMIT_KIND,
    label,
    execute(state: DomainRoot): CommandOutcome<DomainRoot> {
      void state;
      return { state: finalState, result: empty };
    },
    undo(state: DomainRoot): CommandOutcome<DomainRoot> {
      void state;
      return { state: baseline, result: empty };
    },
    redo(state: DomainRoot): CommandOutcome<DomainRoot> {
      void state;
      return { state: finalState, result: empty };
    },
  };
  return createCompositeCommand(label, [swap]);
}

/**
 * プロジェクト設定の変更の命令を作る。何も変わらなければ `null`（空の 1 手を積まない。教訓 5.24）。
 *
 * @param root        変更を当てる根（取り消しの戻り先）。
 * @param next        変更後のプロジェクト設定の全体（設定の板の検査済みの下書き）。
 * @param materialize 根が uiSettings を持たないときにだけ使う、いまの設定の全体
 *                    （合成ルートは `toPersistedUiSettings(店のプロジェクト設定)` を渡す）。
 *
 * 操作名は、変わったのがパレットの 2 項目だけなら「配色の変更」、ほかの鍵を含めば「設定の変更」。
 * 取り消しの戻り先は元の根そのもの（uiSettings の有無まで）。uiSettings の無い根は、店の写し返し
 * （`projectSettingsOfRoot`）が既定の設定として読む。
 */
export function createProjectSettingsChangeCommand(
  root: DomainRoot,
  next: ProjectSettings,
  materialize: () => UiSettings,
  baseMap?: BaseMapReference,
): Command<DomainRoot> | null {
  const base: UiSettings = root.uiSettings ?? materialize();
  const changed = changedProjectKeys(fromPersistedUiSettings(base), next);
  // 背景地図の差し替え（バグ狩り 2026-11-08-4 の 1-4）。設定の鍵が変わらなくても命令を作る。命令が
  // 持つのは背景地図の参照（source と meta）だけで、画像のバイトは持たない（教訓 5.20。バイトは
  // `BasemapStaging` の対応表が参照ごとに 1 つ持つ）。
  const baseMapChanged = baseMap !== undefined;
  if (changed.length === 0 && !baseMapChanged) return null;
  const label =
    changed.length === 0
      ? UI_COMMAND_LABEL.BaseMapReplace
      : changed.every(isPaletteSettingKey) && !baseMapChanged
        ? UI_COMMAND_LABEL.Palette
        : UI_COMMAND_LABEL.Settings;
  const finalState: DomainRoot = {
    ...root,
    ...(changed.length === 0 ? {} : { uiSettings: { ...base, ...toPersistedUiSettings(next) } }),
    ...(baseMap !== undefined ? { baseMap } : {}),
  };
  // 取り消しの戻り先は元の根そのもの（ui の節の有無まで）。節を足すと、保存した中身（節無し）と
  // 一致せず未保存の印が残る（GPT の審査）。節の無い根の設定は既定として店へ写し返される
  // （`projectSettingsOfRoot`）。
  return makeSwapCommand(label, root, finalState);
}
