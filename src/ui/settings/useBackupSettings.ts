// 設定の「保存とバックアップ」。自動保存の間隔（分）と残す世代の数は、アプリ全体の設定で、
// `app-prefs.json` に置く。ほかの設定とは別に、`readAppPrefs` と `writeAppPrefs` で読み書きする。
//
// - 入力は文字列のまま持ち、［適用］か［保存］で検査する。
// - 世代の数を減らすと、次の保存で古い世代がまとめて消える。その数を出し、書く前に確認する。
//   今の数は `countBackups` で数える。
// - 書けなければ、入力を残して理由を出す。
// - 確認の間と書き込みの間は、設定の画面を操作させない（`SettingsDialog`）。応答が来ても、
//   頼んだ後に変えられた入力は上書きしない。

import { useCallback, useEffect, useRef, useState } from 'react';

import {
  AUTO_SAVE_INTERVAL_MINUTES_RANGE,
  BACKUP_GENERATIONS_RANGE,
  type AppPrefs,
  type AppPrefsWriteResult,
  type BackupCount,
} from '../../shell/ipc/contract';
import { BACKUP_SETTINGS_STRINGS } from './strings';

/** この節が使う口（`window.timeMapApi` の一部。単体テストは偽物を渡す）。 */
export interface BackupSettingsPort {
  readonly readAppPrefs: () => Promise<AppPrefs>;
  readonly writeAppPrefs: (patch: Partial<AppPrefs>) => Promise<AppPrefsWriteResult>;
  readonly countBackups: () => Promise<BackupCount>;
}

/** 世代の数の読み取り状態。 */
export type GenerationCount =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly count: number; readonly sourceName: string }
  /** どのファイルの世代を数えればよいか分からない（新規・開けなかったファイル）。 */
  | { readonly kind: 'no-basis' }
  | { readonly kind: 'unavailable' };

export interface BackupSettingsField {
  readonly field: 'autoSaveIntervalMinutes' | 'backupGenerations';
  readonly message: string;
}

/** 世代の数を減らしたとき、次の保存で消える世代。1 つ以上消えるときだけ作る。 */
export interface GenerationShrink {
  readonly sourceName: string;
  /** 次の保存で消える古い世代の数。 */
  readonly deleteCount: number;
  /** 残す世代の数（下書きの値）。 */
  readonly keep: number;
}

/**
 * 世代の数を減らしたときの確認。減らしたら必ず出す。今のファイルで消える数が分からなくても、
 * ほかのファイルの世代は、次に保存したときに消えるため。分かれば `known` に入れる。
 */
export interface GenerationShrinkConfirm {
  /** 残す世代の数（下書きの値）。 */
  readonly keep: number;
  /** いま開いているファイルで次の保存に消える数（分からない・0 なら null）。 */
  readonly known: GenerationShrink | null;
}

/** ［適用］の結末。 */
export type BackupApplyOutcome =
  /** 書けた。 */
  | 'applied'
  /** 変わっていないので何もしなかった。 */
  | 'unchanged'
  /** 範囲外などで書かなかった（理由は `errors`）。 */
  | 'invalid'
  /** 世代が消えるので確認を出した（`pendingShrink`）。まだ書いていない。 */
  | 'needs-confirm'
  /** 書けなかった（理由は `writeError`。入力は残す）。 */
  | 'failed'
  /** 応答の前に設定画面が閉じていた。呼び出し側は現在の画面を変更しない。 */
  | 'closed'
  /** 書き込み中なので落とした。 */
  | 'busy';

export interface UseBackupSettings {
  /** 保存してあった値（読み終わるまで null）。 */
  readonly saved: AppPrefs | null;
  /** 下書き（打ったままの文字列）。 */
  readonly intervalDraft: string;
  readonly generationsDraft: string;
  readonly setIntervalDraft: (value: string) => void;
  readonly setGenerationsDraft: (value: string) => void;
  /** 直前の［適用］で断られた理由。次の［適用］まで残す。 */
  readonly errors: readonly BackupSettingsField[];
  /** 直前の［適用］が書けたか（「適用しました」を出す）。 */
  readonly appliedOnce: boolean;
  /** 直前の書き込みが失敗した理由（次の［適用］まで残す）。 */
  readonly writeError: string | null;
  /** 書き込み中（設定の画面の操作を止める）。 */
  readonly writing: boolean;
  readonly generations: GenerationCount;
  /** 下書きが保存してある値と違うか。 */
  readonly dirty: boolean;
  /** 現在の入力のまま書き込むと、次の保存で消える世代。無ければ null。欄の下にあらかじめ表示する。 */
  readonly shrinkPreview: GenerationShrink | null;
  /** 範囲内の世代数を下げたが、現在のファイルで消える数を出せない。 */
  readonly loweredWithoutCount: boolean;
  /** 確認待ちの「世代が消える」書き込み（［適用］／［保存］で値を下げた場合に必ず表示される）。 */
  readonly pendingShrink: GenerationShrinkConfirm | null;
  /**
   * 検査して書き込む。世代が消えるなら、`confirmShrink` が無い限り、書き込まずに確認を表示する。
   * 変わっていなければ何もしない。
   */
  readonly apply: (options?: { readonly confirmShrink?: boolean }) => Promise<BackupApplyOutcome>;
  /** 「世代が消える」確認をキャンセルする。世代数の下書きは保存済みの値に戻る。 */
  readonly cancelShrink: () => void;
  /**
   * 世代数を下げていて確認が要るなら、書かずに確認を出して真を返す（B1541）。
   * 設定の［保存］が、プロジェクト設定を確定する前に確認を挟むために使う。
   */
  readonly beginShrinkConfirm: () => boolean;
  /** 確認だけを閉じる。下書きはそのまま（承認した後の書き込みは `apply` が行う）。 */
  readonly dismissShrinkConfirm: () => void;
  /** 書かずに検証だけする（ダイアログの［保存］が先に見る）。 */
  readonly validate: () => readonly BackupSettingsField[];
}

/** 範囲内の整数に読めれば数、読めなければ null。 */
function parseIntegerIn(raw: string, range: { readonly min: number; readonly max: number }): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number.parseInt(trimmed, 10);
  return value >= range.min && value <= range.max ? value : null;
}

/** 下書きを検証する（純粋）。 */
export function validateBackupDraft(
  intervalDraft: string,
  generationsDraft: string,
): { readonly ok: true; readonly value: Pick<AppPrefs, 'autoSaveIntervalMinutes' | 'backupGenerations'> } | { readonly ok: false; readonly errors: readonly BackupSettingsField[] } {
  const interval = parseIntegerIn(intervalDraft, AUTO_SAVE_INTERVAL_MINUTES_RANGE);
  const generations = parseIntegerIn(generationsDraft, BACKUP_GENERATIONS_RANGE);
  const errors: BackupSettingsField[] = [];
  if (interval === null) {
    errors.push({ field: 'autoSaveIntervalMinutes', message: BACKUP_SETTINGS_STRINGS.intervalInvalid });
  }
  if (generations === null) {
    errors.push({ field: 'backupGenerations', message: BACKUP_SETTINGS_STRINGS.generationsInvalid });
  }
  if (interval === null || generations === null) return { ok: false, errors };
  return { ok: true, value: { autoSaveIntervalMinutes: interval, backupGenerations: generations } };
}

/**
 * 世代の数を `current` から `next` に減らしたとき、次の保存で消える数。
 *
 * 保存は 1 つ足してから古いものを消すので、`count + 1 − next` 個になる。減らしていないときは 0。
 * いつもの 1 つの入れ替わりは数えない。
 */
export function generationsToDelete(count: number, current: number, next: number): number {
  if (next >= current) return 0;
  return Math.max(0, count + 1 - next);
}

/**
 * @param basisKey 世代を数える基準のファイルが替わったら変わる値（プロジェクトの読み込み番号）。
 * 変わったら数え直す。数え直さないと、前のファイルの世代数が残る（B1543）。
 */
export function useBackupSettings(
  port: BackupSettingsPort | undefined,
  basisKey?: number,
): UseBackupSettings {
  const [saved, setSaved] = useState<AppPrefs | null>(null);
  const [intervalDraft, setIntervalDraftState] = useState('');
  const [generationsDraft, setGenerationsDraftState] = useState('');
  const [errors, setErrors] = useState<readonly BackupSettingsField[]>([]);
  const [appliedOnce, setAppliedOnce] = useState(false);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [pendingShrink, setPendingShrink] = useState<GenerationShrinkConfirm | null>(null);
  const [generations, setGenerations] = useState<GenerationCount>({ kind: 'loading' });
  // 閉じたあとに届いた応答で state を更新しない（警告と、閉じた画面の再描画を避ける）。
  const aliveRef = useRef(true);
  // 入力のバージョン。変更するたびに増える。書き込みの応答は、要求したときから
  // 変わっていないときだけ、入力を書き換える。
  const draftVersionRef = useRef(0);
  // 書き込んでいるか。state は遅れて変わるので、二重の書き込みは ref で止める。
  const writingRef = useRef(false);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const setIntervalDraft = useCallback((value: string) => {
    draftVersionRef.current += 1;
    setIntervalDraftState(value);
  }, []);
  const setGenerationsDraft = useCallback((value: string) => {
    draftVersionRef.current += 1;
    setGenerationsDraftState(value);
  }, []);

  useEffect(() => {
    if (port === undefined) return;
    void port
      .readAppPrefs()
      .then((prefs) => {
        if (!aliveRef.current) return;
        setSaved(prefs);
        setIntervalDraftState(String(prefs.autoSaveIntervalMinutes));
        setGenerationsDraftState(String(prefs.backupGenerations));
      })
      .catch(() => undefined);
  }, [port]);

  // 世代の数は、基準のファイルが替わるたびに数え直す（B1543）。古い応答が後から
  // 届いても、新しい数え直しの結果を上書きしないよう、回ごとに番号を付ける。
  const countGenRef = useRef(0);
  useEffect(() => {
    if (port === undefined) {
      setGenerations({ kind: 'unavailable' });
      return;
    }
    countGenRef.current += 1;
    const gen = countGenRef.current;
    setGenerations({ kind: 'loading' });
    void port
      .countBackups()
      .then((counted) => {
        if (!aliveRef.current || countGenRef.current !== gen) return;
        setGenerations(
          counted.basis === 'none'
            ? { kind: 'no-basis' }
            : { kind: 'ready', count: counted.count, sourceName: counted.sourceName },
        );
      })
      .catch(() => {
        if (aliveRef.current && countGenRef.current === gen) {
          setGenerations({ kind: 'unavailable' });
        }
      });
  }, [port, basisKey]);

  const dirty =
    saved !== null &&
    (intervalDraft.trim() !== String(saved.autoSaveIntervalMinutes) ||
      generationsDraft.trim() !== String(saved.backupGenerations));

  /** 下書きの世代数で、次の保存で消える世代（消えないなら null）。 */
  const shrinkFor = useCallback(
    (nextGenerations: number): GenerationShrink | null => {
      if (saved === null || generations.kind !== 'ready') return null;
      const deleteCount = generationsToDelete(generations.count, saved.backupGenerations, nextGenerations);
      return deleteCount > 0
        ? { sourceName: generations.sourceName, deleteCount, keep: nextGenerations }
        : null;
    },
    [saved, generations],
  );

  const draftGenerations = parseIntegerIn(generationsDraft, BACKUP_GENERATIONS_RANGE);
  const shrinkPreview = draftGenerations === null ? null : shrinkFor(draftGenerations);
  // 有効な下書きのときだけ、ほかのファイルでは世代が消えうることを先に伝える。
  const loweredWithoutCount = saved !== null && draftGenerations !== null &&
    draftGenerations < saved.backupGenerations && shrinkPreview === null && pendingShrink === null;

  const validate = useCallback((): readonly BackupSettingsField[] => {
    const result = validateBackupDraft(intervalDraft, generationsDraft);
    return result.ok ? [] : result.errors;
  }, [intervalDraft, generationsDraft]);

  const apply = useCallback(
    async (options?: { readonly confirmShrink?: boolean }): Promise<BackupApplyOutcome> => {
      if (port === undefined || saved === null) return 'unchanged';
      if (writingRef.current) return 'busy';
      // 以前の書き込み失敗ではなく、今回の適用の結果を表示する。
      setWriteError(null);
      const result = validateBackupDraft(intervalDraft, generationsDraft);
      if (!result.ok) {
        setErrors(result.errors);
        setAppliedOnce(false);
        return 'invalid';
      }
      setErrors([]);
      if (
        result.value.autoSaveIntervalMinutes === saved.autoSaveIntervalMinutes &&
        result.value.backupGenerations === saved.backupGenerations
      ) {
        setPendingShrink(null);
        return 'unchanged';
      }
      // 減らしたら、消える数が分からなくても確認する。
      const nextGenerations = result.value.backupGenerations;
      if (nextGenerations < saved.backupGenerations && options?.confirmShrink !== true) {
        setPendingShrink({ keep: nextGenerations, known: shrinkFor(nextGenerations) });
        setAppliedOnce(false);
        return 'needs-confirm';
      }
      setPendingShrink(null);
      writingRef.current = true;
      setWriting(true);
      const versionAtRequest = draftVersionRef.current;
      let written: AppPrefsWriteResult;
      try {
        // 変えたものだけを書く。設定ファイルを読めずに既定値を出していても、触っていないものを
        // 上書きしない。
        const { autoSaveIntervalMinutes, backupGenerations } = result.value;
        written = await port.writeAppPrefs({
          ...(autoSaveIntervalMinutes === saved.autoSaveIntervalMinutes ? {} : { autoSaveIntervalMinutes }),
          ...(backupGenerations === saved.backupGenerations ? {} : { backupGenerations }),
        });
      } catch {
        // 例外の文は英語なので画面に出さない。
        written = {
          ok: false,
          prefs: saved,
          message: BACKUP_SETTINGS_STRINGS.writeFailed,
        };
      } finally {
        writingRef.current = false;
      }
      if (!aliveRef.current) return 'closed';
      setWriting(false);
      if (!written.ok) {
        // 入力は残す（打った値を黙って消さない）。理由を出し、効いている値は書けなかった前のまま。
        if (written.prefs !== null) setSaved(written.prefs);
        setWriteError(written.message);
        setAppliedOnce(false);
        return 'failed';
      }
      setSaved(written.prefs);
      // 要求後に入力し直された下書きは上書きしない（応答待ちの間に入力した値を消さない）。
      if (draftVersionRef.current === versionAtRequest) {
        setIntervalDraftState(String(written.prefs.autoSaveIntervalMinutes));
        setGenerationsDraftState(String(written.prefs.backupGenerations));
      }
      setAppliedOnce(true);
      return 'applied';
    },
    [port, saved, intervalDraft, generationsDraft, shrinkFor],
  );

  const cancelShrink = useCallback(() => {
    setPendingShrink(null);
    if (saved !== null) {
      draftVersionRef.current += 1;
      setGenerationsDraftState(String(saved.backupGenerations));
    }
  }, [saved]);

  const beginShrinkConfirm = useCallback((): boolean => {
    if (saved === null || writingRef.current) return false;
    const result = validateBackupDraft(intervalDraft, generationsDraft);
    if (!result.ok) return false;
    const nextGenerations = result.value.backupGenerations;
    if (nextGenerations >= saved.backupGenerations) return false;
    setPendingShrink({ keep: nextGenerations, known: shrinkFor(nextGenerations) });
    setAppliedOnce(false);
    return true;
  }, [saved, intervalDraft, generationsDraft, shrinkFor]);

  const dismissShrinkConfirm = useCallback(() => {
    setPendingShrink(null);
  }, []);

  return {
    saved,
    intervalDraft,
    generationsDraft,
    setIntervalDraft,
    setGenerationsDraft,
    errors,
    appliedOnce,
    writeError,
    writing,
    generations,
    dirty,
    shrinkPreview,
    loweredWithoutCount,
    pendingShrink,
    apply,
    cancelShrink,
    beginShrinkConfirm,
    dismissShrinkConfirm,
    validate,
  };
}
