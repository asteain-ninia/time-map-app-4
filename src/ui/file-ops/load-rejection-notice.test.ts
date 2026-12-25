// B596: 開けなかったファイルの断りが、どのファイルかと、次にできることを言う。
//
// 主プロセスの応答（`LoadResponse`）から、画面へ出る文（`notify`）まで通して見る。

import { describe, expect, it, vi } from 'vitest';

import {
  PARSE_OUTCOME,
  type ConsistencyReport,
  type ParseResult,
} from '../../domain/persistence/index';
import { getCalendar } from '../../domain/time/calendar';
import type { FailedFile, LoadResponse } from '../../shell/ipc/contract';
import { MENU_ITEM_LABELS, MENU_TITLES } from '../shell/strings';

import { openCommand, SAVE_OUTCOME, type FileCommandPorts } from './file-commands';
import { loadTransportFrom } from './load-adapter';
import { BACKUP_LIST_STRINGS } from './strings';
import { UNSAVED_CHOICE } from './unsaved-guard';

type Failure = Extract<LoadResponse, { readonly message: string }>;

const CLEAN: ConsistencyReport = { ok: true, inconsistencies: [] };
const FILE: FailedFile = { name: '東の国.gimoza', isBackup: false, backupsListed: true };
const MENU = `［${MENU_TITLES.file}］メニューの［${MENU_ITEM_LABELS['file.openBackup']}］`;
const PICK = `［${BACKUP_LIST_STRINGS.pickOther}］`;

/** 応答を開く操作に流し、画面に出た文を返す。 */
async function noticeFor(response: Failure): Promise<string> {
  const notify = vi.fn();
  const reflectProject = vi.fn();
  const saved = { kind: SAVE_OUTCOME.Cancelled } as const;
  const ports: FileCommandPorts = {
    guard: {
      isDirty: () => false,
      promptUnsaved: () => Promise.resolve(UNSAVED_CHOICE.Cancel),
      save: () => Promise.resolve(true),
      settleSaves: () => Promise.resolve(),
    },
    save: () => Promise.resolve(saved),
    saveAs: () => Promise.resolve(saved),
    autoSave: () => Promise.resolve(saved),
    savePending: () => false,
    load: () => Promise.resolve(loadTransportFrom(response)),
    loadDropped: () => Promise.reject(new Error('使わない')),
    listBackups: () => Promise.resolve({ basis: 'none' } as const),
    openBackup: () => Promise.reject(new Error('使わない')),
    endBackupChoice: () => {},
    toProject: () => {
      throw new Error('断った内容を反映しようとした');
    },
    checkConsistency: () => CLEAN,
    calendar: getCalendar('gregorian'),
    promptRepair: () => Promise.resolve(null),
    reflectProject,
    notify,
  };
  await openCommand(ports);
  expect(reflectProject).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledOnce();
  return String(notify.mock.calls[0]?.[0]);
}

const invalid = (parse: Exclude<ParseResult, { outcome: typeof PARSE_OUTCOME.Ok }>): Failure => ({
  ok: false,
  reason: 'invalid',
  message: parse.message,
  parse,
});

const BROKEN: Readonly<Record<string, Failure>> = {
  '入れ物や内容が壊れている': { ok: false, reason: 'corrupt', message: '理由の文。' },
  '形式が不正': invalid({ outcome: PARSE_OUTCOME.Invalid, issues: [], message: '理由の文。' }),
  '版の情報が無い': invalid({ outcome: PARSE_OUTCOME.VersionMissing, message: '理由の文。' }),
};
const NOT_BROKEN: Readonly<Record<string, Failure>> = {
  '読み取りの失敗・大きすぎるファイル': { ok: false, reason: 'read-failed', message: '理由の文。' },
  '対応していない版': invalid({
    outcome: PARSE_OUTCOME.VersionIncompatible,
    foundVersion: '9',
    supportedVersion: '1',
    message: '理由の文。',
  }),
};

describe('開けなかったファイルの断り（B596）', () => {
  it.each(Object.entries(BROKEN))('%s → ファイル名・理由・バックアップから開けること', async (_, failure) => {
    const text = await noticeFor({ ...failure, file: FILE });
    expect(text).toContain('「東の国.gimoza」');
    expect(text).toContain('理由の文。');
    expect(text).toContain(MENU);
    // 控えが無いこともあるので、開けると言い切らない。
    expect(text).toMatch(/残っていれば/);
    // 一覧はこのファイルのものなので、選び直しは要らない。
    expect(text).not.toContain(PICK);
  });

  it.each(Object.entries(NOT_BROKEN))('%s → ファイル名と理由だけ（バックアップは役に立たない）', async (_, failure) => {
    const text = await noticeFor({ ...failure, file: FILE });
    expect(text).toContain('「東の国.gimoza」');
    expect(text).toContain('理由の文。');
    expect(text).not.toContain('バックアップ');
  });

  it('別のファイルを開いている間は、一覧でファイルを選び直すことまで言う', async () => {
    const text = await noticeFor({ ...BROKEN['形式が不正']!, file: { ...FILE, backupsListed: false } });
    expect(text).toContain(MENU);
    expect(text).toContain(PICK);
  });

  it('壊れていたのがバックアップなら、元のファイルが壊れたとは言わず、ほかのバックアップを案内する', async () => {
    for (const backupsListed of [true, false]) {
      const text = await noticeFor({
        ...BROKEN['入れ物や内容が壊れている']!,
        file: { ...FILE, isBackup: true, backupsListed },
      });
      expect(text).toContain('「東の国.gimoza」のバックアップを開けませんでした');
      expect(text).toContain('ほかのバックアップが残っていれば');
      expect(text).toContain(MENU);
      expect(text.includes(PICK)).toBe(!backupsListed);
    }
  });

  it('どのファイルか分からない断りは、理由だけを出す', async () => {
    expect(await noticeFor({ ok: false, reason: 'read-failed', message: '理由の文。' })).toBe('理由の文。');
  });
});
