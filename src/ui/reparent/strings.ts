// 所属変更の文言。

import { PROPERTY_STRINGS } from '../property/messages';
import { FEATURE_NAME_TEXT } from '../strings';

/** 年を 2 つまで並べ、それより多ければ「ほか n 件」とする。 */
function yearList(years: readonly string[]): string {
  if (years.length <= 2) return years.join('・');
  return `${years.slice(0, 2).join('・')}ほか ${String(years.length - 2)} 件`;
}

/** 記録の予告は少数なら名前をすべて言い、長い一覧でも残り件数を言う。 */
function recordNameList(names: readonly string[]): string {
  const quoted=names.map(n=>`「${n}」`);
  return quoted.length<=5?quoted.join('・'):`${quoted.slice(0,5).join('・')}ほか ${quoted.length-5} 件`;
}

/** 地物が存在しなくなり、再び存在する年の文。結合でも使う。 */
export const absenceGapText = (name: string, absentFrom: string, reappearsAt: string): string =>
  `${FEATURE_NAME_TEXT.quoted(name)}は${absentFrom}から存在しなくなり、${reappearsAt}から再び存在します。`;

export const REPARENT_STRINGS = {
  // 案内の 3 つの文は、13 字まで。幅は最も狭いとき 160px（`shell/OptionBar.tsx` の
  // `NEXT_STEP_RESERVE`）で、文字は 12px。
  guidePickTarget: '所属変更する地物をクリック',
  guidePickParent: '新しい上位領域をクリック',
  /** 新しい上位領域も選んだ後の案内。角括弧の中は `confirm` と同じ名前。 */
  guideConfirm: '［所属変更を確定］を押す',
  confirm: '所属変更を確定',
  confirmNone: '最上位へ移動（所属を解除）',
  clear: '選択を解除',
  cancel: 'キャンセル',
  /**
   * 手順の番号。「2/3」だけでは「3 件のうち 2 件」と読めるので、「手順」を付ける。
   *
   * 1 = 所属を変える地物を選ぶ、2 = 新しい上位領域を選ぶ、3 = 確定する。
   */
  stage: (step: number): string => `手順 ${String(step)}/${String(REPARENT_STEP_COUNT)}`,
  /** 対象と移動先。 */
  targetWithParent: (target: string, parent: string): string => `${target} → 上位領域: ${parent}`,
  /** 移動先を選んでいないとき。 */
  parentUnset: '?',
  /** 最上位にするときの、移動先の表示。 */
  parentDetached: '最上位（所属なし）',

  /** 最上位にするときの説明。 */
  detachConfirmBody:
    '選択した地物はどの上位領域にも所属しなくなります。よろしいですか？',

  /** 同じ地物をもう一度押したとき。 */
  samePickNotice: '同じ地物が選択されました。対象は変更していません（解除する場合は［選択を解除］または Esc）。',
  /** 確定の直前に確かめ直したら、対象が 1 件も残らなかった。 */
  noTargetsLeft: '表示中の年には、所属を変更できる地物がありません。',

  /** ダイアログの説明。 */
  optionsHint: '選択した地物の新しい上位領域を決めます。',
  /** 上位領域の 3 択の枠見出し。 */
  parentHeading: '新しい上位領域',
  /** 割譲・帰属などの操作名は、ここに添える。 */
  parentExisting: '既存の上位領域から選択（割譲・帰属・直轄化）',
  /** 3 択の 2 つ目。 */
  parentCreate: '新しい上位領域を作成（連邦化・自治化）',
  /** 3 択の 3 つ目。 */
  parentNone: '最上位へ（独立）',
  /** 解体の行き方。選択肢には無い操作なので、案内する。 */
  parentDismantleNote:
    '解体（集約地物を廃止し、下位領域をすべて最上位に移動）は、集約地物を選び、右サイドバー下段「選んだ地物」の「○年で終了する」（その年から）または右クリックメニューの「すべての年から削除」（すべての年）から行います。',
  /** 既存から選ぶときの木の読み上げ名。 */
  parentExistingPickLabel: '上位領域にする地物',
  /** 地図で選択した上位領域を、一覧を閉じたまま出す行。 */
  parentPickedOnMap: (target: string): string => `選択中の上位領域: ${target}`,
  /** 一覧を開くボタン。 */
  parentOpenList: '一覧から選択',
  /** 木の絞り込み欄。 */
  parentExistingFilterLabel: '名前で絞り込み',
  /** 候補が 1 件も無いとき。 */
  parentExistingEmpty: '選択できる上位領域がありません。',
  /** その年に存在しない集約地物に付ける添え書き。結合の置き場の選択肢でも使う。 */
  absentDestinationNote: (thisTime: string): string => `この地物は、${thisTime}には存在しません`,
  /** 新しく作るときの名前欄。 */
  parentCreateNameLabel: '新しい上位領域の名前',
  /** 新しく作るときの種別欄（FR-40。表示専用のラベル）。 */
  parentCreateKindLabel: '種別（例: 連邦）',
  /** 新しく作るものを、さらにどこへ置くか。 */
  parentCreateTerminalHeading: '作成した上位領域の所属先',
  /** 新しく作るものを最上位に置く（連邦化のルート）。 */
  parentCreateTerminalTop: '最上位に配置',
  /** 新しく作るものを既存の上位領域の下に置く（自治化・帰属）。 */
  parentCreateTerminalUnder: '既存の上位領域の配下にする',

  /** 直轄領の名前の欄の見出し。 */
  directDomainHeading: '残りの領域（直轄領）の名前',
  /** 直轄領ができることの予告。 */
  directDomainNotice: (ownerName: string): string =>
    `${FEATURE_NAME_TEXT.quoted(ownerName)}は自身の形を持っているため、下位領域に含めなかった残りの領域が 1 件追加されます。名前はここで変更できます。`,
  /** 移動先がほかの年に持つ直轄領を、使い回すことの予告。付けた名前は、その年からの改名になる。 */
  directDomainReuseNotice: (ownerName: string, directDomainName: string, thisTime: string): string =>
    `${FEATURE_NAME_TEXT.quoted(ownerName)}は自身の形を持っているため、下位領域に含めなかった残りの領域は、ほかの年にも存在する直轄領「${directDomainName}」になります。名前を変更すると、${thisTime}からの改名として記録されます。`,
  /** 残りの領域は空になることもある。計算は確定に任せ、名前は先に聞く。 */
  affiliationRemainderNotice: '残りの領域が生じる場合に備え、直轄領の名前を指定できます。',
  affiliationRemainderPreview: (ownerName: string, name: string, reused: boolean): string =>
    `${FEATURE_NAME_TEXT.quoted(ownerName)}は形を持たない集約地物に変更されます。残りの領域が生じる場合は、${reused ? 'ほかの年の直轄領を引き継ぎ、' : '新しい直轄領を作成し、'}名前は「${name}」になります。`,
  /** 確定を試して、残りの領域が生じると分かったとき。 */
  affiliationRemainderExists: (ownerName: string, name: string, reused: boolean): string =>
    `${FEATURE_NAME_TEXT.quoted(ownerName)}は形を持たない集約地物に変更されます。残りの領域は${reused ? 'ほかの年の直轄領を引き継ぎ' : '新しい直轄領になり'}、名前は「${name}」になります。`,
  /** 確定を試して、その年に直轄領ができないと分かったとき。 */
  affiliationRemainderNone: (ownerName: string, thisTime: string): string =>
    `${FEATURE_NAME_TEXT.quoted(ownerName)}は形を持たない集約地物に変更されます。${thisTime}には、残りの領域は生じません。`,
  /** 名付ける新しい記録の期間。終わる時点の記録は対象外。 */
  directDomainNamePeriod: (from: string, to: string | null, name: string): string =>
    to === null ? `${from}以降、直轄領の名前を「${name}」にします。` : `${from}から${to}の直前まで、直轄領の名前を「${name}」にします。`,
  directDomainNameNoPeriod: 'この変更では、直轄領の新しい名前が使われる年はありません。',
  directDomainNamePeriodPending: '直轄領の名前を付ける期間は、重なりの解決後に決まります。',
  /** 直轄領の名前の欄の読み上げ名。 */
  directDomainNameLabel: '残りの領域の名前',

  /** 何件をどこへ入れるか（3 択の下に出す）。 */
  previewInto: (count: number, parentName: string): string =>
    `${String(count)} 件をまとめて「${parentName}」の配下に移動します。`,
  /** 新しく作るときの予告。 */
  previewCreate: (count: number, newName: string): string =>
    `新しい上位領域「${newName}」を作成し、${String(count)} 件をその配下に移動します。`,
  /** 最上位へ（独立）の予告。 */
  previewNone: (count: number): string =>
    `${String(count)} 件をどこにも所属しない状態（最上位）にします。`,
  /** 確定を試して分かった、変わる記録の文。年ごとに 1 文。 */
  previewRecordsAdded: (year: string,names: readonly string[]): string =>
    `${recordNameList(names)}に${year}の記録を作成します。`,
  previewRecordsRemoved: (year: string,names: readonly string[]): string =>
    `${recordNameList(names)}から${year}の記録を削除します。`,
  previewRecordsChanged: (year: string,names: readonly string[]): string =>
    `${recordNameList(names)}の${year}の記録を変更します。`,
  previewRecordRename: (year: string,oldName: string,name: string): string =>
    `${year}の記録の名前を「${oldName}」から「${name}」に変更します。`,
  previewRecolorRecord: (line:string):string => `自動配色で、${line}`,
  previewRecordsUnchanged: '追加・削除・変更される記録はありません。',
  previewRecordsChecking: '確定前後の記録の差分を確認しています。',
  previewRecordsStale: '記録または選択内容が変更されました。最新の内容を確認してください。',
  previewRecordsUnavailable: '記録の差分を確認できませんでした。確定時に理由を確認できます。',
  /** 試した確定が、重なりの解決で止まるとき。 */
  previewRecordsNeedOverlapResolution:
    'この変更で、ほかの地物と重なる年があります。確定すると、重なりの解決に進みます。記録の差分は、残す地物を選択した後に決まります。',
  /** 重なりの解決で終わる年を言い切れず、終了の予告を省くとき。 */
  previewEndMayChangeWithOverlap: '残す地物の選び方によって、終わる年が変わることがあります。',
  /**
   * より新しい年の記録にも、新しい所属を入れることの予告。`names` は、移す地物ごとに範囲が
   * 違うときだけ渡す。
   */
  previewCarryLater: (years: readonly string[], names?: readonly string[]): string =>
    `${names === undefined ? '移動する地物' : recordNameList(names)}の、より新しい記録（${yearList(years)}）にも変更後の所属を適用します。`,
  /** 引き継ぎが止まる年の予告。そこから先は、元の記録のまま。 */
  previewCarryStops: (years: readonly string[], names?: readonly string[]): string =>
    `${names === undefined ? '' : `${recordNameList(names)}は、`}${yearList(years)}の記録以降は、既存の所属を維持します。`,
  /** 形だけ無い期間を越える引き継ぎを選ばせる見出し。 */
  absenceCrossingHeading: '存在しない期間の後の所属',
  /** 移す地物が存在しなくなり、再び現れる年の知らせ。 */
  absenceCrossingLine: (name: string, absentFrom: string, reappearsAt: string, thatTime: string): string =>
    `${absenceGapText(name, absentFrom, reappearsAt)}${thatTime}からの所属を選択してください。`,
  /** 再び存在する年で止める選択肢（既定）。 */
  absenceCrossingStop: '再び存在する年からは、既存の所属を維持する',
  /** 再び現れた後も新しい所属にする選択。 */
  absenceCrossingCarry: '再び存在する年からも、新しい所属にする',
  /** 新しく作る上位領域が、より新しい年に下位領域をすべて失って終わる。 */
  previewCreatedEnds: (year: string): string =>
    `新しく作成する上位領域は、下位領域がなくなる${year}で終了します。`,
  /** その年に存在しない集約地物を移動先に選んだときの予告。結合でも使う。 */
  previewAbsentDestination: (name: string, thisTime: string): string =>
    `${FEATURE_NAME_TEXT.quoted(name)}は下位領域を持たないため、${thisTime}は存在しません。確定すると、${thisTime}から存在するようになります。`,
  /** 存在しない集約地物が、確定の年より新しい年から存在するようになる。 */
  previewExistsLater: (name: string, year: string): string =>
    `${FEATURE_NAME_TEXT.quoted(name)}は、確定すると、${year}から存在するようになります。`,
  /** この年に終わるはずだった集約地物が、確定すると続けて存在する。 */
  previewExistsOn: (name: string, year: string): string =>
    `${FEATURE_NAME_TEXT.quoted(name)}は、確定すると、${year}以降も存在し続けます。`,
  /** 確定で存在するようになった集約地物が、より新しい年に再び存在しなくなる。 */
  previewExistsUntil: (name: string, year: string): string =>
    `${FEATURE_NAME_TEXT.quoted(name)}は、${year}から再び存在しなくなります。`,
  /** 新しく作る上位領域が、途中だけ下位領域を持たない。 */
  previewCreatedGap: (from: string, to: string): string =>
    `新しく作成する上位領域は、下位領域がなくなる${from}から存在しなくなり、${to}から再び存在します。`,
  /** 移動先が、確定の年より新しい記録で末端地物から集約地物に変わる。 */
  previewLaterAggregate: (name: string, years: readonly string[]): string =>
    `${FEATURE_NAME_TEXT.quoted(name)}は、より新しい記録（${yearList(years)}）で、形を持たない集約地物に変更されます。`,
  /** 取り消し方。どの選択肢でも最後に出す。 */
  previewUndo: '元に戻す場合は Ctrl+Z を 1 回押してください。',
  /** 下位領域をすべて失って、その年から存在しなくなる集約地物。 */
  previewAutoRemoved: (names: string, thisTime: string): string =>
    `「${names}」は下位領域をすべて失うため、${thisTime}から存在しなくなります。`,
  /**
   * 下位領域を全て失って、どの年にも存在しなくなる集約地物。存続期間の編集の確認と同じ文。
   * `domainRanges` は、記録と一緒に消える直轄領の記録の年。
   */
  previewNowhere: (names: string, recordRemoved: boolean, domainRanges?: string): string =>
    `${recordRemoved ? PROPERTY_STRINGS.endHereImpactCascadedWhole(names, domainRanges) : PROPERTY_STRINGS.endHereImpactCascadedRecordKept(names)}。`,
  /** より古い年には存在しなくなり、`year` 年から始まる集約地物。 */
  previewStartsLater: (names: string, lost: string, year: string, asLeaf: boolean): string =>
    `${PROPERTY_STRINGS.endHereImpactCascadedStartsLater(names, lost, year, asLeaf)}。`,
  /** 存在しなくなる集約地物が、下位領域が戻る年から再び存在する。年ごとに 1 文。 */
  previewEmptiedReturns: (names: string, year: string): string =>
    `存在しなくなる「${names}」は、${year}から再び存在します。`,
  /** より新しい年に、下位領域をすべて失って存在しなくなる集約地物。年ごとに 1 文。 */
  previewEmptiedLater: (names: string, year: string): string =>
    `「${names}」は下位領域をすべて失うため、${year}から存在しなくなります。`,
  /** 再び存在した集約地物が、また下位領域をすべて失って存在しなくなる。年ごとに 1 文。 */
  previewEmptiedAgain: (names: string, year: string): string =>
    `「${names}」は再び下位領域をすべて失うため、${year}から存在しなくなります。`,
  /** 直轄領が元の上位領域の下を離れるときの予告。 */
  previewDirectDomainLandLoss: '直轄領を移動するため、元の上位領域が狭くなります。',
  /** 直轄領ができるときの予告。 */
  previewDirectDomain: (ownerName: string, directDomainName: string): string =>
    `${FEATURE_NAME_TEXT.quoted(ownerName)}は形を持たない集約地物に変更され、現在の形は新しい末端地物「${directDomainName}」へ移動します。`,
  /** 移動先がほかの年に持つ直轄領を使い回すときの予告。名前を変えないとき。 */
  previewDirectDomainReuse: (ownerName: string, directDomainName: string): string =>
    `${FEATURE_NAME_TEXT.quoted(ownerName)}は形を持たない集約地物に変更され、現在の形はほかの年にも存在する直轄領「${directDomainName}」へ移動します。`,
  /** 移動先がほかの年に持つ直轄領を使い回すときの予告。名前を変えるとき。 */
  previewDirectDomainReuseRename: (ownerName: string, directDomainName: string, newName: string, thisTime: string): string =>
    `${FEATURE_NAME_TEXT.quoted(ownerName)}は形を持たない集約地物に変更され、現在の形はほかの年にも存在する直轄領「${directDomainName}」へ移動します。直轄領の名前は、${thisTime}から「${newName}」に変更されます。`,
  /** 移動先に選べない理由。ダイアログの本文に出す。 */
  previewIneligible: (parentName: string, reason: string): string =>
    `「${parentName}」は移動先に指定できません: ${reason}`,
  /** 集約地物を移すとき、下位領域が一緒に移ることを言う。 */
  previewMovesWhole: (aggregateName: string, count: number): string =>
    `「${aggregateName}」は、下位領域 ${String(count)} 件ごと移動します。`,
  /**
   * 選んだ地物が、一緒に選んだ地物の下にあること。`name` は先頭の 1 件、`count` はその数、
   * `aboveName` は上の地物。
   */
  previewMovesAlong: (name: string, count: number, aboveName: string): string =>
    `「${name}」${count > 1 ? `ほか ${String(count - 1)} 件` : ''}は、同時に選択した「${aboveName}」の下位領域のため、「${aboveName}」と一緒に移動します。`,
  /** 対象から外したもの（その年に存在しない）。 */
  previewDroppedMissing: (count: number): string =>
    `${String(count)} 件は、表示中の年に存在しないため対象から除外しました。`,
  /** 対象から外したもの（点情報・線情報）。 */
  previewDroppedNotArea: (count: number): string =>
    `${String(count)} 件は、上位領域を持たない点情報・線情報のため対象から除外しました。`,
  /** 対象から外したもの（空の集約地物）。 */
  previewDroppedEmpty: (count: number): string =>
    `${String(count)} 件は、下位領域を 1 つも持たない集約地物のため対象から除外しました。`,
  /** オプションバーの対象欄で、対象が複数のとき。 */
  targetWithRest: (head: string, rest: number): string => `${head} ほか ${String(rest)} 件`,
  /** ダイアログの見出し。件数も出す。 */
  optionsTitleWithCount: (count: number): string => `所属を変更（対象 ${String(count)} 件）`,
  /** ダイアログの確定ボタン。 */
  optionsConfirm: '所属を変更',
  /** ダイアログだけを閉じる。選んだ地物は残るので「キャンセル」とは書かない。 */
  optionsCancel: '選び直す',

  /** 確定に時間がかかるあいだ出す文。 */
  committing: '所属を変更しています…',
} as const;

/** 手順の数。 */
export const REPARENT_STEP_COUNT = 3;

/** 所属変更のダイアログの部品の文言。 */
export const REPARENT_TEXT = {
  collapseAriaLabel: '折りたたむ',
  expandAriaLabel: '展開する',
  /** 新しい上位領域の名前がまだ空のとき、予告の文に入れる言葉。 */
  newNameMissing: '（名前未入力）',
  newAggregateWithoutName: '新しい上位領域',
  /** 名前を並べるときの区切り。 */
  nameSeparator: '・',
} as const;
