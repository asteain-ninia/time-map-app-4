// 「検索して移動」（Ctrl+P）の絞り込みの規則。
//
//   1. 数字だけなら年の候補だけを出す。年を地物の属性として探すと、数字 1 文字でほぼ全件が一致する。
//   2. 文字を含むなら地物名だけを探す（完全一致 → 前方一致 → 部分一致）。
//   3. 同名は一覧と同じ規則で見分ける。
//   4. コマンドは `>` を先頭に付けたときだけ出す。
//   5. 地物の候補は 12 件まで。残りは最後に「ほかに n 件」を置く。

import type { FeatureId } from '../../domain/ids';
import { isPersistedYear } from '../../domain/time/validate';

import { foldForFilter } from './ledger';

/** 候補の種類。 */
export const JUMP_CANDIDATE_KIND = {
  Year: 'year',
  Feature: 'feature',
  Command: 'command',
  /** 「ほかに n 件（Enter で一覧に出す）」の行。 */
  More: 'more',
} as const;

export type JumpCandidate =
  | {
      readonly kind: typeof JUMP_CANDIDATE_KIND.Year;
      readonly year: number;
      readonly label: string;
      /**
       * 時間軸の範囲の外の年。押すと端の年へ丸められて表示と行き先が違うので、押せない候補として
       * 出す。
       */
      readonly outOfTimeline: boolean;
    }
  | {
      /** 「ほかに n 件」。選べる候補の 1 つ。 */
      readonly kind: typeof JUMP_CANDIDATE_KIND.More;
      /** 一覧の絞り込み欄へ入れる語（打った文字そのまま）。 */
      readonly query: string;
      readonly label: string;
    }
  | {
      readonly kind: typeof JUMP_CANDIDATE_KIND.Feature;
      readonly featureId: FeatureId;
      readonly label: string;
      /** 同名が複数あるときだけ付く見分け（台帳と同じ文字列）。 */
      readonly qualifier: string | null;
    }
  | {
      readonly kind: typeof JUMP_CANDIDATE_KIND.Command;
      readonly commandId: string;
      readonly label: string;
    };

/** 地物の候補の上限。コマンドには掛けない。 */
export const JUMP_MAX_CANDIDATES = 12;

export interface JumpInput {
  /** 打った文字（そのまま。折りたたみはこの module が行う）。 */
  readonly query: string;
  /** 一覧に出しうる地物（母集団は呼び出し側が絞ってから渡す）。 */
  readonly features: readonly {
    readonly id: FeatureId;
    readonly name: string;
    /** 同名が複数あるときの見分け（台帳が作ったものをそのまま渡す）。 */
    readonly qualifier: string | null;
  }[];
  /** 打てるコマンド（`>` のときだけ使う）。 */
  readonly commands: readonly { readonly id: string; readonly label: string }[];
  /** 年の候補の文言（`formatYear` を通した文字列を作る関数）。 */
  readonly yearLabel: (year: number) => string;
  /** 時間軸の範囲（両端を含む）。 */
  readonly timelineYears: { readonly min: number; readonly max: number };
  /** 範囲外の年の文言（押せないことと範囲を告げる）。 */
  readonly outOfTimelineLabel: (year: number, min: number, max: number) => string;
  /** 「ほかに n 件」の文言。 */
  readonly moreLabel: (count: number) => string;
}

/** 数字だけか（全角も NFKC で畳んでから見る。先頭の `-` は紀元前）。 */
export function isYearQuery(folded: string): boolean {
  return /^-?[0-9]+$/.test(folded);
}

export function jumpCandidates(input: JumpInput): readonly JumpCandidate[] {
  const raw = input.query.trim();
  if (raw === '') return [];

  // 規則 4: コマンドは `>` を先頭に付けたときだけ。
  if (raw.startsWith('>')) {
    const needle = foldForFilter(raw.slice(1).trim());
    const hits = input.commands
      .filter((c) => needle === '' || foldForFilter(c.label).includes(needle))
      .map<JumpCandidate>((c) => ({
        kind: JUMP_CANDIDATE_KIND.Command,
        commandId: c.id,
        label: c.label,
      }));
    // コマンドには地物一覧での続きが無い。全件をこの欄で送る。
    return hits;
  }

  const folded = foldForFilter(raw);

  // 規則 1。
  if (isYearQuery(folded)) {
    const year = Number.parseInt(folded, 10);
    // 保存できない年は候補にしない。
    if (isPersistedYear(year)) {
      const { min, max } = input.timelineYears;
      const outOfTimeline = year < min || year > max;
      return [
        {
          kind: JUMP_CANDIDATE_KIND.Year,
          year,
          label: outOfTimeline
            ? input.outOfTimelineLabel(year, min, max)
            : input.yearLabel(year),
          outOfTimeline,
        },
      ];
    }
    return [];
  }

  // 規則 2。
  const exact: JumpCandidate[] = [];
  const prefix: JumpCandidate[] = [];
  const infix: JumpCandidate[] = [];
  for (const f of input.features) {
    const name = foldForFilter(f.name);
    if (name === folded) {
      exact.push({
        kind: JUMP_CANDIDATE_KIND.Feature,
        featureId: f.id,
        label: f.name,
        qualifier: f.qualifier,
      });
    } else if (name.startsWith(folded)) {
      prefix.push({
        kind: JUMP_CANDIDATE_KIND.Feature,
        featureId: f.id,
        label: f.name,
        qualifier: f.qualifier,
      });
    } else if (name.includes(folded)) {
      infix.push({
        kind: JUMP_CANDIDATE_KIND.Feature,
        featureId: f.id,
        label: f.name,
        qualifier: f.qualifier,
      });
    }
  }
  return cap([...exact, ...prefix, ...infix], raw, input.moreLabel);
}

/** 規則 5。 */
function cap(
  all: readonly JumpCandidate[],
  query: string,
  moreLabel: (count: number) => string,
): readonly JumpCandidate[] {
  if (all.length <= JUMP_MAX_CANDIDATES) {
    return all;
  }
  return [
    ...all.slice(0, JUMP_MAX_CANDIDATES),
    {
      kind: JUMP_CANDIDATE_KIND.More,
      query,
      label: moreLabel(all.length - JUMP_MAX_CANDIDATES),
    },
  ];
}
