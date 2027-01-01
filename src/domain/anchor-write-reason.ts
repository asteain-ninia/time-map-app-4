// 系列に記録を足す・書き込む理由と、その記録が歴史の錨か二次錨か（要件定義書 §4.7 の原則 3）。
//
// 記録を足す所（`applyPastEdit`・`splitSeriesAt` など）は、ここの理由を 1 つ名指しする。印は
// ここだけで決めるので、理由の行の `secondary` を替えれば、その理由で足す記録の印が替わる。
//
// - `promotes` のある行は、ユーザーがその年にその地物を編集した書き込み。その年に記録があれば、
//   二次錨でも歴史の錨にする（FR-57）。
// - ほかの行はアプリの都合の書き込みで、その年に記録があれば印を変えない。無いときに足す記録の
//   印が `secondary`。
// - `undecided` のある行は、二次錨にするかを所有者に聞いている理由。答えが出るまで歴史の錨を足す。
//
// 二次錨にするのは、隣り合う面情報の境を 1 本に保つために、編集していない隣へ足す記録だけ。
// 迷う所は歴史の錨にする。歴史の錨を二次錨と読み違えると、より古い年の編集で書き換わる。

interface UserWriteRule {
  readonly secondary: false;
  readonly promotes: true;
  readonly undecided?: never;
}

interface AppWriteRule {
  readonly secondary: boolean;
  readonly promotes?: never;
  readonly undecided?: never;
}

interface UndecidedWriteRule {
  readonly secondary: false;
  readonly promotes?: never;
  readonly undecided: true;
}

export type WriteReasonRule = UserWriteRule | AppWriteRule | UndecidedWriteRule;

const RULES = {
  // --- ユーザーの編集 ---

  // ユーザーがその年にその地物を編集した。形・頂点・名前などの確定で編集した地物（直轄領だけの
  // 国では、形を持つ直轄領）、分割・穴あけで形を変える地物、所属変更で移す地物、集約地物の移動で
  // 動く下位の末端地物、錨編集で選んだ錨、開始年を動かした錨、終了年を延ばして選んだ所属を書く
  // 記録、この年に歴史の錨を作成。新しくできる地物の最初の記録は `createAnchorEntry` で作る。
  userEdit: { secondary: false, promotes: true },

  // --- 隣との境を 1 本に保つために、編集していない隣へ足す記録 ---

  // 動かした共有頂点を、同じ頂点を引く隣の面情報のその年の記録へ入れる。
  sharedVertexMoved: { secondary: true },
  // 辺に足した頂点を、同じ辺を引く隣の面情報のその年の記録へ入れる。
  edgeVertexAdded: { secondary: true },
  // 境の途中で一直線に並ぶ共有頂点の削除を、同じ頂点を引く隣の面情報のその年の記録にも入れる。
  collinearVertexDeleted: { secondary: true },
  // 吸着などで 1 つにまとめた頂点の番号を、元の番号を引く隣の面情報の記録でも付け替える。
  // 共有を終える年の割り目も。
  vertexRepointed: { secondary: true },
  // 吸着先・使い回した頂点がより新しい年に動くとき、その年に、同じ頂点を引く面情報の記録を
  // 割って座標をそろえる。
  vertexTrackFollowed: { secondary: true },
  // 新しくできた境の途中に乗る頂点を、隣の面情報がその頂点を持つ年から、持たなくなる年まで入れる。
  borderVertexShared: { secondary: true },
  // 分割・穴あけの切り口と、切り口の角の付け替えを、同じ辺を引く隣の面情報のその年の記録へ入れる
  // （より古い年の記録へ入れられない境だけ）。
  carveSeamAdded: { secondary: true },
  // 合体（結合）でまとめた角の番号を、元の番号を引く隣の面情報の記録でも付け替える。
  mergeCornerRepointed: { secondary: true },

  // --- 二次錨にするかを所有者に聞いている理由 ---

  // 重なりの解決で削られた側の面情報の記録と、削りを止める年の割り目。
  overlapTrimmed: { secondary: false, undecided: true },
  // 自動配色で塗り直した面情報と直轄領の記録。
  autoRecolored: { secondary: false, undecided: true },
  // 上位領域の形や名前・色に合わせてアプリが作る・分ける直轄領の記録。
  directDomainRecord: { secondary: false, undecided: true },
  // 下位領域を得た・失った年に、上位領域の記録を集約地物と末端地物に分ける割り目。
  parentChildrenChanged: { secondary: false, undecided: true },
  // 所属の引き継ぎを止める年の割り目と、合体（結合）で上位領域が替わる下位領域の記録・その期間の
  // 端の割り目。
  affiliationRewritten: { secondary: false, undecided: true },
  // 上位領域と一緒に終わった後、また存在する年（戻る年）の記録。
  returnedAfterParentEnd: { secondary: false, undecided: true },
  // 確定を途中の年から確定の前へ戻すときの割り目（`keptFrom`）。いま戻す年は、上位領域が終わった後の
  // 直轄領がまた直轄領の記録で存在する年と、直轄領だけの国の編集で国か直轄領の次の錨の年。隣の
  // 面情報の割り目は、境が元へ戻る年でもあるが、原因が直轄領なので、答えが出るまで歴史の錨にする。
  // 同じ年に、頂点の後追いなどの境のための理由が先に記録を足していれば、その記録は二次錨のまま残る。
  restoredFromStop: { secondary: false, undecided: true },

  // --- 境のためと言い切れないので、歴史の錨にする理由 ---

  // 読み込みの修復で、同じ年に座標の食い違う頂点を直す割り目。どの地物も引いていない頂点の体や、
  // 点情報・線情報の頂点も直すので、境のためと言い切れない。
  coordinateRepaired: { secondary: false },
} as const satisfies Record<string, WriteReasonRule>;

/** 記録を足す・書き込む理由。 */
export type WriteReason = keyof typeof RULES;

/** 理由ごとの、足す記録の印。 */
export const WRITE_REASON_RULES: Readonly<Record<WriteReason, WriteReasonRule>> = RULES;

/** 理由 `reason` で足す記録は二次錨か。 */
export function addsSecondary(reason: WriteReason): boolean {
  return WRITE_REASON_RULES[reason].secondary;
}

/** 理由 `reason` は、ユーザーがその年にその地物を編集した書き込みか。 */
export function isUserWrite(reason: WriteReason): boolean {
  return WRITE_REASON_RULES[reason].promotes === true;
}
