// コマンド結果の契約。教訓 5.11 に従い、構造を変える操作は「存続・作成・削除」の各要素 ID を返す。
// UI は選択状態を一律に解除せず、この結果をもとに再計算する。
//
// この型は層をまたぐ契約である（開発ガイド §4「層をまたぐ契約の固定」）。
// ドメインのコマンド層が生成し、選択や UI の層が参照する。
// 偶然の構造一致に依存しないよう、ここで共通型として固定し、両側のテストで検証する（教訓 5.33 /
// 5.34）。
//
// `domain` 層は純粋に保つ。結果には操作の対象となった要素 ID の集合である `touched` も含める。
// これは実行・元に戻す・やり直すの対称な通知を値として表したものである（教訓 5.23）。
// ドメイン自身はイベントを発火せず、外側の層が `touched` を読んで通知する（技術方針 2.6 / 5.4）。

import type { DomainId } from '../ids';

/**
 * コマンドが影響を与えた要素 ID を表す。4 つの集合はすべてブランド型の `DomainId` 共用体を使う。
 * 教訓 5.19 に従い、識別子を生の文字列ではなく型システムを通して扱う。
 *
 * 不変条件（テストで検証する）:
 * - `created`、`survived`、`deleted` は互いに素である。
 * - `touched` は通知の対象となる集合である。単一コマンドでは `created ∪ survived ∪ deleted` と
 *   一致する。外側の層は実行・元に戻す・やり直すの各操作で `touched` に対して対称に通知し、
 *   二重通知を起こさない。
 */
export interface CommandResult {
  /**
   * 操作の前後に存在し、この結果が通知対象として報告する既存の要素。
   * 存在する全要素の一覧とは限らず、値が変わったことも保証しない。
   * 例: 競合解決の優先側も含む。
   */
  readonly survived: ReadonlySet<DomainId>;
  /** このコマンドで新規に作成された要素。初代の ID を持つ。 */
  readonly created: ReadonlySet<DomainId>;
  /** このコマンドで削除された要素。 */
  readonly deleted: ReadonlySet<DomainId>;
  /**
   * この操作の対象となったすべての要素。通知対象となる集合と一致する。
   * 実行・元に戻す・やり直すの各操作で対称に通知される（教訓 5.23）。
   */
  readonly touched: ReadonlySet<DomainId>;
}

interface CommandResultInput {
  readonly survived?: Iterable<DomainId>;
  readonly created?: Iterable<DomainId>;
  readonly deleted?: Iterable<DomainId>;
  /**
   * 省略可能な `touched` の明示指定。省略すると `created ∪ survived ∪ deleted` になる。
   * 単一コマンドではこれで正しい。合成コマンドの結果では集約によって `touched` を計算する
   * （{@link mergeCommandResults} を参照）。
   */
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

/**
 * コマンド結果を作成する。オブジェクトリテラルではなくファクトリ関数を使うことで、
 * すべてのコマンドが同じ手順で結果を生成し、必須項目の書き漏れを防げる（教訓 5.19）。
 * `touched` を省略すると、3 つの変更集合の和集合が使われる。
 */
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
 * 合成操作に含まれる各部分操作の結果を 1 つに集約する（受け入れ基準 4 / 教訓 5.11）。
 * 集約の規則は次のとおりである。
 *
 * - 先の部分操作で作成され、後の部分操作で削除された ID は一時的なものとして扱う。
 *   合成操作の前後に存在しないため、集約結果の `created`・`deleted`・`survived` のいずれにも
 *   含めない。
 * - 先の部分操作で削除され、後の部分操作で再作成された ID は `created` とする。
 *   合成操作の前に存在せず、後に存在するためである。
 * - 先に作成されて後に存続した ID は `created` のままとする。
 * - いずれかの部分操作で存続し、最終的に削除されなかった ID は `survived` とする。
 *   ただし、その合成操作内で作成された ID は `created` のままとする。
 * - `touched` はすべての部分操作の `touched` の和集合とする。
 *   これにより、合成操作全体で実行・元に戻す・やり直すの通知が対称になる（教訓 5.23）。
 *
 * 集約後の `created`・`survived`・`deleted` も互いに素になる。
 */
export function mergeCommandResults(
  results: ReadonlyArray<CommandResult>,
): CommandResult {
  // 順序付きの部分操作全体を通じた各 ID の最終的な状態を追跡する。
  // - 'created': 合成操作内で作成され、まだ削除されていない。
  // - 'survived': 合成操作の前から存在し、削除されていない。
  // - 'deleted': 合成操作の前から存在し、合成操作内で削除された。
  // - 'transient': 合成操作内で作成された後、削除された。結果からは除外する。
  type Net = 'created' | 'survived' | 'deleted' | 'transient';
  const net = new Map<DomainId, Net>();
  const touched = new Set<DomainId>();

  for (const r of results) {
    for (const id of r.touched) touched.add(id);

    for (const id of r.created) {
      // 直前の状態が削除・存続・未登場のいずれであっても、作成または再作成されれば最終的な状態は
      // 'created' にする。合成操作の前には存在せず、後には存在するためである。
      net.set(id, 'created');
    }
    for (const id of r.survived) {
      const prev = net.get(id);
      // 存続した ID は、作成済みなら 'created' のままとし、それ以外は 'survived' にする。
      if (prev === 'created') net.set(id, 'created');
      else net.set(id, 'survived');
    }
    for (const id of r.deleted) {
      const prev = net.get(id);
      // 合成操作内で作成された ID を削除した場合は 'transient' として結果から除外する。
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
