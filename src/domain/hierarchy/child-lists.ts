// 集約地物の下位領域の一覧（`childIds`。所属 `parentId` の写し）を、所属を変えた後の断面に合わせる 1 本。
// 所属変更の提案（`affiliation/proposal.ts`）と合体（結合）の提案（`merge/proposal.ts`）が使う（教訓 §5.44）。
//
// 提案は **その年に存在する地物** だけを受け取る。下位領域が無くてその年に存在しない集約地物は、記録には在って上位領域を
// 指しているのに、受け取った地物の中には居ない（問 2。`existence.ts`）。一覧を受け取った地物だけから作り直すと、そういう
// 下位領域が、自分は上位領域を指したまま一覧から落ち、開き直すと修復を聞かれる食い違いになる（2026-12-13 の審査の指摘）。
// 提案が知らない下位領域は、提案が動かすことも消すことも無いので、一覧に書かれたまま残す。
//
// 記録の年をまたぐ形（歴史の錨を割って揃える）は `affiliation/interval-edit.ts` の `syncAggregateChildIds`。純粋。

import { FEATURE_KIND, withAggregateChildIds, type Feature } from '../feature';
import { sameStringList, type FeatureId } from '../ids';

import { absentAggregates } from './existence';
import { buildForest, directChildIds } from './forest';

export interface ResyncedChildLists {
  /** 記録へ書く地物。一覧は、断面の所属に、断面に居ない下位領域の書かれた分を足したもの。 */
  readonly features: readonly Feature[];
  /**
   * 断面だけを見る検査（`validateHierarchy`）に渡す地物。一覧は断面に居る下位領域だけ（断面に居ない下位領域を載せたまま
   * 渡すと、検査が一覧と所属の食い違いと言う）。
   */
  readonly inSlice: readonly Feature[];
  /** 記録へ書く一覧が変わった集約地物。 */
  readonly changedIds: ReadonlySet<FeatureId>;
}

/**
 * `next`（所属を変えた後の地物）の集約地物の一覧を、`next` の所属に合わせる。`slice` は所属を変える **前** に提案が
 * 受け取った地物の全部。一覧に在って `slice` に居ない下位領域だけを、断面に居ないものとして残す（`next` に居ないだけの
 * 下位領域は、この操作が消したものなので外す）。
 */
export function resyncChildLists(slice: readonly Feature[], next: readonly Feature[]): ResyncedChildLists {
  const known = new Set<FeatureId>(slice.map((f) => f.id));
  const forest = buildForest(next);
  const changedIds = new Set<FeatureId>();
  const features: Feature[] = [];
  const inSlice: Feature[] = [];
  for (const f of next) {
    if (f.kind !== FEATURE_KIND.Aggregate) {
      features.push(f);
      inSlice.push(f);
      continue;
    }
    const derived = directChildIds(forest, f.id);
    const wanted = withUnseenChildren(f.childIds, derived, known);
    // B557: 並びだけが違う一覧を記録し直すと、合体に関わらない上位領域にも歴史の錨を足してしまう。
    const written = sameChildMembership(f.childIds, wanted) ? f : withAggregateChildIds(f, wanted);
    if (written !== f) changedIds.add(f.id);
    features.push(written);
    inSlice.push(sameStringList(written.childIds, derived) ? written : withAggregateChildIds(written, derived));
  }
  return { features, inSlice, changedIds };
}

/**
 * 断面だけを見る検査（`validateHierarchy`）へ渡す地物 `inSlice`（{@link resyncChildLists} の `inSlice`）のうち、その年に
 * 存在するもの。下位領域の無い集約地物（とそれだけを下位領域に持つ上位領域）は、記録には在るがその年に存在しない
 * （問 2。`existence.ts`）ので外し、残る集約地物の一覧からもその分を外す。無ければ `inSlice` のまま。直轄領は外さない
 * （提案が受け取る地物は画面の断面で、存在しない直轄領は載っていない）。
 */
export function standingInSlice(inSlice: readonly Feature[]): readonly Feature[] {
  const absent = new Set<Feature>(absentAggregates(inSlice));
  if (absent.size === 0) return inSlice;
  const standing = inSlice.filter((f) => !absent.has(f));
  return resyncChildLists(standing, standing).inSlice;
}

/** 宣言の並びを保ち、足りない子は後ろへ足した並び。 */
export function orderedLike(derived: readonly FeatureId[], declared: readonly FeatureId[]): FeatureId[] {
  const want = new Set<FeatureId>(derived);
  const out: FeatureId[] = [];
  const seen = new Set<FeatureId>();
  for (const id of declared) {
    if (want.has(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  for (const id of derived) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/**
 * 下位領域の出入りが無ければ、記録に書かれた並びを保つ。順が同じ場合は近道。
 * 同じ数でも重複による不足や入れ替わりは、同じ一覧とは扱わない。
 */
function sameChildMembership(declared: readonly FeatureId[], wanted: readonly FeatureId[]): boolean {
  if (sameStringList(declared, wanted)) return true;
  if (declared.length !== wanted.length) return false;
  const remaining = new Set(wanted);
  return remaining.size === wanted.length && declared.every((id) => remaining.delete(id));
}

/**
 * 断面の所属から導いた下位領域 `derived` に、書かれた一覧 `declared` のうち断面に居ない下位領域を足した一覧。断面に居ない
 * 下位領域が無ければ `derived` のまま。あれば、書かれた並びを保ち、加わった下位領域を後ろへ足す（下位領域の出入りが無い
 * 上位領域は、書かれた一覧と同じになり、歴史の錨が増えない）。
 */
function withUnseenChildren(
  declared: readonly FeatureId[],
  derived: readonly FeatureId[],
  known: ReadonlySet<FeatureId>,
): readonly FeatureId[] {
  if (declared.every((id) => known.has(id))) return derived;
  const children = new Set<FeatureId>(derived);
  const kept = declared.filter((id) => children.has(id) || !known.has(id));
  const listed = new Set<FeatureId>(kept);
  return [...kept, ...derived.filter((id) => !listed.has(id))];
}
