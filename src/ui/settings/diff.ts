// 設定のうち、変わったものだけを取り出す。何も変わっていなければ空にし、未保存の印や「元に戻す」を
// 増やさない。

import {
  type AppSettingKey,
  type AppSettings,
  type ProjectSettingKey,
  type ProjectSettings,
  APP_SETTING_KEYS,
  PROJECT_SETTING_KEYS,
} from '../state/settings';

/** 値が同じか。パレットは中身で比べる。 */
function valueEquals(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }
  return false;
}

/** 変わったプロジェクト設定。PROJECT_SETTING_KEYS の順に並べる。 */
export function changedProjectKeys(
  baseline: ProjectSettings,
  draft: ProjectSettings,
): readonly ProjectSettingKey[] {
  return PROJECT_SETTING_KEYS.filter((key) => !valueEquals(baseline[key], draft[key]));
}

/** 変わったアプリ全体設定。 */
export function changedAppKeys(
  baseline: AppSettings,
  draft: AppSettings,
): readonly AppSettingKey[] {
  return APP_SETTING_KEYS.filter((key) => !valueEquals(baseline[key], draft[key]));
}

/** プロジェクト設定が何も変わっていないか。 */
export function isProjectNoOp(baseline: ProjectSettings, draft: ProjectSettings): boolean {
  return changedProjectKeys(baseline, draft).length === 0;
}

