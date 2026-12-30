// ［保存］で変わったプロジェクト設定を、1 回分の「元に戻す」にする。ストアへ直接書くと履歴に
// 載らず、直後の Ctrl+Z が、その前の別の編集を戻してしまう。
//
// 設定は `root.uiSettings.project` に書く。ストアは、確定・元に戻す・やり直しのたびに、
// そこから写す。パレットが変わっていれば、`recordCommand` が塗り直しも同じ 1 回に入れる。

import {
  EMPTY_COMMAND_RESULT,
  createStateSwapCommand,
  defineCommandKind,
  type Command,
} from '../../domain/command/index';
import type { BaseMapReference, DomainProject } from '../../domain/persistence/index';
import { UI_COMMAND_LABEL } from '../shell/command-result';
import { fromPersistedUiSettings, toPersistedUiSettings } from '../file-ops/ui-settings-bridge';
import { isPaletteSettingKey, type ProjectSettings } from '../state/settings';

import { changedProjectKeys } from './diff';

export type DomainRoot = DomainProject;

/** 検査済みの設定から用意した一度限りの記録。返事より先に何も書かない。 */
export interface PreparedProjectSettingsChange {
  /** 保存すると右サイドバーの入力が失われる（配色が変わる・年が範囲へ寄る）ので、先に聞く。 */
  readonly needsPropertyConsent: boolean;
  readonly commit: () => boolean;
}


const SETTINGS_COMMIT_KIND = defineCommandKind('project-settings-change');

/**
 * プロジェクト設定を変えるコマンドを作る。何も変わらなければ `null`。
 *
 * @param root 変える前のプロジェクト（元に戻す先）。
 *
 * @param next 変えた後の、検査済みのプロジェクト設定の全部。
 *
 * 操作の名前は、変わったのが基準色だけなら「配色の変更」、ほかも含めば「設定の変更」。
 */
export function createProjectSettingsChangeCommand(
  root: DomainRoot,
  next: ProjectSettings,
  baseMap?: BaseMapReference,
): Command<DomainRoot> | null {
  const changed = changedProjectKeys(fromPersistedUiSettings(root.uiSettings), next);
  // 背景地図の差し替え。設定が変わらなくてもコマンドを作る。持つのは参照だけで、画像のデータは
  // `BasemapStaging` にある。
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
    ...(changed.length === 0 ? {} : { uiSettings: toPersistedUiSettings(next) }),
    ...(baseMap !== undefined ? { baseMap } : {}),
  };
  // 地物の形は変えないので、結果は空にする。
  return createStateSwapCommand(SETTINGS_COMMIT_KIND, label, root, finalState, EMPTY_COMMAND_RESULT);
}
