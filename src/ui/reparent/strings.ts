// U28 — 所属変更 (reparent / affiliation-change) UI strings (FR-46〜FR-49 / FR-92).
//
// All user-facing strings for the reparent controller live here so the UI layer never
// embeds bare literals in JSX (教訓 5.19) and the copy is a single source.

// 地物の名前を文へ差し込む形（名前が空ならカギ括弧を付けずに「名前のない地物」。B142）。
import { PROPERTY_STRINGS } from '../property/messages';
import { FEATURE_NAME_TEXT } from '../strings';

/** 年を 2 つまで並べ、それより多ければ「ほか n 件」（素性の欄の引き継ぎの予告と同じ作法）。 */
function yearList(years: readonly string[]): string {
  if (years.length <= 2) return years.join('・');
  return `${years.slice(0, 2).join('・')}ほか ${String(years.length - 2)} 件`;
}

/** 記録の予告は少数なら名前をすべて言い、長い一覧でも残り件数を言う。 */
function recordNameList(names: readonly string[]): string {
  const quoted=names.map(n=>`「${n}」`);
  return quoted.length<=5?quoted.join('・'):`${quoted.slice(0,5).join('・')}ほか ${quoted.length-5} 件`;
}

/** 地物が存在しなくなり、再び存在する年を言う 1 文（所属変更と結合の、存在しない期間の後の選択が使う）。 */
export const absenceGapText = (name: string, absentFrom: string, reappearsAt: string): string =>
  `${FEATURE_NAME_TEXT.quoted(name)}は${absentFrom}から存在しなくなり、${reappearsAt}から再び存在します。`;

export const REPARENT_STRINGS = {
  // 案内の 3 つの文は 13 字まで。設定欄のボタンが多く、案内に残る幅は 1366px の窓で約 177px、
  // 最も狭いとき 160px（`shell/OptionBar.tsx` の `NEXT_STEP_RESERVE`）で、文字は 12px（B594）。
  /** Guide before a target is chosen (the first click). */
  guidePickTarget: '所属変更する地物をクリック',
  /** Guide once a target is chosen (pick the new上位領域). */
  guidePickParent: '新しい上位領域をクリック',
  /** 新しい上位領域も選んだ後の案内。角括弧の中は `confirm` と同じ名前。 */
  guideConfirm: '［所属変更を確定］を押す',
  /** Confirm button label. */
  confirm: '所属変更を確定',
  /** Confirm-detach (最上位化 / make-top-level, parentNone) button label (FR-46 独立). */
  confirmNone: '最上位へ移動（所属を解除）',
  /** Clear-selection button label。「クリア」は §H.1 に無い語（増分 5 の手直し E2）。 */
  clear: '選択を解除',
  /**
   * Cancel button label。確定欄（176px）の語は **5 道具とも「キャンセル」**に揃える
   * （増分 5 の手直し E2。`ui/add/strings.ts` の `ADD_STRINGS.cancel` が先例）。
   */
  cancel: 'キャンセル',
  /**
   * 対象欄（240px）の頭に出す段階表示（設計書 §C.4 / バグ狩り #9）。**「手順」の 2 文字を
   * 必ず前に付ける** ―― 「2/3」だけだと「3 件中 2 件」と読み違えられる（§O の B-23）。
   *
   * 段は {@link REPARENT_STEP_COUNT} 個（1 = 所属を変える地物を選ぶ / 2 = 新しい上位領域を
   * 選ぶ / 3 = 確定する）。設計書 §C.4 の「**手順 2/3** 対象: 南ケナ州 → 親: ?」と同じ数。
   */
  stage: (step: number): string => `手順 ${String(step)}/${String(REPARENT_STEP_COUNT)}`,
  /**
   * 対象欄の名前。設計書 §C.4 の「対象: 南ケナ州 → 親: ?」の形 ―― **移し先まで見せる**。
   * 旧版は対象の名前しか出しておらず、どこへ移そうとしているのかが画面のどこにも出て
   * いなかった（次の一手は「新しい上位領域を選んでください」と言うだけ）。
   */
  targetWithParent: (target: string, parent: string): string => `${target} → 上位領域: ${parent}`,
  /** まだ移し先を選んでいないときの「親」の欄（§C.4 の例そのまま）。 */
  parentUnset: '?',
  /** 最上位化（所属を外す）を選んだときの「親」の欄。 */
  parentDetached: '最上位（所属なし）',

  // --- 最上位化の確認（増分 5 の手直し B4 / バグ狩り B-1 / E4）------------------
  /**
   * 確認の板の本文。**何が起きるかを言う**（「よろしいですか？」だけにしない）――
   * 削除の確認と同じ作法で、押した結果を見せてから確定する。
   */
  detachConfirmBody:
    '選択した地物はどの上位領域にも所属しなくなります。よろしいですか？',

  // --- 増分 7: N-12 / 洗い直し -------------------------------------------------
  /**
   * **同じ地物をもう一度押したとき**（N-12 / 増分 7 の中身 10）。旧版はここで黙って
   * 対象を外していたので、外れたことに気づかないまま次のクリックが「新しい対象」と
   * して読まれていた。**外さずに、そう言う。**
   */
  samePickNotice: '同じ地物が選択されました。対象は変更していません（解除する場合は［選択を解除］または Esc）。',
  /** 確定の直前に洗い直したら 1 件も残らなかった。 */
  noTargetsLeft: '表示中の年には、所属を変更できる地物が存在しません。',

  // --- 増分 7: 3 択の板（中身 1・2・4・11）--------------------------------------
  /** 板の説明。 */
  optionsHint: '選択した地物の新しい上位領域を決めます。',
  /** 上位領域の 3 択の枠見出し。 */
  parentHeading: '新しい上位領域',
  /**
   * 3 択の 1 つ目。**用語集の 7 操作名を説明文に出す**（N-31 / 設計書 §H.1 / 増分 7 の
   * 中身 11）。ボタンのラベルにはしない ―― 画面の第一表記は平たい言葉で、内部の
   * 分類名は説明として添える。
   */
  parentExisting: '既存の上位領域から選択（割譲・帰属・直轄化）',
  /** 3 択の 2 つ目。 */
  parentCreate: '新しい上位領域を作成（連邦化・自治化）',
  /** 3 択の 3 つ目。 */
  parentNone: '最上位へ（独立）',
  /** 用語集の 7 つ目（解体）の行き先を書いておく。3 択には入らない操作である（B139: 実際の入口の名前で書く）。 */
  parentDismantleNote:
    '解体（集約地物を廃止し、下位領域をすべて最上位に移動する）は、集約地物を選択し、右サイドバー下段「選んだ地物」の「○年で終了する」（その年から）か、右クリックメニューの「すべての年から削除」（すべての年）から行います。',
  /** 既存から選ぶときの木の読み上げ名。 */
  parentExistingPickLabel: '上位領域にする地物',
  /** 地図で選択した上位領域を、一覧を閉じたまま出す行（B592）。 */
  parentPickedOnMap: (target: string): string => `選択中の上位領域: ${target}`,
  /** その行の横の、一覧を開くボタン。画面を閉じて地図へ戻る［選び直す］（`optionsCancel`）と言葉を分ける。 */
  parentOpenList: '一覧から選択',
  /** 木の絞り込み欄。 */
  parentExistingFilterLabel: '名前で絞り込み',
  /** 候補が 1 件も無いとき。 */
  parentExistingEmpty: '選択できる上位領域がありません。',
  /**
   * 行き先の候補のうち、その年に存在しない集約地物（記録はあるが下位領域が居ない）に付ける添え書き（所有者の答え
   * 2026-12-11「地図に居ないことが分かる添え書きを付ける」）。所属変更の候補の木の行と、合体（結合）の置き場の選択肢に出す。
   * 画面の文では「居る／居ない」を使わず「存在する／存在しない」と言う（所有者の裁定 2026-11-03）。
   */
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

  // --- 直轄領の名前（G-4 / FR-37 must）-----------------------------------------
  /** 分け残しの名前欄の見出し。 */
  directDomainHeading: '残りの領域（直轄領）の名前',
  /** 分け残しが増えることの予告（設計書 §E.1 の V7）。 */
  directDomainNotice: (ownerName: string): string =>
    `${FEATURE_NAME_TEXT.quoted(ownerName)}は自身の形を持っているため、下位領域に含めなかった残りの領域が 1 件追加されます。名前はここで変更できます。`,
  /**
   * 行き先がほかの年に持つ直轄領を使い回すときの予告（B219。所有者の答え 2026-11-22: 直轄領を 1 つに保ち、
   * 付けた名前はその年からの改名にする）。
   */
  directDomainReuseNotice: (ownerName: string, directDomainName: string, thisTime: string): string =>
    `${FEATURE_NAME_TEXT.quoted(ownerName)}は自身の形を持っているため、下位領域に含めなかった残りの領域は、ほかの年にも存在する直轄領「${directDomainName}」になります。名前を変更すると、${thisTime}からの改名として記録されます。`,
  /** 所属変更では分け残しが空になることもある（B236）。計算は確定に任せ、名前は先に聞く。 */
  affiliationRemainderNotice: '残りの領域が生じる場合に備え、直轄領の名前を指定できます。',
  affiliationRemainderPreview: (ownerName: string, name: string, reused: boolean): string =>
    `${FEATURE_NAME_TEXT.quoted(ownerName)}は形を持たない集約地物に変更されます。残りの領域が生じる場合は、${reused ? 'ほかの年の直轄領を引き継ぎ、' : '新しい直轄領を作成し、'}名前は「${name}」になります。`,
  /** 確定を試して、残りの領域が生じると分かったとき（B469）。 */
  affiliationRemainderExists: (ownerName: string, name: string, reused: boolean): string =>
    `${FEATURE_NAME_TEXT.quoted(ownerName)}は形を持たない集約地物に変更されます。残りの領域は${reused ? 'ほかの年の直轄領を引き継ぎ' : '新しい直轄領になり'}、名前は「${name}」になります。`,
  /** 確定を試して、確定の年に残りの領域が生じないと分かったとき（B469）。より新しい年に生じる直轄領は記録の行が言う。 */
  affiliationRemainderNone: (ownerName: string, thisTime: string): string =>
    `${FEATURE_NAME_TEXT.quoted(ownerName)}は形を持たない集約地物に変更されます。${thisTime}には、残りの領域は生じません。`,
  /** 分け残しの名前欄の読み上げ名。 */
  directDomainNameLabel: '残りの領域の名前',

  // --- 予告文（設計書 §C.6 / §E.1）---------------------------------------------
  /** 何件をどこへ入れるか（3 択の下に出す）。 */
  previewInto: (count: number, parentName: string): string =>
    `${String(count)} 件をまとめて「${parentName}」の配下に移動します。`,
  /** 新しく作る枝の予告。 */
  previewCreate: (count: number, newName: string): string =>
    `新しい上位領域「${newName}」を作成し、${String(count)} 件をその配下に移動します。`,
  /** 最上位へ（独立）の予告。 */
  previewNone: (count: number): string =>
    `${String(count)} 件をどこにも所属しない状態（最上位）にします。`,
  /** B466：試しの確定で実際に変わる錨を、年ごとに数えた文。 */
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
  previewRecordsStale: '記録または選択内容が変更されました。新しい確認内容を確認してください。',
  previewRecordsUnavailable: '記録の差分を確認できませんでした。確定時に理由を確認します。',
  /** 試しの確定が重なりの解決で止まるとき（B663）。断られる確定（{@link previewRecordsUnavailable}）と分ける。 */
  previewRecordsNeedOverlapResolution:
    'この変更で、ほかの地物と重なる年があります。確定すると、重なりの解決に進みます。記録の差分は、残す地物を選択した後に決まります。',
  /**
   * **移す地物の後の記録にも新しい所属を入れる**（B160）。素性の欄の「（○年の記録にも同じ値を
   * 入れます）」と同じ作法で、年は 2 つまで並べ、それより多ければ件数で言う。`names` は、移す地物ごとに
   * 範囲が違うときだけ渡す（{@link previewCarryStops} も同じ）。
   */
  previewCarryLater: (years: readonly string[], names?: readonly string[]): string =>
    `${names === undefined ? '移動する地物' : recordNameList(names)}の、より新しい記録（${yearList(years)}）でも、同様に変更後の所属を適用します。`,
  /**
   * 引き継ぎが止まる記録（後の記録で所属が別に決まっている・途切れの後に再び現れる、B160）。
   * そこから先は記録どおり。
   */
  previewCarryStops: (years: readonly string[], names?: readonly string[]): string =>
    `${names === undefined ? '' : `${recordNameList(names)}は、`}${yearList(years)}の記録以降は、既存の所属を維持します。`,
  /** 形だけ無い期間を越える引き継ぎを選ばせる見出し（B389）。 */
  absenceCrossingHeading: '存在しない期間の後の所属',
  /** 移す地物が存在しなくなり、再び現れる年の知らせ（B389）。 */
  absenceCrossingLine: (name: string, absentFrom: string, reappearsAt: string, thatTime: string): string =>
    `${absenceGapText(name, absentFrom, reappearsAt)}${thatTime}からの所属を選択してください。`,
  /** 再び現れる年で止める選択（B389。既定）。 */
  absenceCrossingStop: '再び存在する年からは、既存の所属を維持する',
  /** 再び現れた後も新しい所属にする選択（B389）。 */
  absenceCrossingCarry: '再び存在する年からも、新しい所属にする',
  /** 新しく作る上位領域が、後の年に下位領域を全部失って終わる（B160）。 */
  previewCreatedEnds: (year: string): string =>
    `新しく作成する上位領域は、下位領域がなくなる${year}で終了します。`,
  /**
   * その年に存在しない集約地物を行き先（新しく作る上位領域の置き場も）に選んだときの予告。確定すると下位領域を得るので、
   * その年から存在する。合体（結合）のダイアログも同じ文を出す。
   */
  previewAbsentDestination: (name: string, thisTime: string): string =>
    `${FEATURE_NAME_TEXT.quoted(name)}は下位領域を持たないため、${thisTime}は存在しません。確定すると、${thisTime}から存在するようになります。`,
  /** 存在しない集約地物が、確定の年より新しい年から存在するようになる（B469）。 */
  previewExistsLater: (name: string, year: string): string =>
    `${FEATURE_NAME_TEXT.quoted(name)}は、確定すると、${year}から存在するようになります。`,
  /** この年に終わるはずだった集約地物が、確定すると続けて存在する（B469）。 */
  previewExistsOn: (name: string, year: string): string =>
    `${FEATURE_NAME_TEXT.quoted(name)}は、確定すると、${year}以降も存在し続けます。`,
  /** 確定で存在するようになった集約地物が、後の年に再び存在しなくなる（B469）。 */
  previewExistsUntil: (name: string, year: string): string =>
    `${FEATURE_NAME_TEXT.quoted(name)}は、${year}から再び存在しなくなります。`,
  /** 新しく作る上位領域が、途中だけ下位領域を持たない（B469）。 */
  previewCreatedGap: (from: string, to: string): string =>
    `新しく作成する上位領域は、下位領域がなくなる${from}から存在しなくなり、${to}から再び存在します。`,
  /** 移動先が、確定の年より新しい記録で末端地物から集約地物に変わる（B469）。 */
  previewLaterAggregate: (name: string, years: readonly string[]): string =>
    `${FEATURE_NAME_TEXT.quoted(name)}は、より新しい記録（${yearList(years)}）で、形を持たない集約地物に変更されます。`,
  /** 取り消しの一言（どの枝でも最後に出す）。 */
  previewUndo: '元に戻す場合は Ctrl+Z を 1 回押してください。',
  /** 下位領域を全て失って、その年から存在しなくなる集約地物（解体の主経路。反証 2-4）。記録は切らない。 */
  previewAutoRemoved: (names: string, thisTime: string): string =>
    `「${names}」は下位領域をすべて失うため、${thisTime}から存在しなくなります。`,
  /** 下位領域を全て失って、どの年にも存在しなくなる集約地物（B576）。存続期間の編集の確認と同じ文。 */
  previewNowhere: (names: string, recordRemoved: boolean): string =>
    `${(recordRemoved ? PROPERTY_STRINGS.endHereImpactCascadedWhole : PROPERTY_STRINGS.endHereImpactCascadedRecordKept)(names)}。`,
  /** 下位領域を全て失って、より古いどの年にも存在しなくなり、`year` 年から始まる集約地物（B763）。存続期間の編集の確認と同じ文。 */
  previewStartsLater: (names: string, lost: string, year: string, asLeaf: boolean): string =>
    `${PROPERTY_STRINGS.endHereImpactCascadedStartsLater(names, lost, year, asLeaf)}。`,
  /**
   * 自動で消える集約地物が、下位領域が戻る後の年に再び現れる（B229。所有者の答え 2026-11-22「下位領域が
   * 戻る年に、消えた上位領域も戻す」）。年ごとに 1 文。
   */
  previewEmptiedReturns: (names: string, year: string): string =>
    `存在しなくなる「${names}」は、${year}から再び存在します。`,
  /**
   * 確定の年には消えず、後の年に下位領域を全て失って自動で消える集約地物（B242）。確定の年の「自動で消えます」と
   * 同じ言い方で、消える年を言う。年ごとに 1 文。
   */
  previewEmptiedLater: (names: string, year: string): string =>
    `「${names}」は下位領域をすべて失うため、${year}から存在しなくなります。`,
  /** 一度戻った集約地物が、後の年にまた下位領域を全て失って自動で消える（B339）。年ごとに 1 文。 */
  previewEmptiedAgain: (names: string, year: string): string =>
    `「${names}」は再び下位領域をすべて失うため、${year}から存在しなくなります。`,
  /** 直轄領が元の上位領域の下を離れるときの予告（B254）。 */
  previewDirectDomainLandLoss: '直轄領を移動するため、元の上位領域の領域が減ります。',
  /** 分け残しが生まれる枝の予告（反証 2-5）。 */
  previewDirectDomain: (ownerName: string, directDomainName: string): string =>
    `${FEATURE_NAME_TEXT.quoted(ownerName)}は形を持たない集約地物に変更され、現在の形は新しい末端地物「${directDomainName}」へ移動します。`,
  /** 行き先のほかの年の直轄領を使い回す枝の予告（B219）。名前を変えないとき。 */
  previewDirectDomainReuse: (ownerName: string, directDomainName: string): string =>
    `${FEATURE_NAME_TEXT.quoted(ownerName)}は形を持たない集約地物に変更され、現在の形はほかの年にも存在する直轄領「${directDomainName}」へ移動します。`,
  /** 行き先のほかの年の直轄領を使い回す枝の予告（B219）。名前を変えるとき。 */
  previewDirectDomainReuseRename: (ownerName: string, directDomainName: string, newName: string, thisTime: string): string =>
    `${FEATURE_NAME_TEXT.quoted(ownerName)}は形を持たない集約地物に変更され、現在の形はほかの年にも存在する直轄領「${directDomainName}」へ移動します。直轄領の名前は、${thisTime}から「${newName}」に変更されます。`,
  /** 断られた理由を板の本文に出す（Fable #6）。 */
  previewIneligible: (parentName: string, reason: string): string =>
    `「${parentName}」は移動先に指定できません: ${reason}`,
  /** 集約地物を移すとき、下位領域が一緒に移ることを言う（FR-48）。 */
  previewMovesWhole: (aggregateName: string, count: number): string =>
    `「${aggregateName}」は、下位領域 ${String(count)} 件ごと移動します。`,
  /**
   * 選んだ地物が、一緒に選んだ地物の下に居るので、それと一緒に移る（`name` は先頭の 1 件、`count` はその数、`aboveName` は
   * 上の地物）。
   */
  previewMovesAlong: (name: string, count: number, aboveName: string): string =>
    `「${name}」${count > 1 ? `ほか ${String(count - 1)} 件` : ''}は、同時に選択した「${aboveName}」の下位領域のため、「${aboveName}」と一緒に移動します。`,
  /** 洗い直しで外したもの（その年に居ない）。 */
  previewDroppedMissing: (count: number): string =>
    `${String(count)} 件は、表示中の年に存在しないため対象から除外しました。`,
  /** 洗い直しで外したもの（点情報・線情報）。 */
  previewDroppedNotArea: (count: number): string =>
    `${String(count)} 件は、上位領域を持たない点情報・線情報のため対象から除外しました。`,
  /** 洗い直しで外したもの（空の集約地物）。 */
  previewDroppedEmpty: (count: number): string =>
    `${String(count)} 件は、下位領域を 1 つも持たない集約地物のため対象から除外しました。`,
  /** 板の見出しに件数を出す（Fable #16: 何件を相手にしているのかが題で読める）。 */
  /** 帯の対象欄で複数を名乗る（反証 2-2）。 */
  targetWithRest: (head: string, rest: number): string => `${head} ほか ${String(rest)} 件`,
  optionsTitleWithCount: (count: number): string => `所属を変更（対象 ${String(count)} 件）`,
  /** 板の確定ボタン。確定欄の語と揃える。 */
  optionsConfirm: '所属を変更',
  /** 板の取りやめ。**「キャンセル」ではない** ―― 選んだ地物は保ったまま板だけ閉じる。 */
  optionsCancel: '選び直す',

  // --- 進行表示（中身 9）--------------------------------------------------------
  /** 確定に時間がかかるあいだ出す文。 */
  committing: '所属を変更しています…',
} as const;

/**
 * 所属変更の段数（設計書 §C.4 の「手順 n/m」の m）。
 * 1 = 所属を変える地物を選ぶ / 2 = 新しい上位領域を選ぶ / 3 = 確定する。
 */
export const REPARENT_STEP_COUNT = 3;

/** 所属を変える板の部品の中の文（`ParentTreePicker.tsx` / `ReparentOptionsDialog.tsx`）。 */
export const REPARENT_TEXT = {
  collapseAriaLabel: '折りたたむ',
  expandAriaLabel: '展開する',
  /** 新しい上位領域の名前がまだ空のとき、予告の文に入れる言葉。 */
  newNameMissing: '（名前未入力）',
  newAggregateWithoutName: '新しい上位領域',
  /** 名前を並べるときの区切り。 */
  nameSeparator: '・',
} as const;
