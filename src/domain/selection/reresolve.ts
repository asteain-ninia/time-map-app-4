// U22 の選択状態について、構造変更および時間変更後の再解決を行うモジュールである。
//
// 教訓 5.11 により、合体（結合）・分割・移動・削除のあとも選択を一括で解除しない。
// コマンドの `CommandResult` が存続・作成・削除の ID を報告するため、その結果に基づいて選択を再
// 解決する。削除された ID は選択から外し、次に操作する対象は選択したまま残す。
//
// 教訓 5.5 により、現在の時間が変わったときも新しい時間に対して選択を再検証する。
// 選択中の地物は、新しい時間に存在しなくても保持する。これは B26 における 2026-11-03 の所有者の
// 裁定であり、年を動かしても選択を保ち、存在しないことは画面上で示す。
// 一方、新しい時間に存在しない選択中の頂点は、描画も操作もできないため選択から外す。
//
// いずれも `SelectionState` 上の純粋関数である（NFR 5.8）。
// これらが正規の再解決ロジックであり、薄いストアはこれらを呼び出す。
// 規則を単一の真実源として 1 か所にまとめるための構成である（教訓 5.29）。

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

// --- 構造変更後の再解決（教訓 5.11） ----------------------------------------

/**
 * 構造変更後に次に選択する対象の指定を表す。合体（結合）なら結果の地物、分割なら残す側の地物を
 * 選択したままにするといった指定に使う。作成・存続した要素のうちどれを次の操作対象とするかは、
 * 操作の意図を把握している呼び出し側でしか判断できないため、コマンドを管理する側がこれを渡す（教訓
 * 5.11: 固定で全解除せず、結果から再解決する）。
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
   * この編集で付け替わった頂点の旧番号から新番号への対応である。頂点の移動や吸着で発生する。
   * 選択中の頂点が旧番号であれば新しい番号へ付け替えて選択を保つ。
   * 付け替え先が同じ番号に重なる場合は 1 つにまとめる。
   */
  readonly vertexRenames?: ReadonlyMap<VertexId, VertexId>;
  /** 元に戻す操作だけで使う。新番号から元番号の全候補を保持し、戻した地物の参照情報で絞り込む。 */
  readonly undoVertexRenameCandidates?: ReadonlyMap<VertexId, readonly VertexId[]>;
}

function survivesResult(id: DomainId, result: CommandResult): boolean {
  // 次の選択先に昇格するのは、結果が存続または作成を明示した対象だけである。
  // 報告のない既存要素もあり得るため、現在の選択からは `deleted` に含まれる要素だけを外す（Step
  // 1）。`touched` には削除された要素や複合操作の途中だけ存在した要素も入るため使わない。
  return result.survived.has(id) || result.created.has(id);
}

/**
 * 構造を変更するコマンドのあとに選択を再解決する（教訓 5.11）。
 *
 * - Step 1: コマンドが削除した要素を現在の選択から外す。
 * - Step 2: `preference` が指定されており、その対象が作成または存続として報告されている場合は、
 *   次の操作対象として選択を昇格させる。合体（結合）後の地物や分割後に残す片側などが該当する。
 *
 * 構造変更は進行中の操作を終えるため、一時的な操作状態は常に破棄する（教訓 5.2）。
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
        // 付け替わった頂点は新しい番号で選択したままにする。旧番号を消えた番号として外さない。
        // ただし付け替え先が削除されている場合は外す。
        const renamed = preference.vertexRenames?.get(vid) ?? vid;
        if (!result.deleted.has(renamed)) kept.add(renamed);
      }
      next = withVertexSet(next, next.vertexOwner, kept);
    }
  }

  // Step 2: 呼び出し側が指定した次の選択先が存続または作成されていれば、それを選択する。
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

// --- 時間変更後の再検証（教訓 5.5） -----------------------------------------

/**
 * 時間の再検証に必要な判定関数の組である。ある時間に地物または頂点が存在するかを返す。
 * 選択のモジュール自身は時間を解決しない仕様であるため、外部から注入する（単一の真実源）。
 * 呼び出し側は U09 の歴史の錨の系列による存在判定でこれを実装する。
 */
export interface ExistenceAtTime<T> {
  featureExistsAt(featureId: FeatureId, time: T): boolean;
  vertexExistsAt(ownerFeatureId: FeatureId, vertexId: VertexId, time: T): boolean;
  /**
   * その地物がいずれかの年に存在するかを示す（B26。{@link revalidateAfterEdit} だけが参照する）。
   * 画面側は {@link featureExistsAt} と同じ読み取り処理で返す。
   * 歴史の錨が残っていても、どの年にも存在しない地物は偽となる。
   * このメソッドを省略した場合は「存在する」とみなし、消えたかどうか分からない地物を選択から
   * 外さない。
   */
  featureExistsInAnyYear?(featureId: FeatureId): boolean;
  /**
   * すべての境界で 1 対 1 の対応を証明できたときだけ値を返す。
   * `undefined` を返した場合は、従来の両端による見直しに任せる。
   */
  confirmedCornerForTimeMove?(
    ownerFeatureId: FeatureId, vertexId: VertexId, fromTime: T, toTime: T,
  ): VertexId | undefined;
  /**
   * 年を移動した際、選択中の頂点が移動先の年に同じ番号で存在しないときに、同じ角の別の番号へ選び
   * 直すための対応を返す。頂点を動かすと新しい番号が割り当てられるため、動かした年をまたいで
   * 移動すると同じ角でも番号が変わり、そのままでは選択が外れる。
   * 対応は旧番号から新番号への記録で引き、リングの並び順では引かない。
   * 削除と追加で並びが変わると、同じ位置に別の頂点が来るためである。
   * 対応が無ければ `undefined` を返し、選択は外れる。年の移動
   * （{@link revalidateForTimeMove}）だけが参照する。
   */
  sameCornerVertexId?(
    ownerFeatureId: FeatureId,
    vertexId: VertexId,
    fromTime: T,
    toTime: T,
  ): VertexId | undefined;
}

/**
 * 時間の移動時に新しい現在時刻に対して選択を再検証する（教訓 5.5 / B26）。
 * 経路ごとの判定は置かず、ストアはすべての時間移動をこの 1 つの関数に通す（教訓 5.6）。
 *
 * - アクティブ地物は `time` に存在しなくても保持する（2026-11-03 の所有者の裁定）。
 *   その年に存在しないことはプロパティパネルに表示し、存在する年に戻せば選び直さずに操作を
 *   続けられる。
 * - `time` に存在しない選択中の頂点と、所有地物が存在しない頂点は、{@link revalidateForTime} と
 *   同じく外す。
 * - 時間の移動は進行中の操作を終えるため、一時的な操作状態は破棄する。
 *
 * べき等であり、変化がない場合は同じ参照を返す。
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
 * 編集・元に戻す・やり直す操作のあとの見直しを行う（B26。2026-11-03 の所有者の裁定と GPT の審査）。
 *
 * - 選択中の地物は、`featureExistsInAnyYear` が偽になりどの年にも存在しなくなったときだけ外す。
 *   表示中の年に存在しないだけなら保持する。その年だけ消す削除や、もとから表示中の年に存在しない
 *   選択を、関係のない編集の取り消しで外さないためである。
 *   記録ごと消した地物は、前段の `CommandResult` の `deleted` でも外れる。
 * - 頂点の選択は、表示中の年に存在しないものを外す。描画も操作もできないためであり、
 *   年の移動時と同じ扱いである。
 * - 一時的な操作状態は破棄する。
 *
 * 旧版（第10波 #5 / 第11波 Fix C）は、表示中の年に存在しない地物を外していた
 * （{@link revalidateForTime}）。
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

/**
 * 厳格版の再検証である。`time` に存在しない選択中の地物と頂点をすべて外す。
 * ストアではもう使用しない。時間の移動では地物を保持し（{@link revalidateForTimeMove}）、
 * 編集ではすべての年から消えたときだけ外す（{@link revalidateAfterEdit}）ためである。
 * 特定時刻の存在判定を検証するプロパティテストのために残している。一時的な操作状態は破棄する。
 */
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
      // 1 対 1 で証明した対応と、証明できずに両端で求めた対応を混在させると、
      // 別の角が同じ番号に重複することがある。全体として 1 対 1 であることを確認できないため、
      // 元の選択集合をすべて両端の規則へ戻す。これにより処理順への依存を無くす。
      if (collision) {
        kept.clear();
        for (const vid of next.vertexIds) {
          const target = endpoint(vid);
          if (target !== undefined) kept.add(target);
        }
      }
      // 頂点が実際に削除または番号変更されたときだけ集合を作り直す。
      // 同じ ID が同じ件数そろっている場合は変化がないため、同一内容の集合を新たに確保せず `next`
      // を同じ参照のまま返す。これにより、全頂点が存在する選択に対する `revalidateForTime` はべき
      // 等になる。呼び出し側（第10波 #5: `applyCommandResult` は再検証で変化があったときだけ選択を
      // 更新する）の参照同一性チェックが正確になり、変化のない通常の経路で不要なストア通知や再
      // 描画が発生しない。
      const unchanged =
        kept.size === next.vertexIds.size && [...kept].every((vid) => next.vertexIds.has(vid));
      if (!unchanged) {
        next = withVertexSet(next, owner, kept);
      }
    }
  }

  return discardTransient(next);
}

// --- 表示変更後の再検証（選択修復の対称性: time / root / control ↔ 選択） ---

/**
 * 現在の表示解決結果に対して頂点選択を再検証する。時間軸における {@link revalidateForTime} と対称な
 * 表示軸の処理である（選択修復の対称性完成、教訓 5.5 / 5.6 / 5.11）。
 *
 * 表示解決の入力（データ全体のルート、現在の時刻、表示制御の深さやフォーカス）が変わると、
 * 選択中の頂点が表示の所有地物マップ（display-resolution-cache の `vertexOwners`。
 * 現在のフレームで操作可能な地物だけが頂点を所有する）から消えることがある。
 * 所有していた末端地物が集約地物に畳まれた場合（Omit）や、時刻変更・編集・元に戻す操作で階層が
 * 変わった場合が該当する。放置するとプロパティパネルが選択頂点を `CONTEXT_KIND.Unknown`「選択頂点の
 * 所有地物を特定できません」と分類してしまうため、選択を再解決する。
 *
 * 判定は注入された {@link VertexOwnerLookup} を通じて頂点ごとに行う。
 * これはプロパティパネルのコンテキスト分類や当たり判定の所有マップと同じ契約であり、
 * 単一の真実源を保つ（教訓 5.29）。合成ルートは `resolveDisplayFor` の `owners` でこれを実装する。
 * 所有地物全体ではなく頂点ごとに判定するのは、共有頂点が別の所有地物を通じて存続し得るためである。
 * たとえば隣接する地物 A と B が頂点 v を共有している場合（先着優先の所有地物は A）、
 * 表示変更で A が省略されても B が Real のままなら v は描画され選択可能である。
 * そのため一括解除せず（教訓 5.11）、v を保持したまま所有地物を存続している側へ書き換える。
 *
 * 1. 選択中の全頂点を参照して解決し、現在のフレームで描画されるいずれの地物にも所有されない頂点を
 *    外す。
 * 2. 存続した頂点を解決後の所有地物ごとにまとめる。FR-81（1 頂点集合につき 1 所有地物）に従い、
 *    現在の所有地物が 1 つでも存続頂点を持っていればそのグループを選び、そうでなければ選択の反復
 *    順で最初に現れた存続頂点のグループを決定論的に選ぶ（所有マップと同じ先着優先）。
 * 3. `vertexOwner` を保持したグループの所有地物へ書き換える。
 *    上記の共有頂点の例のように、修復前とは異なる地物になる場合がある。
 *
 * アクティブ地物の例外: アクティブ地物の編集ハンドルと頂点は、集約により省略されても描画される
 * （draw ⊇ hit、`active-feature-handles.ts`）。そのためアクティブ地物が所有する頂点選択は表示変更で
 * 削除しない。アクティブ地物自体も変更しない。表示変更は地物の存在を変えないためであり、
 * 存在の管理は時間軸の責務である。
 *
 * 時間変更や構造変更の経路とは異なり、一時的な操作状態は保持する。
 * 表示制御は非干渉な軸であるため（FR-42 非干渉）、表示の再検証で進行中の操作を中断してはならない。
 * べき等であり、全頂点が現在の所有地物に解決される場合は同じ参照を返して不要な通知や再描画を防ぐ。
 * また選択が空の場合やアクティブ地物所有の場合は検索を行わない。
 */
export function revalidateForDisplay(
  state: SelectionState,
  ownerLookup: VertexOwnerLookup,
): SelectionState {
  // 頂点選択が空なら修復は不要であり、注入された検索処理は呼ばない。
  if (state.vertexOwner === null) return state;
  // アクティブ地物は省略されてもハンドルが残り頂点を操作できるため、その頂点選択は保持する。
  if (state.vertexOwner === state.activeFeature) return state;

  // Step 1+2: 各頂点を解決し、存続する頂点を現在の表示上の所有地物ごとに分類する。
  // `Map` は挿入順を保持するため、最初に登録されたグループが後続の決定論的な代わりの選択先になる。
  const byOwner = new Map<FeatureId, Set<VertexId>>();
  for (const vid of state.vertexIds) {
    const owner = ownerLookup.ownerOf(vid);
    if (owner === null) continue; // このフレームで描画される所有地物がないため除外する。
    const group = byOwner.get(owner);
    if (group === undefined) byOwner.set(owner, new Set([vid]));
    else group.add(vid);
  }

  // 存続頂点がなければ頂点選択を解除する。`activeFeature` と一時的な操作状態は保持する。
  if (byOwner.size === 0) return withoutVertexSet(state);

  // Step 2（FR-81 に従う単一所有地物の決定論的な選択）と Step 3（所有地物の書き換え）。
  const previous = state.vertexOwner;
  const keptOwner = byOwner.has(previous)
    ? previous
    : (byOwner.keys().next().value as FeatureId);
  const kept = byOwner.get(keptOwner) as Set<VertexId>;

  // 所有地物が同じで除外された頂点もなければ、同じ参照を返して何もしない。
  if (keptOwner === previous && kept.size === state.vertexIds.size) return state;
  return withVertexSet(state, keptOwner, kept);
}
