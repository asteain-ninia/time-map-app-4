// 穴あけのツールの文。確定を断る文は `domain/drill/messages.ts` にある。

export const DRILL_STRINGS = {
  /** 対象をまだ選んでいない。 */
  guideSelectTarget: '穴をあける末端地物をクリックして選択してください。',
  /** 点を打っている。 */
  guideDrawRegion: 'くり抜く領域の頂点をクリックして配置してください（3 点以上で確定できます）。',
  /** 1〜2 点置いた後の案内。`n` は足りない数。 */
  guideDrawRegionMore: (n: number): string => `あと ${String(n)} 点で確定できます。`,
  /** 確定できる点数になった後の案内。角括弧の中は `confirmRegion` と同じ名前。 */
  guideDrawRegionReady: '頂点を追加するか、［穴あけを確定］または Enter キーで確定します。',
  /** 名前を入れている。 */
  guideEnterProperties: '作成する新しい地物のプロパティを入力してください。',
  confirmRegion: '穴あけを確定',
  /** 点を 1 つ戻す。 */
  undoVertex: '1 つ戻す',
  /** 全部やめる。 */
  cancel: 'キャンセル',
  /** 名前を入れている間の案内。入力場所が右サイドバーなので、そこまで明記する。 */
  nextStepEnterProperties: '右サイドバーで名前を入力し、［保存］を押してください',
  /** 名前を入れている間に、地図を押したとき。 */
  mapLockedWhileNaming:
    '穴あけを確定するまで地図の地物は操作できません。右サイドバーで名前を入力し、［保存］を押してください。',
  conflictPaused: '重なりの解決待ちです。',
  /** 集約地物を押したとき。 */
  notLeaf: '集約地物のため、穴をあけられません。末端地物を選択してください。',
  /** 途中で対象が無くなったとき（年を動かした・消した）。 */
  targetGone: '対象の面情報が見つかりませんでした。別の末端地物を選び直してください。',
  /** 対象の欄の先頭に出す段階表示。「1/3」だけだと「3 件中 1 件」と読めるので、「手順」を付ける。 */
  stage: (step: number): string => `手順 ${String(step)}/${String(DRILL_STEP_COUNT)}`,
} as const;

/** 段の数。1 = 対象を選ぶ、2 = くり抜く形を描く、3 = 名前を入れる。 */
export const DRILL_STEP_COUNT = 3;

