// UI layer (U32 / property panel): Japanese UI strings (NFR 5.7 日本語 UI).
//
// All user-facing text for the property panel lives here in ONE place so the
// selection-display mapping (selection-display.ts) and the components reference
// the same constants — a case's message and its display condition stay
// one-to-one (受け入れ基準 1, 教訓 5.29). Stringly-duplicated copies would let a
// branch drift; the single table prevents it.

import { POINT_APPEARANCE_STRINGS } from './point-appearance-strings';
import { FEATURE_KIND, type FeatureKind, MAX_DETAIL_DOCUMENT_LENGTH } from '../../domain/feature';
// 鍵のラベルは `shell/strings.ts` が唯一の置き場（`shell/strings.ts` は何も import
// しないので循環しない）。下の {@link PROPERTY_STRINGS.viewOnlyNotice} が案内する
// ボタンの文字と、実際にボタンへ出る文字を**同じ 1 本から取る**（教訓 5.29）。
import { LOCK_LABELS } from '../shell/strings';
// 地物の名前を文へ差し込む形（名前が空ならカギ括弧を付けずに「名前のない地物」。B142）。
import { FEATURE_NAME_TEXT } from '../strings';

/** 「集約地物「北州」」。名前が空なら「名前のない集約地物」（B142）。 */
function aggregateName(name: string): string {
  return name.trim() === '' ? FEATURE_NAME_TEXT.unnamedAggregate : `集約地物「${name}」`;
}

export const PROPERTY_STRINGS = {
  // --- 増分 4: 親（上位領域）欄と、線の長さ（`docs/実装済み.md` の B27 / G-1 / G-3）---------
  /** 親（所属）の欄名。用語は設計書 §H.1 の「上位領域」に合わせる。 */
  parentLabel: '上位領域',
  /** 上位領域が無い（最上位）ときの表示。追加フォーム・結合・一覧の言い方に揃える（B44。「最上位」）。 */
  parentNone: '最上位',
  /** 親欄の 3 ボタン（設計書 §C.6 の 3 択 ＝ FR-46 must の入口）。 */
  parentPickLabel: '別の上位領域を選択',
  parentCreateLabel: '新規作成',
  parentClearLabel: '最上位へ',
  /**
   * 3 ボタンを押せない理由（§H.5 の作法: 押せない部品には理由を添える）。
   * **押せるのに動かない部品を作らない** ―― 所属を変えるのは「押した瞬間に手順へ
   * 入る」操作なので、手順の配線が揃っていないホストでは押せなくして理由を添える。
   */
  parentDisabledReason: 'この画面からは所属を変更できません。',
  /** 線情報の長さ（G-1 / FR-19 must。面積と対になる読み取り専用の行）。 */
  lengthLabel: '長さ',
  lengthUnit: 'km',
  // -- selection-display cases (FR-83) ---------------------------------------
  /** 空選択: nothing is selected. */
  emptySelection: '地物が選択されていません。',
  /** 複数検出: vertex selection spans multiple features. */
  multipleFeatures: '複数の地物が選択されています。1件ずつ選択して編集してください。',
  /** 所有者不明: the selected vertices' owner cannot be resolved. */
  unknownOwner: '選択した頂点がどの地物のものか特定できません。',
  /** 表示対象地物が解決できたがデータに存在しない (stale reference). */
  featureMissing: '選択された地物が見つかりません。',

  // -- basic info form (FR-97) -----------------------------------------------
  basicInfoTitle: '基本情報',
  nameLabel: '名前',
  /**
   * FR-40 の種別ラベル（「州」「都市」など利用者が自由に付ける表示用の文字列）。
   * 地物種別（点情報/線情報/末端地物/集約地物）とは**別物**なので、ラベルもそれと
   * 混ざらない言い方にする。
   */
  kindLabelLabel: '種別',
  kindLabelPlaceholder: '例: 州・都市（空欄可）',
  /**
   * FR-98 の参照名（本アプリの外にある資料を指す名前 1 件）。本アプリは名前を持つだけで、
   * 資料を開きも辿りもしない。
   */
  referenceNameLabel: '参照名',
  referenceNamePlaceholder: '例: 外部資料の題名（空欄可）',
  /** 詳細表示のパネルで、参照名が付いていないときに値の欄へ出す語。 */
  referenceNameNone: '（なし）',
  /** 本物の存続期間（錨の並びが正本, U-23）の行見出し。 */
  existenceLabel: '存続期間',
  /** 存続期間の「終わりが決まっていない」側の言い方。 */
  existenceOpenEnd: '継続中',
  /** 存続期間に穴があるときの区切り（「0年 → 2000年、3000年 → 継続中」）。 */
  existenceRunSeparator: '、',
  /** 分割・穴あけ・合体（結合）のつながりを読む行（B731）。無い地物には行ごと出さない。 */
  originLabel: '分割・結合',
  startYearLabel: '開始年',
  endYearLabel: '終了年',
  /** 畳んだ「詳しい属性」。飾りの開始年・終了年をここへ下ろした（裁定 §N-5 の (A)）。 */
  advancedAttributesTitle: '詳細属性',
  advancedAttributesHint:
    'ここの開始年・終了年は表示用の属性であり、編集できません。地物が存在する期間は、上の「存続期間」（歴史の錨）で決まります。',
  /**
   * 面情報の面積 (FR-20). A read-only DERIVED value shown only for leaf (面) features:
   * the km² area of the resolved shape at the edit time, computed by the geodesy
   * unit's shapeAreaKm2 (単一真実源, src/domain/world-ring/recorded-shape.ts). Point / line features
   * have no area and never show this row. 赤道長・扁平率 (FR-109) と形状編集で再計算される。
   */
  areaLabel: '面積',
  /** Area unit — square kilometres (FR-20 / 技術方針 §2.9). */
  areaUnit: 'km²',
  colorSectionTitle: '色情報',
  autoColorLabel: '自動配色を許可',
  fillColorLabel: '塗り色',
  selectedColorLabel: '選択時色',
  borderColorLabel: '境界色',
  /**
   * 「閲覧のみ」のあいだ、保存の列の代わりに出す断り書き。
   *
   * **無くなったボタンを指す文にしない**（増分 5 の手直し E1。旧文は「表示モードです。
   * 編集するには編集モードに切り替えてください。」で、モードの 3 ボタンが鍵 1 個に
   * 置き換わった増分 5 のあとは、**画面に存在しないボタンへの案内**になっていた）。
   * 行き先はアプリバーの鍵ひとつなので、その**ボタンに実際に出る文字**をそのまま埋める。
   */
  viewOnlyNotice: `現在は「閲覧のみ」です。編集するには上部の編集ロックを「${LOCK_LABELS.unlocked}」にしてください。`,

  // -- anchor list / time bar (FR-84 / FR-60) --------------------------------
  anchorSectionTitle: '歴史の錨',
  anchorListEmpty: 'この地物には歴史の錨がありません。',
  openEndLabel: '継続中',
  editTargetBadge: '編集対象',
  /** 錨表の見出しに出す本数。 */
  anchorCount: (count: number): string => `${count.toLocaleString('ja-JP')} 本`,
  /** 既定は現在時刻の前後だけを出しているので、隠れている本数を言って広げる口を出す。 */
  anchorShowAll: (hidden: number): string =>
    `すべて表示（ほか ${hidden.toLocaleString('ja-JP')} 本）`,
  anchorShowNearby: '近くのみ表示',
  /** 終わりが決まっている錨の行に添える。 */
  anchorEndsAt: (end: string): string => `〜${end}`,
  /** 親の名前が引けなかったときの言い方（内部 id は画面に出さない、U-1）。 */
  unknownParentName: '別の地物',
  /**
   * 名前が空の地物の言い方。ドメインの `featureDisplayName` は名前が空のとき
   * **内部 id** を返すので、そのまま出すと確認の本文や見出しに `f-5-4` が出る
   * （U-1 違反）。出口 1 か所でこれに落とす（教訓 5.51）。
   */
  unnamedFeature: FEATURE_NAME_TEXT.unnamedFeature,
  /** 存続期間の欄の断りを、保存の列で言うとき。どちらの欄かを頭に付ける。 */
  intervalFieldError: (title: string, error: string): string => `${title}: ${error}`,
  /** ［保存］で存続期間がどう変わるか（保存の列。押すまでは一覧も時間軸も元のまま）。 */
  saveIntervalEffect: (before: string, after: string): string =>
    `歴史の錨の存続期間を「${before}」から「${after}」に変更します。`,
  /** 存続期間を変えると、名前などを書く年に地物が存在しなくなる（一緒に保存できない）。 */
  intervalLeavesSaveYear: (year: string): string =>
    `この存続期間にすると、${year}にはこの地物が存在しなくなるため、ほかの変更を一緒に保存できません。` +
    'どちらか一方の入力を元の値に戻すと、もう一方を保存できます。',
  /** 名前などの効く歴史の錨と、存続期間の効く歴史の錨が別（一緒に保存できない）。 */
  saveTouchesOtherAnchor: (savedYear: string, anchorYear: string): string =>
    `名前などの変更は${savedYear}に、存続期間の変更は${anchorYear}の錨に適用されるため、同時には保存できません。` +
    'どちらか一方の入力を元の値に戻すと、もう一方を保存できます。',
  /** 開始を見ている年より新しい年へ動かすと、名前などを書く相手が別の歴史の錨になる（一緒に保存できない）。 */
  saveStartPassesYear: (year: string): string =>
    `この開始時点にすると、${year}はこの錨の期間から外れるため、名前などの変更と存続期間の変更を同時には保存できません。` +
    'どちらか一方の入力を元の値に戻すと、もう一方を保存できます。',

  // -- 存続期間編集 (HB3-12, FR-54〜FR-59) ------------------------------------
  /** Title of the 開始 year/month/day input (FR-70 — shared YearMonthDayInput). */
  intervalStartTitle: '開始',
  /** Title of the 終了 year/month/day input (FR-70 — shared YearMonthDayInput). */
  intervalEndTitle: '終了',
  /**
   * Hint under the存続期間 editor: month/day are optional; leaving 未指定 keeps the
   * coarser granularity (年のみ / 年月まで) — 空欄=未指定を明示 (FR-70, 教訓 5.18).
   */
  intervalGranularityHint: '月・日は「未指定」で省略できます（年のみ／年月まで）。',
  /** Clear the end (open-ended / 継続中, U09 setEnd null). */
  intervalClearEndLabel: '継続中にする',
  /**
   * FR-70 (F2): switch an open-ended (継続中) end into concrete date entry. Required
   * before a non-null end TimePoint can be dispatched, so a 継続中 anchor is never
   * silently closed by a save that did not touch it (存続期間データ保護).
   */
  intervalSpecifyEndLabel: '終了を指定',
  /** Delete this anchor (U09 deleteAnchor). */
  intervalDeleteLabel: 'この錨を削除',
  /** 最後の 1 本の錨は消せない（消すと地物がどの年にも居なくなる。INV-5）。 */
  intervalDeleteSoleReason:
    '最後の歴史の錨は削除できません。削除すると、この地物はどの年にも存在しなくなります。すべての年から削除する場合は、右サイドバーの「注意が必要な操作」内にある「この地物をすべての年から削除」を使用してください。',
  /** 存続期間の［保存］で、ほかの集約地物がどの年にも存在しなくなるときの確認（B374）。 */
  intervalSaveTitle: (name: string): string => `${FEATURE_NAME_TEXT.quoted(name)}の存続期間を変更します`,
  intervalSaveConfirm: '保存',
  // 終わりを外す・延ばす前の確認（復活裁定 3・4）。戻らないもの・戻る直轄領・後の記録の
  // 所属との違いがあるときだけ出す。範囲は `anchorDeleteRange`（「○年から△年まで」）。
  unendTitleClear: '終了年を解除して継続中にしますか',
  unendTitleExtend: '存続期間を延長しますか',
  unendConfirmExtend: '存続期間を延長',
  unendCancel: 'キャンセル',
  unendHeadingParent: '元に戻らない上位領域',
  unendHeadingChildren: '元に戻らない下位領域',
  unendHeadingDirectDomain: '元に戻る直轄領',
  unendHeadingLater: 'より新しい記録の所属',
  /** 所属の言い方（「上位領域「○○」の下」／「最上位」）。名前が引けないときは呼び手が id を渡す（仮決定 74）。 */
  unendWhere: (parentName: string | null): string =>
    parentName === null ? '最上位' : `上位領域「${parentName}」の配下`,
  unendParentAbsent: (name: string, range: string): string =>
    `上位領域「${name}」は${range}存在しないため、この期間中は最上位として扱われます`,
  unendChildNotReturning: (name: string, range: string, where: string): string =>
    `下位領域「${name}」は${range}、${where}にあるため、この地物の配下には戻りません`,
  unendDirectDomainReturns: (name: string, range: string): string =>
    `「${name}」は${range}、この地物の直轄領に戻ります`,
  unendLaterAffiliation: (year: string, where: string): string =>
    `${year}以降の記録では、この地物の所属は${where}です。延長した期間の所属を選択してください`,
  unendChoiceHeading: '延長した期間の所属',
  unendChoiceOriginal: (where: string): string => `元の所属のまま延長する（${where}）`,
  unendChoiceLater: (where: string): string => `より新しい記録の所属を前倒しで適用する（${where}）`,
  intervalEditTitle: '存続期間を編集',
  intervalEditFailedPrefix: '存続期間を変更できません: ',
  /** 歴史の錨の削除を断るときの頭（理由の文は存続期間の編集と同じなので、どちらの操作の断りかを頭で言う。B914）。 */
  anchorDeleteFailedPrefix: '歴史の錨を削除できません: ',
  /** 歴史の錨の一覧で Delete を押したとき（B911）。 */
  anchorDeleteKeyHint: '歴史の錨は Delete キーでは削除できません。歴史の錨を選択して、［この錨を削除］を押してください。',

  // -- detail panel (FR-99 / FR-98) ------------------------------------------
  openDetailButton: '詳細表示',
  detailPanelTitlePrefix: '詳細: ',
  /** 作業メモ（FR-98。プレーンテキスト）。内部の欄の名前は detailDocument のまま。 */
  detailDocumentTitle: '作業メモ',
  /** 畳んだ節の見出し（設計書 §C.6 の「▸ 詳細文書（0 字）」の後継）。 */
  detailDocumentTitleWithLength: (length: number): string =>
    `${'作業メモ'}（${length.toLocaleString('ja-JP')} 字）`,
  detailAttributesTitle: '属性',

  // -- 作業メモの編集 (FR-98, サイドバー PropertyPanel) ------------------------
  /** aria-label of the作業メモ textarea. */
  detailDocTextareaLabel: '作業メモ',
  /** Shown when the作業メモ has no content yet. */
  detailDocEmpty: '作業メモはまだありません。',
  /** 作業メモと存続期間に専用の保存ボタンが無いことを言う（N-46 を揃えた結果）。 */
  savedTogetherHint: '名前や見た目と一緒に、下部の［保存］ボタンで確定します。',

  // -- 地物種別 (種別) の日本語表示ラベル (要件定義書 §4) --------------------
  // 詳細パネル等の「種別」行に出るドメイン kind の日本語名。ドメインの
  // kind は enum 生値 (英語: point/line/leaf/aggregate) なので、
  // ユーザー可視表示にはこちらを使う (実機報告「種別: aggregate って何?」の根治)。
  // kind 値そのものは不変・これは表示層の写像のみ。ユーザー編集可能な種別ラベル
  // FR-40 (kindLabel, 例「都市」) とは別物 (混同しない)。
  kindPoint: '点情報',
  kindLine: '線情報',
  kindLeaf: '末端地物',
  kindAggregate: '集約地物',

  // -- decision messages (教訓 5.12) -----------------------------------------
  dismissMessage: '閉じる',
  saveFailedPrefix: '保存に失敗しました: ',
  /**
   * Shown when a property edit is confirmed but no live edit-apply binding is
   * wired yet (the U13/属性編集 apply seam is unassigned new-domain work). The
   * save surfaces this honest error rather than reporting a silent success, so
   * the user is never told an edit landed when it did not (HB-3 Codex P1).
   */
  editNotWired: '現在のバージョンでは、属性の編集を保存できません。',
  /** Enter を押したのに保存できないときの、理由が引けなかった場合の言い方（手直し B11）。 */
  saveUnavailable: '現在は保存できません。上部の編集時刻と編集ロックの状態を確認してください。',
  /** 一覧のその場編集が、素性欄の打ちかけを守るために断る理由（手直し B11 / N-04）。 */
  quickEditDraftPending:
    'この地物には、下段の「選んだ地物」に入力中の内容があります。先に下段で保存するか、キャンセルしてから編集してください。',

  // -- 打ちかけの下書きの扱い (N-04) -----------------------------------------
  /**
   * N-04: 打ちかけの文字が、錨を選ぶ・時間を動かすだけで**警告なく消えていた**。
   * 本設計は時刻を動かす頻度が上がるので被害が比例して増える（実装計画 増分 2 の
   * 中身 7）。捨てる前に必ず聞く。
   */
  draftDiscardTitle: '入力中の内容があります',
  draftDiscardBody: (where: string): string =>
    `${where}に入力中の内容が未保存です。続行すると、この内容は失われます。`,
  /**
   * 押した時点にこの地物が存在しないので、終わらせる操作を走らせないとき。打ちかけの板に答えるまでの間に
   * なくなったときと、自分の年表の終わった後・途切れの中の年で押されたとき（`endHereTargetOf`）。
   */
  endHereGoneWhileAsking: (at: string): string =>
    `${at}にはこの地物が存在しないため、終了処理を中止しました。`,
  draftDiscardKeep: '元の場所に戻る',
  /** 打っていた地物が戻り先の時点に存在しないとき、［元の場所に戻る］を押せなくする理由（バグ狩り 1-5）。 */
  draftDiscardKeepUnavailable:
    '入力していた地物は、入力していた時点には存在しないため、元の場所に戻って入力を続けることはできません。入力中の内容を破棄してください。',
  draftDiscardKeepRecordGone:
    '入力していた地物の記録がなくなったため、元の場所に戻って入力を続けることはできません。入力中の内容を破棄してください。',
  draftDiscardKeepOutsideTimeline:
    '入力していた時点は時間軸の範囲外です。入力中の内容を破棄してください。',
  /** 打ちかけの間にプロジェクトを開き直したとき、［元の場所に戻る］を押せなくする理由（B32）。 */
  draftDiscardKeepProjectLoaded:
    'プロジェクトが切り替わったため、元の場所に戻って入力を続けることはできません。入力中の内容を破棄してください。',
  /** ［元の場所に戻る］を選んでも残せない存続期間の入力があるとき、確認の文に続ける。 */
  draftDiscardIntervalLost: (fields: readonly string[]): string =>
    `歴史の錨が変わったため、［元の場所に戻る］を選んでも、存続期間の${fields.join('と')}に入力した内容は残りません。`,
  draftDiscardDrop: '入力中の内容を破棄',
  /** 打ちかけの発生場所の言い方（地物名＋年）。 */
  draftOrigin: (featureName: string, year: string): string => `${featureName}（${year}）`,

  // --- 増分 7: 削除の 2 経路（設計書 §A.3）------------------------------------
  /**
   * **入口 A**（既定・目立つ位置）。「消す」と言われる操作の実体はたいてい消滅ではなく
   * 終了なので、こちらを存続期間の行の隣に置く（T25 の 30 秒への答え）。
   */
  endHereLabel: (year: string): string => `${year}で終了する`,
  /** 入口 A の説明（押す前に何が起きるかを読めるように）。 */
  endHereHint: (thisTime: string): string =>
    `${thisTime}からこの地物が存在しない状態にします（削除ではありません。Ctrl+Z 1 回で元に戻せます）。`,
  /** 既に終わりが打たれている状態（司令塔の決定 (12)）。いま見ている年はもう終わった後。 */
  endHereState: (year: string): string => `この地物は${year}で終了しています。`,
  /** 終わった後、後の年の錨で再び現れるとき（その年も言う）。 */
  endHereStateReappears: (year: string, reappears: string): string =>
    `この地物は${year}で終了しています（${reappears}の記録から再び存在します）。`,
  /** いま見ている年は居る年で、いま居る区間に終わりが打たれている（GPT #5）。 */
  endHereFuture: (year: string): string => `この地物は${year}で終了します。`,
  /**
   * 選んでいる地物が、いま見ている年には存在しない（B26。2026-11-03 の所有者の裁定）。
   * 地物には「居る／居ない」を使わず「存在しません」と言う（所有者の指摘）。
   */
  absentAtYear: (year: string): string =>
    `${year}にはこの地物は存在しません。存在する年に移動すると、選択したまま編集を続けられます。`,
  /** いま見ている年はまだ始まる前（最初の錨より前）。 */
  notYetState: (year: string): string => `この地物は${year}から始まります。`,
  /**
   * **歴史の錨はあるのに、読み取りで存在しない年**の理由（問 2 の段 Q2-2。自動の消滅は記録せず、表示のたびに読み取る）。
   * 下の `derived…` の文の中に入れる。`no-children` は下位領域が 1 つも存在しない集約地物、`parent-not-aggregate` は
   * 上位領域がその年に集約地物として存在しない直轄領。`upcoming` は、いまは存在していて先の年に存在しなくなるとき。
   * 終了年で終わった年は、上の `endHereState`・`endHereFuture` で言う（終了年の欄は空なので「終わっています」と言わない）。
   */
  derivedAbsenceCause: (cause: 'no-children' | 'parent-not-aggregate', upcoming: boolean): string =>
    cause === 'no-children'
      ? upcoming
        ? '下位領域が存在しなくなるため'
        : '下位領域が存在しないため'
      : upcoming
        ? '直轄領であり、上位領域が集約地物として存在しなくなるため'
        : '直轄領であり、上位領域が集約地物として存在しないため',
  /** 存在していた年より後。`cause` は {@link derivedAbsenceCause} の文。 */
  derivedEndedState: (cause: string, year: string): string => `この地物は、${cause}、${year}から存在しません。`,
  /** 同じく、後の年に再び存在するとき（その年も言う）。 */
  derivedEndedStateReappears: (cause: string, year: string, reappears: string): string =>
    `この地物は、${cause}、${year}から存在しません（${reappears}から再び存在します）。`,
  /** 最初に存在する年より前で、いま見ている年に歴史の錨はある。 */
  derivedNotYetState: (cause: string, year: string): string => `この地物は、${cause}、${year}まで存在しません。`,
  /** 歴史の錨はあるが、どの年にも存在しない。理由が言えない年（歴史の錨の無い年を見ている）は `neverState`。 */
  derivedNeverState: (cause: string): string => `この地物は、${cause}、どの年にも存在しません。`,
  neverState: 'この地物は、どの年にも存在しません。',
  /** いま見ている年は存在する年で、終了年が無いまま、先の年に存在しなくなる。 */
  derivedEndFuture: (cause: string, year: string): string => `この地物は、${cause}、${year}から存在しなくなります。`,
  /** 入口 A が通ったときの結果の文。 */
  endHereDone: (name: string, year: string): string => `${FEATURE_NAME_TEXT.quoted(name)}を${year}で終了しました。`,
  /** 上に続ける文: より新しい年の歴史の錨が残っていて、その年から再び存在する。 */
  endHereDoneReappears: (year: string): string => `${year}から再び存在します。`,
  /**
   * **集約地物を終わらせる前の影響の板**（司令塔の決定 (2)）。子を黙って道連れにしない
   * ことを、押す前に削除と同じ器で見せる。
   */
  endHereImpactTitle: (name: string, year: string): string => `${FEATURE_NAME_TEXT.quoted(name)}を${year}で終了します`,
  endHereImpactLineEnds: (year: string, removesAnchor = false): string =>
    `この地物は${year}から存在しなくなります（${removesAnchor ? '' : '削除ではありません。'}${year}より古い記録は残ります）`,
  endHereImpactPromoted: (count: number, names: string, thisTime: string): string =>
    names === ''
      ? `下位領域 ${String(count)} 件は、${thisTime}から最上位になります`
      : `下位領域 ${String(count)} 件（${names}）は、${thisTime}から最上位になります`,
  /**
   * 歴史の錨の削除・存続期間の保存で最上位になる下位領域（B761）。`range` は `anchorDeleteRange`。もともとその区間の始まりから
   * 下位領域になる地物も数えるので、「○年から最上位になる」とは言わない。
   */
  promotedChildren: (count: number, names: string, range: string): string =>
    `下位領域 ${String(count)} 件（${names}）は、${range}、この地物の下位領域から外れて最上位になります`,
  /** 直轄領は、上位領域が終わった年からふつうの最上位の地物として残る。`returns` は、上位領域が戻って直轄領に戻る年。 */
  endHereImpactDirectDomainStays: (name: string, thisTime: string, returns: string | null): string =>
    `直轄領${FEATURE_NAME_TEXT.quoted(name)}は、${thisTime}から最上位の地物として残ります${returns === null ? '' : `（${returns}から直轄領に戻ります）`}`,
  /** 終わらせる年の歴史の錨が無くなる。変化があれば歴史の錨の一覧と同じ文を添える。 */
  endHereImpactAnchorRemoved: (year: string, changes: string | undefined): string =>
    `${year}の歴史の錨は削除されます${changes === undefined ? '' : `（${changes}）`}`,
  /**
   * より新しい年の歴史の錨は残り、`year` から再び存在する。下位領域が戻って再び存在する年には歴史の錨が無いことがあるので、
   * 歴史の錨の年は言わない。元の所属に戻る子は別に言う（B395）。
   */
  endHereImpactReappears: (year: string): string =>
    `この地物は${year}から再び存在します（より新しい年の歴史の錨は残ります）`,
  endHereImpactChildrenReturn: (count: number, year: string): string =>
    `そのうち下位領域 ${String(count)} 件は${year}から元の所属に戻ります`,
  /** 下位領域を全て失って一緒に終わる集約地物（手直し 3 回目 1-1）。 */
  endHereImpactCascaded: (name: string, year: string): string =>
    `${aggregateName(name)}は下位領域がなくなるため、${year}で終了します`,
  /**
   * 一緒に終わる集約地物が、後の年に下位領域が戻るので再び現れる（バグ狩り hunt6 の F4）。所属変更・結ぶの板の
   * 「自動で消える「○○」は、○年から再び現れます。」（B229）と同じ言い方。
   */
  endHereImpactCascadedReturns: (name: string, year: string): string =>
    `同時に終了する${aggregateName(name)}は、${year}から再び存在します`,
  /** 同じく、戻る年に形を持つ末端地物として現れる（F4 の審査 3）。 */
  endHereImpactCascadedReturnsAsLeaf: (name: string, year: string): string =>
    `同時に終了する${aggregateName(name)}は、${year}から末端地物として再び存在します`,
  /** `lost` 年から存在しなくなり、それより前にも存在しないので、`year` 年から始まる集約地物（B763）。`asLeaf` は、その年に末端地物として現れるか。 */
  endHereImpactCascadedStartsLater: (name: string, lost: string, year: string, asLeaf: boolean): string =>
    `${aggregateName(name)}は下位領域がなくなるため、${lost}からは存在しなくなり、${year}から${asLeaf ? '末端地物として' : ''}始まります`,
  /** 下位領域を全て失ってどの年にも存在しなくなり、記録も一緒に落ちる集約地物（B374）。 */
  endHereImpactCascadedWhole: (name: string): string =>
    `${aggregateName(name)}は下位領域がすべてなくなるため、どの年にも存在しなくなり、記録も同時に削除されます`,
  /** 同じく、直轄領の記録から指されているなど、記録を落とすとほかの地物に影響が出るので記録が残る集約地物（B374）。 */
  endHereImpactCascadedRecordKept: (name: string): string =>
    `${aggregateName(name)}は下位領域がすべてなくなるため、どの年にも存在しなくなります（削除するとほかの地物に影響するため、記録は残ります）`,
  endHereImpactHeadingCascaded: '同時に終了するもの',
  /** 国を終了するとき、下位領域を残すか、同じ年に終わらせるか（B730）。 */
  endChildrenHeading: '下位領域の終了',
  endChildrenKeep: '下位領域は残す',
  endChildrenTogether: '下位領域も同じ年に終わらせる',
  /** 終了年を変えずに上の選択だけを変えるボタン。 */
  endChildrenButton: '下位領域も終了するかを変更',
  /** 上のボタンを押しても、どちらを選んでも同じ結果になるとき。 */
  endChildrenNoDifference: 'この終了年まで存在する下位領域がないため、変更できません',
  endChildrenEnds: (count: number, names: string, year: string, returns: string | null): string =>
    `下位領域 ${String(count)} 件（${names}）は、${year}で終了します${returns === null ? '' : `（${returns}から再び存在します）`}`,
  endChildrenDirectDomainEnds: (name: string, year: string, returns: string | null): string =>
    `直轄領${FEATURE_NAME_TEXT.quoted(name)}は、${year}で終了します${returns === null ? '' : `（${returns}から再び存在します）`}`,
  /** 状態行: 同じ年に終わった下位領域。 */
  endChildrenDone: (count: number): string => `下位領域 ${String(count)} 件も同時に終了しました。`,
  /** 上位領域が 1 枚の面に戻る年に無くなる、利用者が直轄領に付けた名前・色など（B380）。`range` は `anchorDeleteRange`。 */
  directDomainInputsHeading: '直轄領から削除される内容',
  directDomainInputColor: '色',
  directDomainInputsLost: (parentName: string, name: string, range: string, inputs: string): string =>
    `${FEATURE_NAME_TEXT.quoted(parentName)}は${range}末端地物に戻るため、直轄領${FEATURE_NAME_TEXT.quoted(name)}に設定した${inputs}は、その期間の分が削除されます`,
  /** 直轄領がどの年にも存在しなくなり、記録ごと無くなるとき（B762）。 */
  directDomainInputsLostWhole: (name: string, inputs: string): string =>
    `直轄領${FEATURE_NAME_TEXT.quoted(name)}はどの年にも存在しなくなるため、設定した${inputs}も削除されます`,
  /** 同じことを、年によって名前が違う直轄領で言う（B912）。`range` は `anchorDeleteRange`。 */
  directDomainInputsLostWholeNames: (
    names: readonly { readonly name: string; readonly range: string }[],
    inputs: string,
  ): string =>
    `直轄領${names.map(({ name, range }) => `${FEATURE_NAME_TEXT.quoted(name)}（${range}）`).join(PROPERTY_TEXT.nameSeparator)}はどの年にも存在しなくなるため、設定した${inputs}も削除されます`,
  /** 状態行: 存続期間の欄の編集で、下位領域を全て失った集約地物が一緒に終わった（手直し 3 回目）。 */
  /** 状態行: 存続期間を変えた（続く文の頭）。 */
  intervalChanged: '存続期間を変更しました。',
  /**
   * 状態行: 終わらせた上位領域の終わりを外す・後ろへ延ばして、終わらせたときに最上位になった下位領域を
   * 元の所属へ戻した（5 回目の 1-1。「下位領域 n 件は、この年から最上位になります」の対）。
   */
  /**
   * 状態行: 開始年を前へ動かした期間に下位領域が無いので、下位領域ができた最初の年（区間の終わり `to`）の下位領域を
   * 合わせた形を写した末端地物にした（B74。`leafPeriods` の `source` が `following`）。形の直し方まで言う。
   */
  intervalLeafPeriodFollowing: (from: string, to: string): string =>
    `${from}から${to}までは、${to}の下位領域を合わせた形をコピーした末端地物にしました。形は${from}に移動すると編集できます。`,
  /** 同じく、終わりを後ろへ延ばした期間（直前の年の形を写す。`source` が `preceding`）。 */
  intervalLeafPeriodPreceding: (from: string, to: string): string =>
    `${from}から${to}までは、${from}直前の下位領域を合わせた形をコピーした末端地物にしました。形は${from}に移動すると編集できます。`,
  /**
   * 存続期間を直せない理由（`interval-edit.ts` の `intervalRejectionMessage`。前に `intervalEditFailedPrefix` が付く）:
   * 集約地物の歴史の錨が、同じ地物が末端地物として居た年などへ広がり、そこに下位領域が居ない。
   * `from` は下位領域の無い集約地物になる最初の年。
   */
  intervalAggregateWithoutChildren: (from: string, thatTime: string): string =>
    `${from}からの年にはこの地物の下位領域が存在しないため、集約地物の歴史の錨を${thatTime}まで広げられません。下位領域がない年は、末端地物の歴史の錨で表現してください。`,
  /** 延ばした期間の歴史の錨を削除できない理由（B259）。`year` はその歴史の錨の始まりの年で、文に出す操作は `endHereLabel`。 */
  intervalExtendedShapeDiffers: (year: string): string =>
    `この歴史の錨の形は、${year}より古い年の下位領域を合わせた形と異なります。削除すると、この形が失われ、${year}からこの地物は存在しなくなります。形が不要な場合は、${year}に移動して［${year}で終了する］を押してください。`,
  /**
   * 同じく、存続期間を直せない理由: 編集で所属の変わった年に、この地物の上位領域になる地物がこの地物の下（下位領域、
   * またはその下）に居ることになる（B346。`domain/affiliation/interval-parent-cycle.ts`）。`year` はそうなる最初の年、
   * `name` はその年の上位領域の名前。「輪」「循環参照」は用語集（`docs/要件定義書.md` §6）に無いので使わない
   * （結合の `msgMergeParentCycle` と同じ）。
   */
  intervalParentBelowSelf: (year: string, name: string): string =>
    `${year}に、この地物と「${name}」が、互いの下位領域になってしまいます。先に所属変更で、どちらかの所属を変更してください。`,
  /**
   * 存続期間を直さない理由（前に `intervalEditFailedPrefix` を付けない。消しても変わらない `intervalDeleteChangesNothing` と同じ
   * 扱い）: 集約地物の歴史の錨の開始年を後ろへ動かすと、前の年も下位領域が居るので集約地物のままになり、動かした歴史の錨が
   * 直前の歴史の錨と同じ中身になる（問 2 の段 Q2-12a）。`year` は動かした先の年。
   */
  intervalStartChangesNothing: (year: string): string =>
    `開始年を${year}に変更しても、その前の年もこの地物は下位領域を持つため、同じ内容の歴史の錨が増えるだけです。開始年は変更しませんでした。`,
  /**
   * 同じく、存続期間を直せない理由: 編集で、1 枚の面の年の上位領域が下位領域を持つことになり、その年の上位領域を「下位領域
   * ＋ 直轄領」を束ねる集約地物に作り替えられない（問 2 の段 Q2-12a。`domain/affiliation/leaf-parent-settle.ts`）。形が
   * 解けないときと、直轄領だけを上位領域が 1 枚の面の年へ延ばしたとき。`year` は作り替えられない最初の年、`name` はその年の
   * 上位領域の名前。
   */
  intervalParentLeafWithChildren: (year: string, name: string): string =>
    `${year}の「${name}」は単一の面情報のまま下位領域を持つことになり、下位領域と直轄領を束ねる集約地物に変換できません。`,
  intervalRestored: (count: number, names: string, year: string): string =>
    names === ''
      ? `存続期間を変更しました。下位領域 ${String(count)} 件が、${year}からこの上位領域の配下に戻りました。`
      : `存続期間を変更しました。下位領域 ${String(count)} 件（${names}）が、${year}からこの上位領域の配下に戻りました。`,
  /** 状態行: 一緒に終わった集約地物（終わる年ごとに 1 文。終わらせた年と違うことがあるので年を言う。F4 の審査 2）。 */
  endHereDoneCascaded: (names: string, year: string): string =>
    `下位領域がなくなった「${names}」も、${year}で終了しました。`,
  /** 状態行: 一緒に終わった集約地物が、後の年に下位領域が戻るので再び現れる（F4。年ごとに 1 文）。 */
  endHereDoneCascadedReturns: (names: string, year: string): string =>
    `同時に終了した「${names}」は、${year}から再び存在します。`,
  /** 同じく、戻る年に形を持つ末端地物として現れる（F4 の審査 3）。 */
  endHereDoneCascadedReturnsAsLeaf: (names: string, year: string): string =>
    `同時に終了した「${names}」は、${year}から末端地物として再び存在します。`,
  /** 状態行: `lost` 年から存在しなくなり、それより前にも存在しないので、`year` 年から始まる集約地物（B763）。 */
  endHereDoneCascadedStartsLater: (names: string, lost: string, year: string, asLeaf: boolean): string =>
    `下位領域がなくなった「${names}」は、${lost}からは存在しなくなり、${year}から${asLeaf ? '末端地物として' : ''}始まります。`,
  /** 状態行: どの年にも存在しなくなり、記録も一緒に落ちた集約地物（B374）。 */
  endHereDoneCascadedWhole: (names: string): string =>
    `下位領域がすべてなくなった「${names}」は、どの年にも存在しなくなったため、記録も同時に削除しました。`,
  /** 状態行: どの年にも存在しなくなったが、記録は残った集約地物（B374）。 */
  endHereDoneCascadedRecordKept: (names: string): string =>
    `下位領域がすべてなくなった「${names}」は、どの年にも存在しなくなりました（削除するとほかの地物に影響するため、記録は残しました）。`,
  endHereImpactHeadingEnds: '終了するもの',
  endHereImpactHeadingPromoted: '最上位になるもの',
  /**
   * より新しい年にこの地物の下位領域になる地物（B191）。それまで最上位だったもの・別の上位領域の下に居たもの・その年に
   * 始まるもののどれでも正しいように、「最上位のまま」「最上位になる」とは言わない。
   */
  endHereImpactHeadingLaterChildren: '下位領域にならないもの',
  endHereImpactLaterChildren: (year: string, count: number, names: string): string =>
    `${year}からこの地物の下位領域になるはずの ${String(count)} 件（${names}）は、下位領域にならず、最上位の地物として存在します`,
  endHereImpactLaterChildrenReturn: (count: number, year: string): string =>
    `そのうち ${String(count)} 件は、${year}からこの地物の下位領域になります`,
  /** **入口 B** を畳んでおく節の見出し（設計書 §C.6 の「取り返しのつかないこと」）。 */
  dangerZoneTitle: '注意が必要な操作',
  /** 入口 B のボタン。 */
  deleteAllYearsLabel: 'この地物をすべての年から削除',

  // --- 増分 7: 影響ダイアログ（設計書 §A.3 / 中身 6）---------------------------
  impactTitle: (name: string): string => `${FEATURE_NAME_TEXT.quoted(name)}をすべての年から削除します`,
  impactHeadingGone: '同時に削除されるもの',
  /** 共有している頂点は残るので、地物の記録とは別の群で言う（司令塔の決定 (5)）。 */
  impactHeadingVertices: '頂点',
  impactHeadingReferenced: '他からの参照',
  impactHeadingAuto: '自動で削除される地物',
  /**
   * **消したあとの階層に無理が出る**という警告（設計書 §A.3）。裁定 (あ)（掃除して
   * 消す）では **止めない** ―― 起きることを言うだけで、実行できる。
   */
  impactHeadingCaution: '注意事項',
  impactAnchors: (count: number, years: string): string =>
    `この地物の歴史の錨 ${String(count)} 件（${years}）`,
  impactNoOwnAnchors:
    'この地物は独自の歴史の錨を持たず、上位領域の記録に含まれています（錨は 0 件）',
  impactVerticesGone: (count: number): string =>
    `この地物のみが使用していた頂点 ${String(count)} 個も同時に削除されます`,
  impactVerticesAllShared:
    'この地物が使用していた頂点はすべて隣接する地物と共有しているため、参照は残ります',
  impactVerticesAggregate:
    'なし（集約地物は独自の形を持ちません）',
  impactPromoted: (count: number, names: string): string =>
    `下位領域 ${String(count)} 件（${names}）は、この地物の下位領域である年だけ、最上位になります`,
  impactAutoRemoved: (count: number, names: string): string =>
    `${String(count)} 件（${names}）が、下位領域がすべてなくなるため同時に削除されます`,
  impactAutoRemovedNone: 'なし（下位領域がすべてなくなった集約地物は、存在しなくなります）',
  /**
   * 下位領域を失う年にだけ消え、ほかの年の記録は残る集約地物（手直し 3 回目）。残る年が、消える年より古い側だけ・
   * 新しい側だけ・それ以外（両側、または消える年どうしの間）のどれかで言い分ける（B484）。
   */
  impactPartlyRemovedOlderRemains: (count: number, names: string): string =>
    `${String(count)} 件（${names}）は、下位領域がすべてなくなる年から存在しなくなります（それより古い年の記録は残ります）`,
  impactPartlyRemovedNewerRemains: (count: number, names: string): string =>
    `${String(count)} 件（${names}）は、下位領域がすべてなくなる年だけ存在しなくなります（それより新しい年の記録は残ります）`,
  impactPartlyRemovedBothRemain: (count: number, names: string): string =>
    `${String(count)} 件（${names}）は、下位領域がすべてなくなる年だけ存在しなくなります（ほかの年の記録は残ります）`,
  impactNamesWithRest: (names: string, rest: number): string =>
    `${names} ほか ${String(rest)} 件`,
  impactConfirm: '影響を反映して削除',
  impactCancel: 'キャンセル',
  impactUndoNote: '※ Ctrl+Z 1 回で元に戻せます',

  // --- 増分 7: 一括の種別付け（中身 8）----------------------------------------
  bulkKindTitle: (count: number): string => `${String(count)} 件に種別を一括設定`,
  bulkKindHint:
    'チェックを入れた地物すべてに、表示中の年で同じ種別を設定します。Ctrl+Z 1 回で元に戻せます。',
  bulkKindInputLabel: '設定する種別',
  bulkKindEmptyNote: '空欄のまま確定すると、種別を解除します。',
  bulkKindConfirm: '種別を設定',
  bulkKindCancel: 'キャンセル',
  bulkKindCommitting: '種別を設定しています…',
  draftDiscardChangedContext: '確認中に編集状態が変わったため、操作を実行しませんでした。もう一度やり直してください。',
  bulkKindDone: (count: number, kindLabel: string): string =>
    kindLabel === ''
      ? `${String(count)} 件の種別を解除しました。`
      : `${String(count)} 件に種別「${kindLabel}」を設定しました。`,
  bulkKindNoChange: '種別が変更される地物はありませんでした。',

  // --- 増分 7: N-05（錨・輪郭・頂点の削除に確認が無い）を同じ器に載せる（中身 7）----
  // 引数の `at` は「この年」。月日つきの時点なら「1200年7月1日」（`formatThisTime`）。
  anchorDeleteTitle: (start: string): string => `${start}の歴史の錨を削除します`,
  /** `changes` は、その記録にある変化の文（歴史の錨の一覧と同じ書き方）。 */
  anchorDeleteLineRecord: (start: string, changes?: string): string =>
    `${start}から始まる、この地物の状態の記録が 1 件削除されます${changes === undefined ? '' : `（${changes}）`}`,
  anchorDeleteLineFallback: (at: string): string =>
    `${at}からは、1 つ前の記録の状態が継続します（形・名前・種別・上位領域）`,
  /** 1 つ古い記録は 1 枚の面だが、下位領域が居るので、消しても集約地物のまま続くとき（B764）。 */
  anchorDeleteLineStaysAggregate: (at: string): string =>
    `${at}からも下位領域を持つ集約地物のままで、名前・種別・上位領域は 1 つ古い記録の内容になります（土地の外形は下位領域から決まります）`,
  /**
   * 最初の錨を消すとき（バグ狩り 2026-11-08 の 4 回目 1-3）。1 つ前の記録が無いので、次の記録の年まで
   * 存在しなくなる（FR-54: 最初の錨の開始が存在の始まり）。
   */
  anchorDeleteLineFirst: (startsAt: string): string =>
    `最初の記録のため、1 つ前の状態がありません。この地物は${startsAt}から始まり、それより前の年には存在しなくなります（地図・一覧ともに表示されません）`,
  /** 地物を載せている最後の錨を消して、どの年にも存在しなくなるとき（1-3 の GPT の審査 1）。 */
  anchorDeleteLineGone: 'この記録を削除すると、この地物はどの年にも存在しなくなります',
  /** 1 つ前の記録が先に終わっていて、消した年から存在しなくなるとき（1-3）。 */
  anchorDeleteLineGap: (at: string, reappearsAt: string | null): string =>
    reappearsAt === null
      ? `1 つ前の記録は${at}より前に終了しているため、${at}以降、この地物は存在しなくなります`
      : `1 つ前の記録は${at}より前に終了しているため、${at}から、この地物は存在しなくなります（${reappearsAt}の記録から再び存在します）`,
  /**
   * 消す記録の年に、この地物が削除の前から存在せず、削除しても存在する年が変わらないとき（問 2 の段 Q2-2。審査の
   * 止める指摘）。歴史の錨はあるのに存在しない年なら、その理由（`derivedAbsenceCause` の文）も言う。歴史の錨の並び
   * （1 つ前の記録が終わっている・最初の記録）を理由にしない。
   */
  anchorDeleteLineUnchanged: (at: string, cause: string | null): string =>
    cause === null
      ? `この地物は、削除前から${at}には存在しません（この記録を削除しても、存在する年は変わりません）`
      : `この地物は、${cause}、削除前から${at}には存在しません（この記録を削除しても、存在する年は変わりません）`,
  /**
   * 消すと、歴史の錨は続いているのに、消した年からこの地物が存在しなくなるとき（1 つ前の記録の姿では、下位領域が
   * 無い・上位領域が集約地物として無い）。`cause` は `derivedAbsenceCause` の文。
   */
  anchorDeleteLineAbsentByReading: (at: string, cause: string, reappearsAt: string | null): string =>
    reappearsAt === null
      ? `${at}から、${cause}、この地物は存在しなくなります`
      : `${at}から、${cause}、この地物は存在しなくなります（${reappearsAt}から再び存在します）`,
  /** 上のどれにも当たらない変わり方は、存在しなくなる年・存在するようになる年をそのまま言う。 */
  anchorDeleteLineLost: (ranges: string): string => `この記録を削除すると、この地物は${ranges}、存在しなくなります`,
  anchorDeleteLineGained: (ranges: string): string => `この記録を削除すると、この地物は${ranges}、存在するようになります`,
  /** 上の 2 つの文に入れる年の範囲（終わりが無ければ「○年から先」）。 */
  anchorDeleteRange: (from: string, to: string | null): string => (to === null ? `${from}以降` : `${from}から${to}まで`),
  /** 消す記録に終わりが打たれていて、1 つ前の記録がその終わりを引き継ぐとき（B175）。 */
  anchorDeleteLineEndKept: (end: string): string =>
    `この記録の終了年（${end}）は 1 つ前の記録に引き継がれ、${end}で終了する状態は変わりません`,
  /** 消す記録に終わりが打たれていて、消すと終わりの年が変わるとき（1-3）。 */
  anchorDeleteLineEndChanged: (before: string | null, after: string | null): string =>
    after === null
      ? `この記録に設定されていた終了年（${before ?? ''}）も解除され、この地物はその後もずっと継続します`
      : before === null
        ? `この地物は${after}で終了するようになります`
        : `この地物の終了年は、${before}から${after}に変更されます`,
  anchorDeleteConfirm: 'この記録を削除',
  ringDeleteTitle: (kind: string): string => `${kind}を削除します`,
  ringDeleteLineShape: (kind: string): string => `この面から${kind}が 1 つ削除されます`,
  /** **最後の外周を消すと面ごと消える**（設計書 §A.3 が名指しした事前の文）。 */
  ringDeleteLineLastTerritory: (at: string): string =>
    `この面の最後の外周です。削除すると、${at}からこの地物は存在しなくなります`,
  /**
   * 最後の外周を消すが、後の年の記録でこの地物が再び現れるとき（1-8 と同じ形。消すのはその年から次の
   * 記録の前までで、後の記録は消えない）。
   */
  ringDeleteLineLastTerritoryReappears: (at: string, reappearsAt: string): string =>
    `この面の最後の外周です。削除すると、${at}からこの地物は存在しなくなります。ただし、${reappearsAt}の記録から再び存在します（より新しい記録は削除されません）`,
  /** 世界を一周する海岸線の外側の海の削除。 */
  seaDeleteTitle: '海を削除します',
  seaDeleteLineShape: (coastlines: number): string =>
    `海岸線が ${String(coastlines)} 本削除され、海だった範囲がこの面の土地になります`,
  seaDeleteConfirm: 'この海を削除',
  ringDeleteConfirm: 'この穴・飛び地を削除',
  vertexDeleteTitle: (count: number): string => `頂点 ${String(count)} 個を削除します`,
  vertexDeleteLineCount: (count: number): string => `選択中の頂点 ${String(count)} 個が削除されます`,
  /** 頂点が減りすぎると面・線として成り立たなくなる（事前の文）。 */
  vertexDeleteLineBelowThreshold: (at: string): string =>
    `残る頂点が不足し形として成り立たなくなるため、${at}からこの地物は存在しなくなります`,
  /**
   * 閾値を割るが、後の年の記録でこの地物が再び現れるとき（バグ狩り 2026-11-08 の 4 回目 1-8）。消すのは
   * その年から次の記録の前までで、後の記録は消えない（「終わったことにする」の「再び現れます」と同じ言い方）。
   */
  vertexDeleteLineBelowThresholdReappears: (at: string, reappearsAt: string): string =>
    `残る頂点が不足し形として成り立たなくなるため、${at}からこの地物は存在しなくなります。ただし、${reappearsAt}の記録から再び存在します（より新しい記録は削除されません）`,
  /** 閾値を割らないとき（地物は残る）。 */
  vertexDeleteLineSurvives: 'この地物は残ります（形が変更されます）',
  vertexDeleteLineShapeKept: 'この地物は残ります。削除するのは辺の途中に一直線に並ぶ頂点だけのため、どの面情報の形も変わりません',
  vertexDeleteConfirm: 'この頂点を削除',
} as const;

/**
 * 地物種別 (種別) をユーザー可視の日本語ラベルへ写像する (要件定義書 §4: 点情報 /
 * 線情報 / 末端地物 / 集約地物). ドメインの kind 値 (point/line/leaf/aggregate) は
 * 不変で、これは表示層のみの写像 — domain の kind は enum 生値 (英語)
 * なので、詳細パネル等の「種別」表示にはこの関数を使う (単一真実源: 種別の日本語
 * 表示はここだけ、教訓 5.29). `Record<FeatureKind, string>` なので kind の追加は
 * コンパイルエラーで検出される (網羅性). ユーザー編集可能な種別ラベル FR-40
 * (kindLabel) とは別物。
 */
const FEATURE_KIND_JA: Readonly<Record<FeatureKind, string>> = {
  [FEATURE_KIND.Point]: PROPERTY_STRINGS.kindPoint,
  [FEATURE_KIND.Line]: PROPERTY_STRINGS.kindLine,
  [FEATURE_KIND.Leaf]: PROPERTY_STRINGS.kindLeaf,
  [FEATURE_KIND.Aggregate]: PROPERTY_STRINGS.kindAggregate,
};

export function featureKindJaLabel(kind: FeatureKind): string {
  return FEATURE_KIND_JA[kind];
}

/**
 * Format a shape area (km²) for the read-only 面積 row (FR-20). Mirrors the survey
 * unit's formatDistanceKm (ja-JP grouping + 2 fraction digits) so magnitudes read
 * consistently across the app (教訓 5.30). A non-finite value (e.g. a degenerate
 * shape whose vertices could not all resolve upstream) surfaces a dash rather than
 * "NaN km²" — the row is honest about an unresolvable value without crashing.
 */
/**
 * The WRITE-side over-length rejection for a 作業メモ draft (FR-98). Shown BEFORE any
 * dispatch (the domain RangeError is the last防波堤, not the UX). Names the actual and
 * maximum lengths so the user knows how far over they are (honest, 教訓 5.26).
 */
export function detailDocumentTooLongMessage(length: number): string {
  const max = MAX_DETAIL_DOCUMENT_LENGTH.toLocaleString('ja-JP');
  const actual = length.toLocaleString('ja-JP');
  return `作業メモが長すぎるため保存できません（${actual} 文字 / 上限 ${max} 文字）。`;
}

/**
 * 長さ（km）を画面に出す（G-1 / FR-19 must）。面積と **同じ丸め方**にしてある ――
 * 片方だけ桁が違うと、同じ素性欄の中で数字の読み方が 2 通りになる。
 */
export function formatLengthKm(km: number): string {
  if (!Number.isFinite(km)) {
    return `— ${PROPERTY_STRINGS.lengthUnit}`;
  }
  const rounded = km.toLocaleString('ja-JP', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${rounded} ${PROPERTY_STRINGS.lengthUnit}`;
}

export function formatAreaKm2(km2: number): string {
  if (!Number.isFinite(km2)) {
    return `— ${PROPERTY_STRINGS.areaUnit}`;
  }
  const rounded = km2.toLocaleString('ja-JP', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${rounded} ${PROPERTY_STRINGS.areaUnit}`;
}

/** U33 style-section Japanese UI strings (NFR 5.7), single-sourced here. */
export const STYLE_STRINGS = {
  sectionTitle: 'スタイル',
  autoColorLabel: '自動配色を許可',
  fillColorLabel: '通常表示色',
  selectedColorLabel: '選択表示色',
  opacityLabel: '不透明度',
  ...POINT_APPEARANCE_STRINGS,
  autoColorOnNotice: '自動配色が有効なため、色は自動設定されます（変更不可）。',
} as const;

/** 画面に出す言葉（1 か所に集める、NFR 5.7）。 */
export const ANCHOR_DIFF_STRINGS = {
  /**
   * 前の錨と何も変わっていない行（最初の錨でも消滅でもない）。**比べる語彙が保存の対象と
   * 同じ広さになった**（B1）ので、ここに残るのは本当に「値を変えずに作った錨」だけである
   * （Ctrl+K で「この年から同じ姿が続く」を記録したときの行）。
   */
  noChange: (thisTime: string): string => `${thisTime}から同じ状態が継続することを記録しました`,
  appeared: (name: string): string => `記録の開始: ${name}`,
  disappeared: (name: string): string => `${name} がこの記録から外れました`,
  name: (before: string, after: string): string => `名前の変更: ${before} → ${after}`,
  kindLabel: (before: string | null, after: string | null): string =>
    `種別の変更: ${before ?? '（なし）'} → ${after ?? '（なし）'}`,
  referenceName: (before: string | null, after: string | null): string =>
    `参照名の変更: ${before ?? '（なし）'} → ${after ?? '（なし）'}`,
  parent: (before: string | null, after: string | null): string =>
    `上位領域の変更: ${before ?? 'なし'} → ${after ?? 'なし'}`,
  /** 上位領域が無いまま、所属変更で［最上位へ］を選んだ歴史の錨。 */
  topLevelChosen: '上位領域の指定: 最上位',
  shape: '形の変更',
  style: '見た目の変更',
  detailDocument: '作業メモの変更',
  /** 複数の変化を 1 行に並べるときの区切り。 */
  separator: '／',
} as const;

/**
 * 素性欄・削除の確認・詳細の板・存続期間の断りの、2026-10 に部品の中の直書きを集めたもの
 * （文言の表、開発ガイド §5.99）。`property/useEndHere.ts` の状態行の名前の並べ方もここを引く。
 */
export const PROPERTY_TEXT = {
  /** 名前を並べるときの区切り（「A・B」）。 */
  nameSeparator: '・',
  /** 削除の確認（`DeleteConfirmDialog.tsx`）。 */
  deleteConfirmTargetPrefix: '対象: ',
  deleteConfirmAriaLabel: '削除を確定',
  deleteConfirmButton: '削除',
  deleteCancelAriaLabel: '削除をキャンセル',
  deleteCancelButton: 'キャンセル',
  /** 詳細の板（`DetailPanel.tsx`）。 */
  detailKindLabel: '種別',
  /** 種別ラベルが付いていないとき（詳細のパネルの「種別」。4 回目の 1-7）。 */
  detailKindNone: 'なし',
  /** 塗り色・選択時色の値。`opacity` は「不透明度 0.7」の形。 */
  detailColor: (color: string, opacity: string): string => `${color}（${opacity}）`,
  detailYes: 'はい',
  detailNo: 'いいえ',
  /** 保存できなかったとき（`PropertyPanel.tsx`。`saveFailedPrefix` のうしろ）。 */
  saveFailedTargetUnresolved: '編集対象を特定できません。',
  saveFailedNotThisTime: (thisTime: string): string => `${thisTime}には保存できません。`,
  /** 影響の一覧を出す口が無いとき（`PropertyPanel.tsx`。開発の取り違えでしか起きない）。 */
  deleteImpactPortMissing: '影響の一覧を作成できません（内部の接続エラー）。',
  /** 素性の保存を当てられなかったとき（`property/usePropertyEditing.ts` の `dispatchEdit`）。 */
  editTargetMissingAtTime: '編集対象が表示中の年に存在しません。',
  attributeEditFailed: '属性の編集を適用できませんでした。',
  /** 存続期間を直せないとき（`interval-edit.ts` の `intervalRejectionMessage`）。 */
  intervalWouldBeEmpty: '地物には少なくとも 1 つの歴史の錨が必要なため、最後の錨は削除できません。',
  intervalAnchorNotFound: '対象の歴史の錨が見つかりません。',
  /** 同じ値を置き直した（もう継続中の錨で［継続中にする］など）。1 手として積まない（1-2）。 */
  intervalNoChange: '値が変更されていないため、存続期間は変わりません。',
  /** 入力と違い、揃え直した後の記録が変わらない（B370）。 */
  intervalStartLeavesRecordsUnchanged: '開始年を変更しても各時点の記録は変わらないため、開始年を変更しませんでした。',
  /** 入力と違い、次の歴史の錨（`year` に始まる）まで続くままなので、存在する期間が変わらない（B571）。 */
  intervalEndLeavesPeriodUnchanged: (year: string): string =>
    `次の歴史の錨が${year}に始まるため、この歴史の錨の終了を変更しても存続期間は変わりません。`,
  /**
   * 消しても記録が変わらない歴史の錨を消そうとした。末端地物が下位領域を得た年の歴史の錨や、
   * 上位領域と下位領域の形から決まる直轄領の歴史の錨など、消しても同じ年に同じ記録がまたできるもの。理由は地物ごとに
   * 違うので、文では起きることだけを言う（B722）。1 手として積まない。
   */
  intervalDeleteChangesNothing: (thisTime: string): string =>
    `${thisTime}の歴史の錨は、削除しても同じ内容でまた作成されるため、削除できません。`,
  /**
   * 延ばした期間のうち下位領域の居ない区間を末端地物にしようとしたが、隣の年の下位領域を合わせた形が作れない
   * （B74。`domain/affiliation/aggregate-leaf-period.ts`）。
   */
  intervalLeafPeriodShapeUnresolved:
    '延長した期間には下位領域が無いため、隣接する年の下位領域を合わせた形の末端地物として扱いますが、その形を作成できませんでした。',
  /**
   * 開始年を前へ動かした期間に、写す形の元になる下位領域がすでに地物として居る（B74 の質問 b。README の B-2 の
   * 仮決定 4）。
   */
  intervalLeafPeriodChildrenPresent:
    '延長した期間には下位領域が無いため、隣接する年の下位領域を合わせた形の末端地物として扱いますが、その期間にはこの上位領域の下位領域がすでに地物として存在し、形が重なります。その地物をこの上位領域の下位領域にする年で、所属変更をやり直してください。',
  /**
   * 終わりを後ろへ延ばした期間に、写す形の元になる元の下位領域が、ほかの上位領域の下や最上位としてまだ居る
   * （B74。始まりの側と同じく断る。進め役の決定 2026-12-11）。
   */
  intervalLeafPeriodFormerChildrenPresent:
    '延長した期間には下位領域が無いため、直前の年の下位領域を合わせた形の末端地物として扱いますが、その期間には元の下位領域が別の上位領域の下や最上位に存在し、形が重なります。延長した期間もこの上位領域の下位領域とする場合は、所属変更で、その地物をこの上位領域の配下に戻してください。',
  intervalEndNotAfterStart: '終了は開始より後にしてください。',
  intervalEndBeyondNextEnd: '終了は次の歴史の錨の開始より前にしてください。',
  /**
   * 開始を、同じ地物の 1 つ古い歴史の錨（`year` に始まる）と同じ年か、それより古い年へ動かそうとした（FR-58）。
   * `year` は年、あれば月日も。
   */
  intervalStartCrossesOlder: (year: string): string =>
    `1 つ古い歴史の錨が${year}にあるため、開始は${year}より新しくしてください。`,
  /** 同じく、1 つ新しい歴史の錨（`year` に始まる）と同じ年か、それより新しい年へ動かそうとした。 */
  intervalStartCrossesNewer: (year: string): string =>
    `1 つ新しい歴史の錨が${year}にあるため、開始は${year}より古くしてください。`,
  /** `end` は、動かそうとした歴史の錨から途切れずに続く期間が終わる時点の表記（年、あれば月日も）。 */
  intervalStartNotBeforeEnd: (end: string): string =>
    `この歴史の錨から継続する期間は${end}で終了するため、開始は${end}より古くしてください。`,
} as const;
