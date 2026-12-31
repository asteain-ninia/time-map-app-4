// 設定ファイル（app-prefs.ts）と診断ログ（diagnostic-log.ts）へ、条件の反転と境界の等号を外す変更を
// 52 件試し、既存のテストで検出されなかった箇所を固定する。検出されなかったもののうち、動作が
// 変わらないもの（下限ちょうどを下限へ上げる、世代を 0 件残す、同じ日付の並び替え）はここでは
// 扱わない。

import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  AUTO_SAVE_INTERVAL_MINUTES_RANGE,
  BACKUP_GENERATIONS_RANGE,
  DEFAULT_APP_PREFS,
  type DiagnosticLogRecord,
} from '../ipc/contract';
import { appPrefsWriteFailedMessage, mergeAppPrefs, parseAppPrefs } from './app-prefs';
import { SHELL_IO_STRINGS } from './strings';
import {
  appendDiagnosticLog,
  capDiagnosticLogLine,
  DIAGNOSTIC_LOG_FILE_CAP_MESSAGE,
  formatDiagnosticLogLine,
  MAX_LOG_CONTEXT_VALUE_CHARS,
  MAX_LOG_LINE_BYTES,
  type DiagnosticLogEnv,
  type DiagnosticLogFs,
} from './diagnostic-log';

describe('設定の範囲の上限ちょうど', () => {
  it('上限ちょうどの値は読むときも併合するときもそのまま通る', () => {
    const parsed = parseAppPrefs(
      JSON.stringify({
        autoSaveIntervalMinutes: AUTO_SAVE_INTERVAL_MINUTES_RANGE.max,
        backupGenerations: BACKUP_GENERATIONS_RANGE.max,
      }),
    );
    expect(parsed.autoSaveIntervalMinutes).toBe(AUTO_SAVE_INTERVAL_MINUTES_RANGE.max);
    expect(parsed.backupGenerations).toBe(BACKUP_GENERATIONS_RANGE.max);

    const merged = mergeAppPrefs(DEFAULT_APP_PREFS, {
      autoSaveIntervalMinutes: AUTO_SAVE_INTERVAL_MINUTES_RANGE.max,
      backupGenerations: BACKUP_GENERATIONS_RANGE.max,
    });
    expect(merged.autoSaveIntervalMinutes).toBe(AUTO_SAVE_INTERVAL_MINUTES_RANGE.max);
    expect(merged.backupGenerations).toBe(BACKUP_GENERATIONS_RANGE.max);
  });

  it('上限を 1 つ超えた値は既定・今の値へ倒れる', () => {
    const parsed = parseAppPrefs(
      JSON.stringify({
        autoSaveIntervalMinutes: AUTO_SAVE_INTERVAL_MINUTES_RANGE.max + 1,
        backupGenerations: BACKUP_GENERATIONS_RANGE.max + 1,
      }),
    );
    expect(parsed.autoSaveIntervalMinutes).toBe(DEFAULT_APP_PREFS.autoSaveIntervalMinutes);
    expect(parsed.backupGenerations).toBe(DEFAULT_APP_PREFS.backupGenerations);
  });
});

describe('設定を書けなかったときの理由の文', () => {
  it('理由を日本語で言えないときは、括弧の詳しい理由を付けない', () => {
    for (const error of ['boom', null, undefined, 42, new Error(''), new Error('some English text')]) {
      const message = appPrefsWriteFailedMessage(error);
      expect(message).not.toContain('（');
      expect(message).toContain('設定をファイルに書き込めませんでした');
    }
  });

  it('OS のエラーコードがあれば、日本語の理由を括弧で添える', () => {
    expect(appPrefsWriteFailedMessage(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })))
      .toContain(`（${SHELL_IO_STRINGS.writeReasonDenied}）`);
  });
});

function record(overrides: Partial<DiagnosticLogRecord> = {}): DiagnosticLogRecord {
  return { level: 'error', message: 'boom', recordedAtMs: 1000, context: {}, ...overrides };
}

describe('診断ログ 1 行の上限の境目', () => {
  it('上限ちょうどの行は切り詰めず、そのまま返す', () => {
    const skeleton = Buffer.byteLength(formatDiagnosticLogLine(record({ message: '' })), 'utf8');
    const exact = record({ message: 'x'.repeat(MAX_LOG_LINE_BYTES - skeleton) });
    expect(Buffer.byteLength(formatDiagnosticLogLine(exact), 'utf8')).toBe(MAX_LOG_LINE_BYTES);
    const line = capDiagnosticLogLine(exact);
    expect(line).toBe(formatDiagnosticLogLine(exact));
    expect('truncated' in (JSON.parse(line) as DiagnosticLogRecord)).toBe(false);
  });

  it('本文が空でも、文脈だけで上限を超えたら文脈を落として終わる', () => {
    // 制御文字は JSON で 6 バイトに膨らむので、文字数の上限内でも行の上限を超える。
    const line = capDiagnosticLogLine(
      record({
        message: '',
        context: {
          summary: '\u0007'.repeat(MAX_LOG_CONTEXT_VALUE_CHARS),
          cause: '\u0007'.repeat(MAX_LOG_CONTEXT_VALUE_CHARS),
          contextTime: '\u0007'.repeat(MAX_LOG_CONTEXT_VALUE_CHARS),
        },
      }),
    );
    expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(MAX_LOG_LINE_BYTES);
    const parsed = JSON.parse(line) as DiagnosticLogRecord;
    expect(parsed.truncated).toBe(true);
    expect(parsed.context).toEqual({});
  });

  it('切り詰めた結果が上限ちょうどになったら、そこで止める', () => {
    // 本文を半分にした行がちょうど上限になるよう、文脈の長さで合わせる。
    const skeleton = Buffer.byteLength(
      formatDiagnosticLogLine(record({ message: '', context: { summary: '' }, truncated: true })),
      'utf8',
    );
    const summaryLength = MAX_LOG_LINE_BYTES - skeleton - 6000;
    const line = capDiagnosticLogLine(
      record({ message: 'x'.repeat(12_000), context: { summary: 'y'.repeat(summaryLength) } }),
    );
    expect(Buffer.byteLength(line, 'utf8')).toBe(MAX_LOG_LINE_BYTES);
    const parsed = JSON.parse(line) as DiagnosticLogRecord;
    expect(parsed.truncated).toBe(true);
    expect(parsed.message).toHaveLength(6000);
    expect(parsed.context.summary).toHaveLength(summaryLength);
  });

  it('文脈が空でも、長い level だけで上限を超えたら level を詰めて終わる', () => {
    const line = capDiagnosticLogLine(record({ message: '', level: 'L'.repeat(20_000) }));
    expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(MAX_LOG_LINE_BYTES);
    const parsed = JSON.parse(line) as DiagnosticLogRecord;
    expect(parsed.truncated).toBe(true);
    expect(parsed.level.length).toBeLessThanOrEqual(32);
  });
});

describe('診断ログ 1 日ファイルの上限の境目', () => {
  function fakeFs(seed: Record<string, string> = {}): {
    fs: DiagnosticLogFs;
    files: Map<string, string>;
  } {
    const files = new Map(Object.entries(seed));
    return {
      files,
      fs: {
        appendFile: async (path, text) => {
          files.set(path, (files.get(path) ?? '') + text);
        },
        mkdir: async () => {},
        readdir: async () => [...files.keys()],
        remove: async (path) => {
          files.delete(path);
        },
        fileSize: async (path) => Buffer.byteLength(files.get(path) ?? '', 'utf8'),
      },
    };
  }

  it('ファイルが上限ちょうどの大きさなら、もう 1 行も書かない', async () => {
    const today = join('/logs', 'diagnostic-2026-07-12.jsonl');
    const { fs, files } = fakeFs({ [today]: 'y'.repeat(500) });
    const env: DiagnosticLogEnv = {
      fs,
      dir: '/logs',
      now: () => new Date(2026, 6, 12),
      maxFileBytes: 500,
    };
    await appendDiagnosticLog(env, record());
    expect(files.get(today)).toBe('y'.repeat(500));
  });

  it('書いた行で上限ちょうどに届いたら、打ち切りの印を 1 行添える', async () => {
    const { fs, files } = fakeFs();
    const oneLine = Buffer.byteLength(formatDiagnosticLogLine(record()), 'utf8');
    const env: DiagnosticLogEnv = {
      fs,
      dir: '/logs',
      now: () => new Date(2026, 6, 12),
      maxFileBytes: oneLine,
    };
    await appendDiagnosticLog(env, record());
    await appendDiagnosticLog(env, record({ message: 'second' }));
    const content = [...files.values()][0]!;
    const lines = content.trimEnd().split('\n').map((l) => JSON.parse(l) as DiagnosticLogRecord);
    expect(lines).toHaveLength(2);
    expect(lines[0]!.message).toBe('boom');
    expect(lines[1]!.message).toBe(DIAGNOSTIC_LOG_FILE_CAP_MESSAGE);
  });
});
