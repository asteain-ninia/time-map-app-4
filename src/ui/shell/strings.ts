// メニュー・ツールバー・ステータスバーなど、アプリの外枠の文言（FR-115）。

import { FEATURE_NAME_TEXT } from '../strings';

/** 文の終わりの句点（状態行で文を続けるときに、連結する 1 か所で揃える）。 */
export const SENTENCE_END = '。';

/** 上位領域をその場で整えられなかった追加の 1 文（直接の確定と、板を通った確定で同じ文）。 */
const ADD_PARENT_NOT_SETTLED =
  '地物を追加しました。上位領域の形を更新できなかったため、元の形と下位領域の両方が残っています。次にファイルを開くときに、修復方法を確認します。';

/** 面が既存の頂点を共有したときに添える文。 */
const sharedVerticesNote = (count: number): string =>
  `（既存の頂点 ${String(count)} 個を共有し、境界を接続しました）`;

export const APP_STRINGS = {
  /** 面の中に下位領域を描いたが、上位領域を集約地物と直轄領に整えられなかったとき。 */
  addParentNotSettled: ADD_PARENT_NOT_SETTLED,
  /** 重なりの解決を通った追加で、上位領域を整えられなかったとき。 */
  resolvedThenAddParentNotSettled: (resolved: string): string =>
    `${resolved}${SENTENCE_END}${ADD_PARENT_NOT_SETTLED}`,
  /** 境界がつながったことを伝える。 */
  addedWithSharedVertices: (count: number): string => `地物を追加しました${sharedVerticesNote(count)}`,
  /** 左右の端まで描いた面を、一周の輪郭に書き直したこと。追加の結果の文の後ろに続ける。 */
  addedEndsJoined: '地図の左右の端がつながるため、一周の輪郭にしました',
  /** 両極まで描いて反対側の広い土地をつないだときの、確定後の知らせ。 */
  addedPoleSpanJoined: '両極を結ぶ線の両側がつながるため、一周の輪郭にしました',
  addedCropped: '上位領域の土地だけを下位領域にしました。',
  /** 選択を外すと、いまの深さでは見えなくなる下位領域。 */
  addedHiddenByDepth: (depth: number): string =>
    `選択を外すと下位領域は見えなくなります。地図の上にある「深さ」を ${String(depth)} にすると常に表示されます。`,
  /** 線に境界は無いので、頂点を共有したことだけを言う。 */
  lineAddedWithSharedVertices: (count: number): string =>
    `地物を追加しました（既存の頂点 ${String(count)} 個を共有しました）`,
  ringAddedWithSharedVertices: (count: number): string => `穴・飛び地を追加しました${sharedVerticesNote(count)}`,
  /** `copyButton` は、反映するときに使うボタンの名前（`ANCHOR_EDIT_STRINGS.openButton`）。 */
  ringEditNotInNewer: (at: string, first: string, count: number, copyButton: string): string =>
    `${at}の穴・飛び地の変更は、${first}以降の記録 ${String(count)} 件には反映していません。反映するには、その歴史の錨で［${copyButton}］を押してください。`,
  /** 共有した頂点の移動が、新しい年の記録にも反映されたとき。どの年まで反映されたかを表示する。 */
  vertexCarriedForward: (from: string, to: string, count: number): string =>
    `${from}の頂点の移動を、${to}以降の記録 ${String(count)} 件にも反映しました`,
  /** 1 回の移動で経度を半周以上動かしたとき（技術方針 §6.8）。 */
  editRefusedLongDrag:
    '1 辺が経度 180 度以上になる移動は保存できません。移動距離を小さくしてください。',
  /** 緯度 ±90 度の外（北極の上・南極の下）には場所が無い。 */
  editRefusedOutsideWorld:
    '世界の外には配置できません（北緯 90 度より上、南緯 90 度より下）。地図内に移動してください。',
  /** 辺の中点を引いて離したが、位置が変わらず頂点が増えなかったとき。 */
  edgeAddNotPlaced:
    '離した位置が押した位置と同じため、辺に頂点を追加しませんでした（頂点を共有していない隣の地物の内側へはドラッグできません）。別の方向へ動かしてください。',
  /** 辺が線のとき。 */
  edgeAddNotPlacedLine: '離した位置が押した位置と同じため、辺に頂点を追加しませんでした。',
  shortcutBusy: (label: string): string =>
    `「${label}」は現在使用できません。表示中の確認画面に回答してから、もう一度実行してください。`,
  /** パネルが開いている間の断り。 */
  shortcutBusyPopover: (label: string): string =>
    `「${label}」は現在使用できません。開いているメニューやパネルを Esc キーで閉じてから、もう一度実行してください。`,
  /** ツールの作業中の断り。 */
  shortcutBusyTool: (label: string): string =>
    `「${label}」は現在使用できません。ツールの操作を確定するか Esc キーで中止してから、もう一度実行してください。`,
  /** スライダーにフォーカスがある間の断り。 */
  shortcutBusySlider: (label: string): string =>
    `「${label}」は現在使用できません。スライダーの操作を Esc キーで終えてから、もう一度実行してください。`,
  mapAriaLabel: '地図領域',
  /** 表示の深さより下にある地物を選び、特別に描いたときの知らせ。 */
  forcedDraw: (name: string, depth: number | null): string =>
    depth === null
      ? `${name}は現在の表示条件の対象外ですが、選択中のみ地図に表示しています。`
      : `${name}は深さ ${String(depth)} にあります。深さを変更せずに確認できるよう、選択中のみ地図に表示しています。`,
  /** 深さで開いている集約地物を選んだときの知らせ。 */
  forcedOutline: (name: string): string =>
    `${name}は下位領域を表示中のため、選択中は枠線のみ表示します。`,
  /** 表示条件で隠している地物を選び、特別に描いたときの知らせ。 */
  hiddenButDrawn: (name: string): string =>
    `${name}は現在の表示条件で非表示になっていますが、選択中のみ地図に表示しています。`,
  sidebarAriaLabel: '右サイドバー',
  /** 右パネルの 2 区画の仕切り。 */
  sidebarSplitterAriaLabel: '地物一覧と「選んだ地物」の境界',
  sidebarSplitterResetHint: 'ダブルクリックまたは Enter で境界を既定の位置に戻す',
  toolbarAriaLabel: 'ツールバー',
  menubarAriaLabel: 'メニューバー',
  statusbarAriaLabel: 'ステータスバー',
  /** 集約地物の下に下位領域が 1 つも無かった。 */
  markSubtreeEmpty: 'この地物には、表示中の年に下位領域がありません。',
  /** 集約地物の全下位領域へ印を付けた。 */
  markSubtreeDone: (count: number): string => `下位領域 ${String(count)} 件にチェックを入れました。`,
  /** 時刻を動かしてその年に居なくなった印を外した（Fable #5 / 決定 (10)）。 */
  /** ［動かす］で集約地物を引いたのに、その年に下位領域が 1 つも存在しないとき。 */
  moveAggregateNoLeaves: 'この集約地物には、表示中の年に移動できる下位領域がないため、変更は記録されていません。',
  /** ［動かす］で集約地物を引いたのに、下位領域の頂点が全部、外の地物と共有しているとき。 */
  moveAggregateAllFixed:
    'すべての頂点が、この集約地物以外の地物と共有されているため、移動できません。変更は記録されていません。',
  /** ［動かす］で集約地物を動かしたとき（動かした数と、動かさなかった共有頂点の数）。 */
  moveAggregateDone: (leafCount: number, fixedCount: number): string =>
    `下位領域 ${String(leafCount)} 件を移動しました。外の地物と共有している頂点 ${String(fixedCount)} 個は移動していません。`,
  /** 集約地物を動かした確定で、重なりの解決が下位領域を削ったとき。 */
  moveAggregateTrimmed: (leafCount: number): string =>
    `重なりの解決により、下位領域 ${String(leafCount)} 件から重複部分を取り除きました。`,
  /** 文の続きに置く形（{@link vertexCarriedForward} に句点を足す）。 */
  vertexCarriedForwardSentence: (from: string, to: string, count: number): string =>
    `${from}の頂点の移動を、${to}以降の記録 ${String(count)} 件にも反映しました。`,
  /** 頂点の削除が、より新しい年の歴史の錨にも効いたとき。 */
  vertexDeleteCarriedForward: (from: string, to: string, count: number): string =>
    `${from}の頂点の削除を、${to}以降の記録 ${String(count)} 件にも反映しました`,
  /** 文の続きに置く形（{@link vertexDeleteCarriedForward} に句点を足す）。 */
  vertexDeleteCarriedForwardSentence: (from: string, to: string, count: number): string =>
    `${from}の頂点の削除を、${to}以降の記録 ${String(count)} 件にも反映しました。`,
  /** 頂点の追加が、より新しい年の歴史の錨にも効いたとき。 */
  vertexAddCarriedForward: (from: string, to: string, count: number): string =>
    `${from}の頂点の追加を、${to}以降の記録 ${String(count)} 件にも反映しました`,
  /** 文の続きに置く形（{@link vertexAddCarriedForward} に句点を足す）。 */
  vertexAddCarriedForwardSentence: (from: string, to: string, count: number): string =>
    `${from}の頂点の追加を、${to}以降の記録 ${String(count)} 件にも反映しました。`,
  /** 頂点や面を引いている最中に、年を動かす操作が来たとき（押した年に記録するので効かない）。 */
  dragHoldsTime: 'ドラッグ中は年を移動できません。操作を終えてから移動してください。',
  /** 再生中に頂点や面を引き始めたとき。 */
  dragStoppedPlayback: 'ドラッグ操作のため、再生を停止しました。',
  /** 設定の表示年の範囲で年が補正されたとき（捨てたものが無くても表示する）。 */
  yearMovedByRange: (year: string): string => `表示年の範囲に合わせて ${year} へ移動しました。`,
  /** 引いている最中に、設定の表示年の範囲で年が補正されたとき。 */
  dragCancelledByRange: (year: string): string =>
    `表示年の範囲に合わせて ${year} へ移動したため、ドラッグ操作をキャンセルしました。変更は記録されていません。`,
  /** 引いている最中に、ファイルを開いた・新規にしたとき。 */
  dragCancelledByProject: '前のプロジェクトを閉じたため、ドラッグ操作をキャンセルしました。変更は記録されていません。',
  /** 引いている最中に、ファイルの読み込みを始めたとき。 */
  dragCancelledByLoadStart: 'ファイルを開くため、ドラッグ操作をキャンセルしました。変更は記録されていません。',
  /** ファイルの読み込みが動いている間に、書類を変える操作が来たとき（反映で消えるので断る）。 */
  editRefusedDuringLoad:
    'ファイルの読み込み中のため、変更できません。変更は記録されていません。読み込み完了後にやり直してください。',
  /** 引いている最中に、取り消しなどで書類の中身が変わったとき。 */
  dragCancelledByDocument: 'プロジェクトの内容が変更されたため、ドラッグ操作をキャンセルしました。変更は記録されていません。',
  /** ドラッグの途中でダイアログやメニューが開いたとき。 */
  dragCancelledByBoard: 'パネルやメニューが開いたため、ドラッグ操作をキャンセルしました。変更は記録されていません。',
  /** 引いている最中に、窓の焦点が外れた・窓が隠れたとき。 */
  dragCancelledByWindowLeft: 'ウィンドウからフォーカスが外れたため、ドラッグ操作をキャンセルしました。変更は記録されていません。',
  /** ボタンを離した知らせが届かないまま、離したあとの移動や次の押下が来たとき。 */
  dragCancelledByLostRelease:
    'マウスボタンを離した操作を検出できなかったため、ドラッグ操作をキャンセルしました。変更は記録されていません。',
  /** 道具が掴んでいた面がいまの年に居なくなり、手放したとき。 */
  toolTargetGoneByTime: '対象にしていた面は表示中の年に存在しないため、対象から外しました。',
  /** ツールの対象が、表示中の年に存在しなくなったとき。面とは限らない。 */
  toolFeatureTargetGoneByTime: '対象にしていた地物は表示中の年に存在しないため、対象から外しました。',
  /** ツールの対象が隠れて描かれなくなったとき。 */
  toolTargetReleasedHidden: '対象にしていた面は非表示になったため、対象から外しました。',
  markDroppedByTime: (count: number): string =>
    `表示中の年に存在しない ${String(count)} 件のチェックを解除しました。`,
  /**
   * 選んでいる地物が、移った先の年に存在しないとき（選択は保つ）。移動の知らせの後ろへ続ける。
   * 地物に「居る／居ない」は使わない。
   */
  selectionAbsentAtYear: (name: string | null, year: string): string =>
    name === null
      ? `選択中の地物は${year}には存在しません（選択状態は維持しています）。`
      : `選択中の「${name}」は${year}には存在しません（選択状態は維持しています）。`,
  /**
   * 結合の前と後に同じ名前の地物があるときの、上の文。`side` は、選択中の地物が結合でできた
   * （`result`）か、結合の元（`source`）か。狭い窓でも「存在しません」まで見えるように、
   * 結合の年は後ろに書く。
   */
  selectionAbsentMerged: (name: string, side: 'result' | 'source', year: string, mergedYear: string): string =>
    `選択中の結合${side === 'result' ? '後' : '前'}の「${name}」は${year}には存在しません（${mergedYear}に結合。選択状態は維持しています）。`,
  /** 選んだまま存在しない年で削除を押したとき。 */
  deleteRefusedAbsent: (name: string | null, year: string): string =>
    name === null
      ? `選択中の地物は${year}には存在しないため、削除できません。存在する年へ移動してから削除してください。`
      : `「${name}」は${year}には存在しないため、削除できません。存在する年へ移動してから削除してください。`,
  /** 3 つ以上の面が集まる頂点の削除を断る。選んだ面では辺の途中でも、ほかの面では角になっている。 */
  vertexDeleteRefusedJunction: (year: string): string =>
    `選択した頂点は、${year}にほかの面情報の角にもなっているため、削除できません。この面情報からだけ削除すると、境界が共有頂点でつながらなくなります。`,
  /** 共有する 2 頂点を、同じ輪か線が使っているとき（FR-32）。 */
  vertexShareRefusedSameRing: (name: string | null): string =>
    `${FEATURE_NAME_TEXT.quoted(name ?? '')}の同じ輪郭内の2点が同じ頂点になるため、吸着できません。別の位置へ移動してください。`,
  vertexShareRefusedSameLine: (name: string | null): string =>
    `${FEATURE_NAME_TEXT.quoted(name ?? '')}の同じ線上の2点が同じ頂点になるため、吸着できません。別の位置へ移動してください。`,
  /** Escape でツールを外しても、一覧の印は残る。 */
  marksStayAfterEscape: (count: number): string =>
    `対象のチェック ${String(count)} 件は一覧に残っています。解除するには、一覧の［対象のチェックをすべて解除］を押してください。`,
} as const;

export const MENU_TITLES = {
  file: 'ファイル',
  edit: '編集',
  view: '表示',
  tools: 'ツール',
  help: 'ヘルプ',
} as const;

export const MENU_ITEM_LABELS = {
  'file.new': '新規作成',
  'file.open': '開く',
  'file.openBackup': 'バックアップから開く',
  'file.save': '保存',
  'file.saveAs': '名前を付けて保存',
  'edit.undo': '元に戻す',
  'edit.redo': 'やり直し',
  'edit.delete': '削除',
  'edit.deselect': '選択解除',
  'edit.createAnchorHere': 'この年に歴史の錨を作成',
  'edit.anchorItems': '歴史の錨にほかの錨の項目を写す',
  'view.toggleViewMode': '閲覧のみ ⇄ 編集可能',
  'view.focusMenuBar': 'メニューバーへ移動',
  'view.zoomIn': '拡大',
  'view.zoomOut': '縮小',
  'view.fitAll': '全体表示',
  'view.fitSelection': '選択中の地物を中央に表示',
  'view.toggleGrid': 'グリッド表示切替',
  'view.depthDown': '深さを下げる',
  'view.depthUp': '深さを上げる',
  // 時間の 11 コマンド。
  'time.stepBack1': '1年前へ',
  'time.stepForward1': '1年後へ',
  'time.stepBack10': '10年前へ',
  'time.stepForward10': '10年後へ',
  'time.stepBack100': '100年前へ',
  'time.stepForward100': '100年後へ',
  'time.prevAnchor': '前の歴史の錨へ',
  'time.nextAnchor': '次の歴史の錨へ',
  'time.focusYear': '年を入力して移動',
  'time.togglePlay': '再生／一時停止',
  'time.back': '直前に表示していた年へ戻る',
  'tools.select': '選択',
  'tools.vertex': '頂点',
  'tools.addFace': '面を描く',
  'tools.addLine': '線を描く',
  'tools.addPoint': '点を配置',
  'tools.ring': '穴・飛び地',
  'tools.knife': '分割',
  'tools.drill': '穴あけ',
  'tools.reparent': '所属を変更',
  'tools.merge': '結合',
  'tools.survey': '測量',
  'tools.settings': '設定',
  // 行き先が「一覧の絞り込み欄」になったので、名前も実態に合わせる。
  'tools.search': '一覧で絞り込む',
  'tools.jump': '検索して移動',
  'list.rename': '一覧で名前を変更',
  'help.about': 'バージョン情報',
  'help.shortcuts': 'ショートカット一覧',
  'help.diagnostics': '診断情報',
} as const;

/** 編集ロックの文言。押すたびに幅が変わらないように、2 つの状態を同じ字数にする。 */
export const LOCK_LABELS = {
  /** 鍵が閉じている（＝読むだけ）ときにボタンへ出る文字。押すと開く。 */
  locked: '🔒 閲覧のみ',
  /** 鍵が開いている（＝直せる）ときにボタンへ出る文字。押すと閉じる。 */
  unlocked: '🔓 編集可能',
} as const;

/**
 * ツールバーのボタンの名前。幅は 88px。オプションバーの名前（`EDIT_TOOL_STRINGS`・
 * `ADD_STRINGS.toolName*`）と呼び方をそろえる。
 */
export const TOOL_LABELS = {
  // 描く（内部の mode がここで add になる）
  'add.point': '· 点',
  'add.line': '╱ 線',
  'add.area': '▱ 面',
  // 選ぶ・形を変える・関係を変える
  'edit.select': '✦ 選択',
  'edit.vertex': '◇ 頂点',
  'edit.move': '✥ 移動',
  'edit.knife': '✂ 分割',
  'edit.reparent': '⇄ 所属',
  'edit.merge': '∪ 結合',
  'edit.ring': '◎ 穴・飛び地',
  'edit.drill': '⊙ 穴あけ',
} as const;

/** 右サイドバーの区画の見出し。 */
export const SIDEBAR_SECTION_TITLES = {
  list: '地物一覧',
  properties: '選んだ地物',
} as const;

/** ステータスバーの文言。空文字にすると枠が消えたように見えるので、出すものが無いときの文字も置く。 */
export const STATUS_STRINGS = {
  /** カーソルが地図の外にあるとき。 */
  coordsAway: '—',
  /** 直前の結果がまだ無いとき。 */
  noResult: '（操作なし）',
  dismissResult: 'この結果を閉じる',
  /** 元に戻す枠。操作名が取れるときは「元に戻せます: ◯◯（Ctrl+Z）」まで出す。 */
  undoUnavailable: '元に戻す: 不可',
  undoLocked: '元に戻す: 閲覧のみ',
  historyViewOnly: '現在は「閲覧のみ」です。元に戻す・やり直すには編集ロックを解除してください。',
  /** 読むだけでも、戻す物・やり直す物が無ければ鍵の案内はしない。 */
  undoNothing: '元に戻せる操作はありません。',
  redoNothing: 'やり直せる操作はありません。',
  redoWhileDrawing: '点を置いている間はやり直せません。操作を確定するか、中止してください。',
  /** 測量の線の［戻す］が見えている間のやり直し。［戻す］と取り違えないよう区別して表示する。 */
  redoViewOnlyWithSurveyRestore:
    'やり直すには編集ロックを解除してください。測量の線だけは、横の［戻す］で戻せます。',
  /** 読むだけのときに編集の打鍵（Delete・F2・Shift+F など）を断る文。 */
  viewOnlyRefusal: '現在は「閲覧のみ」です。編集するには編集ロックを解除してください。',
  undoAvailable: '元に戻す: 可 Ctrl+Z',
  undoAvailablePrefix: '元に戻せます: ',
  undoShortcutSuffix: '（Ctrl+Z）',
  lastSavedPrefix: '最終保存 ',
  neverSaved: '未保存',
  /** 開いてからまだ保存できず、自動保存が待っているとき。 */
  autoSaveHold: '（自動保存は待機中）',
  autoSaveHoldDetail: 'このファイルを開いてから一度手動で保存すると、自動保存が始まります。',
  /** 直前の自動保存で書けなかったとき。理由は title に出す。 */
  autoSaveFailed: '（自動保存できませんでした）',
} as const;

/** アプリバーの、開いているファイルと未保存の印。 */
export const APP_IDENTITY_STRINGS = {
  ariaLabel: '開いているプロジェクトとファイル',
  /** 保存先が決まっていない新規。 */
  unsavedNew: '（新規・未保存）',
  /**
   * 読み込みは成功したが、保存先を確定できなかったとき。「（新規・未保存）」と出すと、読み込んだ
   * ファイルが無かったように見える。
   */
  destinationUndetermined: '保存先: 未確定',
  /** 未保存の印の読み上げ名（見た目は ● の 1 文字）。 */
  dirtyTitle: '未保存の変更があります',
} as const;

/** オプションバーの、ツールが何も渡していないときの文言。 */
export const OPTION_BAR_STRINGS = {
  ariaLabel: 'オプションバー',
  defaultToolName: '✦ 選択',
  noTarget: '（未選択）',
  defaultNextStep: '地図または地物一覧から選択',
  noSettings: '（設定なし）',
  /**
   * 設定欄に入り切らない部品のメニュー。記号だけでは読み上げられないので、読み上げ用の名前を別に
   * 持つ。
   */
  overflowLabel: '≫',
  overflowAriaLabel: 'その他の設定',
  overflowPanelAriaLabel: 'その他の設定',
} as const;

/**
 * 作図中の内容を捨てる確認の文言。どのツールも同じ文を使う。
 *
 * `reason` は何が起きて聞いているか。Escape の答え方も変わる（外で起きたことなら残す、利用者の
 * Escape なら捨てる）。
 */
export const DRAFT_DISCARD_STRINGS = {
  /** 履歴によって道具の対象が無くなるとき、失われる内容の名前。 */
  historyCut: '作成中の分断線',
  historyDrill: 'くり抜く形',
  historyMerge: '結合の選択',
  historyReparent: '所属変更の選択',
  title: '未確定の変更を破棄しますか',
  /**
   * 本文。`n` は未確定の頂点の数で、0 のときは頂点については触れない。`held` があれば、頂点の数の
   * 代わりに表示する。
   */
  message: (
    n: number,
    reason: 'escape' | 'time' | 'select' | 'tool' | 'action' | 'lock',
    held = '',
  ): string => {
    const head =
      held !== '' ? held : n > 0 ? `作成中の頂点が ${String(n)} 個あります。` : '入力中の内容があります。';
    switch (reason) {
      case 'time':
        return `${head}表示中の年を変更すると破棄されます（配置した頂点は表示中の年のものです）。破棄しますか？`;
      case 'select':
        return `${head}別の地物を選択すると破棄されます。破棄しますか？`;
      case 'tool':
        return `${head}別のツールに切り替えると破棄されます。破棄しますか？`;
      case 'action':
        return `${head}この操作を行うには、未確定の変更を破棄する必要があります。破棄しますか？`;
      case 'lock':
        return `${head}編集ロックをかけて「閲覧のみ」にすると破棄されます。破棄しますか？`;
      case 'escape':
        return `${head}破棄しますか？`;
    }
  },
  /** 形を確定した後に失うもの。`typed` は名前か種別を入力したか、`name` は入力した名前。 */
  held: (shape: string, typed: boolean, name: string): string =>
    `${shape}${typed ? `と、入力中の内容${name === '' ? '' : `（名前「${name}」）`}` : ''}があります。`,
  heldShape: (n: number): string => `作成中の形（頂点 ${String(n)} 個）`,
  heldPoint: '作成中の点',
  heldCut: (n: number): string => `作成中の分断線（頂点 ${String(n)} 個）`,
  heldRegion: (n: number): string => `くり抜く形（頂点 ${String(n)} 個）`,
  yes: '破棄する',
  no: '続ける',
  /** 捨てたことの報せ（状態行の「直前の結果」）。 */
  discarded: (n: number): string => `作成中の形（頂点 ${String(n)} 個）を破棄しました`,
  /** 移動の知らせの後ろへ続けるときの形（次の文と続けて読めるよう句点で閉じる）。 */
  trailer: (what: string): string => `${what}。`,
  /** 形を確定した後に捨てたものの知らせ。 */
  discardedCut: '作成中の分断線を破棄しました',
  discardedCutAndTyped: '作成中の分断線と入力中の内容を破棄しました',
  discardedRegion: 'くり抜く形を破棄しました',
  discardedRegionAndTyped: 'くり抜く形と入力中の内容を破棄しました',
  discardedShape: '作成中の形を破棄しました',
  discardedShapeAndTyped: '作成中の形と入力中の内容を破棄しました',
  /** 表示する年の範囲を変えて、いまの年が範囲の外へ出たとき（確認せずに破棄する）。 */
  rangeClampedDiscarded: (year: string, what: string): string =>
    `表示年の範囲に合わせて ${year} へ移動したため、${what}。`,
  /** ファイルを開いたか新規にしたとき（聞かずに捨てる）。 */
  projectSwitchedDiscarded: (what: string): string => `前のプロジェクトを閉じたため、${what}。`,
  /** 設定を開いたまま文書が替わったとき（上の文の `what`）。 */
  discardedSettings: '設定画面で入力中だったプロジェクト設定を破棄しました',
} as const;

/**
 * 編集のツールの、オプションバーに出す名前（幅 112px）と対象欄の文言。ツールとの対応は
 * `tools.ts`。
 */
export const EDIT_TOOL_STRINGS = {
  select: OPTION_BAR_STRINGS.defaultToolName,
  vertex: '◇ 頂点',
  move: '✥ 移動',
  knife: '✂ 分割',
  reparent: '⇄ 所属',
  merge: '∪ 結合',
  ring: '◎ 穴・飛び地',
  drill: '⊙ 穴あけ',

  /** ［移動］で地物を選んだ後の案内。 */
  nextStepMove: '地物をドラッグして移動します',
  /** ［頂点］で面情報・線情報を選んだ後の案内。 */
  nextStepVertex: '頂点をドラッグすると移動し、辺の中点をドラッグすると頂点を追加します',
  /** ［頂点］で点情報を選んだ後の案内（辺が無い）。 */
  nextStepVertexPoint: '点をドラッグして移動します',
  /** ［頂点］で集約地物を選んだ後の案内（自身の頂点を持たない）。 */
  nextStepVertexAggregate: '集約地物には頂点がありません。末端地物を選択してください',

  /** 対象欄。例「アアウェン州（面・州）」。種類の日本語は `featureKindJaLabel` から取る。 */
  target: (name: string, kind: string): string => `${name}（${kind}）`,
  /** 選んだまま、その年には存在しない地物。「（未選択）」とは出さない。 */
  targetAbsent: (name: string | null): string =>
    name === null ? '（この年には存在しません）' : `${name}（この年には存在しません）`,
  /** 種別が付いているとき。 */
  targetWithKindLabel: (name: string, kind: string, kindLabel: string): string =>
    `${name}（${kind}・${kindLabel}）`,
  /** 複数を対象にするツールの対象欄。1 件のときは使わない。 */
  targetWithMore: (first: string, rest: number): string =>
    `${first} ほか ${String(rest)} 件`,
} as const;

/** 右サイドバーのうち、外枠の側が出す文言。一覧の文言は `LEDGER_STRINGS`。 */
export const SIDEBAR_CONTENT_STRINGS = {
  /** 一覧のその場編集が対象を解決できないとき（G-23 の共通枠へ出す）。 */
  quickEditNoTarget: (at: string): string =>
    `${at}にはその地物が存在しないため編集できません。存在する年へ移動してください。`,
  /** 一覧のその場編集が、その年には保存できないとき。 */
  quickEditNotSavable: (thisTime: string): string => `${thisTime}には保存できません。`,
} as const;

/** 深さの表示と、選んだ地物の上位・下位だけの表示（FR-42 / FR-43）の文言。 */
export const DISPLAY_CONTROL_STRINGS = {
  globalDepthLabel: '深さ',
  globalDepthHint: '指定した深さまで個別に表示し、それより下位は上位領域にまとめて表示します',
  focusLabel: '上位・下位領域のみ表示',
  focusDepthLabel: 'この地物の深さ',
  emphasizeLabel: '強調',
  clearFocusLabel: '解除',
  /** 「解除」の吹き出し（BH1-18）。何をやめるのかを言う。 */
  clearFocusHint: '上位領域と下位領域のみの表示を解除し、全体の深さ表示に戻します',
  /** 地物を選んでいないとき。部品を消すと幅が変わって地図が動くので、押せない形で残す。 */
  focusNoTargetLabel: '地物の選択が必要です',
  /** 押せない理由。 */
  focusNoTargetHint: '地物を選択すると、その上位領域と下位領域だけを別の深さで表示できます',
  /** 点・線は階層に含まれない（FR-34・FR-43）。 */
  focusNonAreaLabel: '面情報の選択が必要です',
  focusNonAreaHint: '点情報・線情報には上位領域と下位領域がありません。面情報を選択すると、その上位領域と下位領域だけを別の深さで表示できます',
  /** 選んだ地物が、いま見ている年に存在しないとき（名前の代わりに表示する。1-9）。 */
  focusAbsentLabel: (thisTime: string): string => `選択中の地物は${thisTime}に存在しません`,
  focusAbsentHint: (thisTime: string): string =>
    `選択中の地物は${thisTime}に存在しないため、上位領域と下位領域のみの表示はできません。地物が存在する年へ移動してください`,
  /** 深さの ＋ / − ボタンの読み上げ名（画面には記号しか出ない）。 */
  globalDepthDownLabel: '深さを下げる',
  globalDepthUpLabel: '深さを上げる',
  /** ▾ は `OptionPopover` が付ける。 */
  depthMenuLabel: '深さ',
} as const;

/** ツールチップの文。コマンドとツールの id で引く。 */
export const TOOLTIPS: Readonly<Record<string, string>> = {
  'file.new': '新しいプロジェクトを作成します',
  'file.open': 'プロジェクトファイルを開きます',
  'file.openBackup': '保存のたびに残るバックアップから選択して開きます（元のファイルは上書きしません）',
  'file.save': '現在のプロジェクトを保存します',
  'file.saveAs': '名前を付けて保存します',
  'edit.undo': '直前の操作を取り消します',
  'edit.redo': '取り消した操作をやり直します',
  'edit.delete': '選択中の地物を削除します',
  'edit.deselect': '地物と頂点の選択を解除します',
  'view.toggleViewMode':
    '閲覧のみと編集可能を切り替えます（閲覧のみの間は、地物やプロジェクトの設定を変更できません。閲覧・選択・年の移動はできます）',
  'view.focusMenuBar':
    'メニューバーにフォーカスします（矢印キーで選択し、Esc キーか F10 キーで元の場所へ戻ります）',
  'view.zoomIn': '地図を拡大します',
  'view.zoomOut': '地図を縮小します',
  'view.fitAll': '表示中の年に存在するすべての地物が収まる範囲を表示します',
  'view.fitSelection': '選択中の地物の全体が収まる範囲を表示します',
  'view.toggleGrid': 'グリッドの表示を切り替えます（保存される設定は変更されません）',
  'view.depthDown': '個別に表示する深さを 1 つ減らし、それより下位は上位領域にまとめて表示します',
  'view.depthUp': '個別に表示する深さを 1 つ増やし、より下位の領域まで表示します',
  'time.stepBack1': '表示中の年を 1 年前へ移動します',
  'time.stepForward1': '表示中の年を 1 年後へ移動します',
  'time.stepBack10': '表示中の年を 10 年前へ移動します',
  'time.stepForward10': '表示中の年を 10 年後へ移動します',
  'time.stepBack100': '表示中の年を 100 年前へ移動します',
  'time.stepForward100': '表示中の年を 100 年後へ移動します',
  'time.prevAnchor': '選択中の地物について、表示中の年より古い年にある歴史の錨へ移動します',
  'time.nextAnchor': '選択中の地物について、表示中の年より新しい年にある歴史の錨へ移動します',
  'time.focusYear': '時間軸の年入力欄にフォーカスします（年を数字で入力して Enter キーで移動）',
  'time.togglePlay': '時間軸の自動再生を開始／一時停止します',
  'time.back': '直前に表示していた年へ戻ります',
  'tools.settings': 'プロジェクト設定を開きます',
  'tools.search': '地物一覧の絞り込み欄へ移動します（名前・種別で絞り込めます）',
  'tools.jump': '地物名・年・コマンドを 1 つの入力欄から検索して移動します',
  'list.rename': '選択中の地物の名前を、地物一覧の行内で変更します',
  'tools.select': '選択ツールに切り替えます（地図をクリックして地物を選択します）',
  'tools.vertex': '頂点ツールに切り替えます（頂点や辺を選択して移動します。頂点の追加・削除もできます）',
  'tools.addFace': '面ツールに切り替えます（地図をクリックして頂点を配置します）',
  'tools.addLine': '線ツールに切り替えます（地図をクリックして頂点を配置します）',
  'tools.addPoint': '点ツールに切り替えます（地図をクリックして点を配置します）',
  'tools.ring': '穴・飛び地ツールに切り替えます（面に穴や飛び地を追加・削除します）',
  'tools.knife': '分割ツールに切り替えます（分断線を描いて地物を分割します）',
  'tools.drill': '末端地物に穴をあけ、その領域を新しい地物にするツールに切り替えます',
  'tools.reparent': '地物の所属（上位領域）を変更するツールに切り替えます',
  'tools.merge': '複数の地物を 1 つに結合するツールに切り替えます',
  'tools.survey':
    '距離を測ります（地図上で 2 点をクリックします）。もう一度押すと測量を終了します。閲覧のみの状態でも使えます',
  'edit.createAnchorHere':
    '表示中の年に、選択中の地物の歴史の錨を作成します（この年から形や名前を変更できます）',
  'edit.anchorItems':
    '選択中の地物の歴史の錨に、1 つ古い錨か 1 つ新しい錨の名前・形などを項目ごとに写します',
  'help.about': 'アプリの情報を表示します',
  'help.shortcuts': 'キーボードショートカットの一覧を表示します',
  'help.diagnostics': 'エラーログとアプリの概要を含む診断情報を表示します',
  // ツールの呼び方は {@link TOOL_LABELS} とそろえる。
  'add.point': '地図をクリックして点を配置します',
  'add.line': '地図をクリックして線を描きます',
  'add.area': '地図をクリックして面を描きます',
  'edit.select': '地物を選択します（移動するには［移動］を使います）',
  'edit.vertex': '頂点と辺を選択して移動します（追加・削除もできます）',
  'edit.move': '地物全体を移動します',
  'edit.knife': '地物を分割します（分断線を描きます）',
  'edit.reparent': '地物の所属（上位領域）を変更します',
  'edit.merge': '複数の地物を 1 つに結合します',
  'edit.ring': '面に穴や飛び地を追加・削除します',
  'edit.drill': '末端地物に穴をあけ、その領域を新しい地物にします',
} as const;

/** バージョン情報。版の値はビルドのときに入る（`__APP_VERSION__`）。 */
export const ABOUT_STRINGS = {
  title: 'バージョン情報',
  appName: 'gimoza',
  versionLabel: 'バージョン',
  description: '時系列地図アプリケーション（オフライン完結）。',
  close: '閉じる',
} as const;

/** ショートカット一覧。 */
export const SHORTCUTS_STRINGS = {
  title: 'ショートカット一覧',
  commandColumn: '操作',
  keyColumn: 'ショートカット',
  empty: 'ショートカットはありません。',
  /** 同じ操作のキーが 2 つ以上あるときのつなぎ。 */
  keySeparator: ' または ',
  /** キーの無いツールの、キーの欄。 */
  noToolKey: 'なし（ツールバーで選択）',
  close: '閉じる',
} as const;

/** 初回起動の案内（FR-118）。画面にあるものを名指しする。 */
export const FIRST_RUN_GUIDE = {
  heading: 'この画面の使い方',
  steps: [
    '年を移動しながら国境の歴史を作成するアプリです。画面下の時間軸で年を変更します。',
    '「閲覧のみ」では記録を変更できません（閲覧や年の移動はできます）。右上の編集ロックを「編集可能」にすると編集できます。操作を誤った場合は、ステータスバーの［元に戻す］または Ctrl+Z で取り消せます。',
    '国を描くときは、ツールバーの［▱ 面］を押し、地図をクリックして頂点を 3 個以上配置します。［閉じて確定］を押し、右サイドバーで名前を入力して［保存］を押します。',
    '右サイドバーの上段で地物を探し、下段の「選んだ地物」で編集します。［保存］は下段のいちばん下にあります。',
    '「歴史の錨」は、名前や形が変わった年の記録です（任意の目印を置くしおりではありません）。時間軸の歴史の錨の印を押すとその年に移動します。印が濃く高い箇所には複数の記録が集まっており、押すと拡大して表示されます。[ と ] で、より古い・より新しい年の記録へ移動できます。',
  ] as readonly string[],
  dismiss: '今後表示しない',
  close: '閉じる',
} as const;

export const SHELL_TEXT = {
  /** パネルの［×］の読み上げ用の名前。 */
  panelCloseAriaLabel: '閉じる',
  toolSelectAriaLabel: 'ツール選択',
  inspectGroupAriaLabel: '調べる',
  /** ツールのまとまりの名前（`tools.ts` の `TOOL_GROUPS`）。 */
  toolGroupSelect: '選択',
  toolGroupDraw: '描画',
  toolGroupShape: '形の編集',
  toolGroupRelate: '関係の変更',
  /** ツールチップにキーを添える形。 */
  toolKeyHint: (tip: string, keyLabel: string): string => `${tip}（${keyLabel}）`,
  /** 閲覧モードで押せない項目のツールチップ。1 行目に理由と解除の方法、2 行目に元の説明。 */
  viewOnlyHint: (tip: string): string =>
    `現在は「閲覧のみ」のため使えません。編集ロックを解除すると使えます。\n${tip}`,
  /** ファイル名の代わりに出す文。 */
  unsavedNewProject: '（新規・未保存）',
  destinationUndetermined: '保存先: 未確定',
  restoredFileLabel: (sourceName: string, savedAt: string): string =>
    `${sourceName}（${savedAt} の世代から復旧・保存先は未確定）`,
} as const;

/** 確認中に編集の状況が変わり、保留した操作を取り消した。 */
export const DEFERRED_INTENT_CHANGED = '確認中に編集状態が変わったため、操作を実行しませんでした。もう一度やり直してください。';

/** 確定処理の段の表示。分母があるのは実際に列挙できる区間又は解消する重なりだけ。 */
export const PROCESS_PROGRESS_STRINGS = {
  prepare: '編集内容を作成しています…',
  time: '記録の年代を確認しています…',
  constraints: '編集の制約を確認しています…',
  scope: '対象の地物を絞り込んでいます',
  shapes: '地物の形を生成しています',
  compare: '確定済みの重なりと比較しています',
  overlaps: '重なりを確認しています',
  detect: (action: string): string => `${action}…`,
  /** `pairs` は、その断面で重なりを調べる地物の組の番号と数。 */
  slice: (action: string, current: number, total: number, pairs?: { readonly current: number; readonly total: number }): string =>
    `${action}（断面 ${current}/${total}${pairs === undefined ? '' : `、${pairs.current}/${pairs.total}組`}）…`,
  trim: (round: number, current: number, total: number): string => `重なりを解消しています（${round}巡目 ${current}/${total}件）…`,
  finalCheck: '確定する形の整合性を確認しています…',
  command: '記録の準備をしています…',
  staleSave: '保存中に編集内容などが変わったため、保存しませんでした。もう一度保存してください。',
  staleEdit: '変更を計算している間に編集内容などが変わったため、記録しませんでした。もう一度やり直してください。',
  /** 面と頂点の移動・頂点の削除・存続期間の編集の計算を Esc か［キャンセル］でやめたとき。 */
  cancelledEdit: '計算を中止しました。変更は記録されていません。',
  /** 面と頂点の移動・頂点の削除・存続期間の編集の計算の間に、ほかの操作が来たとき。 */
  busyEdit: '変更を計算中のため、操作できません。計算が終わるまで待つか、Esc キーで中止してください。',
  staleResolve: '途中で編集内容などが変わったため、記録しませんでした。［キャンセル］で閉じてから、もう一度やり直してください。',
} as const;
