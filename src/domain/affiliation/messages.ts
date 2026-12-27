// U28 — 所属変更フローの日本語ユーザー向け文言 (FR-115 / FR-117, 教訓 5.26).
//
// 拒否理由は機械可読な拒否種別 (candidates.ts の AFFILIATION_REJECT) と、本 module の
// 日本語メッセージの両方で返す (教訓 5.26: テスト可能フィールドと通知文言の両立)。
// 文言は定数モジュールへ集約し (技術方針 5.5 FR-115)、将来のローカライズの単一源とする。

import { INTERNAL_ERROR_MESSAGE } from '../internal-error-messages';
import { AFFILIATION_REJECT, type AffiliationRejectKind } from './candidates';

/**
 * 断りの文に入れる、所属変更の操作の名前（「〜ので、所属変更を確定しませんでした。」）。画面のコマンドの
 * 名前（`ui/shell/command-result-strings.ts` の `COMMAND_LABEL_TEXT.affiliation`）と同じ語。
 */
export const MSG_AFFILIATION_OPERATION_NAME = '所属変更';

/** 面情報の追加の断りの文に入れる、操作の名前（{@link MSG_AFFILIATION_OPERATION_NAME} と同じ使い方）。 */
export const MSG_ADD_OPERATION_NAME = '追加';

/** 候補が対象自身、または同一地物。 */
export const MSG_AFFILIATION_SAME =
  '対象自身を新しい上位領域に指定することはできません。';

/** 候補が対象の下位領域 — 循環参照になる。 */
export const MSG_AFFILIATION_CYCLE =
  '対象の下位領域を、新しい上位領域に指定することはできません（互いに属し合う関係になります）。';

/** 行き先がその年の地物に居ない。 */
export const MSG_AFFILIATION_PARENT_MISSING =
  '移動先の面情報が見つからないため、所属変更できません。';

/** 対象が対象時刻に存在しない。 */
export const MSG_AFFILIATION_TARGET_MISSING =
  '対象の面情報が見つからないため、所属変更できません。';

/** 選んだ地物が、下位領域を 1 つも持たない集約地物だけ（その年に存在しないので移せない）。 */
export const MSG_AFFILIATION_TARGET_KIND =
  '下位領域を 1 つも持たない集約地物は、所属変更できません。';

/** 選んだ地物が、どれもすでに行き先の直下に居る（書くと中身の同じ歴史の錨が増えるだけなので、確定しない）。 */
export function msgAffiliationAlreadyUnder(names: readonly string[], parentName: string): string {
  return `${quoted(names)}はすでに「${parentName}」の下位領域です。`;
}

/** 選んだ地物が、どれもすでに利用者の所属変更で最上位になっている。 */
export function msgAffiliationAlreadyTop(names: readonly string[]): string {
  return `${quoted(names)}はすでに最上位の地物です。`;
}

/** 移した後の行き先 `parentName` が、点情報・線情報だけを下位領域に持つ（形が無く、地図に表示できない）。 */
export function msgAffiliationNoLand(names: readonly string[], parentName: string): string {
  return `${noLandReason(names, parentName)}面情報も一緒に対象に選ぶか、面情報の下位領域を持つ上位領域を選んでください。`;
}

/** {@link msgAffiliationNoLand} の、「ほかの錨から項目を写す」で上位領域を写したときの文。対象も上位領域も選び直せない。 */
export function msgAnchorEditNoLand(names: readonly string[], parentName: string): string {
  return `${noLandReason(names, parentName)}「上位領域」を「そのまま」にするか、先に面情報を「${parentName}」の下位領域にしてください。`;
}

function noLandReason(names: readonly string[], parentName: string): string {
  return `${quoted(names)}だけを「${parentName}」の下位領域にすることはできません。点情報・線情報だけを下位領域に持つ上位領域は、形が無いため地図に表示できません。`;
}

/**
 * 行き先 `destination` が、`year` から移す地物 `target` の下（下位領域、またはその下）に入る記録があり、その手前で所属を
 * 分ける歴史の錨が `target` に無い（`parent-cycle-refusal.ts`）。`year` は下に入る最初の年、名前はどちらも確定の年のもの。
 */
export function msgAffiliationParentCycle(year: string, target: string, destination: string): string {
  return `${year}から「${destination}」が「${target}」の下位領域になるため、「${target}」を「${destination}」の下位領域にはできません。別の上位領域を選んでください。`;
}

/** 断りの文に並べる名前の数（残りは件数で言う）。 */
const MAX_LISTED_NAMES = 3;

/** 名前をそれぞれ「」で囲んで並べる。多ければ先の {@link MAX_LISTED_NAMES} 件と残りの件数にする。 */
function quoted(names: readonly string[]): string {
  const listed = names.slice(0, MAX_LISTED_NAMES).map((name) => `「${name}」`).join('');
  const rest = names.length - MAX_LISTED_NAMES;
  return rest > 0 ? `${listed}ほか ${String(rest)} 件` : listed;
}

/** 候補種別が不正 (点情報・線情報は面積を持たず、新しい上位領域になれない)。 */
export const MSG_AFFILIATION_PARENT_KIND =
  '点情報・線情報は新しい上位領域に指定できません。面情報を指定してください。';

/**
 * 候補が分け残し（直轄領）— さらに子を入れると直轄領の鎖が伸びる（決定 (8)）。
 * 見分けるのは名前でなくデータの印なので（所有者の裁定 2026-09-07）、「名前を変えれば
 * 親にできる」とは言わない。名前を変えても分け残しであることは変わらない。
 */
export const MSG_AFFILIATION_DIRECT_DOMAIN =
  'この地物は直轄領のため、新しい上位領域に指定できません。指定するとさらに直轄領が作られ、階層が深くなります（名前を変更しても直轄領であることは変わりません）。別の面情報を選んでください。';

/** 確定後の階層整合性検証に違反。 */
export const MSG_AFFILIATION_HIERARCHY =
  '上位領域と下位領域の関係に矛盾が生じるため、所属変更を確定できません。';

/** 上位領域 `name` の形（下位領域の和）の集合演算が断られた。移す地物と関係のない上位領域のこともある。 */
export function msgAffiliationUnionRejected(name: string): string {
  return `「${name}」の下位領域の形状を統合できないため、所属変更を確定できません。「${name}」の下位領域の形を修正してから、もう一度お試しください。`;
}

/**
 * 上位領域の分け残しを、保存できる形に作れなかった（B105）。1 辺で経度 180 度以上の形は保存して
 * 読み直すと別の形になる（技術方針 §6.8）。点を打ち直しても長い辺が残ったときだけ出る。
 */
export const MSG_AFFILIATION_LONG_EDGE =
  '上位領域の残りの部分が世界を半周以上する形になり、保存できる形に修正できませんでした。別の上位領域を選ぶか、上位領域を分割してからやり直してください。';

/** 世界を一周する輪郭が関わる直轄領を計算できない（読めない輪郭か、結果を輪郭で書けない形。技術方針 §6.27）。 */
export const MSG_AFFILIATION_WORLD_CIRCLING =
  '世界を一周する輪郭を持つ面情報が関わるため、直轄領を作成できません。別の上位領域を選んでください。';

/**
 * 上位領域から下位領域のぶんを引いた残りの面積が合わない（B110）。面 = 差分 + 共通部分 の検算が
 * 合わないときと、残りを保存して読み直すと面積が変わるときに出る。形が半周していなくても起きるので、
 * 長い辺の文は使わない。
 */
export const MSG_AFFILIATION_REMAINDER_MISMATCH =
  '上位領域の残りの部分の面積が合わず、形が変わってしまうため確定しませんでした。別の上位領域を選ぶか、上位領域を分割してからやり直してください。';

/**
 * 上位領域から下位領域のぶんを引く集合演算そのものが断った（残りの形を計算できない）。面積の話では
 * ないので上の文とは分ける。利用者が取れる手は同じ。
 */
export const MSG_AFFILIATION_DIFF_FAILED =
  '上位領域から下位領域の分を除いた残りの形を計算できなかったため、確定しませんでした。別の上位領域を選ぶか、上位領域を分割してからやり直してください。';

/**
 * 確定の年ではなく **後の年** の形から直轄領を作れない（`direct-domain-refusal.ts`）。行き先は、
 * 下位領域を持つ全部の年で集約地物 ＋ 直轄領に作り替えるので、作れない年が 1 つでもあれば確定しない。
 * `year` はその形が始まる年、`name` は行き先（上位領域にする地物）のその年の名前。`operation` は確定しなかった
 * 操作の名前（コマンドの名前。合体（結合）の結果地物の置き場を作り替えるときは「結合」。B249）。
 */
export function msgAffiliationLaterDirectDomain(
  year: string,
  name: string,
  operation: string = MSG_AFFILIATION_OPERATION_NAME,
): string {
  return directDomainRefusal(year, name, operation);
}

/**
 * **確定の年** の形から直轄領を作れない（{@link msgAffiliationLaterDirectDomain} と同じ断りで、作れない年が確定の年の
 * とき）。確定の年は画面に出ている年なので、年を言わず「○年へ行って」とも言わない（B198 の (2)）。所属変更も結合も、
 * 確定の年の形は提案の段が先に専用の文で断る（`direct-domain-attempt.ts`）。この文になるのは、提案では作れて、確定の
 * 作り替えだけが断る形のとき。
 */
export function msgAffiliationCommitYearDirectDomain(
  name: string,
  operation: string = MSG_AFFILIATION_OPERATION_NAME,
): string {
  return directDomainRefusal(undefined, name, operation);
}

/**
 * 分割・穴あけで新しくできた地物が、**後の年** にも上位領域の下位領域として残るのに、その年の上位領域の形から
 * 直轄領を作れない（`editing/apply-carve-proposal.ts` の `applyCarve` の手順 8）。上位領域がその年に、下位領域を持たない
 * 末端地物として続いている形で起きる。分割・穴あけに上位領域を選ぶ手は無いので、直し方は形を直すことだけを言う。
 * `year` はその形が始まる年、`name` は上位領域のその年の名前、`operation` は確定しなかった操作の名前。
 */
export function msgNewFeatureStaysDirectDomain(year: string, name: string, operation: string): string {
  return `${year}の「${name}」から下位領域の分を除いた直轄領を作成できなかったため、${operation}を確定しませんでした。${operation}で新しくできる地物は、${year}にも「${name}」の下位領域として残ります。${year}に移動し、「${name}」とその下位領域の形を修正してからやり直してください。`;
}

/** 上の 2 つの文の 1 本の型。`year` が無ければ確定の年の文（年と「○年へ行って」を言わない）。 */
function directDomainRefusal(year: string | undefined, name: string, operation: string): string {
  const where = year === undefined ? '' : `${year}の`;
  const go = year === undefined ? '' : `${year}に移動し、`;
  return `${where}「${name}」から下位領域の分を除いた直轄領を作成できなかったため、${operation}を確定しませんでした。${go}「${name}」とその下位領域にする地物の形を修正するか、別の上位領域を選んでからやり直してください。`;
}

/**
 * 直轄領を作れなかった原因が、面情報の頂点が別の面情報の辺の途中（相手の頂点の無い所）に乗っている形のとき
 * （B198。`promotion/mid-edge-contact.ts` が見つける）。乗っている頂点は目盛りへ丸めた座標なので、相手の辺から
 * わずかに外れ、上位領域から下位領域のぶんを引いた残りの面積が合わない。相手のその位置に頂点を足して共有頂点に
 * すれば通る。`vertexOwner` は頂点が乗っている面情報、`edgeOwner` は頂点を持たない面情報の名前。`year` は後の
 * 年で断るときだけ渡す（確定の年は画面に出ている年なので言わない）。`operation` は確定しなかった操作の名前
 * （{@link msgAffiliationLaterDirectDomain} と同じ）。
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

/** 機械可読な拒否種別を日本語メッセージへ写像する (FR-115)。 */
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
