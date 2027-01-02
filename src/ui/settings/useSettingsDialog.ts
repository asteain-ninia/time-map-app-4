// 設定の画面の、入力中の値を持つ hook。確定で検査し、変わったものだけを書く。プロジェクト設定は
// 1 回分の「元に戻す」になり、アプリ全体設定は設定ファイルへ書かれる。
//
// 閲覧モードでは、プロジェクト設定を 1 つも書かない。画面で押せなくするだけでは足りないので、
// 書く直前の confirm() でも確かめる。

import { useCallback, useEffect, useRef, useState } from 'react';

import {
  APP_SETTING_KEYS,
  type AppSettingKey,
  type AppSettings,
  type ProjectSettingKey,
  type ProjectSettings,
} from '../state/settings';
import { APP_STRINGS } from '../shell/strings';

import { changedAppKeys, changedProjectKeys } from './diff';
import type { PreparedProjectSettingsChange } from './settings-command';
import {
  type SettingsValidationError,
  validateAppSettings,
  validateProjectSettings,
} from './validation';

/** ストアのうち、ここで使うもの。 */
export interface SettingsStorePort {
  /** 今のプロジェクト設定。 */
  readonly projectSettings: ProjectSettings;
  /** 今のアプリ全体設定。 */
  readonly appSettings: AppSettings;
  /**
   * プロジェクトを読み込むたびに変わる番号。変わったら、入力を今の {@link projectSettings} で作り
   * 直す。そのまま残すと、［保存］したときに前のプロジェクトの値が新しいプロジェクトへ反映される。
   */
  readonly projectLoadNonce: number;
  /** プロジェクト設定を 1 つ書く。 */
  updateProjectSetting<K extends ProjectSettingKey>(key: K, value: ProjectSettings[K]): void;
  /**
   * 時間軸の範囲の両端を一度に書く。1 つずつ書くと、範囲を大きく動かしたとき、途中で最小が最大を
   * 超えて例外になる。
   */
  setProjectTimelineRangeYears(minYear: number, maxYear: number): void;
  /**
   * 読み込み中なら真を返し、ステータスバーに理由を表示する。確定の前に確認する。読み込み中の書き
   * 込みは通知なく破棄されるため、確認しないと、保存できていないのに画面が閉じる。未指定なら
   * 拒否しない。
   */
  refuseEditDuringLoad?(): boolean;
  /**
   * アプリ全体設定を 1 つ更新する。プロジェクトは未保存にならない。設定ファイルへの書き込みは
   * `app-settings-sync` が行う。
   */
  updateAppSetting<K extends AppSettingKey>(key: K, value: AppSettings[K]): void;
  /**
   * プロジェクト設定を、1 回分の「元に戻す」として確定する。検査済みの全部を渡す。
   *
   * 無ければ、1 つずつストアへ書く。その場合、「元に戻す」には載らない。
   */
  commitProjectSettingsChange?(next: ProjectSettings): void;
  prepareProjectSettingsChange?(next: ProjectSettings): PreparedProjectSettingsChange | null;
  /**
   * 選んだ背景地図の画像があるか。あれば、設定が変わっていなくても
   * {@link commitProjectSettingsChange} を呼び、差し替えを同じ変更にまとめる。
   */
  hasStagedBaseMap?(): boolean;
  /** 置いてある背景地図の画像を捨てる（［キャンセル］・閉じるとき）。 */
  discardStagedBaseMap?(): void;
  /**
   * プロジェクトが替わり、入力中のプロジェクト設定を破棄したことを伝える（ステータスバーに
   * 表示する）。未指定なら呼ばない。
   */
  reportProjectDraftDiscarded?(): void;
}

export const CONFIRM_STATUS = {
  /** 書いた。 */
  Applied: 'applied',
  /** 何も変わっていないので、書かなかった。 */
  NoOp: 'noop',
  /** 断られた。 */
  Rejected: 'rejected',
  PropertyConsent: 'property-consent',
} as const;

export type ConfirmStatus = (typeof CONFIRM_STATUS)[keyof typeof CONFIRM_STATUS];

export interface ConfirmResult {
  readonly status: ConfirmStatus;
  /** 書いたプロジェクト設定。 */
  readonly changedProject: readonly ProjectSettingKey[];
  /** 書いたアプリ全体設定。 */
  readonly changedApp: readonly AppSettingKey[];
  /** 断られた理由。 */
  readonly errors: readonly SettingsValidationError[];
  readonly prepared?: PreparedProjectSettingsChange;
}

export interface SettingsDialogState {
  readonly projectDraft: ProjectSettings;
  readonly appDraft: AppSettings;
  /** 直前の確定で拒否された理由。ほかの欄を変更しても消さず、次の確定かキャンセルで消す。 */
  readonly errors: readonly SettingsValidationError[];
  /** 変えて確定していない欄があるか。 */
  readonly hasDraft: boolean;
}

export interface SettingsDialogActions {
  /** プロジェクト設定の入力を変える。 */
  setProjectField<K extends ProjectSettingKey>(key: K, value: ProjectSettings[K]): void;
  /** アプリ全体設定の入力を変える。 */
  setAppField<K extends AppSettingKey>(key: K, value: AppSettings[K]): void;
  /** 検査して、変わったものだけを書く。 */
  confirm(approval?: PreparedProjectSettingsChange): ConfirmResult;
  /** 描きかけの確認より前に、書き込まず値の検査だけをする。 */
  validateBeforeConsent(): boolean;
  /** 入力を捨てる。 */
  cancel(): void;
}

export type UseSettingsDialog = SettingsDialogState & SettingsDialogActions;

/**
 * 設定の画面の hook。画面を開くたびに作り直すので、前の入力は残らない。
 *
 * @param canEdit プロジェクト設定を変えてよいか。偽なら書かず、検査もしない。直せない値を
 * 理由に、アプリ全体設定まで保存できなくなるため。渡し忘れると制限が抜けるので、
 * 省けないようにしてある。
 */
export function useSettingsDialog(
  store: SettingsStorePort,
  canEdit: boolean,
): UseSettingsDialog {
  const [projectDraft, setProjectDraft] = useState<ProjectSettings>(store.projectSettings);
  const [appDraft, setAppDraft] = useState<AppSettings>(store.appSettings);
  const [errors, setErrors] = useState<readonly SettingsValidationError[]>([]);

  // 今の入力を、どのプロジェクトのどの値から始めたか。プロジェクトが替わったら作り直し、
  // 変えた欄があれば、捨てたことを知らせる。確定した値は、変えた欄に数えない。
  //
  // アプリ全体設定の入力と、その断りの理由は、プロジェクトが替わっても残す。
  const seedRef = useRef({
    nonce: store.projectLoadNonce,
    settings: store.projectSettings,
    app: store.appSettings,
    /** 下書きへ写し終えた、有効なアプリ全体設定。 */
    appliedApp: store.appSettings,
  });
  useEffect(() => {
    const seed = seedRef.current;
    if (seed.nonce === store.projectLoadNonce) return;
    const typed = changedProjectKeys(seed.settings, projectDraft).length > 0;
    // 選んだ背景地図の画像も、前のプロジェクト向けの下書きなので捨てる（B1542）。
    // 残すと、次の［保存］で新しいプロジェクトへ差し替わってしまう。
    const staged = store.hasStagedBaseMap?.() === true && store.discardStagedBaseMap !== undefined;
    if (staged) store.discardStagedBaseMap?.();
    seedRef.current = { ...seed, nonce: store.projectLoadNonce, settings: store.projectSettings };
    setProjectDraft(store.projectSettings);
    setErrors((prev) => prev.filter(isAppSettingError));
    if (typed || staged) store.reportProjectDraftDiscarded?.();
  }, [store, projectDraft]);
  // アプリ全体設定は、画面を開いている間にも変わる（書き込めずに戻したときなど）。触っていない
  // 欄は、今の値に合わせる。合わせないと、［保存］で古い値が書かれる。
  useEffect(() => {
    const seed = seedRef.current;
    if (seed.appliedApp === store.appSettings) return;
    const typed = changedAppKeys(seed.app, appDraft).map((key) => [key, appDraft[key]] as const);
    seedRef.current = { ...seed, app: store.appSettings, appliedApp: store.appSettings };
    setAppDraft({ ...store.appSettings, ...Object.fromEntries(typed) });
  }, [store.appSettings, appDraft]);

  const setProjectField = useCallback(
    <K extends ProjectSettingKey>(key: K, value: ProjectSettings[K]) => {
      // 拒否の理由は、ここでは消さない。閲覧モードでも止めない。止めるのは confirm() で、
      // テストでもそれを確かめている。
      setProjectDraft((d) => ({ ...d, [key]: value }));
    },
    [],
  );

  const setAppField = useCallback(
    <K extends AppSettingKey>(key: K, value: AppSettings[K]) => {
      setAppDraft((d) => ({ ...d, [key]: value }));
    },
    [],
  );

  /** プロジェクト設定が変更されており、かつ読み込み中か。アプリ全体設定のみの変更なら拒否しない。 */
  const refusedDuringLoad = (changedProject: readonly ProjectSettingKey[]): boolean =>
    (changedProject.length > 0 || store.hasStagedBaseMap?.() === true) &&
    store.refuseEditDuringLoad?.() === true;

  const validateEditable = useCallback(() => {
    const projectV = validateProjectSettings(projectDraft);
    const appV = validateAppSettings(appDraft);
    const errors = [...(projectV.ok ? [] : projectV.errors), ...(appV.ok ? [] : appV.errors)];
    return { projectV, appV, errors };
  }, [projectDraft, appDraft]);
  const validateBeforeConsent = useCallback(() => {
    // 読むだけではプロジェクト設定を検証しない（K-6、confirm と同じ）。
    if (!canEdit) return true;
    const { errors } = validateEditable();
    setErrors(errors);
    return errors.length === 0;
  }, [canEdit, validateEditable]);

  const confirm = useCallback((approval?: PreparedProjectSettingsChange): ConfirmResult => {
    const refused: ConfirmResult = { status: CONFIRM_STATUS.Rejected, changedProject: [], changedApp: [], errors: [] };
    if (approval !== undefined && !canEdit) return refused;
    // 閲覧モード。プロジェクト設定は書かず、検査もせず、アプリ全体設定だけを保存する。
    if (!canEdit) {
      const appOnlyV = validateAppSettings(appDraft);
      if (!appOnlyV.ok) {
        setErrors(appOnlyV.errors); // 再確定まで理由を残す。
        return {
          status: CONFIRM_STATUS.Rejected,
          changedProject: [],
          changedApp: [],
          errors: appOnlyV.errors,
        };
      }
      const changedAppOnly = changedAppKeys(store.appSettings, appOnlyV.value);
      for (const key of changedAppOnly) {
        writeApp(store, appOnlyV.value, key);
      }
      seedRef.current = { ...seedRef.current, app: appDraft };
      setErrors([]);
      return {
        status:
          changedAppOnly.length === 0 ? CONFIRM_STATUS.NoOp : CONFIRM_STATUS.Applied,
        // 書いた鍵だけを返す（観測用）。プロジェクト側は「無かったこと」にするので空。
        changedProject: [],
        changedApp: changedAppOnly,
        errors: [],
      };
    }

    const { projectV, appV, errors: all } = validateEditable();
    if (!projectV.ok || !appV.ok) {
      setErrors(all);
      return { status: CONFIRM_STATUS.Rejected, changedProject: [], changedApp: [], errors: all };
    }

    // 変わったものだけを書く。
    const changedProject = changedProjectKeys(store.projectSettings, projectV.value);
    const changedApp = changedAppKeys(store.appSettings, appV.value);
    if (refusedDuringLoad(changedProject)) {
      setErrors(LOAD_REFUSAL_ERRORS);
      return {
        status: CONFIRM_STATUS.Rejected,
        changedProject: [],
        changedApp: [],
        errors: LOAD_REFUSAL_ERRORS,
      };
    }

    // すべてを 1 つのコマンドで確定する。1 つずつ更新すると履歴に載らず、直後の Ctrl+Z が、その前の
    // 別の編集を取り消してしまう。
    const commitProjectSettingsChange = store.commitProjectSettingsChange;
    const stagedBaseMap = store.hasStagedBaseMap?.() === true;
    if (approval !== undefined) {
      // 記録が断られたら、アプリ設定やバックアップの保存も始めない。
      if (!approval.commit()) return refused;
    } else if ((changedProject.length > 0 || stagedBaseMap) && store.prepareProjectSettingsChange !== undefined) {
      const prepared = store.prepareProjectSettingsChange(projectV.value);
      if (prepared?.needsPropertyConsent === true) {
        return { status: CONFIRM_STATUS.PropertyConsent, changedProject: [], changedApp: [], errors: [], prepared };
      }
      if (prepared !== null && !prepared.commit()) return refused;
    } else if ((changedProject.length > 0 || stagedBaseMap) && commitProjectSettingsChange !== undefined) {
      commitProjectSettingsChange(projectV.value);
    } else {
      // 1 つずつストアへ書く。時間軸の範囲の両端だけは一度に書く。
      const timelineChanged = changedProject.some(isTimelineKey);
      for (const key of changedProject) {
        if (isTimelineKey(key)) continue;
        writeProject(store, projectV.value, key);
      }
      if (timelineChanged) {
        store.setProjectTimelineRangeYears(
          projectV.value.timelineMinYear,
          projectV.value.timelineMaxYear,
        );
      }
    }
    for (const key of changedApp) {
      writeApp(store, appV.value, key);
    }
    // 確定した入力は、プロジェクトが替わっても「破棄した」に数えない。検証で整えた値ではなく、
    // 入力そのものを保持する。整えた値と比べると、整えただけの欄まで変更したとみなしてしまう。
    seedRef.current = { ...seedRef.current, settings: projectDraft, app: appDraft };

    setErrors([]);
    const status =
      changedProject.length === 0 && changedApp.length === 0 && !stagedBaseMap
        ? CONFIRM_STATUS.NoOp
        : CONFIRM_STATUS.Applied;
    return { status, changedProject, changedApp, errors: [] };
  }, [projectDraft, appDraft, store, canEdit, validateEditable]);

  const cancel = useCallback(() => {
    // 今の設定に戻し、断りの理由も消す。
    setProjectDraft(store.projectSettings);
    seedRef.current = {
      nonce: store.projectLoadNonce,
      settings: store.projectSettings,
      app: store.appSettings,
      appliedApp: store.appSettings,
    };
    setAppDraft(store.appSettings);
    setErrors([]);
    // 選んだだけで［保存］していない背景地図の画像も捨てる（1-4）。
    store.discardStagedBaseMap?.();
  }, [store]);

  // 作成したときか、最後に確定したときの値と比べる。確定の後も画面が開いていること（世代の
  // 確認待ち）があるため。
  const hasDraft =
    changedProjectKeys(seedRef.current.settings, projectDraft).length > 0 ||
    changedAppKeys(seedRef.current.app, appDraft).length > 0;

  return { projectDraft, appDraft, errors, hasDraft, setProjectField, setAppField, confirm, validateBeforeConsent, cancel };
}

/** 読み込みの間に確定を断ったときに板へ出す理由。 */
const LOAD_REFUSAL_ERRORS: readonly SettingsValidationError[] = [
  { field: 'documentLoad', message: APP_STRINGS.editRefusedDuringLoad },
];

/** アプリ全体設定の欄への断りか。プロジェクトが替わっても残す。 */
function isAppSettingError(error: SettingsValidationError): boolean {
  return (APP_SETTING_KEYS as readonly string[]).includes(error.field);
}

/** 時間軸の範囲の両端。一度に書く。 */
function isTimelineKey(key: ProjectSettingKey): boolean {
  return key === 'timelineMinYear' || key === 'timelineMaxYear';
}

function writeProject<K extends ProjectSettingKey>(
  store: SettingsStorePort,
  value: ProjectSettings,
  key: K,
): void {
  store.updateProjectSetting(key, value[key]);
}

function writeApp<K extends AppSettingKey>(
  store: SettingsStorePort,
  value: AppSettings,
  key: K,
): void {
  store.updateAppSetting(key, value[key]);
}
