// 編集や年の移動の後で、選択を見直す。選択中の地物は、その年に存在しなくても選択したままにする
// （画面では、存在しないことを示す）。選択中の頂点は、描くことも操作することもできないので、
// 存在しなければ外す。

import type { CommandResult } from '../command/result';
import type { DomainId, FeatureId, VertexId } from '../ids';

import type { VertexOwnerLookup } from './contracts';
import {
  discardTransient,
  withActiveFeature,
  selectActiveFeature,
  withVertexSet,
  withoutVertexSet,
  type SelectionState,
} from './state';

/**
 * 編集の後で次に選ぶ対象。結合なら結果の地物、分割なら残る側の地物のように、操作を知っている
 * 呼び出し側が決める。
 */
export interface NextTargetPreference {
  /** 変更後にこの地物が存在すれば、アクティブ地物として優先的に選択する。 */
  readonly featureId?: FeatureId;
  /** 変更後にこれらの頂点と所有地物が存在すれば、頂点選択セットとして優先的に選択する。 */
  readonly vertexSelection?: {
    readonly ownerFeatureId: FeatureId;
    readonly vertexIds: ReadonlySet<VertexId>;
  };
  /**
   * この編集で付け替わった頂点の、旧→新の対応。選択中の頂点が旧い番号なら、新しい番号で選択を
   * 保つ。
   */
  readonly vertexRenames?: ReadonlyMap<VertexId, VertexId>;
  /** 元に戻す操作だけで使う。新番号から元番号の全候補を保持し、戻した地物の参照情報で絞り込む。 */
  readonly undoVertexRenameCandidates?: ReadonlyMap<VertexId, readonly VertexId[]>;
}

function survivesResult(id: DomainId, result: CommandResult): boolean {
  // 次に選べるのは、結果で存続または作成と報告されたものだけ。`touched` には、消えたものや途中だけ
  // 存在したものも入るので使わない。
  return result.survived.has(id) || result.created.has(id);
}

/**
 * 編集の後で選択を見直す。消えたものを外し、`preference` の対象が存続か作成と報告されていれば、
 * それを選ぶ。
 */
export function reresolveAfterStructureChange(
  state: SelectionState,
  result: CommandResult,
  preference: NextTargetPreference = {},
): SelectionState {
  // Step 1: 現在の選択から削除された ID を外す。
  let next = state;

  if (next.activeFeature !== null && result.deleted.has(next.activeFeature)) {
    next = withActiveFeature(next, null);
  }

  if (next.vertexOwner !== null) {
    if (result.deleted.has(next.vertexOwner)) {
      next = withoutVertexSet(next);
    } else {
      const kept = new Set<VertexId>();
      for (const vid of next.vertexIds) {
        const renamed = preference.vertexRenames?.get(vid) ?? vid;
        if (!result.deleted.has(renamed)) kept.add(renamed);
      }
      next = withVertexSet(next, next.vertexOwner, kept);
    }
  }

  if (
    preference.featureId !== undefined &&
    survivesResult(preference.featureId, result)
  ) {
    next = selectActiveFeature(next, preference.featureId);
  }

  if (preference.vertexSelection !== undefined) {
    const pref = preference.vertexSelection;
    if (survivesResult(pref.ownerFeatureId, result)) {
      const kept = new Set<VertexId>();
      for (const vid of pref.vertexIds) {
        if (survivesResult(vid, result)) kept.add(vid);
      }
      if (kept.size > 0) {
        next = withVertexSet(next, pref.ownerFeatureId, kept);
      }
    }
  }

  // 構造変更は進行中の操作を終えるため、一時的な操作状態は常に破棄する。
  return discardTransient(next);
}

/** ある時点に、地物や頂点が存在するかを尋ねる口。 */
export interface ExistenceAtTime<T> {
  featureExistsAt(featureId: FeatureId, time: T): boolean;
  vertexExistsAt(ownerFeatureId: FeatureId, vertexId: VertexId, time: T): boolean;
  /**
   * その地物がどこかの年に存在するか。歴史の錨が残っていても、どの年にも存在しない地物は
   * 偽になる。省略すると「存在する」とみなす。{@link revalidateAfterEdit} だけが使う。
   */
  featureExistsInAnyYear?(featureId: FeatureId): boolean;
  /**
   * すべての境界で 1 対 1 の対応を証明できたときだけ値を返す。`undefined` なら、両端の年だけで
   * 見直す。
   */
  confirmedCornerForTimeMove?(
    ownerFeatureId: FeatureId, vertexId: VertexId, fromTime: T, toTime: T,
  ): VertexId | undefined;
  /**
   * 年を移動したとき、同じ角の別の番号の頂点を返す。頂点を動かすと新しい番号が付くので、
   * 動かした年をまたぐと、同じ角でも番号が変わる。
   *
   * 旧い番号から新しい番号への記録で引く。輪の並び順では引かない。削除と追加で並びが変わると、
   * 同じ位置に別の頂点が来る。{@link revalidateForTimeMove} だけが使う。
   */
  sameCornerVertexId?(
    ownerFeatureId: FeatureId,
    vertexId: VertexId,
    fromTime: T,
    toTime: T,
  ): VertexId | undefined;
}

/**
 * 年を移動した後で選択を見直す。アクティブ地物は、`time` に存在しなくても保つ。存在する年へ
 * 戻せば、選び直さずに続けられる。`time` に存在しない頂点は外す。変化が無ければ同じ参照を返す。
 */
export function revalidateForTimeMove<T>(
  state: SelectionState,
  time: T,
  existence: ExistenceAtTime<T>,
  fromTime?: T,
): SelectionState {
  return pruneVerticesAndTransientForTime(state, time, existence, fromTime);
}

/**
 * 編集・元に戻す・やり直すの後で選択を見直す。地物は、どの年にも存在しなくなったときだけ外す。
 * いま見ている年に存在しないだけで外すと、関係のない編集を元に戻したときにも選択が外れる。
 * 頂点は、いま見ている年に存在しなければ外す。
 */
export function revalidateAfterEdit<T>(
  state: SelectionState,
  time: T,
  existence: ExistenceAtTime<T>,
): SelectionState {
  let next = state;
  if (
    next.activeFeature !== null &&
    existence.featureExistsInAnyYear?.(next.activeFeature) === false
  ) {
    next = withActiveFeature(next, null);
  }
  return pruneVerticesAndTransientForTime(next, time, existence);
}

/** `time` に存在しない地物と頂点をすべて外す。存在の判定を確かめるテストだけが使う。 */
export function revalidateForTime<T>(
  state: SelectionState,
  time: T,
  existence: ExistenceAtTime<T>,
): SelectionState {
  let next = state;

  if (
    next.activeFeature !== null &&
    !existence.featureExistsAt(next.activeFeature, time)
  ) {
    next = withActiveFeature(next, null);
  }

  return pruneVerticesAndTransientForTime(next, time, existence);
}

/** 頂点の選択と一時的な操作状態を時刻に対して見直す共通関数である。 */
function pruneVerticesAndTransientForTime<T>(
  state: SelectionState,
  time: T,
  existence: ExistenceAtTime<T>,
  fromTime?: T,
): SelectionState {
  let next = state;

  if (next.vertexOwner !== null) {
    const owner = next.vertexOwner;
    if (!existence.featureExistsAt(owner, time)) {
      next = withoutVertexSet(next);
    } else {
      const kept = new Set<VertexId>();
      const endpoint = (vid: VertexId): VertexId | undefined => {
        // 移動先の年にも同じ番号が存在すればそれを保つ。リングの位置では選び直さない。
        if (existence.vertexExistsAt(owner, vid, time)) return vid;
        const renamed = fromTime === undefined
          ? undefined
          : existence.sameCornerVertexId?.(owner, vid, fromTime, time);
        return renamed !== undefined && existence.vertexExistsAt(owner, renamed, time) ? renamed : undefined;
      };
      let proved: Set<VertexId> | undefined;
      let collision = false;
      for (const vid of next.vertexIds) {
        const confirmed = fromTime === undefined
          ? undefined
          : existence.confirmedCornerForTimeMove?.(owner, vid, fromTime, time);
        if (confirmed !== undefined && existence.vertexExistsAt(owner, confirmed, time)) {
          if (kept.has(confirmed)) collision = true;
          proved ??= new Set();
          proved.add(confirmed);
          kept.add(confirmed);
        } else {
          const target = endpoint(vid);
          if (target !== undefined) {
            if (proved?.has(target)) collision = true;
            kept.add(target);
          }
        }
      }
      // 1 対 1 と証明した対応と、両端の年で求めた対応を混ぜると、別の角が同じ番号に
      // 重なることがある。重なったら全部を両端の年の規則に戻し、結果が処理の順に
      // 左右されないようにする。
      if (collision) {
        kept.clear();
        for (const vid of next.vertexIds) {
          const target = endpoint(vid);
          if (target !== undefined) kept.add(target);
        }
      }
      // 変化が無ければ同じ参照を返す。呼び出し側は参照を比べて、選択を更新するかを決める。
      const unchanged =
        kept.size === next.vertexIds.size && [...kept].every((vid) => next.vertexIds.has(vid));
      if (!unchanged) {
        next = withVertexSet(next, owner, kept);
      }
    }
  }

  return discardTransient(next);
}

/**
 * 表示の設定が変わった後で、選択中の頂点を見直す。下位領域が上位領域にまとめて表示されると、
 * 頂点の持ち主が画面から消える。そのままだと、プロパティパネルが「所有地物を特定できません」と
 * 表示する。
 *
 * - 画面に出ている地物のどれにも属さない頂点を外す
 * - 残った頂点の持ち主が複数なら、いまの持ち主を優先し、無ければ選択の順で最初の頂点の持ち主を
 *   選ぶ
 * - 頂点ごとに調べる。共有頂点は、いまの持ち主が消えても、隣の地物の頂点として残ることがある
 * - アクティブ地物の頂点は、まとめて表示されていてもハンドルが描かれるので、外さない
 *
 * 表示の設定は編集に影響しないので、進行中の操作は捨てない。変化が無ければ同じ参照を返す。
 */
export function revalidateForDisplay(
  state: SelectionState,
  ownerLookup: VertexOwnerLookup,
): SelectionState {
  // 頂点選択が空なら修復は不要であり、注入された検索処理は呼ばない。
  if (state.vertexOwner === null) return state;
  // アクティブ地物は省略されてもハンドルが残り頂点を操作できるため、その頂点選択は保持する。
  if (state.vertexOwner === state.activeFeature) return state;

  // 残る頂点を持ち主ごとに分ける。`Map` は入れた順を保つので、最初の組が次の候補になる。
  const byOwner = new Map<FeatureId, Set<VertexId>>();
  for (const vid of state.vertexIds) {
    const owner = ownerLookup.ownerOf(vid);
    if (owner === null) continue; // このフレームで描画される所有地物がないため除外する。
    const group = byOwner.get(owner);
    if (group === undefined) byOwner.set(owner, new Set([vid]));
    else group.add(vid);
  }

  if (byOwner.size === 0) return withoutVertexSet(state);

  const previous = state.vertexOwner;
  const keptOwner = byOwner.has(previous)
    ? previous
    : (byOwner.keys().next().value as FeatureId);
  const kept = byOwner.get(keptOwner) as Set<VertexId>;

  // 所有地物が同じで除外された頂点もなければ、同じ参照を返して何もしない。
  if (keptOwner === previous && kept.size === state.vertexIds.size) return state;
  return withVertexSet(state, keptOwner, kept);
}
