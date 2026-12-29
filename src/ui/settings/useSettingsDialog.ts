// UI layer (U38 / settings): the draft-state + validate + confirm/cancel hook.
//
// This is the調停層 (spec §目的): it holds the TRANSIENT draft (project + app
// settings) while the dialog is open, validates on confirm with the SAME pure
// functions a non-UI path would use (教訓 5.26), writes ONLY the changed keys
// through U16's per-scope update actions (no-op guard, 教訓 5.24), and discards the
// draft on EVERY exit path (教訓 5.2). It never mutates the committed store value
// until confirm succeeds (教訓 5.22).
//
// The committed values (baseline) and the update actions are INJECTED so this
// hook depends only on a small contract — it never reaches into the store shape
// itself, and a test can drive it with fakes (教訓 5.33 / 受け入れ基準 3). Project
// settings route through `commitProjectSettingsChange`（取り消しの 1 手になる命令。1-4。口が
// 無い器では `updateProjectSetting`）and app settings through `updateAppSetting`
// （アプリ側の設定ファイル。1-3）; the two save contexts are kept distinct (教訓 5.36 / 受け入れ基準 3).
//
// K-6「読むだけ」の関門（教訓 5.13 / 所有者裁定）。
//
// 教訓 5.13「表示専用モードでは編集経路を一括無効化する」(引用):「表示専用モードでは、
// 編集 UI・編集メニュー項目・編集ショートカットを同じ権限判定で一括無効化する。**部品
// ごとに個別判定を書くと、見た目だけ非表示でショートカットや右クリック操作が残る。**
// モード境界は共通ヘルパーまたは状態機械で表現する。」
//
// 適用: 「読むだけ」の間、プロジェクト設定（＝保存ファイルの中身, FR-109, 教訓 5.36 の
// 区分）は 1 件も書かない。判定は shell の `canEdit(mode)` **1 本**を `canEdit` 引数と
// して受け取るだけで、この層は自前のモード判定を持たない。関門は「入力を disabled に
// する」だけでは足りない（見た目を塞いでも、下書きを別経路で書き換えてから確定させれば
// 通ってしまう）ので、**書き込みが起きるこの confirm() でもう一度確かめる**。
// アプリ全体設定（FR-110）は所有者裁定どおり「読むだけ」でも変更できる。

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

// --- The injected store contract (the layer-crossing契約, 教訓 5.33) ----------

/**
 * The slice of U16's store this hook needs. The host binds these to the live
 * store's current values + actions; the hook never inspects the store directly,
 * so it is testable with fakes and the project/app save contexts stay distinct
 * (教訓 5.36).
 */
export interface SettingsStorePort {
  /** Current committed PROJECT settings (the baseline; same source as init). */
  readonly projectSettings: ProjectSettings;
  /** Current committed APP settings (the baseline). */
  readonly appSettings: AppSettings;
  /**
   * 読み込み・新規で更新される世代の印（ストアの `projectLoadNonce`）。変わったら、プロジェクト設定の
   * 下書きをいまの {@link projectSettings} で作り直す（B215）。前のプロジェクトの値を残すと、入力欄が
   * 前の値のまま出て、［保存］がその値を新しいプロジェクトへ入れる。
   */
  readonly projectLoadNonce: number;
  /** U16: write ONE project setting (dirty-marks the project, notifies, 教訓 5.35). */
  updateProjectSetting<K extends ProjectSettingKey>(key: K, value: ProjectSettings[K]): void;
  /**
   * U16: write BOTH timeline-range bounds atomically (finding bughunt2). The
   * confirm path uses this — never two `updateProjectSetting` calls — for the
   * timeline keys, because the per-key path derives the range after EACH single
   * write and a forward range shift ([0,10000]→[20000,30000]) passes through a
   * transient inverted {newMin, oldMax} that throws. One transaction over the
   * validated (min < max) pair removes that intermediate inversion.
   */
  setProjectTimelineRangeYears(minYear: number, maxYear: number): void;
  /**
   * 読み込み中なら true を返し、状態行で理由を表示する（U16）。**確定の前に確認する**: ストアへの書き
   * 込みは読み込み中は黙って拒否されるため、確認せずに進むと保存できていないのにダイアログが閉じて入力が
   * 消える。省略時は拒否しない。
   */
  refuseEditDuringLoad?(): boolean;
  /**
   * U16: write ONE app setting (notifies, 教訓 5.35)。プロジェクトは未保存にならない。アプリ側の
   * 設定ファイルへは `app-settings-sync` が書く（1-3）。
   */
  updateAppSetting<K extends AppSettingKey>(key: K, value: AppSettings[K]): void;
  /**
   * 変わったプロジェクト設定を、取り消しの **1 手** になる命令として確定する（バグ狩り 2026-11-08-3 の
   * 1-4。FR-73）。渡すのは検査済みの下書きの全体。合成ルートは App の recordCommand の漏斗へつなぐ
   * （命令が root.uiSettings.project へ書き、店が写し返す。パレットが変われば自動配色も同じ 1 手）。
   * **省略可**: 無い（単体テスト・取り消しを使わない器）ときは、従来どおり鍵ごとに店へ書く
   * （時間軸の 2 つの端は {@link setProjectTimelineRangeYears} で一度に）。その経路は取り消しに載らない。
   */
  commitProjectSettingsChange?(next: ProjectSettings): void;
  prepareProjectSettingsChange?(next: ProjectSettings): PreparedProjectSettingsChange | null;
  /**
   * 選択済みの背景地図の画像があるか（バグ狩り 2026-11-08-4 の 1-4）。あれば［保存］は設定が
   * 変わっていなくても {@link commitProjectSettingsChange} を呼び、画像の差し替えを同じ 1 回の操作に
   * 含める。
   */
  hasStagedBaseMap?(): boolean;
  /** 置いてある背景地図の画像を捨てる（［キャンセル］・閉じるとき）。 */
  discardStagedBaseMap?(): void;
  /**
   * プロジェクトが切り替わり、プロジェクト設定の入力途中の変更を破棄したことを伝える（B215）。変更が
   * 無ければ呼ばない。描画ツールが入力途中の操作を破棄したときと同じく、状態行の「直前の結果」へ
   * 表示する（B112）。
   */
  reportProjectDraftDiscarded?(): void;
}

// --- Confirm outcome (テスト可能な戻り値, 教訓 5.26) --------------------------

export const CONFIRM_STATUS = {
  /** Changed keys were written (or it was a clean no-op with no errors). */
  Applied: 'applied',
  /** Nothing changed; no write, no dirty-mark, no notification (教訓 5.24). */
  NoOp: 'noop',
  /** Validation rejected the draft; the committed value is untouched (教訓 5.22). */
  Rejected: 'rejected',
  PropertyConsent: 'property-consent',
} as const;

export type ConfirmStatus = (typeof CONFIRM_STATUS)[keyof typeof CONFIRM_STATUS];

export interface ConfirmResult {
  readonly status: ConfirmStatus;
  /** The project keys that were written (deterministic order). */
  readonly changedProject: readonly ProjectSettingKey[];
  /** The app keys that were written. */
  readonly changedApp: readonly AppSettingKey[];
  /** The Japanese rejection reasons when status === Rejected (FR-115). */
  readonly errors: readonly SettingsValidationError[];
  readonly prepared?: PreparedProjectSettingsChange;
}

// --- Hook state + actions ----------------------------------------------------

export interface SettingsDialogState {
  readonly projectDraft: ProjectSettings;
  readonly appDraft: AppSettings;
  /**
   * The rejection errors from the LAST failed confirm. Cleared ONLY by a
   * successful confirm, an explicit cancel, or a re-confirm — NOT by unrelated
   * field edits (教訓 5.12: judgement messages survive unrelated interactions).
   */
  readonly errors: readonly SettingsValidationError[];
  /** 変えたのに確定していない欄があるか（プロジェクト設定・アプリ全体設定。B447）。 */
  readonly hasDraft: boolean;
}

export interface SettingsDialogActions {
  /** Update one PROJECT draft field (does NOT touch the committed store, 教訓 5.22). */
  setProjectField<K extends ProjectSettingKey>(key: K, value: ProjectSettings[K]): void;
  /** Update one APP draft field. */
  setAppField<K extends AppSettingKey>(key: K, value: AppSettings[K]): void;
  /**
   * Validate the draft and, on success, write ONLY the changed keys through the
   * per-scope U16 actions (no-op guard, 教訓 5.24). Returns the outcome so a
   * non-UI caller / test can observe it (教訓 5.26).
   */
  confirm(approval?: PreparedProjectSettingsChange): ConfirmResult;
  /** 描きかけの確認より前に、書き込まず値の検査だけをする。 */
  validateBeforeConsent(): boolean;
  /** Discard the draft: reset to baseline + clear errors (教訓 5.2 全経路で破棄). */
  cancel(): void;
}

export type UseSettingsDialog = SettingsDialogState & SettingsDialogActions;

/**
 * The settings-dialog hook. Initialises the draft FROM the injected committed
 * values (same source as the baseline used for the no-op diff, 教訓 5.24). The
 * caller re-mounts (or keys) the hook when the dialog opens so the draft is fresh
 * each time (教訓 5.2: a stale draft never leaks across opens).
 *
 * @param canEdit 編集してよいか（shell の `canEdit(mode)` をそのまま渡す）。false =
 *   「読むだけ」。このときプロジェクト設定は 1 件も書かず、検証もしない（直せない値を
 *   理由に「保存」全体を拒むと、変更できるはずのアプリ全体設定まで巻き添えになる）。
 *   必須引数にしてあるのは、呼ぶ側に「どちらなのか」を必ず決めさせるためで、既定値を
 *   与えて黙って編集可へ倒れる（＝関門が消える）事故を避ける（教訓 5.13）。
 */
export function useSettingsDialog(
  store: SettingsStorePort,
  canEdit: boolean,
): UseSettingsDialog {
  const [projectDraft, setProjectDraft] = useState<ProjectSettings>(store.projectSettings);
  const [appDraft, setAppDraft] = useState<AppSettings>(store.appSettings);
  const [errors, setErrors] = useState<readonly SettingsValidationError[]>([]);

  // B215: プロジェクト設定の下書きの世代と、編集途中かどうかを比較する基準値（作成時または最後に
  // 確定したときの値）。読み込みや新規作成で世代が変わったら、下書きを現在のプロジェクトの値で作り
  // 直す。編集途中（基準値から変更した欄）があれば、破棄した旨を表示する。確定した値は
  // 編集途中ではない（保存とバックアップの確認待ちでは、確定した後もダイアログが開いたままになる）。
  // アプリ全体設定の下書きとその拒否理由はプロジェクトに属さない（1-3）ので残し、それ以外の理由
  // （破棄した下書きの理由・読み込み中の拒否理由）は消す。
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
    seedRef.current = { ...seed, nonce: store.projectLoadNonce, settings: store.projectSettings };
    setProjectDraft(store.projectSettings);
    setErrors((prev) => prev.filter(isAppSettingError));
    if (typed) store.reportProjectDraftDiscarded?.();
  }, [store, projectDraft]);
  // B603: アプリ全体設定は、画面を開いている間にも有効な値が変わる（前に保存した値を書き込めず、
  // ストアがディスクの値へ戻したときなど）。変更していない欄は有効な値に合わせ、入力した欄はそのまま
  // 残す。合わせないと、有効でない値が欄に残り、［保存］を押したときにそれが書き込まれる。
  useEffect(() => {
    const seed = seedRef.current;
    if (seed.appliedApp === store.appSettings) return;
    const typed = changedAppKeys(seed.app, appDraft).map((key) => [key, appDraft[key]] as const);
    seedRef.current = { ...seed, app: store.appSettings, appliedApp: store.appSettings };
    setAppDraft({ ...store.appSettings, ...Object.fromEntries(typed) });
  }, [store.appSettings, appDraft]);

  const setProjectField = useCallback(
    <K extends ProjectSettingKey>(key: K, value: ProjectSettings[K]) => {
      // Draft-only write (教訓 5.22). Errors are NOT cleared here (教訓 5.12).
      //
      // ここは「読むだけ」でも塞がない。下書きは確定するまで誰にも影響しないうえ、
      // ここを塞ぐと関門が「下書きを書けないこと」に化けてしまい、本当の関門
      // （confirm() の権限再確認）が効いているかどうかを試せなくなる。テストは
      // わざとここから下書きを汚してから confirm() を呼び、1 件も書かれないことを
      // 確かめている（見た目だけの封鎖になっていない証, 教訓 5.13）。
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

  /**
   * プロジェクト設定が変更されており、読み込み中なら真。アプリ全体設定だけなら拒否しない（ストアと
   * 同じ。アプリ全体設定はプロジェクトの内容ではない＝1-3）。
   */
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
    // K-6「読むだけ」のチェック（教訓 5.13）。ここが**実際に書き込む唯一の場所**なので、見た目
    // （disabled）とは別にもう一度権限を確認する。プロジェクト設定は 1 件も書き込まず、検証もしない
    // — 「読むだけ」では修正できない値を理由に確定全体を拒否すると、裁定で「変更してよい」とされた
    // アプリ全体設定まで保存できなくなる。早い段階で分岐しているのは、以降の処理（プロジェクト側の
    // 検証・タイムライン・パレットの原子的経路）を丸ごとスキップすることを一目で
    // 分かるようにするため（教訓 5.9: 排他分岐が重要処理を黙って飛ばしていないか）。
    if (!canEdit) {
      const appOnlyV = validateAppSettings(appDraft);
      if (!appOnlyV.ok) {
        setErrors(appOnlyV.errors); // 教訓 5.12: 再確定まで理由を残す。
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

    // Re-validate at the confirm entry with the SAME pure functions (教訓 5.26).
    const { projectV, appV, errors: all } = validateEditable();
    if (!projectV.ok || !appV.ok) {
      setErrors(all); // Replaces the previous reason on re-confirm (教訓 5.12).
      return { status: CONFIRM_STATUS.Rejected, changedProject: [], changedApp: [], errors: all };
    }

    // No-op guard: only write keys that actually changed (教訓 5.24). Baseline is
    // the SAME committed source the draft initialised from (教訓 5.24).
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

    // 1-4: 取り消しの関数があれば、変更されたプロジェクト設定をすべてまとめて 1 つの命令で確定する
    // （パレットも時間軸の範囲も同じ 1 回の操作）。キーごとにストアへ書く経路は取り消し履歴に
    // 載らず、直後の Ctrl+Z がその前の別の編集を黙って取り消してしまっていた。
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
      // 取り消しの口が無い器（単体テストなど）: 従来どおり鍵ごとに店へ書く。
      // finding bughunt2: the two timeline bounds MUST be written in ONE transaction
      // (writing them one-by-one passes through a transient inverted range that
      // throws in deriveTimelineState). The whole draft is already validated above
      // (min < max), so the pair is safe.
      const timelineChanged = changedProject.some(isTimelineKey);
      for (const key of changedProject) {
        if (isTimelineKey(key)) continue; // handled atomically below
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
    // 確定した下書きは、このあとプロジェクトが替わっても入力途中ではない（B215）。比べるのは
    // 下書きそのもの（検査で整えた値と比べると、整えただけの欄を入力途中とみなす）。
    seedRef.current = { ...seedRef.current, settings: projectDraft, app: appDraft };

    setErrors([]); // A successful confirm clears the reason (教訓 5.12).
    const status =
      changedProject.length === 0 && changedApp.length === 0 && !stagedBaseMap
        ? CONFIRM_STATUS.NoOp
        : CONFIRM_STATUS.Applied;
    return { status, changedProject, changedApp, errors: [] };
  }, [projectDraft, appDraft, store, canEdit, validateEditable]);

  const cancel = useCallback(() => {
    // Discard the transient draft on the cancel path (教訓 5.2). Re-seed from the
    // committed baseline; clear the rejection reason (explicit close契機, 教訓 5.12).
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

  // 比較対象は、作成時および最後に確定したときの値。確定後も画面が開いたままの間（世代数の
  // 確認待ち）は、入力を終えた値を数えない。確定・取りやめでは必ず `setErrors` で再描画する。
  const hasDraft =
    changedProjectKeys(seedRef.current.settings, projectDraft).length > 0 ||
    changedAppKeys(seedRef.current.app, appDraft).length > 0;

  return { projectDraft, appDraft, errors, hasDraft, setProjectField, setAppField, confirm, validateBeforeConsent, cancel };
}

/** 読み込みの間に確定を断ったときに板へ出す理由。 */
const LOAD_REFUSAL_ERRORS: readonly SettingsValidationError[] = [
  { field: 'documentLoad', message: APP_STRINGS.editRefusedDuringLoad },
];

/** アプリ全体設定の欄への断りの理由か（プロジェクトが替わっても残す。B215）。 */
function isAppSettingError(error: SettingsValidationError): boolean {
  return (APP_SETTING_KEYS as readonly string[]).includes(error.field);
}

/** The two timeline-range bound keys, written atomically (finding bughunt2). */
function isTimelineKey(key: ProjectSettingKey): boolean {
  return key === 'timelineMinYear' || key === 'timelineMaxYear';
}

// --- Type-preserving single-key writers (avoid an unsafe cast) ----------------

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
