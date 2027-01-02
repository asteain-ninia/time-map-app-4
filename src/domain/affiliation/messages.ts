// 所属変更の文。断りは、機械が読む種類（`candidates.ts` の `AFFILIATION_REJECT`）と、この文の両方で
// 返す。

import { INTERNAL_ERROR_MESSAGE } from '../internal-error-messages';
import { AFFILIATION_REJECT, type AffiliationRejectKind } from './candidates';

/**
 * 拒否のメッセージに入れる操作名（「〜ので、所属変更を確定しませんでした。」）。画面のコマンド名
 * （`COMMAND_LABEL_TEXT.affiliation`）と同じ語にする。
 */
export const MSG_AFFILIATION_OPERATION_NAME = '所属変更';

/** 面情報の追加の断りの文に入れる操作の名前。 */
export const MSG_ADD_OPERATION_NAME = '追加';

/** 候補が対象自身、または同一地物。 */
export const MSG_AFFILIATION_SAME =
  '対象自身を新しい上位領域に指定することはできません。';

/** 候補が対象の下位領域 — 循環参照になる。 */
export const MSG_AFFILIATION_CYCLE =
  '対象の下位領域を、新しい上位領域に指定することはできません（互いに属し合う関係になります）。';

/** 新しい上位領域が、その年に存在しない。 */
export const MSG_AFFILIATION_PARENT_MISSING =
  '新しい上位領域の面情報が見つからないため、所属変更できません。';

/** 対象が対象時刻に存在しない。 */
export const MSG_AFFILIATION_TARGET_MISSING =
  '対象の面情報が見つからないため、所属変更できません。';

/** 選んだ地物が、下位領域を 1 つも持たない集約地物だけ（その年に存在しないので移せない）。 */
export const MSG_AFFILIATION_TARGET_KIND =
  '下位領域を 1 つも持たない集約地物は、この年に存在しないため所属変更できません。';

/**
 * 選んだ地物が、どれもすでに新しい上位領域のすぐ下にある。書き込むと、内容の同じ歴史の錨が
 * 増えるだけなので確定しない。
 */
export function msgAffiliationAlreadyUnder(names: readonly string[], parentName: string): string {
  return `${quoted(names)}はすでに「${parentName}」の下位領域です。`;
}

/** 選んだ地物が、どれもすでに利用者の所属変更で最上位になっている。 */
export function msgAffiliationAlreadyTop(names: readonly string[]): string {
  return `${quoted(names)}はすでに最上位の地物です。`;
}

/**
 * 新しい上位領域 `destination` が、`year` から移す地物 `target` の下に入るとき
 * （`parent-cycle-refusal.ts`）。`year` はそうなる最初の年で、名前はどちらも確定の年のもの。
 */
export function msgAffiliationParentCycle(year: string, target: string, destination: string): string {
  return `${year}から「${destination}」が「${target}」に属するため、「${target}」は「${destination}」の下位領域にできません。別の上位領域を選んでください。`;
}

/** 断りの文に並べる名前の数（残りは件数で言う）。 */
const MAX_LISTED_NAMES = 3;

/** 名前を「」で囲んで並べる。多ければ、先の {@link MAX_LISTED_NAMES} 件と残りの件数にする。 */
function quoted(names: readonly string[]): string {
  const listed = names.slice(0, MAX_LISTED_NAMES).map((name) => `「${name}」`).join('');
  const rest = names.length - MAX_LISTED_NAMES;
  return rest > 0 ? `${listed}ほか ${String(rest)} 件` : listed;
}

/** 候補種別が不正 (点情報・線情報は面積を持たず、新しい上位領域になれない)。 */
export const MSG_AFFILIATION_PARENT_KIND =
  '点情報・線情報は新しい上位領域に指定できません。面情報を指定してください。';

/**
 * 候補が直轄領。名前ではなくデータ上の印で見分けるため、「名前を変えれば上位領域にできる」とは
 * 案内しない。
 */
export const MSG_AFFILIATION_DIRECT_DOMAIN =
  'この地物は直轄領のため、新しい上位領域に指定できません（名前を変えても直轄領のままです）。指定すると直轄領がさらに作られて階層が深くなります。別の面情報を選んでください。';

/** 確定後の階層整合性検証に違反。 */
export const MSG_AFFILIATION_HIERARCHY =
  '上位領域と下位領域の関係に矛盾が生じるため、所属変更を確定できません。';

/** 上位領域 `name` の形（下位領域の和）を作れなかった。移す地物と関係の無い上位領域のこともある。 */
export function msgAffiliationUnionRejected(name: string): string {
  return `「${name}」の下位領域の形を統合できないため、所属変更を確定できません。形を修正してから、もう一度お試しください。`;
}

/**
 * 直轄領を、保存できる形に作れなかった。1 辺で経度 180 度以上を渡ると、保存して読み直したときに
 * 別の形になる。
 */
export const MSG_AFFILIATION_LONG_EDGE =
  '上位領域の残りの部分が世界を半周以上する形になり、保存できる形に修正できませんでした。別の上位領域を選ぶか、上位領域を分割してからやり直してください。';

/** 世界を一周する輪が関わる直轄領を計算できない。 */
export const MSG_AFFILIATION_WORLD_CIRCLING =
  '世界を一周する輪郭を持つ面情報が含まれるため、直轄領を作成できません。別の上位領域を選んでください。';

/**
 * 上位領域から下位領域を引いた残りの面積が合わない。残りを保存して読み直すと面積が変わるときにも
 * 出る。長い辺が無くても起きるので、長い辺の文は使わない。
 */
export const MSG_AFFILIATION_REMAINDER_MISMATCH =
  '上位領域の残りの面積が合わず形が変わってしまうため、確定しませんでした。別の上位領域を選ぶか、上位領域を分割してからやり直してください。';

/** 上位領域から下位領域を引く計算そのものができなかった。面積の話ではないので、上の文とは分ける。 */
export const MSG_AFFILIATION_DIFF_FAILED =
  '上位領域から下位領域の分を除いた残りの形を計算できなかったため、確定しませんでした。別の上位領域を選ぶか、上位領域を分割してからやり直してください。';

/**
 * 確定の年より新しい `year` の形から、直轄領を作れない。`name` は上位領域にする地物のその年の
 * 名前、`operation` は確定しなかった操作の名前。
 */
export function msgAffiliationLaterDirectDomain(
  year: string,
  name: string,
  operation: string = MSG_AFFILIATION_OPERATION_NAME,
): string {
  return directDomainRefusal(year, name, operation);
}

/**
 * 確定の年の形から、直轄領を作れない。画面に表示されている年なので、年は示さず、「○年へ行って」
 * とも案内しない。案では作れて、確定時の作り替えだけができないときに出る。
 */
export function msgAffiliationCommitYearDirectDomain(
  name: string,
  operation: string = MSG_AFFILIATION_OPERATION_NAME,
): string {
  return directDomainRefusal(undefined, name, operation);
}

/**
 * 分割・穴あけでできた地物が、より新しい `year` にも上位領域の下位領域として残るのに、その年の
 * 上位領域の形から直轄領を作れない。どちらの操作にも上位領域を選ぶ項目は無いため、形を
 * 直すことだけを案内する。
 */
export function msgNewFeatureStaysDirectDomain(year: string, name: string, operation: string): string {
  return `${year}の「${name}」から下位領域の分を除いた直轄領を作成できなかったため、${operation}を確定しませんでした。${operation}で新しくできる地物は、${year}にも「${name}」の下位領域として残ります。${year}に移動し、「${name}」とその下位領域の形を修正してからやり直してください。`;
}

/** 上の文の共通の形。`year` が無ければ、確定の年の文にする。 */
function directDomainRefusal(year: string | undefined, name: string, operation: string): string {
  const where = year === undefined ? '' : `${year}の`;
  const go = year === undefined ? '' : `${year}に移動し、`;
  return `${where}「${name}」から下位領域の分を除いた直轄領を作成できなかったため、${operation}を確定しませんでした。${go}「${name}」とその下位領域にする地物の形を修正するか、別の上位領域を選んでからやり直してください。`;
}

/**
 * 面の頂点が別の面の辺の途中に乗っているので、直轄領を作れなかったとき
 * （`promotion/mid-edge-contact.ts`）。その頂点は目盛りへ丸めてあるので、辺からわずかに外れ、
 * 残りの面積が合わない。辺のその位置に頂点を足して共有頂点にすれば通る。
 *
 * `vertexOwner` は頂点が乗っている面、`edgeOwner` は頂点を持たない面の名前。`year` は、
 * より新しい年で断るときだけ渡す。
 */
export function msgAffiliationMidEdgeVertex(
  vertexOwner: string,
  edgeOwner: string,
  year?: string,
  operation: string = MSG_AFFILIATION_OPERATION_NAME,
): string {
  const where = year === undefined ? '' : `${year}の`;
  const go = year === undefined ? '' : `${year}に移動し、`;
  return `${where}「${vertexOwner}」の頂点が「${edgeOwner}」の辺上（頂点と頂点の間）にあるため、直轄領を作成できず、${operation}を確定しませんでした。${go}「${edgeOwner}」のその位置に頂点を追加して「${vertexOwner}」の頂点に吸着させ、共有頂点にしてからもう一度${operation}してください。`;
}

/** 想定外の内部不整合 (開発者向け)。 */
export const MSG_AFFILIATION_INTERNAL = INTERNAL_ERROR_MESSAGE;

/** 断りの種類から、画面の文を引く。 */
export function affiliationRejectMessage(kind: AffiliationRejectKind): string {
  switch (kind) {
    case AFFILIATION_REJECT.SameFeature:
      return MSG_AFFILIATION_SAME;
    case AFFILIATION_REJECT.Cycle:
      return MSG_AFFILIATION_CYCLE;
    case AFFILIATION_REJECT.ParentMissing:
      return MSG_AFFILIATION_PARENT_MISSING;
    case AFFILIATION_REJECT.TargetMissing:
      return MSG_AFFILIATION_TARGET_MISSING;
    case AFFILIATION_REJECT.TargetKind:
      return MSG_AFFILIATION_TARGET_KIND;
    case AFFILIATION_REJECT.ParentKind:
      return MSG_AFFILIATION_PARENT_KIND;
    case AFFILIATION_REJECT.DirectDomainParent:
      return MSG_AFFILIATION_DIRECT_DOMAIN;
  }
}
