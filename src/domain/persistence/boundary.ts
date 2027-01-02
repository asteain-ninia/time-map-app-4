// 外から来たデータを確かめる入口。ファイルやプロセス間の通信から来た値は、必ず
// {@link parseManifest} を通してから使う。
//
// 先に `version` を確かめる。無いか、対応していない版なら、中身は見ずに断る。古い版からの
// 移行はしない。

import { z } from 'zod';

import {
  SCHEMA_VERSION,
  manifestSchema,
  type Manifest,
} from './schema';
import { PERSISTENCE_MESSAGES } from './messages';

/** 読み取りの結果の種類。 */
export const PARSE_OUTCOME = {
  /** 正しい。 */
  Ok: 'ok',
  /** `version` が無いか、読めない。 */
  VersionMissing: 'version-missing',
  /** 対応していない版。 */
  VersionIncompatible: 'version-incompatible',
  /** 版は合うが、中身の形が正しくない。 */
  Invalid: 'invalid',
} as const;

/** 誤り 1 件の、場所と内容。 */
export interface ParseIssue {
  readonly path: readonly (string | number)[];
  readonly message: string;
}

/** {@link parseManifest} の結果。失敗したときは、種類と、利用者に見せる文を返す。 */
export type ParseResult =
  | { readonly outcome: typeof PARSE_OUTCOME.Ok; readonly manifest: Manifest }
  | {
      readonly outcome: typeof PARSE_OUTCOME.VersionMissing;
      readonly message: string;
    }
  | {
      readonly outcome: typeof PARSE_OUTCOME.VersionIncompatible;
      readonly foundVersion: string;
      readonly supportedVersion: string;
      readonly message: string;
    }
  | {
      readonly outcome: typeof PARSE_OUTCOME.Invalid;
      readonly issues: readonly ParseIssue[];
      readonly message: string;
    };

export const MSG_VERSION_MISSING =
  PERSISTENCE_MESSAGES.versionMissing;

export const MSG_VERSION_INCOMPATIBLE =
  PERSISTENCE_MESSAGES.versionIncompatible;

export const MSG_INVALID =
  PERSISTENCE_MESSAGES.invalid;

/**
 * 誤りがこの件数に達したら、検査をやめる。全部を集めると、小さく圧縮されたファイルでも、誤りの
 * 一覧だけでメモリを使い切ることがある。一覧は原因を調べるときに先頭を見るだけで、画面には
 * 出さない。数えるのは、zod が `errorMap` からメッセージを取得する誤りだけで、`message` を付けた
 * 誤り（番号の重複など）は最後まで調べる。
 */
export const MAX_PARSE_ISSUES = 100;

/** 検査を途中でやめるために投げる印。{@link parseManifest} の外へは出ない。 */
class TooManyIssues extends Error {}

/** 中身を信用せずに、`version` だけを読む。 */
function readVersion(input: unknown): { kind: 'missing' } | { kind: 'found'; version: string } {
  if (typeof input !== 'object' || input === null) return { kind: 'missing' };
  const v = (input as Record<string, unknown>)['version'];
  if (typeof v !== 'string') return { kind: 'missing' };
  return { kind: 'found', version: v };
}

/** 外から来た値を確かめて、{@link Manifest} にする。 */
export function parseManifest(input: unknown): ParseResult {
  const version = readVersion(input);
  if (version.kind === 'missing') {
    return { outcome: PARSE_OUTCOME.VersionMissing, message: MSG_VERSION_MISSING };
  }
  if (version.version !== SCHEMA_VERSION) {
    return {
      outcome: PARSE_OUTCOME.VersionIncompatible,
      foundVersion: version.version,
      supportedVersion: SCHEMA_VERSION,
      message: MSG_VERSION_INCOMPATIBLE,
    };
  }

  const invalid = (issues: readonly ParseIssue[]): ParseResult => ({
    outcome: PARSE_OUTCOME.Invalid,
    issues: issues.slice(0, MAX_PARSE_ISSUES),
    message: MSG_INVALID,
  });
  const found: ParseIssue[] = [];
  // Zod には途中で中断する指定が無いので、エラー文を作るたびに呼ばれる処理の中で件数を数えて
  // 抜ける。
  const errorMap: z.ZodErrorMap = (issue, ctx) => {
    found.push({ path: [...(issue.path ?? [])], message: ctx.defaultError });
    if (found.length >= MAX_PARSE_ISSUES) throw new TooManyIssues();
    return { message: ctx.defaultError };
  };
  try {
    const parsed = manifestSchema.safeParse(input, { errorMap });
    return parsed.success
      ? { outcome: PARSE_OUTCOME.Ok, manifest: parsed.data }
      : invalid(toIssues(parsed.error));
  } catch (error) {
    if (error instanceof TooManyIssues) return invalid(found);
    throw error;
  }
}

/** 読み取りに成功したか。 */
export function isParsed(result: ParseResult): result is {
  readonly outcome: typeof PARSE_OUTCOME.Ok;
  readonly manifest: Manifest;
} {
  return result.outcome === PARSE_OUTCOME.Ok;
}

/** ZodError の誤りを {@link ParseIssue} に直す。 */
function toIssues(error: z.ZodError): ParseIssue[] {
  return error.issues.map((issue) => ({
    path: [...issue.path],
    message: issue.message,
  }));
}
