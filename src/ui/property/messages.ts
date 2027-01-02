// 右サイドバーのプロパティに出す文。

import { POINT_APPEARANCE_STRINGS } from './point-appearance-strings';
import { FEATURE_KIND, type FeatureKind, MAX_DETAIL_DOCUMENT_LENGTH } from '../../domain/feature';
// 「閲覧のみ」の案内で示すボタンの名前を、実際のボタンの表示文字と同じ箇所から取得する。
import { LOCK_LABELS } from '../shell/strings';
// 名前を文へ入れる形。名前が空なら、かぎ括弧を付けずに「名前のない地物」とする。
import { FEATURE_NAME_TEXT } from '../strings';

/** 「集約地物「北州」」。名前が空なら「名前のない集約地物」。 */
function aggregateName(name: string): string {
  return name.trim() === '' ? FEATURE_NAME_TEXT.unnamedAggregate : `集約地物「${name}」`;
}

export const PROPERTY_STRINGS = {
  parentLabel: '上位領域',
  parentNone: '最上位',
  parentPickLabel: '別の上位領域を選択',
  parentCreateLabel: '新規作成',
  parentClearLabel: '最上位へ',
  /** 上位領域の 3 つのボタンを押せない理由。 */
  parentDisabledReason: 'この画面からは所属を変更できません。',
  /** 線情報の長さ（読み取り専用）。 */
  lengthLabel: '長さ',
  lengthUnit: 'km',
  emptySelection: '地物が選択されていません。',
  multipleFeatures: '複数の地物が選択されています。1件ずつ選択して編集してください。',
  unknownOwner: '選択した頂点がどの地物のものか特定できません。',
  /** 表示対象地物が解決できたがデータに存在しない (stale reference). */
  featureMissing: '選択された地物が見つかりません。',

  basicInfoTitle: '基本情報',
  nameLabel: '名前',
  /** 利用者が付ける種別（「州」「都市」など）。点・線・面の区別と混ざらない言い方にする。 */
  kindLabelLabel: '種別',
  kindLabelPlaceholder: '例: 州・都市（空欄可）',
  /** 参照名（アプリの外の資料を指す名前）。 */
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
  /** 分割・穴あけ・合体（結合）のつながりを表示する行。該当するものが無い地物には行ごと表示しない。 */
  originLabel: '分割・結合',
  startYearLabel: '開始年',
  endYearLabel: '終了年',
  /** 畳んだ「詳細属性」。表示専用の開始年と終了年を入れる。 */
  advancedAttributesTitle: '詳細属性',
  advancedAttributesHint:
    'ここの開始年・終了年は表示用のため編集できません。地物が存在する期間は、上の「存続期間」（歴史の錨）で決まります。',
  areaLabel: '面積',
  areaUnit: 'km²',
  colorSectionTitle: '色情報',
  autoColorLabel: '自動配色を許可',
  fillColorLabel: '塗り色',
  selectedColorLabel: '選択時色',
  borderColorLabel: '境界色',
  /** 「閲覧のみ」の間、保存の列の代わりに出す案内。ボタンに実際に出る文字を埋め込む。 */
  viewOnlyNotice: `現在は「閲覧のみ」です。編集するには上部の編集ロックを「${LOCK_LABELS.unlocked}」にしてください。`,

  anchorSectionTitle: '歴史の錨',
  anchorListEmpty: 'この地物には歴史の錨がありません。',
  openEndLabel: '継続中',
  editTargetBadge: '編集対象',
  /** アプリが隣との境のために足した錨の行に付ける札と、その説明。 */
  secondaryAnchorTag: '二次錨',
  secondaryAnchorHint:
    '二次錨は、隣の地物との境界がずれないようアプリが追加した記録です。その年にこの地物を編集すると、ふつうの歴史の錨に変わります。',
  /** 錨表の見出しに出す本数。 */
  anchorCount: (count: number): string => `${count.toLocaleString('ja-JP')} 本`,
  /** 隠れている歴史の錨の数を言い、全部を出すボタンに使う。 */
  anchorShowAll: (hidden: number): string =>
    `すべて表示（ほか ${hidden.toLocaleString('ja-JP')} 本）`,
  anchorShowNearby: '近くのみ表示',
  /** 終わりが決まっている錨の行に添える。 */
  anchorEndsAt: (end: string): string => `〜${end}`,
  /** 親の名前が引けなかったときの言い方（内部 id は画面に出さない、U-1）。 */
  unknownParentName: '別の地物',
  /**
   * 名前が空の地物の表示名。`featureDisplayName` は名前が空だと内部の id を返すので、画面に表示する
   * 前にこれへ置き換える。
   */
  unnamedFeature: FEATURE_NAME_TEXT.unnamedFeature,
  /** 存続期間の欄のエラーを、保存の列に表示するときに使う。どちらの欄かを先頭に付ける。 */
  intervalFieldError: (title: string, error: string): string => `${title}: ${error}`,
  /** ［保存］で存続期間がどう変わるか（保存の列。押すまでは一覧も時間軸も元のまま）。 */
  saveIntervalEffect: (before: string, after: string): string =>
    `歴史の錨の存続期間を「${before}」から「${after}」に変更します。`,
  /** 存続期間を変えると、名前などを書き込む年に地物が存在しなくなる（一緒に保存できない）。 */
  intervalLeavesSaveYear: (year: string): string =>
    `この存続期間にすると、${year}にはこの地物が存在しなくなるため、ほかの変更を一緒に保存できません。` +
    'どちらか一方の入力を元の値に戻すと、もう一方を保存できます。',
  /** 名前などが適用される歴史の錨と、存続期間が適用される歴史の錨が別（一緒に保存できない）。 */
  saveTouchesOtherAnchor: (savedYear: string, anchorYear: string): string =>
    `名前などの変更は${savedYear}に、存続期間の変更は${anchorYear}の錨に適用されるため、同時には保存できません。` +
    'どちらか一方の入力を元の値に戻すと、もう一方を保存できます。',
  /**
   * 開始年を表示している年より新しい年へ動かすと、名前などを書き込む歴史の錨が別になり、一緒に
   * 保存できない。
   */
  saveStartPassesYear: (year: string): string =>
    `この開始時点にすると、${year}はこの錨の期間から外れるため、名前などの変更と存続期間の変更を同時には保存できません。` +
    'どちらか一方の入力を元の値に戻すと、もう一方を保存できます。',

  intervalStartTitle: '開始',
  intervalEndTitle: '終了',
  intervalGranularityHint: '月・日は「未指定」で省略できます（年のみ／年月まで）。',
  intervalClearEndLabel: '継続中にする',
  /** 継続中の状態を、終了年の入力に切り替える。押さない限り、保存しても終了年を書き込まない。 */
  intervalSpecifyEndLabel: '終了を指定',
  intervalDeleteLabel: 'この錨を削除',
  /** 最後の 1 つの歴史の錨は消せない。消すと、地物がどの年にも存在しなくなる。 */
  intervalDeleteSoleReason:
    '最後の歴史の錨は削除できません。削除すると、この地物はどの年にも存在しなくなります。すべての年から削除する場合は、右サイドバーの「注意が必要な操作」内にある「この地物をすべての年から削除」を使用してください。',
  /** 存続期間の［保存］で、ほかの集約地物がどの年にも存在しなくなるときの確認。 */
  intervalSaveTitle: (name: string): string => `${FEATURE_NAME_TEXT.quoted(name)}の存続期間を変更します`,
  intervalSaveConfirm: '保存',
  // 終了年を解除するか延ばす前の確認。戻らないもの・戻る直轄領・より新しい記録との所属の
  // 違いがあるときだけ表示する。範囲は `anchorDeleteRange`（「○年から△年まで」）。
  unendTitleClear: '終了年を解除して継続中にしますか',
  unendTitleExtend: '存続期間を延長しますか',
  unendConfirmExtend: '存続期間を延長',
  unendCancel: 'キャンセル',
  unendHeadingParent: '元に戻らない上位領域',
  unendHeadingChildren: '元に戻らない下位領域',
  unendHeadingDirectDomain: '元に戻る直轄領',
  unendHeadingLater: 'より新しい記録の所属',
  /** 所属の言い方。名前を引けないときは、呼び手が id を渡す。 */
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
  /** 理由の文は存続期間の編集と同じなので、どちらの操作に対する拒否かを先頭に示す。 */
  anchorDeleteFailedPrefix: '歴史の錨を削除できません: ',
  /** 歴史の錨の一覧で Delete を押したとき。 */
  anchorDeleteKeyHint: '歴史の錨は Delete キーでは削除できません。選択して、［この錨を削除］を押してください。',

  openDetailButton: '詳細表示',
  detailPanelTitlePrefix: '詳細: ',
  detailDocumentTitle: '作業メモ',
  /** 畳んだ節の見出し。 */
  detailDocumentTitleWithLength: (length: number): string =>
    `${'作業メモ'}（${length.toLocaleString('ja-JP')} 字）`,
  detailAttributesTitle: '属性',

  detailDocTextareaLabel: '作業メモ',
  detailDocEmpty: '作業メモはまだありません。',
  /** 作業メモと存続期間には、専用の保存ボタンが無いことを言う。 */
  savedTogetherHint: '名前や見た目と一緒に、下部の［保存］ボタンで確定します。',

  // 点情報・線情報・末端地物・集約地物の日本語名。利用者が付ける種別（kindLabel）とは別。
  kindPoint: '点情報',
  kindLine: '線情報',
  kindLeaf: '末端地物',
  kindAggregate: '集約地物',

  dismissMessage: '閉じる',
  saveFailedPrefix: '保存に失敗しました: ',
  /** 属性の編集の処理がつながっていないとき。成功したように見せない。 */
  /** Enter を押したのに保存できないときの、理由を取得できなかった場合の文言。 */
  saveUnavailable: '現在は保存できません。上部の編集時刻と編集ロックの状態を確認してください。',
  /** 一覧での編集を、右サイドバーの未確定の変更を守るために断る理由。 */
  quickEditDraftPending:
    'この地物には、下段の「選んだ地物」に入力中の内容があります。先に下段で保存するか、キャンセルしてから編集してください。',

  /** 年を動かしただけで入力が消えないように、捨てる前に必ず聞く。 */
  draftDiscardTitle: '入力中の内容があります',
  draftDiscardBody: (where: string): string =>
    `${where}に未保存の入力内容があります。続行すると、この内容は失われます。`,
  /**
   * 確認に答えるまでの間に地物が無くなったときと、終了した後や存在が途切れている年で押されたとき
   * （`endHereTargetOf`）。
   */
  endHereGoneWhileAsking: (at: string): string =>
    `${at}にはこの地物が存在しないため、終了処理を中止しました。`,
  draftDiscardKeep: '元の場所に戻る',
  /** 打っていた地物が戻り先の時点に存在しないとき、［元の場所に戻る］を押せなくする理由。 */
  draftDiscardKeepUnavailable:
    '入力していた地物は、その時点には存在しないため、元の場所に戻って入力を続けられません。入力中の内容を破棄してください。',
  draftDiscardKeepRecordGone:
    '入力していた地物の記録がなくなったため、元の場所に戻って入力を続けることはできません。入力中の内容を破棄してください。',
  draftDiscardKeepOutsideTimeline:
    '入力していた時点は時間軸の範囲外です。入力中の内容を破棄してください。',
  /** 未確定の変更があるままプロジェクトを開き直したとき、［元の場所に戻る］を押せない理由。 */
  draftDiscardKeepProjectLoaded:
    'プロジェクトが切り替わったため、元の場所に戻って入力を続けることはできません。入力中の内容を破棄してください。',
  /** ［元の場所に戻る］を選んでも残せない存続期間の入力があるとき、確認の文に続ける。 */
  draftDiscardIntervalLost: (fields: readonly string[]): string =>
    `歴史の錨が変わったため、［元の場所に戻る］を選んでも、存続期間の${fields.join('と')}に入力した内容は残りません。`,
  draftDiscardDrop: '入力中の内容を破棄',
  /** 未確定の変更がある場所の言い方（地物の名前と年）。 */
  draftOrigin: (featureName: string, year: string): string => `${featureName}（${year}）`,

  /** 「消す」と言われる操作の多くは終了なので、削除より目立つ所に置く。 */
  endHereLabel: (year: string): string => `${year}で終了する`,
  /** 入口 A の説明（押す前に何が起きるかを読めるように）。 */
  endHereHint: (thisTime: string): string =>
    `${thisTime}からこの地物が存在しない状態にします（削除ではありません。Ctrl+Z 1 回で元に戻せます）。`,
  /** 見ている年が、終わりの年より新しいとき。 */
  endHereState: (year: string): string => `この地物は${year}で終了しています。`,
  /** 終わった後、後の年の錨で再び現れるとき（その年も言う）。 */
  endHereStateReappears: (year: string, reappears: string): string =>
    `この地物は${year}で終了しています（${reappears}の記録から再び存在します）。`,
  /** 見ている年に存在し、その期間に終わりが書かれている。 */
  endHereFuture: (year: string): string => `この地物は${year}で終了します。`,
  /** 地物には「居る・居ない」を使わず、「存在しません」と言う。 */
  absentAtYear: (year: string): string =>
    `${year}にはこの地物は存在しません。存在する年に移動すると、選択したまま編集を続けられます。`,
  /** いま見ている年はまだ始まる前（最初の錨より前）。 */
  notYetState: (year: string): string => `この地物は${year}から始まります。`,
  /**
   * 歴史の錨はあるのに存在しない年の理由。下の `derived…` の文に入れる。`no-children` は下位領域の
   * 無い集約地物、`parent-not-aggregate` は上位領域がその年に集約地物として存在しない直轄領。
   * `upcoming` は、いまは存在していて、より新しい年に存在しなくなるとき。終了年で終わった年は、上の
   * `endHereState` と `endHereFuture` で表示する。
   */
  derivedAbsenceCause: (cause: 'no-children' | 'parent-not-aggregate', upcoming: boolean): string =>
    cause === 'no-children'
      ? upcoming
        ? '下位領域が存在しなくなるため'
        : '下位領域が存在しないため'
      : upcoming
        ? '直轄領であり、上位領域が集約地物として存在しなくなるため'
        : '直轄領であり、上位領域が集約地物として存在しないため',
  /** 存在していた年より新しい年。`cause` は {@link derivedAbsenceCause} の文。 */
  derivedEndedState: (cause: string, year: string): string => `この地物は、${cause}、${year}から存在しません。`,
  /** 同じく、後の年に再び存在するとき（その年も言う）。 */
  derivedEndedStateReappears: (cause: string, year: string, reappears: string): string =>
    `この地物は、${cause}、${year}から存在しません（${reappears}から再び存在します）。`,
  /** 最初に存在する年より前で、いま見ている年に歴史の錨はある。 */
  derivedNotYetState: (cause: string, year: string): string => `この地物は、${cause}、${year}まで存在しません。`,
  /** 歴史の錨はあるが、どの年にも存在しない。理由を言えない年は `neverState`。 */
  derivedNeverState: (cause: string): string => `この地物は、${cause}、どの年にも存在しません。`,
  neverState: 'この地物は、どの年にも存在しません。',
  /** いま表示している年は存在する年で、終了年が無いまま、より新しい年に存在しなくなる。 */
  derivedEndFuture: (cause: string, year: string): string => `この地物は、${cause}、${year}から存在しなくなります。`,
  /** 入口 A が通ったときの結果の文。 */
  endHereDone: (name: string, year: string): string => `${FEATURE_NAME_TEXT.quoted(name)}を${year}で終了しました。`,
  /** 上に続ける文: より新しい年の歴史の錨が残っていて、その年から再び存在する。 */
  endHereDoneReappears: (year: string): string => `${year}から再び存在します。`,
  /** 集約地物を終了させる前の確認。下位領域がどうなるかを、実行する前に表示する。 */
  endHereImpactTitle: (name: string, year: string): string => `${FEATURE_NAME_TEXT.quoted(name)}を${year}で終了します`,
  endHereImpactLineEnds: (year: string, removesAnchor = false): string =>
    `この地物は${year}から存在しなくなります（${removesAnchor ? '' : '削除ではありません。'}${year}より古い記録は残ります）`,
  endHereImpactPromoted: (count: number, names: string, thisTime: string): string =>
    names === ''
      ? `下位領域 ${String(count)} 件は、${thisTime}から最上位になります`
      : `下位領域 ${String(count)} 件（${names}）は、${thisTime}から最上位になります`,
  /**
   * 歴史の錨の削除と存続期間の保存で、最上位になる下位領域。`range` は `anchorDeleteRange`。この
   * 期間の始まりから下位領域になるはずだった地物も数えるので、「○年から最上位になる」とは
   * 表示しない。
   */
  promotedChildren: (count: number, names: string, range: string): string =>
    `下位領域 ${String(count)} 件（${names}）は、${range}、この地物から外れて最上位になります`,
  promotedDescendants: (parent: string, count: number, names: string, range: string): string =>
    `${FEATURE_NAME_TEXT.quoted(parent)}の下位領域 ${String(count)} 件（${names}）は、${range}、最上位の地物として存在します`,
  /**
   * 直轄領は、上位領域が終わった年から、ふつうの最上位の地物として残る。`returns` は、
   * 上位領域が戻って直轄領に戻る年。
   */
  endHereImpactDirectDomainStays: (name: string, thisTime: string, returns: string | null): string =>
    `直轄領${FEATURE_NAME_TEXT.quoted(name)}は、${thisTime}から最上位の地物として残ります${returns === null ? '' : `（${returns}から直轄領に戻ります）`}`,
  /** 終わらせる年の歴史の錨が無くなる。変化があれば歴史の錨の一覧と同じ文を添える。 */
  endHereImpactAnchorRemoved: (year: string, changes: string | undefined): string =>
    `${year}の歴史の錨は削除されます${changes === undefined ? '' : `（${changes}）`}`,
  /**
   * より新しい年の歴史の錨は残り、`year` から再び存在する。下位領域が戻って再び存在する年には
   * 歴史の錨が無いこともあるため、歴史の錨の年とは表記しない。
   */
  endHereImpactReappears: (year: string): string =>
    `この地物は${year}から再び存在します（より新しい年の歴史の錨は残ります）`,
  endHereImpactChildrenReturn: (count: number, year: string): string =>
    `そのうち下位領域 ${String(count)} 件は${year}から元の所属に戻ります`,
  /** 下位領域を全て失って、一緒に終わる集約地物。 */
  endHereImpactCascaded: (name: string, year: string): string =>
    `${aggregateName(name)}は下位領域がなくなるため、${year}で終了します`,
  /** 一緒に終わる集約地物は、より新しい年に下位領域が戻るため、再び現れる。 */
  endHereImpactCascadedReturns: (name: string, year: string): string =>
    `同時に終了する${aggregateName(name)}は、${year}から再び存在します`,
  /** 戻る年に、形を持つ末端地物として現れるとき。 */
  endHereImpactCascadedReturnsAsLeaf: (name: string, year: string): string =>
    `同時に終了する${aggregateName(name)}は、${year}から末端地物として再び存在します`,
  /**
   * `lost` 年から存在しなくなり、それより古い年にも存在しないので、`year` 年に始まる集約地物。
   * `asLeaf` は、その年に末端地物として現れるか。
   */
  endHereImpactCascadedStartsLater: (name: string, lost: string, year: string, asLeaf: boolean): string =>
    `${aggregateName(name)}は下位領域がなくなるため、${lost}からは存在しなくなり、${year}から${asLeaf ? '末端地物として' : ''}始まります`,
  /**
   * 下位領域を全て失ってどの年にも存在しなくなり、記録も一緒に削除される集約地物。`domainRanges`
   * は、一緒に削除される直轄領の記録の年（`anchorDeleteRange` の並び）。
   */
  endHereImpactCascadedWhole: (name: string, domainRanges?: string): string =>
    domainRanges === undefined
      ? `${aggregateName(name)}は下位領域がすべてなくなるため、どの年にも存在しなくなり、記録も同時に削除されます`
      : `${aggregateName(name)}は下位領域がすべてなくなるため、どの年にも存在しなくなり、記録と直轄領の記録（${domainRanges}）も同時に削除されます`,
  /**
   * 編集した集約地物自身が、どの年にも存在しなくなり、記録も一緒に削除されるとき。下位領域が
   * 残っていることもあるため、理由は記載しない。`domainRanges` は上と同じ。
   */
  endHereImpactSelfWhole: (name: string, domainRanges?: string): string =>
    `${aggregateName(name)}はどの年にも存在しなくなるため、記録${domainRanges === undefined ? '' : `と直轄領の記録（${domainRanges}）`}も削除されます`,
  /** 記録を消すとほかの地物に影響が出るので、記録が残る集約地物。 */
  endHereImpactCascadedRecordKept: (name: string): string =>
    `${aggregateName(name)}は下位領域がすべてなくなるため、どの年にも存在しなくなります（削除するとほかの地物に影響するため、記録は残ります）`,
  endHereImpactHeadingCascaded: '同時に終了するもの',
  /** 国を終了するとき、下位領域を残すか、同じ年に終わらせるか。 */
  endChildrenHeading: '下位領域の終了',
  endChildrenKeep: '下位領域は残す',
  endChildrenTogether: '下位領域も同じ年に終わらせる',
  /** 終了年を変えずに上の選択だけを変えるボタン。 */
  endChildrenButton: '下位領域の終了設定を変更',
  /** 上のボタンを押しても、どちらを選んでも同じ結果になるとき。 */
  endChildrenNoDifference: 'この終了年まで存在する下位領域がないため、変更できません',
  endChildrenEnds: (count: number, names: string, year: string, returns: string | null): string =>
    `下位領域 ${String(count)} 件（${names}）は、${year}で終了します${returns === null ? '' : `（${returns}から再び存在します）`}`,
  endChildrenDirectDomainEnds: (name: string, year: string, returns: string | null): string =>
    `直轄領${FEATURE_NAME_TEXT.quoted(name)}は、${year}で終了します${returns === null ? '' : `（${returns}から再び存在します）`}`,
  /** ステータスバー: 同じ年に終わった下位領域。 */
  endChildrenDone: (count: number): string => `下位領域 ${String(count)} 件も同時に終了しました。`,
  /**
   * 上位領域が 1 枚の面に戻る年に無くなる、利用者が直轄領に付けた名前や色。`range` は
   * `anchorDeleteRange`。
   */
  directDomainInputsHeading: '直轄領から削除される内容',
  directDomainInputColor: '色',
  directDomainInputsLost: (parentName: string, name: string, range: string, inputs: string): string =>
    `${FEATURE_NAME_TEXT.quoted(parentName)}は${range}、末端地物に戻るため、直轄領${FEATURE_NAME_TEXT.quoted(name)}に設定した${inputs}は、その期間分が削除されます`,
  /** 上位領域がどの年にも存在しなくなり、直轄領の記録が一緒に無くなる区間の分。 */
  directDomainInputsLostWithOwner: (parentName: string, name: string, range: string, inputs: string): string =>
    `${FEATURE_NAME_TEXT.quoted(parentName)}がどの年にも存在しなくなるため、直轄領${FEATURE_NAME_TEXT.quoted(name)}の${inputs}（${range}）は削除されます`,
  /** 直轄領がどの年にも存在しなくなり、記録ごと無くなるとき。 */
  directDomainInputsLostWhole: (name: string, inputs: string): string =>
    `直轄領${FEATURE_NAME_TEXT.quoted(name)}はどの年にも存在しなくなるため、設定した${inputs}も削除されます`,
  /** 年によって名前の違う直轄領で、同じことを言う。 */
  directDomainInputsLostWholeNames: (
    names: readonly { readonly name: string; readonly range: string }[],
    inputs: string,
  ): string =>
    `直轄領${names.map(({ name, range }) => `${FEATURE_NAME_TEXT.quoted(name)}（${range}）`).join(PROPERTY_TEXT.nameSeparator)}はどの年にも存在しなくなるため、設定した${inputs}も削除されます`,
  /** 存続期間の編集で、下位領域を全て失った集約地物が一緒に終わった。 */
  /** ステータスバー: 存続期間を変えた（続く文の頭）。 */
  intervalChanged: '存続期間を変更しました。',
  /** 上位領域の終わりを外すか延ばして、最上位になっていた下位領域を元の所属へ戻した。 */
  /**
   * 開始を動かした期間に下位領域が無いため、下位領域ができた最初の年 `to` の形を写した
   * 末端地物にした（`source` が `following`）。形の直し方も示す。
   */
  intervalLeafPeriodFollowing: (from: string, to: string): string =>
    `${from}から${to}までは、${to}の下位領域を合わせた形をコピーし、この地物を末端地物にしました。形は${from}に移動すると編集できます。`,
  /** 終わりを延ばした期間に、直前の年の形を写した（`source` が `preceding`）。 */
  intervalLeafPeriodPreceding: (from: string, to: string): string =>
    `${from}から${to}までは、${from}直前の下位領域を合わせた形をコピーし、この地物を末端地物にしました。形は${from}に移動すると編集できます。`,
  /**
   * 集約地物の歴史の錨が、下位領域の無い年へ広がるとき。`from` は、下位領域の無い集約地物になる
   * 最初の年。頭に `intervalEditFailedPrefix` が付く。
   */
  intervalAggregateWithoutChildren: (from: string, thatTime: string): string =>
    `${from}からはこの地物の下位領域が存在しないため、集約地物の歴史の錨を${thatTime}まで広げられません。下位領域がない年は、末端地物の歴史の錨で表現してください。`,
  /**
   * 延ばした期間の歴史の錨を消せない理由。`year` はその歴史の錨の開始で、文に出す操作は
   * `endHereLabel`。
   */
  intervalExtendedShapeDiffers: (year: string): string =>
    `この歴史の錨の形は、${year}より古い年の下位領域を合わせた形と異なります。削除すると、この形が失われ、${year}からこの地物は存在しなくなります。形が不要な場合は、${year}に移動して［${year}で終了する］を押してください。`,
  /**
   * 編集で所属が変わる年に、上位領域になる地物がこの地物の下にあるとき
   * （`domain/affiliation/interval-parent-cycle.ts`）。`year` はそうなる最初の年、`name` はその
   * 年の上位領域の名前。「輪」「循環参照」は用語集に無いので使わない。
   */
  intervalParentBelowSelf: (year: string, name: string): string =>
    `${year}に、この地物と「${name}」が互いの下位領域になってしまいます。先にどちらかの所属変更を行ってください。`,
  /**
   * 集約地物の歴史の錨の開始を後ろへ動かしても、前の年に下位領域があるので集約地物のままで、
   * 記録が変わらない。`year` は動かした先の年。失敗ではないので、頭に
   * `intervalEditFailedPrefix` を付けない。
   */
  intervalStartChangesNothing: (year: string): string =>
    `開始年を${year}に変更しても、それより古い年もこの地物は下位領域を持つため、同じ内容の歴史の錨が増えるだけです。開始年は変更しませんでした。`,
  /**
   * 編集で、1 枚の面の年の上位領域が下位領域を持つことになるが、直轄領を持つ集約地物に作り
   * 替えられない（`domain/affiliation/leaf-parent-settle.ts`）。形を求められないときと、
   * 直轄領だけをその年へ延ばしたとき。`year` は作り替えられない最初の年、`name` はその年の
   * 上位領域の名前。
   */
  intervalParentLeafWithChildren: (year: string, name: string): string =>
    `${year}の「${name}」は単一の面情報のまま下位領域を持つことになり、下位領域と直轄領を束ねる集約地物に変換できません。`,
  intervalRestored: (count: number, names: string, year: string): string =>
    names === ''
      ? `存続期間を変更しました。下位領域 ${String(count)} 件が、${year}からこの上位領域の配下に戻りました。`
      : `存続期間を変更しました。下位領域 ${String(count)} 件（${names}）が、${year}からこの上位領域の配下に戻りました。`,
  /** 一緒に終わった集約地物。終わらせた年と違うことがあるため、年ごとに 1 文で示す。 */
  endHereDoneCascaded: (names: string, year: string): string =>
    `下位領域がなくなった「${names}」も、${year}で終了しました。`,
  /** 一緒に終わった集約地物が、より新しい年に下位領域が戻るので再び現れる。年ごとに 1 文。 */
  endHereDoneCascadedReturns: (names: string, year: string): string =>
    `同時に終了した「${names}」は、${year}から再び存在します。`,
  /** 戻る年に、形を持つ末端地物として現れるとき。 */
  endHereDoneCascadedReturnsAsLeaf: (names: string, year: string): string =>
    `同時に終了した「${names}」は、${year}から末端地物として再び存在します。`,
  /** `lost` 年から存在しなくなり、それより古い年にも存在しないので、`year` 年に始まる集約地物。 */
  endHereDoneCascadedStartsLater: (names: string, lost: string, year: string, asLeaf: boolean): string =>
    `下位領域がなくなった「${names}」は、${lost}からは存在しなくなり、${year}から${asLeaf ? '末端地物として' : ''}始まります。`,
  /** ステータスバー: どの年にも存在しなくなり、記録も消えた集約地物。`withDomains` は、直轄領の記録も消えたもの。 */
  endHereDoneCascadedWhole: (names: string, withDomains = false): string =>
    `下位領域がすべてなくなった「${names}」は、どの年にも存在しなくなったため、記録${withDomains ? 'と直轄領の記録' : ''}も同時に削除しました。`,
  /** ステータスバー: 編集した集約地物自身がどの年にも存在しなくなり、記録も消えた。理由は記載しない。 */
  endHereDoneSelfWhole: (name: string, withDomains = false): string =>
    `「${name}」はどの年にも存在しなくなったため、記録${withDomains ? 'と直轄領の記録' : ''}も削除しました。`,
  /** ステータスバー: どの年にも存在しなくなったが、記録は残った集約地物。 */
  endHereDoneCascadedRecordKept: (names: string): string =>
    `下位領域がすべてなくなった「${names}」は、どの年にも存在しなくなりました（削除するとほかの地物に影響するため、記録は残しました）。`,
  endHereImpactHeadingEnds: '終了するもの',
  endHereImpactHeadingPromoted: '最上位になるもの',
  /**
   * より新しい年に、この地物の下位領域になる地物。それまで最上位だったもの、別の上位領域の
   * 下にあったもの、その年に始まるものがあるため、「最上位のまま」「最上位になる」とは表記しない。
   */
  endHereImpactHeadingLaterChildren: '下位領域にならないもの',
  endHereImpactLaterChildren: (year: string, count: number, names: string): string =>
    `${year}からこの地物の下位領域になるはずの ${String(count)} 件（${names}）は、下位領域にならず、最上位の地物として存在します`,
  endHereImpactLaterChildrenReturn: (count: number, year: string): string =>
    `そのうち ${String(count)} 件は、${year}からこの地物の下位領域になります`,
  /** 全部の年からの削除を入れて、畳んでおく節の見出し。 */
  dangerZoneTitle: '注意が必要な操作',
  /** 入口 B のボタン。 */
  deleteAllYearsLabel: 'この地物をすべての年から削除',

  impactTitle: (name: string): string => `${FEATURE_NAME_TEXT.quoted(name)}をすべての年から削除します`,
  impactHeadingGone: '同時に削除されるもの',
  /** 共有している頂点は残るので、地物の記録とは分けて言う。 */
  impactHeadingVertices: '頂点',
  impactHeadingReferenced: '他からの参照',
  impactHeadingAuto: '自動で削除される地物',
  /** 削除した後の階層に無理が出るという警告。削除は止めない。 */
  impactHeadingCaution: '注意事項',
  impactAnchors: (count: number, years: string): string =>
    `この地物の歴史の錨 ${String(count)} 件（${years}）`,
  impactNoOwnAnchors:
    'この地物は独自の歴史の錨を持たず、上位領域の記録に含まれています（錨は 0 件）',
  impactVerticesGone: (count: number): string =>
    `この地物のみが使用していた頂点 ${String(count)} 個も同時に削除されます`,
  impactVerticesAllShared:
    'この地物が使用していた頂点はすべて隣接する地物と共有しているため、頂点は残ります',
  impactVerticesAggregate:
    'なし（集約地物は独自の形を持ちません）',
  impactPromoted: (count: number, names: string): string =>
    `下位領域 ${String(count)} 件（${names}）は、この地物の下位領域である年だけ、最上位になります`,
  impactAutoRemoved: (count: number, names: string): string =>
    `${String(count)} 件（${names}）は、下位領域がすべてなくなるため同時に削除されます`,
  impactAutoRemovedNone: 'なし（下位領域がすべてなくなった集約地物は、存在しなくなります）',
  /** 上の集約地物と一緒に消える、直轄領の記録。`ranges` は `anchorDeleteRange` の並び。 */
  impactAutoRemovedDomainRecords: (name: string, ranges: string): string =>
    `${aggregateName(name)}がどの年にも存在しなくなるため、直轄領の記録（${ranges}）も同時に削除されます`,
  /**
   * 下位領域を失う年にだけ消え、ほかの年の記録は残る集約地物。残る年が、消える年より古い側だけ・
   * 新しい側だけ・それ以外、のどれかで文言を使い分ける。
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

  // 引数の `at` は「この年」。月日のある時点なら「1200年7月1日」（`formatThisTime`）。
  anchorDeleteTitle: (start: string): string => `${start}の歴史の錨を削除します`,
  /** `changes` は、その記録にある変化の文（歴史の錨の一覧と同じ書き方）。 */
  anchorDeleteLineRecord: (start: string, changes?: string): string =>
    `${start}から始まる、この地物の状態の記録が 1 件削除されます${changes === undefined ? '' : `（${changes}）`}`,
  anchorDeleteLineFallback: (at: string): string =>
    `${at}からは、1 つ古い記録の状態が継続します（形・名前・種別・上位領域）`,
  /** 1 つ古い記録は 1 枚の面だが、下位領域があるので、消しても集約地物のまま続くとき。 */
  anchorDeleteLineStaysAggregate: (at: string): string =>
    `${at}からも下位領域を持つ集約地物のままで、名前・種別・上位領域は 1 つ古い記録の内容になります（土地の外形は下位領域から決まります）`,
  /** 最初の歴史の錨を消すとき。1 つ前の記録が無いので、次の歴史の錨の年まで存在しなくなる。 */
  anchorDeleteLineFirst: (startsAt: string): string =>
    `最初の記録のため、1 つ古い記録がありません。この地物は${startsAt}から始まり、それより古い年には存在しなくなります（地図・一覧ともに表示されません）`,
  /** 地物の載っている最後の歴史の錨を消して、どの年にも存在しなくなるとき。 */
  anchorDeleteLineGone: 'この記録を削除すると、この地物はどの年にも存在しなくなります',
  /** 1 つ前の記録が先に終わっていて、消した年から存在しなくなるとき（1-3）。 */
  anchorDeleteLineGap: (at: string, reappearsAt: string | null): string =>
    reappearsAt === null
      ? `1 つ古い記録は${at}より前に終了しているため、${at}以降、この地物は存在しなくなります`
      : `1 つ古い記録は${at}より前に終了しているため、${at}から、この地物は存在しなくなります（${reappearsAt}の記録から再び存在します）`,
  /**
   * 消す前からその年に存在せず、存在する年も変わらないとき。歴史の錨はあるのに存在しない年なら、
   * その理由（`derivedAbsenceCause` の文）も示す。
   */
  anchorDeleteLineUnchanged: (at: string, cause: string | null): string =>
    cause === null
      ? `この地物は、削除前から${at}には存在しません（この記録を削除しても、存在する年は変わりません）`
      : `この地物は、${cause}、削除前から${at}には存在しません（この記録を削除しても、存在する年は変わりません）`,
  /**
   * 歴史の錨は続いているのに、消した年から存在しなくなるとき。1 つ前の状態では、下位領域が無いか、
   * 上位領域が集約地物として存在しない。`cause` は `derivedAbsenceCause` の文。
   */
  anchorDeleteLineAbsentByReading: (at: string, cause: string, reappearsAt: string | null): string =>
    reappearsAt === null
      ? `${at}から、${cause}、この地物は存在しなくなります`
      : `${at}から、${cause}、この地物は存在しなくなります（${reappearsAt}から再び存在します）`,
  /** 上のどれにも当たらない変わり方は、存在しなくなる年・存在するようになる年をそのまま示す。 */
  anchorDeleteLineLost: (ranges: string): string => `この記録を削除すると、この地物は${ranges}、存在しなくなります`,
  anchorDeleteLineGained: (ranges: string): string => `この記録を削除すると、この地物は${ranges}、存在するようになります`,
  /** 上の 2 つの文に入れる年の範囲（終わりが無ければ「○年から先」）。 */
  anchorDeleteRange: (from: string, to: string | null): string => (to === null ? `${from}以降` : `${from}から${to}まで`),
  /** 消す記録に終わりが指定されていて、1 つ前の記録がその終わりを引き継ぐとき。 */
  anchorDeleteLineEndKept: (end: string): string =>
    `この記録の終了年（${end}）は 1 つ古い記録に引き継がれ、${end}で終了する状態は変わりません`,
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
  ringDeleteLineLastTerritory: (at: string): string =>
    `この面の最後の外周です。削除すると、${at}からこの地物は存在しなくなります`,
  /** 最後の外周を消すが、より新しい年の記録で再び現れるとき。消えるのは、次の記録の手前まで。 */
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
  /** 頂点が足りなくなるが、より新しい年の記録で再び現れるとき。消えるのは、次の記録の手前まで。 */
  vertexDeleteLineBelowThresholdReappears: (at: string, reappearsAt: string): string =>
    `残る頂点が不足し形として成り立たなくなるため、${at}からこの地物は存在しなくなります。ただし、${reappearsAt}の記録から再び存在します（より新しい記録は削除されません）`,
  /** 閾値を割らないとき（地物は残る）。 */
  vertexDeleteLineSurvives: 'この地物は残ります（形が変更されます）',
  vertexDeleteLineShapeKept: 'この地物は残ります。削除するのは辺の途中に一直線に並ぶ頂点だけのため、どの面情報の形も変わりません',
  vertexDeleteConfirm: 'この頂点を削除',
} as const;

/**
 * 点・線・面の区別の日本語名。画面に出すときは、ここだけから引く。利用者が付ける
 * 種別（kindLabel）とは別。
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
 * 面積（km²）を文字にする。桁の区切りと小数 2 桁は、距離の表示（`formatDistanceKm`）とそろえる。
 * 有限でない値は「NaN」でなく横線にする。
 */
/** 作業メモが長すぎるときの断り。いまの字数と上限を言う。 */
export function detailDocumentTooLongMessage(length: number): string {
  const max = MAX_DETAIL_DOCUMENT_LENGTH.toLocaleString('ja-JP');
  const actual = length.toLocaleString('ja-JP');
  return `作業メモが長すぎるため保存できません（${actual} 文字 / 上限 ${max} 文字）。`;
}

/** 長さ（km）を文字にする。面積と同じ丸め方にする。 */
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

export const STYLE_STRINGS = {
  sectionTitle: 'スタイル',
  autoColorLabel: '自動配色を許可',
  fillColorLabel: '通常表示色',
  selectedColorLabel: '選択表示色',
  opacityLabel: '不透明度',
  ...POINT_APPEARANCE_STRINGS,
  autoColorOnNotice: '自動配色が有効なため、色は自動設定されます（変更不可）。',
} as const;

/** 画面に出す言葉（1 か所に集める）。 */
export const ANCHOR_DIFF_STRINGS = {
  /** 1 つ前と何も変わっていない歴史の錨の行。値を変えずに作ったものだけが当たる。 */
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

export const PROPERTY_TEXT = {
  /** 名前を並べるときの区切り（「A・B」）。 */
  nameSeparator: '・',
  deleteConfirmTargetPrefix: '対象: ',
  deleteConfirmAriaLabel: '削除を確定',
  deleteConfirmButton: '削除',
  deleteCancelAriaLabel: '削除をキャンセル',
  deleteCancelButton: 'キャンセル',
  detailKindLabel: '種別',
  /** 種別ラベルが付いていないとき（詳細のパネルの「種別」。4 回目の 1-7）。 */
  detailKindNone: 'なし',
  /** 塗り色・選択時色の値。`opacity` は「不透明度 0.7」の形。 */
  detailColor: (color: string, opacity: string): string => `${color}（${opacity}）`,
  detailYes: 'はい',
  detailNo: 'いいえ',
  /** 保存できなかったとき（`saveFailedPrefix` の後に続く）。 */
  saveFailedTargetUnresolved: '編集対象を特定できません。',
  saveFailedNotThisTime: (thisTime: string): string => `${thisTime}には保存できません。`,
  /** 影響の一覧を求める処理が渡されていないとき。開発の誤りでしか起きない。 */
  deleteImpactPortMissing: '内部の接続エラーのため、影響の一覧を作成できません。',
  /** 保存を当てられなかったとき。 */
  editTargetMissingAtTime: '編集対象が表示中の年に存在しません。',
  attributeEditFailed: '属性の編集を適用できませんでした。',
  /** 存続期間を直せないとき。 */
  intervalWouldBeEmpty: '地物には少なくとも 1 つの歴史の錨が必要なため、最後の歴史の錨は削除できません。',
  intervalAnchorNotFound: '対象の歴史の錨が見つかりません。',
  /** 同じ値を置き直した（継続中の歴史の錨で［継続中にする］など）。 */
  intervalNoChange: '値が変更されていないため、存続期間は変わりません。',
  /** 入力と違い、揃え直した後の記録が変わらない。 */
  intervalStartLeavesRecordsUnchanged: '開始年を変更しても各時点の記録は変わらないため、開始年を変更しませんでした。',
  /** 入力は変えたが、`year` に始まる次の歴史の錨まで続くままなので、存在する期間は変わらない。 */
  intervalEndLeavesPeriodUnchanged: (year: string): string =>
    `次の歴史の錨が${year}に始まるため、この歴史の錨の終了を変更しても存続期間は変わりません。`,
  /**
   * 消しても、同じ年に同じ記録がまたできる歴史の錨を消そうとした。末端地物が下位領域を得た
   * 年のものや、上位領域と下位領域の形から決まる直轄領のものなど、理由はいろいろなので、
   * 起きることだけを示す。
   */
  intervalDeleteChangesNothing: (thisTime: string): string =>
    `${thisTime}の歴史の錨は、削除しても同じ内容で作り直されるため、削除できません。`,
  /**
   * 延ばした期間を末端地物にしようとしたが、隣の年の下位領域を合わせた形を作れない
   * （`domain/affiliation/aggregate-leaf-period.ts`）。
   */
  intervalLeafPeriodShapeUnresolved:
    '延長した期間には下位領域がないため、隣接する年の下位領域を合わせた形の末端地物として扱います。ただし、その形を作成できませんでした。',
  /** 開始を動かした期間に、写す形の元になる下位領域がもう存在する。 */
  intervalLeafPeriodChildrenPresent:
    '延長した期間には下位領域がないため、隣接する年の下位領域を合わせた形の末端地物として扱います。しかし、その期間にはこの上位領域の下位領域がすでに存在し、形が重なります。その地物をこの上位領域の下位領域にする年で、所属変更をやり直してください。',
  /**
   * 終わりを延ばした期間に、写す形の元になる下位領域が、ほかの上位領域の下や最上位でまだ
   * 存在する。
   */
  intervalLeafPeriodFormerChildrenPresent:
    '延長した期間には下位領域がないため、直前の年の下位領域を合わせた形の末端地物として扱います。しかし、その期間には元の下位領域が別の上位領域の下や最上位に存在し、形が重なります。延長した期間もこの上位領域の下位領域にしたい場合は、所属変更でその地物を戻してください。',
  intervalEndNotAfterStart: '終了は開始より後にしてください。',
  intervalEndBeyondNextEnd: '終了は次の歴史の錨の開始より前にしてください。',
  /**
   * 開始を、1 つ古い歴史の錨（`year` に始まる）と同じか、それより古い時点へ動かそうとした。
   * `year` は、月日があれば月日も含む。
   */
  intervalStartCrossesOlder: (year: string): string =>
    `1 つ古い歴史の錨が${year}にあるため、開始は${year}より新しくしてください。`,
  /** 開始を、1 つ新しい歴史の錨（`year` に始まる）と同じか、それより新しい時点へ動かそうとした。 */
  intervalStartCrossesNewer: (year: string): string =>
    `1 つ新しい歴史の錨が${year}にあるため、開始は${year}より古くしてください。`,
  /** `end` は、動かそうとした歴史の錨から途切れずに続く期間の終わり。月日があれば月日も含む。 */
  intervalStartNotBeforeEnd: (end: string): string =>
    `この歴史の錨から継続する期間は${end}で終了するため、開始は${end}より古くしてください。`,
} as const;
