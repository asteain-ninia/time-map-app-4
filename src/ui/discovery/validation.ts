// 検索の語・不透明度・深さの入力を検査する（FR-116）。

import { z } from 'zod';

import { stripInvisibleThenTrim } from '../../domain/text';
import { OPACITY_MAX, OPACITY_MIN } from './filter-state';
import { VALIDATION_STRINGS } from './strings';

/** 検査の結果。失敗は、機械用の `reason` と画面用の `message` を対で返す。 */
export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: ValidationReason; readonly message: string };

export const VALIDATION_REASON = {
  EmptyQuery: 'emptyQuery',
  QueryTooLong: 'queryTooLong',
} as const;

export type ValidationReason =
  (typeof VALIDATION_REASON)[keyof typeof VALIDATION_REASON];

export function validationMessage(reason: ValidationReason): string {
  switch (reason) {
    case VALIDATION_REASON.EmptyQuery:
      return VALIDATION_STRINGS.emptyQuery;
    case VALIDATION_REASON.QueryTooLong:
      return VALIDATION_STRINGS.queryTooLong;
  }
}

function fail<T>(reason: ValidationReason): ValidationResult<T> {
  return { ok: false, reason, message: validationMessage(reason) };
}

/** 検索の語の長さの上限。UTF-16 の単位でなくコードポイントで数える（絵文字も 1 文字）。 */
export const MAX_QUERY_LENGTH = 256;

function codePointLength(s: string): number {
  return [...s].length;
}

/** 見えない文字を除いてから両端を落とす。見えない文字だけの語は空として断る。 */
export const searchQuerySchema = z
  .string()
  .transform((s) => stripInvisibleThenTrim(s))
  .pipe(
    z
      .string()
      .min(1)
      .refine((s) => codePointLength(s) <= MAX_QUERY_LENGTH),
  );

export type SearchQuery = z.infer<typeof searchQuerySchema>;

export function validateSearchQuery(raw: string): ValidationResult<SearchQuery> {
  const parsed = searchQuerySchema.safeParse(raw);
  if (parsed.success) return { ok: true, value: parsed.data };
  // スキーマと同じ整え方で、空と長すぎを見分ける。
  const normalized = stripInvisibleThenTrim(raw);
  if (normalized.length === 0) return fail(VALIDATION_REASON.EmptyQuery);
  return fail(VALIDATION_REASON.QueryTooLong);
}

export const opacitySchema = z
  .number()
  .finite()
  .min(OPACITY_MIN)
  .max(OPACITY_MAX);

export type ValidOpacity = z.infer<typeof opacitySchema>;

/** 範囲の外や有限でない値は null。 */
export function validateOpacity(raw: number): ValidOpacity | null {
  return opacitySchema.safeParse(raw).data ?? null;
}

export const depthThresholdSchema = z.number().int().nonnegative();

export type ValidDepth = z.infer<typeof depthThresholdSchema>;

/** 0 以上の整数でなければ null。 */
export function validateDepthThreshold(raw: number): ValidDepth | null {
  return depthThresholdSchema.safeParse(raw).data ?? null;
}
