// コマンドの結果の型。どの要素が残り、作られ、消えたかを返す。画面は、これを使って選択を見直す。

import type { DomainId } from '../ids';

/** コマンドが影響した要素。`created`・`survived`・`deleted` は重ならない。 */
export interface CommandResult {
  /**
   * 操作の前から存在し、操作後も残る要素のうち、通知の対象になるもの。すべての要素ではなく、値が
   * 変わったとも限らない。
   */
  readonly survived: ReadonlySet<DomainId>;
  /** このコマンドで新規に作成された要素。初代の ID を持つ。 */
  readonly created: ReadonlySet<DomainId>;
  /** このコマンドで削除された要素。 */
  readonly deleted: ReadonlySet<DomainId>;
  /** 知らせる対象の全部。実行・元に戻す・やり直すで同じ。 */
  readonly touched: ReadonlySet<DomainId>;
}

interface CommandResultInput {
  readonly survived?: Iterable<DomainId>;
  readonly created?: Iterable<DomainId>;
  readonly deleted?: Iterable<DomainId>;
  /** 省略すると、3 つの集合を合わせたもの。まとめたコマンドの結果だけが指定する。 */
  readonly touched?: Iterable<DomainId>;
}

function toSet(ids: Iterable<DomainId> | undefined): Set<DomainId> {
  return new Set(ids ?? []);
}

function union<T>(...sets: ReadonlyArray<ReadonlySet<T>>): Set<T> {
  const out = new Set<T>();
  for (const s of sets) for (const v of s) out.add(v);
  return out;
}

/** コマンドの結果を作る。 */
export function createCommandResult(input: CommandResultInput): CommandResult {
  const survived = toSet(input.survived);
  const created = toSet(input.created);
  const deleted = toSet(input.deleted);
  const touched =
    input.touched === undefined
      ? union(survived, created, deleted)
      : toSet(input.touched);
  return { survived, created, deleted, touched };
}

/** 空のコマンド結果。作成・存続・削除・通知対象のいずれも空である。 */
export const EMPTY_COMMAND_RESULT: CommandResult = createCommandResult({});

/**
 * 続けて行った操作の結果を 1 つにまとめる。
 *
 * - 作られてから消えた id は、どれにも入れない
 * - 作られてから残った id と、消えてから作り直された id は `created`
 * - 残った id は `survived`
 * - `touched` は、全部の操作の `touched` を合わせたもの
 */
export function mergeCommandResults(
  results: ReadonlyArray<CommandResult>,
): CommandResult {
  // 各 id の、いまのところの状態。'transient' は、途中で作られて消えたもの。
  type Net = 'created' | 'survived' | 'deleted' | 'transient';
  const net = new Map<DomainId, Net>();
  const touched = new Set<DomainId>();

  for (const r of results) {
    for (const id of r.touched) touched.add(id);

    for (const id of r.created) {
      net.set(id, 'created');
    }
    for (const id of r.survived) {
      const prev = net.get(id);
      if (prev === 'created') net.set(id, 'created');
      else net.set(id, 'survived');
    }
    for (const id of r.deleted) {
      const prev = net.get(id);
      if (prev === 'created') net.set(id, 'transient');
      else net.set(id, 'deleted');
    }
  }

  const survived = new Set<DomainId>();
  const created = new Set<DomainId>();
  const deleted = new Set<DomainId>();
  for (const [id, state] of net) {
    switch (state) {
      case 'created':
        created.add(id);
        break;
      case 'survived':
        survived.add(id);
        break;
      case 'deleted':
        deleted.add(id);
        break;
      case 'transient':
        break;
    }
  }

  return { survived, created, deleted, touched };
}
