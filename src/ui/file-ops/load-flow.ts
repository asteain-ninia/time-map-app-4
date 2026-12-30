// 読み込んだ結果から、次に何をするか（やめる・断る・反映する・修復する）を決める。どの開き方でも、
// ここを通る。

import {
  PARSE_OUTCOME,
  type ConsistencyReport,
  type ParseResult,
} from '../../domain/persistence/index';

import { LOAD_REJECTION_STRINGS } from './strings';

// 開けなかった理由。メインプロセスの `LoadResponse.reason` と同じもの。`load-adapter.ts` が、
// 漏れなく対応させる。
export const LOAD_TRANSPORT_REASON = {
  /** 利用者がやめた。 */
  Cancelled: 'cancelled',
  /** ファイルを読めなかった。 */
  ReadFailed: 'read-failed',
  /** ファイルが壊れていて、中身を取り出せない。 */
  Corrupt: 'corrupt',
  /** 読めたが、中身か版が正しくない。`ParseResult` を持つので、理由を言い分けられる。 */
  Invalid: 'invalid',
} as const;

/** 開けなかったファイル（`shell/ipc/contract.ts` の `FailedFile` と同じ意味）。 */
export interface LoadFailedFile {
  readonly name: string;
  readonly isBackup: boolean;
  readonly backupsListed: boolean;
}

export type LoadTransport =
  | { readonly ok: true; readonly path: string; readonly parse: ParseResult }
  | { readonly ok: false; readonly reason: typeof LOAD_TRANSPORT_REASON.Cancelled }
  | {
      readonly ok: false;
      readonly reason:
        | typeof LOAD_TRANSPORT_REASON.ReadFailed
        | typeof LOAD_TRANSPORT_REASON.Corrupt;
      readonly message: string;
      readonly file?: LoadFailedFile;
    }
  | {
      readonly ok: false;
      readonly reason: typeof LOAD_TRANSPORT_REASON.Invalid;
      readonly message: string;
      /** 断る理由を決めるための、読み取りの結果。 */
      readonly parse: ParseResult;
      readonly file?: LoadFailedFile;
    };

export const LOAD_STEP = {
  /** 何もしない。 */
  Cancelled: 'cancelled',
  /** 理由を知らせてやめる。 */
  Reject: 'reject',
  /** 不整合が無いので、そのまま反映する。 */
  ReflectDirect: 'reflect-direct',
  /** 不整合があるので、修復の画面を出す。 */
  Repair: 'repair',
} as const;

export type LoadRejectReason =
  | 'read-failed'
  | 'corrupt'
  | 'version-missing'
  | 'version-incompatible'
  | 'invalid';

/**
 * 断った理由ごとに、以前のバックアップを開けば済むことがあるか。壊れたファイルなら済む。
 * 読めない・大きすぎる・版が違うなら、バックアップでも同じになる。
 */
const BACKUP_MAY_HELP: Readonly<Record<LoadRejectReason, boolean>> = {
  corrupt: true,
  invalid: true,
  'version-missing': true,
  'read-failed': false,
  'version-incompatible': false,
};

/**
 * 開けなかったことを知らせる文。どのファイルか・理由・次にできること、の順に並べる（開発ガイド
 * §2.12）。
 */
export function loadRejectionNotice(
  reason: LoadRejectReason,
  message: string,
  file: LoadFailedFile | undefined,
): string {
  if (file === undefined) return message;
  const text = file.isBackup ? LOAD_REJECTION_STRINGS.backup : LOAD_REJECTION_STRINGS.file;
  const lines = [text.notOpened(file.name), message];
  if (BACKUP_MAY_HELP[reason]) lines.push(file.backupsListed ? text.openBackup : text.pickThenOpenBackup);
  return lines.join('\n');
}

/** 次にすること。`Reject` は、画面に出す文と、理由の値の両方を持つ。 */
export type LoadStep =
  | { readonly kind: typeof LOAD_STEP.Cancelled }
  | {
      readonly kind: typeof LOAD_STEP.Reject;
      readonly reason: LoadRejectReason;
      readonly message: string;
    }
  | {
      readonly kind: typeof LOAD_STEP.ReflectDirect;
      readonly parse: Extract<ParseResult, { outcome: typeof PARSE_OUTCOME.Ok }>;
    }
  | {
      readonly kind: typeof LOAD_STEP.Repair;
      readonly parse: Extract<ParseResult, { outcome: typeof PARSE_OUTCOME.Ok }>;
      readonly report: ConsistencyReport;
    };

/** 読み込んだ結果と検査の報告から、次にすることを決める。`report` は、中身が正しいときだけ要る。 */
export function classifyLoad(
  transport: LoadTransport,
  report: ConsistencyReport | undefined,
): LoadStep {
  if (!transport.ok) {
    if (transport.reason === LOAD_TRANSPORT_REASON.Cancelled) {
      return { kind: LOAD_STEP.Cancelled };
    }
    // 版が無い・版が違う・中身が正しくない、を言い分ける。
    if (transport.reason === LOAD_TRANSPORT_REASON.Invalid) {
      return classifyParse(transport.parse, report);
    }
    return { kind: LOAD_STEP.Reject, reason: transport.reason, message: transport.message };
  }

  return classifyParse(transport.parse, report);
}

/** 読み取りの結果と検査の報告から、次にすることを決める。 */
function classifyParse(parse: ParseResult, report: ConsistencyReport | undefined): LoadStep {
  switch (parse.outcome) {
    case PARSE_OUTCOME.VersionMissing:
      return { kind: LOAD_STEP.Reject, reason: 'version-missing', message: parse.message };
    case PARSE_OUTCOME.VersionIncompatible:
      return { kind: LOAD_STEP.Reject, reason: 'version-incompatible', message: parse.message };
    case PARSE_OUTCOME.Invalid:
      return { kind: LOAD_STEP.Reject, reason: 'invalid', message: parse.message };
    case PARSE_OUTCOME.Ok: {
      // 不整合が無ければ反映し、あれば修復する。
      if (report === undefined || (report.ok && report.inconsistencies.length === 0)) {
        return { kind: LOAD_STEP.ReflectDirect, parse };
      }
      return { kind: LOAD_STEP.Repair, parse, report };
    }
  }
}
