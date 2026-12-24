// 読み込み・保存・修復の利用者向けの文（FR-115 / 技術方針 5.5）。
//
// 文言の表（開発ガイド §5.99）。`boundary.ts`（読み込みの入口の断り）・`pre-save.ts`
// （保存の前の点検）・`repair.ts`（修復の選択肢）がここを引く。この表は何も読み込まない
// （読み込む側との import の輪を作らないため）。
//
// 名前や年を埋め込む文は、組み立てをここに置いた小さな関数にしてある。数や名前の
// 計算（`String(...)`・件数の数え上げ）は呼ぶ側に残し、ここでは埋め込むだけにする。

/** 名前のない地物を文の中で呼ぶ語（B142。画面側の `ui/strings.ts` の `FEATURE_NAME_TEXT` と同じ語。中核は画面側を読み込めないので、ここにも置く）。 */
const UNNAMED_FEATURE = '名前のない地物';
const UNNAMED_AGGREGATE = '名前のない集約地物';

/** 「名前」か、名前が空なら「名前のない地物」（カギ括弧を付けない。B142）。 */
function quoted(name: string): string {
  return name.trim() === '' ? UNNAMED_FEATURE : `「${name}」`;
}

export const PERSISTENCE_MESSAGES = {
  // --- 読み込みの入口（boundary.ts） ---
  versionMissing:
    'ファイル形式のバージョン情報が見つかりません。対応していない、または壊れたファイルの可能性があります。',
  versionIncompatible:
    'このファイルは現在のバージョンでは対応していない形式です。読み込みを中止しました。',
  invalid: 'ファイルの内容が壊れているか、形式が正しくありません。読み込みできませんでした。',

  // --- 保存を止める文（pre-save.ts の preSaveBlockMessage） ---
  preSaveOrphanOne: (name: string): string => `持ち主のない歴史が 1 件あります（${name}）`,
  preSaveOrphanMany: (count: number, name: string): string =>
    `持ち主のない歴史が ${count} 件あります（${name} ほか）`,
  preSaveDanglingOne: (name: string): string =>
    `存在しない上位領域を参照している地物が 1 件あります（${name}）`,
  preSaveDanglingMany: (count: number, name: string): string =>
    `存在しない上位領域を参照している地物が ${count} 件あります（${name} ほか）`,
  /** 止める理由を 1 文に繋ぐときの区切り。 */
  preSaveHeadSeparator: '。',
  preSaveBlocked: (heads: string): string =>
    `保存を中止しました: ${heads}。このまま保存すると、開き直したときに地物が失われます。直前の操作を Ctrl+Z で取り消してから保存してください。`,

  // --- 保存の前に聞く板の 1 行（pre-save.ts の preSaveConfirmLines） ---
  /** 食い違っている下位領域の名前を並べるときの区切り。 */
  preSaveRelatedSeparator: '・',
  /** 食い違っている下位領域を並べるときの 1 件の呼び方（名前が空なら「名前のない地物」。B142）。 */
  preSaveRelatedName: (name: string): string => (name.trim() === '' ? UNNAMED_FEATURE : name),
  preSaveChildListMismatch: (name: string, year: string): string =>
    `${quoted(name)}の下位領域の一覧が、${year}の実際の所属と一致していません`,
  preSaveChildListMismatchWithRelated: (name: string, year: string, related: string): string =>
    `${quoted(name)}の下位領域の一覧が、${year}の実際の所属と一致していません（${related}）`,
  preSaveChildListMismatchRepair: ' → 次回開くときに、一覧を各年の実際の所属に合わせます',
  preSaveLeafWithChildren: (name: string, year: string): string =>
    `${quoted(name)}は、${year}に単独の面のまま下位領域を持っています → 次回開くときに、修復方法を確認します（既定では直轄領を作成し、下位領域と直轄領を集約する地物にします）`,
  /** 同じ形で、直轄領を作れない（読み込みの修復の既定が「そのまま残す」になる）とき。 */
  preSaveLeafWithChildrenKept: (name: string, year: string): string =>
    `${quoted(name)}は、${year}に単独の面のまま下位領域を持っています → 次回開くときに、修復方法を確認します（直轄領を自動生成できない形のため、既定ではそのまま残します）`,
  preSaveNeverExistsAggregate: (name: string): string =>
    `${name.trim() === '' ? UNNAMED_AGGREGATE : `集約地物「${name}」`}には、どの年にも下位領域がありません`,
  preSaveNeverExistsDirectDomain: (name: string, parentName: string): string =>
    `${quoted(name)}は${quoted(parentName)}の直轄領ですが、${quoted(parentName)}が下位領域を持つ年には、この直轄領の記録がありません`,
  preSaveNeverExistsAsk: ' → 次回開くときに、対処方法を確認します（既定ではそのまま残します）',
  preSaveTopologyOther: (name: string, year: string): string =>
    `${quoted(name)}と上位領域の関係が、${year}で矛盾しています → 次回開くときに、修復方法を確認します`,

  // --- 修復の選択肢（repair.ts の LABELS） ---
  repairDropFeatureWithMissingVertex: '存在しない頂点を参照している地物を、すべての年の記録ごと読み込みから除外します。',
  repairDetachToTopLevel: '上位領域への参照を解除して、すべての年でこの地物を最上位に変更します。',
  repairDropTopologyFeature: '階層構造が壊れている地物を、すべての年の記録ごと読み込みから除外します。',
  repairReconcileChildIds:
    '集約地物の下位領域の一覧を、各地物が指定している上位領域に合わせて作り直します。',
  repairDropShapeRoleFeature: '形状の規則に違反している地物を、すべての年の記録ごと読み込みから除外します。',
  repairMaterializeDirectDomain:
    '直轄領（元の領域から下位領域を除いた部分）を生成して集約地物にし、元の領域を保持したまま修復します（地物は削除しません）。',
  repairKeepLeafWithChildren:
    'この地物をそのまま残して読み込みます（記録は変更しません。下位領域と重なって表示されるため、あとで修正してください）。',
  repairKeepOverlap: 'そのまま残して読み込みます（重なりは残ります。記録は変更しません）。',
  repairKeepEmptyAggregate:
    'この集約地物をそのまま残して読み込みます（記録は変更しません。下位領域が存在しないため地図に表示されません。あとで修正してください）。',
  repairKeepDirectDomainWithoutParent:
    'この直轄領をそのまま残して読み込みます（記録は変更しません。上位領域が下位領域を持つ年にこの直轄領の記録がないため、地図に表示されません。あとで修正してください）。',
  repairKeepUnsharedSeam:
    'そのまま残して読み込みます（記録は変更しません。共有頂点で接続されていないため、境界の頂点を動かすと境界が離れます）。',
  repairDropRingHierarchyFeature:
    'リング階層（領土と穴の入れ子関係・包含）が壊れている地物を、すべての年の記録ごと読み込みから除外します。',
  repairDropOverlappingFeature: '重なっている地物の一方を、すべての年の記録ごと読み込みから除外します。',
  repairNormalizeSeries: '歴史の錨を時系列順に整列し、重複や矛盾を解消します。',
  // 「空のタイムライン」と呼んでいたが、持ち主が居ないだけで中には地物の記録が残っている
  // （中身のある歴史を「空」と言うのは事実と違う）。本体の取り込みで言い直した。
  repairDropOrphanHistory:
    '持ち主のない歴史を、中に残っている地物の記録ごと読み込みから除外します（その地物にほかの歴史がない場合、地物自体も削除されます）。',
  repairMaterializeOrphanHistory:
    '持ち主のない歴史に残っている地物を、地物ごとの歴史へ移動します（地物は削除しません）。同じ年に地物自身の歴史と矛盾する記録は、地物自身の歴史を残して破棄します。移動した地物の上位領域が存在しない場合は、最上位に変更します。',
  repairDropDuplicateOwnerHistories:
    '同一地物を所有する歴史が複数あるとき、先頭の歴史のみを残して重複分を読み込みから除外します。',
  repairReconcileVertexCoordinate:
    '同じ年の記録どうしで同一頂点の座標が一致していない箇所だけを、最後に移動した記録の座標に合わせます。ほかの年の座標は変更しません。',
  // 修復のダイアログにこの行が出るのは、開くときに揃えなかった形（同じ年に中身の違う記録が 2 か所にある・
  // 持ち主の居ない歴史にも載っている）だけなので、捨てる場合を言う（B58 の段階 2 の後半）。
  repairMoveRecordsToOwnSeries:
    '下位領域ごとの歴史の錨へ移動します。同じ年の記録が下位領域の錨にもある場合は、そちらを残し、上位領域の錨にある記録は破棄します（破棄した件数は読み込み後に表示します）。',

  // --- 選択肢の並びを変えた理由の 1 行（repair.ts の repairOptionsInContext） ---
  /** 子を持つ末端の行で、既定を「そのまま残す」にしたときの理由。 */
  repairKeepLeafWithChildrenNote: 'この形は自動で修復できないため、そのまま開きます。',
  /** 出直した板で、前回の方法を先頭から外したときの理由（B79）。 */
  repairTriedMovedNote: '前回選択した方法では解消できなかったため、別の方法を先頭に表示しています。',
  /** 出直した板で、前回の方法のほかに捨てる方法しか無いときの理由（B79）。 */
  repairTriedOnlyDropNote:
    '前回選択した方法では解消できませんでした。残っているのは、読み込みから除外する方法だけです。除外するかどうかを選択してください。',
} as const;
