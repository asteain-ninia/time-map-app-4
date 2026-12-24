// U28 — 所属変更 (reparent / affiliation-change) UI strings (FR-46〜FR-49 / FR-92).
//
// All user-facing strings for the reparent controller live here so the UI layer never
// embeds bare literals in JSX (教訓 5.19) and the copy is a single source.

// 地物の名前を文へ差し込む形（名前が空ならカギ括弧を付けずに「名前のない地物」。B142）。
import { FEATURE_NAME_TEXT } from '../strings';

/** 年を 2 つまで並べ、それより多ければ「ほか n 件」（素性の欄の引き継ぎの予告と同じ作法）。 */
function yearList(years: readonly string[]): string {
  if (years.length <= 2) return years.join('・');
  return `${years.slice(0, 2).join('・')}ほか ${String(years.length - 2)} 件`;
}

export const REPARENT_STRINGS = {
  /** Guide before a target is chosen (the first click). */
  guidePickTarget: '所属を変更する地物をクリックで選択してください。',
  /** Guide once a target is chosen (pick the new上位領域). */
  guidePickParent: '新しい上位領域とする地物をクリックで選択してください。',
  /** Confirm button label. */
  confirm: '所属変更を確定',
  /** Confirm-detach (最上位化 / make-top-level, parentNone) button label (FR-46 独立). */
  confirmNone: '最上位へ (所属を外す)',
  /** Clear-selection button label。「クリア」は §H.1 に無い語（増分 5 の手直し E2）。 */
  clear: '選択を外す',
  /**
   * Cancel button label。確定欄（176px）の語は **5 道具とも「やめる」**に揃える
   * （増分 5 の手直し E2。`ui/add/strings.ts` の `ADD_STRINGS.cancel` が先例）。
   */
  cancel: 'やめる',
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
  targetWithParent: (target: string, parent: string): string => `${target} → 親: ${parent}`,
  /** まだ移し先を選んでいないときの「親」の欄（§C.4 の例そのまま）。 */
  parentUnset: '?',
  /** 最上位化（所属を外す）を選んだときの「親」の欄。 */
  parentDetached: '最上位（所属なし）',

  // --- 最上位化の確認（増分 5 の手直し B4 / バグ狩り B-1 / E4）------------------
  /** 確認の板の見出し。 */
  detachConfirmTitle: '所属を外しますか？',
  /**
   * 確認の板の本文。**何が起きるかを言う**（「よろしいですか？」だけにしない）――
   * 削除の確認と同じ作法で、押した結果を見せてから確定する。
   */
  detachConfirmBody:
    'この地物はどこにも所属しなくなります（上位領域が無くなります）。よろしいですか？',
  /** 確認の板の「はい」。何をするかを言い切る（「OK」にしない）。 */
  detachConfirmYes: '最上位へ移す',
  /** 確認の板の「いいえ」。確定欄の語と揃える。 */
  detachConfirmNo: 'やめる',

  // --- 増分 7: N-12 / 洗い直し -------------------------------------------------
  /**
   * **同じ地物をもう一度押したとき**（N-12 / 増分 7 の中身 10）。旧版はここで黙って
   * 対象を外していたので、外れたことに気づかないまま次のクリックが「新しい対象」と
   * して読まれていた。**外さずに、そう言う。**
   */
  samePickNotice: '同じ地物です。対象はそのままにしました（外すときは［選択を外す］か Esc）。',
  /** 確定の直前に洗い直したら 1 件も残らなかった。 */
  noTargetsLeft: 'いまの年に、所属を変えられる地物がありません。',

  // --- 増分 7: 3 択の板（中身 1・2・4・11）--------------------------------------
  /** 板の見出し。 */
  optionsTitle: '所属の変え方を選ぶ',
  /** 板の説明（見出しの下）。 */
  optionsHint: '選んだ地物を、どこの下に入れるかを決めます。',
  /** 上位領域の 3 択の枠見出し。 */
  parentHeading: '新しい上位領域',
  /**
   * 3 択の 1 つ目。**用語集の 7 操作名を説明文に出す**（N-31 / 設計書 §H.1 / 増分 7 の
   * 中身 11）。ボタンのラベルにはしない ―― 画面の第一表記は平たい言葉で、内部の
   * 分類名は説明として添える。
   */
  parentExisting: '既存の上位領域から選ぶ（割譲・帰属・直轄化）',
  /** 3 択の 2 つ目。 */
  parentCreate: '新しい上位領域を作る（連邦化・自治化）',
  /** 3 択の 3 つ目。 */
  parentNone: '最上位へ（独立）',
  /** 用語集の 7 つ目（解体）の行き先を書いておく。3 択には入らない操作である（B139: 実際の入口の名前で書く）。 */
  parentDismantleNote:
    '解体（集約地物をやめて下位領域を全部最上位にする）は、集約地物を選び、右の欄「選んだ地物」の「○年に終わったことにする」（その年から）か、右クリックの「全部の年から消す」（すべての年）から行います。',
  /** 既存から選ぶときの木の読み上げ名。 */
  parentExistingPickLabel: '上位領域にする地物',
  /** 木の絞り込み欄。 */
  parentExistingFilterLabel: '名前で絞り込む',
  /** 候補が 1 件も無いとき。 */
  parentExistingEmpty: '選べる上位領域がありません。',
  /**
   * 行き先の候補のうち、その年に存在しない集約地物（記録はあるが下位領域が居ない）に付ける添え書き（所有者の答え
   * 2026-12-11「地図に居ないことが分かる添え書きを付ける」）。所属変更の候補の木の行と、合体（結合）の置き場の選択肢に出す。
   * 画面の文では「居る／居ない」を使わず「存在する／存在しない」と言う（所有者の裁定 2026-11-03）。
   */
  absentDestinationNote: 'この年は存在しません',
  /** 新しく作るときの名前欄。 */
  parentCreateNameLabel: '新しい上位領域の名前',
  /** 新しく作るときの種別欄（FR-40。表示専用のラベル）。 */
  parentCreateKindLabel: '種別（例: 連邦）',
  /** 新しく作るものを、さらにどこへ置くか。 */
  parentCreateTerminalHeading: '作った上位領域の置き場所',
  /** 新しく作るものを最上位に置く（連邦化のルート）。 */
  parentCreateTerminalTop: '最上位に置く',
  /** 新しく作るものを既存の上位領域の下に置く（自治化・帰属）。 */
  parentCreateTerminalUnder: '既存の上位領域の下に置く',

  // --- 直轄領の名前（G-4 / FR-37 must）-----------------------------------------
  /** 分け残しの名前欄の見出し。 */
  directDomainHeading: '分け残し（直轄領）の名前',
  /** 分け残しが増えることの予告（設計書 §E.1 の V7）。 */
  directDomainNotice: (ownerName: string): string =>
    `${FEATURE_NAME_TEXT.quoted(ownerName)}は自分の形を持っているので、子に分けなかった残りの領域が 1 件増えます。名前は今なら変えられます。`,
  /**
   * 行き先がほかの年に持つ直轄領を使い回すときの予告（B219。所有者の答え 2026-11-22: 直轄領を 1 つに保ち、
   * 付けた名前はその年からの改名にする）。
   */
  directDomainReuseNotice: (ownerName: string, directDomainName: string): string =>
    `${FEATURE_NAME_TEXT.quoted(ownerName)}は自分の形を持っているので、子に分けなかった残りの領域は、ほかの年にもある直轄領「${directDomainName}」になります。名前を変えると、この年からの改名として記録します。`,
  /** 所属変更では分け残しが空になることもある（B236）。計算は確定に任せ、名前は先に聞く。 */
  affiliationRemainderNotice: '分け残しができる場合に備え、直轄領の名前を指定できます。',
  affiliationRemainderPreview: (ownerName: string, name: string, reused: boolean): string =>
    `${FEATURE_NAME_TEXT.quoted(ownerName)}は形を持たない集約地物に変わります。分け残しができる場合は、${reused ? 'ほかの年の直轄領を使い、' : '新しい直轄領を作り、'}名前は「${name}」になります。`,
  /** 分け残しの名前欄の読み上げ名。 */
  directDomainNameLabel: '分け残しの名前',

  // --- 予告文（設計書 §C.6 / §E.1）---------------------------------------------
  /** 何件をどこへ入れるか（3 択の下に出す）。 */
  previewInto: (count: number, parentName: string): string =>
    `${String(count)} 件をまとめて「${parentName}」の下に入れます。`,
  /** 新しく作る枝の予告。 */
  previewCreate: (count: number, newName: string): string =>
    `新しい上位領域「${newName}」を作り、${String(count)} 件をその下に入れます。`,
  /** 最上位へ（独立）の予告。 */
  previewNone: (count: number): string =>
    `${String(count)} 件をどこにも所属しない状態（最上位）にします。`,
  /**
   * どの年に記録が増えるか（V6 の確認の文）。**実際の増え方に合わせる**（反証 2-3 /
   * Fable #2）。旧版は枝によらず「元の上位領域と、移す地物の両方に増えます」と
   * 言い切っていたが、実際は
   *   - 移す地物の歴史の錨に記録が増える（下位領域も自分の歴史の錨を持つ。開くときに揃える。B58）、
   *   - 元の上位領域にも記録が増える（子が減った姿）、
   *   - 新しい上位領域を作る枝では **作った上位領域**にも 1 本目の記録が生まれる、
   *   - 作った上位領域を既存の地物の下に置くなら、その置き場にも記録が増える（B485）、
   * で、枝と相手によって増える場所が違う。文を分けて、起きることだけを言う。
   */
  //
  // **元の上位領域を持たない対象だけなら「元の上位領域」を言わない**（増分 7 の手直し 2 回目 /
  // バグ狩り 2-5）。最上位の国を連邦化する（よくある操作）たびに、増えない場所を 1 句
  // 言っていた。`withOrigin` は「対象のうち元の上位領域を持つものが 1 件以上あるか」。
  previewAnchorsInto: (year: string, withOrigin: boolean): string =>
    withOrigin
      ? `${year}の記録が、移す地物・元の上位領域・行き先の上位領域に増えます。`
      : `${year}の記録が、移す地物・行き先の上位領域に増えます。`,
  /**
   * 新しく作る枝の記録の行。既存の地物を置き場に選んだときは、その置き場の下位領域の一覧に
   * 新しく作る上位領域が入るので、置き場のその年の記録も増える（B485）。置き場は名前で言う
   * （形を持つ面を選んだときは、まだ上位領域ではないため）。
   */
  previewAnchorsCreate: (year: string, withOrigin: boolean, placementName?: string | null): string => {
    const placement =
      placementName === undefined || placementName === null ? null : `置き場の「${placementName}」`;
    if (placement === null) {
      return withOrigin
        ? `${year}の記録が、移す地物・元の上位領域に増え、新しく作る上位領域には 1 本目の記録が生まれます。`
        : `${year}の記録が移す地物に増え、新しく作る上位領域には 1 本目の記録が生まれます。`;
    }
    return withOrigin
      ? `${year}の記録が、移す地物・元の上位領域・${placement}に増え、新しく作る上位領域には 1 本目の記録が生まれます。`
      : `${year}の記録が移す地物と${placement}に増え、新しく作る上位領域には 1 本目の記録が生まれます。`;
  },
  previewAnchorsNone: (year: string, withOrigin: boolean): string =>
    withOrigin
      ? `${year}の記録が、移す地物・元の上位領域に増えます。`
      : `${year}の記録が、移す地物に増えます。`,
  /**
   * **移す地物の後の記録にも新しい所属を入れる**（B160）。素性の欄の「（○年の記録にも同じ値を
   * 入れます）」と同じ作法で、年は 2 つまで並べ、それより多ければ件数で言う。
   */
  previewCarryLater: (years: readonly string[]): string =>
    `移す地物の後の記録（${yearList(years)}）でも、所属を同じように変えます。`,
  /**
   * 引き継ぎが止まる記録（後の記録で所属が別に決まっている・途切れの後に再び現れる、B160）。
   * そこから先は記録どおり。
   */
  previewCarryStops: (years: readonly string[]): string =>
    `${yearList(years)}の記録から先は、記録にある所属のままにします。`,
  /** 形だけ無い期間を越える引き継ぎを選ばせる見出し（B389）。 */
  absenceCrossingHeading: '存在しない期間の後の所属',
  /** 移す地物が存在しなくなり、再び現れる年の知らせ（B389）。 */
  absenceCrossingLine: (name: string, absentFrom: string, reappearsAt: string): string =>
    `${FEATURE_NAME_TEXT.quoted(name)}は${absentFrom}から存在しなくなり、${reappearsAt}に再び現れます。再び現れた後の所属を選んでください。`,
  /** 再び現れる年で止める選択（B389。既定）。 */
  absenceCrossingStop: '再び現れた後は、記録にある所属のままにする',
  /** 再び現れた後も新しい所属にする選択（B389）。 */
  absenceCrossingCarry: '再び現れた後も、新しい所属にする',
  /** 新しく作る上位領域が、後の年に下位領域を全部失って終わる（B160）。 */
  previewCreatedEnds: (year: string): string =>
    `新しく作る上位領域は、下位領域がなくなる${year}に終わります。`,
  /**
   * その年に存在しない集約地物を行き先（新しく作る上位領域の置き場も）に選んだときの予告。確定すると下位領域を得るので、
   * その年から存在する。合体（結合）のダイアログも同じ文を出す。
   */
  previewAbsentDestination: (name: string): string =>
    `${FEATURE_NAME_TEXT.quoted(name)}は下位領域を持たないので、この年は存在しません。確定すると、この年から存在します。`,
  /** 取り消しの一言（どの枝でも最後に出す）。 */
  previewUndo: '取り消しは Ctrl+Z 1 回です。',
  /** 子を全部失って自動で消える集約地物（解体の主経路。反証 2-4）。 */
  previewAutoRemoved: (names: string): string =>
    `「${names}」は下位領域を全て失うので、この年から自動で消えます。`,
  /**
   * もともと下位領域を持たない集約地物（壊れた記録）は、所属変更の確定で一緒に消える。「下位領域を全て失う」
   * のではないので、文を分ける（B229 の審査）。
   */
  previewAlreadyEmptyRemoved: (names: string): string =>
    `「${names}」は下位領域を持たないので、この年から自動で消えます。`,
  /**
   * 自動で消える集約地物が、下位領域が戻る後の年に再び現れる（B229。所有者の答え 2026-11-22「下位領域が
   * 戻る年に、消えた上位領域も戻す」）。年ごとに 1 文。
   */
  previewEmptiedReturns: (names: string, year: string): string =>
    `自動で消える「${names}」は、${year}から再び現れます。`,
  /**
   * 確定の年には消えず、後の年に下位領域を全て失って自動で消える集約地物（B242）。確定の年の「自動で消えます」と
   * 同じ言い方で、消える年を言う。年ごとに 1 文。
   */
  previewEmptiedLater: (names: string, year: string): string =>
    `「${names}」は下位領域を全て失うので、${year}から自動で消えます。`,
  /** 一度戻った集約地物が、後の年にまた下位領域を全て失って自動で消える（B339）。年ごとに 1 文。 */
  previewEmptiedAgain: (names: string, year: string): string =>
    `「${names}」は再び下位領域を全て失うので、${year}から自動で消えます。`,
  /** 直轄領が元の上位領域の下を離れるときの予告（B254）。 */
  previewDirectDomainLandLoss: '直轄領を移すため、元の上位領域の土地が減ります。',
  /** 分け残しが生まれる枝の予告（反証 2-5）。 */
  previewDirectDomain: (ownerName: string, directDomainName: string): string =>
    `${FEATURE_NAME_TEXT.quoted(ownerName)}は形を持たない集約地物に変わり、いまの形は新しい末端「${directDomainName}」へ移ります。`,
  /** 行き先のほかの年の直轄領を使い回す枝の予告（B219）。名前を変えないとき。 */
  previewDirectDomainReuse: (ownerName: string, directDomainName: string): string =>
    `${FEATURE_NAME_TEXT.quoted(ownerName)}は形を持たない集約地物に変わり、いまの形はほかの年にもある直轄領「${directDomainName}」へ移ります。`,
  /** 行き先のほかの年の直轄領を使い回す枝の予告（B219）。名前を変えるとき。 */
  previewDirectDomainReuseRename: (ownerName: string, directDomainName: string, newName: string): string =>
    `${FEATURE_NAME_TEXT.quoted(ownerName)}は形を持たない集約地物に変わり、いまの形はほかの年にもある直轄領「${directDomainName}」へ移ります。直轄領の名前は、この年から「${newName}」に変わります。`,
  /** 断られた理由を板の本文に出す（Fable #6）。 */
  previewIneligible: (parentName: string, reason: string): string =>
    `「${parentName}」は行き先にできません: ${reason}`,
  /** 集約地物を移すとき、下位領域が一緒に移ることを言う（FR-48）。 */
  previewMovesWhole: (aggregateName: string, count: number): string =>
    `「${aggregateName}」は、下位領域 ${String(count)} 件ごと移ります。`,
  /**
   * 選んだ地物が、一緒に選んだ地物の下に居るので、それと一緒に移る（`name` は先頭の 1 件、`count` はその数、`aboveName` は
   * 上の地物）。
   */
  previewMovesAlong: (name: string, count: number, aboveName: string): string =>
    `「${name}」${count > 1 ? `ほか ${String(count - 1)} 件` : ''}は、一緒に選んだ「${aboveName}」の下位領域なので、「${aboveName}」と一緒に移ります。`,
  /** 洗い直しで外したもの（その年に居ない）。 */
  previewDroppedMissing: (count: number): string =>
    `${String(count)} 件は、いまの年に存在しないので対象から外しました。`,
  /** 洗い直しで外したもの（空の集約地物）。 */
  previewDroppedEmpty: (count: number): string =>
    `${String(count)} 件は、下位領域を 1 つも持たない集約地物なので対象から外しました。`,
  /** 板の見出しに件数を出す（Fable #16: 何件を相手にしているのかが題で読める）。 */
  /** 帯の対象欄で複数を名乗る（反証 2-2）。 */
  targetWithRest: (head: string, rest: number): string => `${head} ほか ${String(rest)} 件`,
  optionsTitleWithCount: (count: number): string => `所属を変える（対象 ${String(count)} 件）`,
  /** 板の確定ボタン。確定欄の語と揃える。 */
  optionsConfirm: '所属を変える',
  /** 板の取りやめ。**「やめる」ではない** ―― 選んだ地物は保ったまま板だけ閉じる。 */
  optionsCancel: '選び直す',

  // --- 進行表示（中身 9）--------------------------------------------------------
  /** 確定に時間がかかるあいだ出す文。 */
  committing: '所属を変えています…',
} as const;

/**
 * 所属変更の段数（設計書 §C.4 の「手順 n/m」の m）。
 * 1 = 所属を変える地物を選ぶ / 2 = 新しい上位領域を選ぶ / 3 = 確定する。
 */
export const REPARENT_STEP_COUNT = 3;

/** 所属を変える板の部品の中の文（`ParentTreePicker.tsx` / `ReparentOptionsDialog.tsx`）。 */
export const REPARENT_TEXT = {
  collapseAriaLabel: '畳む',
  expandAriaLabel: '開く',
  /** 新しい上位領域の名前がまだ空のとき、予告の文に入れる言葉。 */
  newNameMissing: '（名前未入力）',
  /** 名前を並べるときの区切り。 */
  nameSeparator: '・',
} as const;
