// テストの書き方の教訓を止める検査の、設定値と対象の一覧のただ 1 つの置き場
// （開発ガイド §1.6。`scripts/ui-text-rule.mjs` と同じ作り）。
//
// ESLint（`eslint.config.js`）、単体の走査（`src/test-support/test-lesson-rules.test.ts`）、
// E2E（`e2e/inc4-ledger.spec.ts`）がここを読む。

// ---- §5.40 直接利用する依存は直接依存として宣言する ----

/**
 * `devDependencies` を読み込んでよいファイル。ここに無いファイル（アプリの本体）は
 * `dependencies` だけを読み込める。
 */
export const DEV_DEPENDENCY_FILES = [
  '**/*.test.ts',
  '**/*.test.tsx',
  '**/*.test-d.ts',
  '**/*.config.ts',
  '**/*.config.js',
  '**/scripts/**',
  '**/e2e/**',
  '**/src/test-support/**',
  '**/src/test-setup.ts',
  '**/src/test-setup-dom.ts',
  '**/fixtures.ts',
  '**/fixtures-*.ts',
  '**/arbitraries.ts',
  '**/*-arbitraries.ts',
  '**/*.arbitraries.ts',
];

/**
 * package.json に載らなくてよい読み込み先。`electron` は開発依存に置くのが作法で、本体側
 * （`src/shell/**`）が実行時に読むのはアプリに同梱された本物なので、依存の宣言の検査から外す。
 */
export const CORE_MODULES = ['electron'];

// ---- §5.57 テストはソースや CSS を生のまま読まない ----

/** 生テキストの読み込みを禁じるファイル（テストと、テストの道具）。 */
export const RAW_TEXT_READ_FILES = [
  'src/**/*.test.ts',
  'src/**/*.test.tsx',
  'src/test-support/**/*.ts',
  'e2e/**/*.ts',
];

/** 改行を揃える入口そのものは読んでよい。 */
export const RAW_TEXT_READ_EXEMPT_FILES = ['src/test-support/read-source-text.ts'];

/**
 * ESLint の no-restricted-syntax に渡す条件。文字コードを渡す読み込みと、読んだものの文字列化を
 * 拾う。バイト列のまま読む `readFileSync(path)`（ZIP の中身や、バイトの一致の比較）は通す。
 * 例外は直前の行の `// eslint-disable-next-line no-restricted-syntax -- 理由`。
 */
export function rawTextReadRestrictedSyntax() {
  const message =
    'テストは生テキストを readFileSync で読まず、src/test-support/read-source-text.ts の readSourceText を通す（改行を揃える唯一の入口。開発ガイド §5.57）。テストの出力など、ソースや CSS でないものを読むなら理由を添えて eslint-disable-next-line する';
  const read = '/^(readFileSync|readFile)$/';
  return [
    { selector: `CallExpression[callee.name=${read}][arguments.length>=2]`, message },
    { selector: `CallExpression[callee.property.name=${read}][arguments.length>=2]`, message },
    {
      selector: `CallExpression[callee.property.name='toString'][callee.object.callee.name=${read}]`,
      message,
    },
  ];
}

// ---- §5.44 輪の入れ子の写しを作らない ----

/** 輪の入れ子を決める唯一の置き場（`nestRingsByContainment`）。ここだけが同じ名前を定義できる。 */
export const RING_NESTING_OWNER_FILE = 'src/domain/promotion/direct-domain.ts';

/**
 * ESLint の no-restricted-syntax に渡す条件。入れ子の決め方の写しを、よく使われた名前で止める
 * （切る・結合・穴あけの 3 か所に写しがあり、穴あけの写しだけが古い判定のまま残って B109 になった）。
 */
export function ringNestingRestrictedSyntax() {
  const message =
    '輪の入れ子は src/domain/promotion/direct-domain.ts の nestRingsByContainment を使い、写しを作らない（開発ガイド §5.44）';
  const names = '/^(reparentByContainment|nestRingsByContainment|ringContains|alignedRingContains)$/';
  return [
    { selector: `FunctionDeclaration[id.name=${names}]`, message },
    { selector: `VariableDeclarator[id.name=${names}]`, message },
  ];
}

// ---- §5.44 面積・長さ・距離の写しを作らない（B325） ----

/** 面積・線の長さ・距離を測る唯一の置き場。ここだけが同じ名前を定義できる。 */
export const GEODESY_OWNER_FILE = 'src/domain/geo/geodesy.ts';

/**
 * ESLint の no-restricted-syntax に渡す条件。測り方の写しを、測地の関数の名前で止める
 * （刃物の片の面積に `multiPolygonAreaKm2` の写しが残っていて、面積を球の上で測る形に直すときに
 * 取り残されかけた。B325）。
 */
export function geodesyRestrictedSyntax() {
  const message =
    '面積・長さ・距離は src/domain/geo/geodesy.ts の関数を使い、写しを作らない（開発ガイド §5.44）';
  const names =
    '/^(ringAreaKm2|polygonAreaKm2|shapeAreaKm2|multiPolygonAreaKm2|lineLengthKm|equirectangularDistanceKm|greatCircleDistanceKm)$/';
  return [
    { selector: `FunctionDeclaration[id.name=${names}]`, message },
    { selector: `VariableDeclarator[id.name=${names}]`, message },
  ];
}

/**
 * React の `onWheel` の禁止（§5.81）。React は root へ passive で張るので、中の
 * `preventDefault()` は効かず、コンソールにエラーが出る。
 */
export function reactWheelRestrictedSyntax() {
  return [
    {
      selector: "JSXAttribute[name.name='onWheel']",
      message:
        'React の onWheel では preventDefault が効かない。useEffect の中で addEventListener(\'wheel\', 処理, { passive: false }) を張る（開発ガイド §5.81）。',
    },
  ];
}

/**
 * 点の包含の述語。輪の包含を「先頭の頂点 1 点」でこれに聞くと、先頭の頂点が縁に乗ったときに
 * 「中に無い」と読む（B109。bughunt2 でも結合と刃物で同じ形を直した）。輪どうしは
 * `ringStrictlyContains` を使う。走査は `src/test-support/test-lesson-rules.test.ts`。
 */
export const POINT_CONTAINMENT_PREDICATES = ['pointInPolygon'];
/** 走査の例外の注記。直前の行に `// 1 点の判定: 理由` と書く。 */
export const FIRST_VERTEX_PROBE_NOTE = '1 点の判定:';

// ---- §5.44 その年の上位領域は effectiveParentId で読む（B191） ----

/**
 * 画面（`src/ui`）と描画（`src/render`）の本体で、`.parentId` を生のまま読んでよいファイルと、その理由。
 *
 * 地物の記録の `parentId` は、上位領域がその年に存在しなくても上位領域を指したまま残る（B191 の所有者の答え
 * 「上位領域が存在しない年は、読む側で最上位と読む。錨は増やさない」）。年の断面で「その年の上位領域」を読む
 * ときは `src/domain/hierarchy/effective-parent.ts` の `effectiveParentId`（か、それを通る `buildForest`）を使う。
 * 生の値で足りるのは、記録どうしの比較・記録への写し・その年で引き直して居なければ落とす読み方だけで、その
 * 理由をここに書く。走査は `src/test-support/test-lesson-rules.test.ts`。一覧に無いファイルで読むと落ち、
 * 一覧にあるのに読まなくなったファイルも落ちる（一覧を実態に合わせる）。
 *
 * 名前で拾うので、地物でないもの（一覧の行・行き先・後の記録の所属）の `parentId` も当たる。
 */
export const RAW_PARENT_ID_READ_FILES = {
  'src/ui/App.tsx':
    '「終わったことにする」の断りの親の名前はその年で引き直す（featureByIdAt。居なければ記録の持ち主へ落ちる）。後の記録の所属（laterAffiliations）は、その記録の年で名前を引く',
  'src/ui/add-settle-note.ts':
    '描いた地物の記録の上位領域が、どこかの年に下位領域を持つ末端地物のまま残ったかを見る（年をまたぐ問いで、記録の所属で引く）',
  'src/ui/add/snap-ports.ts':
    '当たった面を指す地物がその年に居るかを見る（その面はその年に居るので実効と同じ）。断り文の親の名前はその年で引き直し、居なければ出さない。描いた形を含む面は effectiveParentId でたどる',
  'src/ui/consistency-binding.ts':
    '確定の前後の記録どうしの比較。下位領域を持つかを引くのはその年に居る地物だけなので、居ない親の id が集合に混じっても効かない',
  'src/ui/discovery/FeatureLedger.tsx':
    '選んだ地物の家族に親の id を足すだけ。その年に居ない親は一覧の行に無いので効かない（親子は森で引く）',
  'src/ui/discovery/ledger-source.ts':
    '一覧の材料へ記録の所属を写す（親子は森で引く）。代表点の子の束は集約地物の側から引くので、居ない親の束は使われない',
  'src/ui/discovery/ledger.ts':
    '同名の見分けの親の名前を、その年の一覧の行から引く。引けなければ「最上位」と出す',
  'src/ui/property/PropertyPanel.tsx':
    '上位領域の欄。名前はその年の地物で引き直し（featureAt）、居なければ最上位と出す',
  'src/ui/property/anchor-diff.ts': '錨と錨の差分。記録どうしの比較なので生の値が正しい',
  'src/ui/reparent/ParentTreePicker.tsx': '親選びの木の材料へ記録の所属を写す。木は森（buildForest）で組む',
  'src/ui/reparent/carry-notice.ts': '行き先（CarryDestination）の上位領域。地物の記録ではなく、行き先はその年に居る',
};

// ---- §5.64 と §5.39 の走査 ----

/** 走査の対象（リポジトリ直下からの相対パス）。 */
export const SCAN_TEST_FILE_PATTERN = /\.test\.tsx?$|^e2e\/.*\.ts$/;
/** §5.39 では、検査が使う見本の組み立ても対象に足す。 */
export const SCAN_FIXTURE_FILE_PATTERN = /(^|\/)fixtures[^/]*\.ts$|(^|[/.-])arbitraries\.ts$/;

/** §5.64: 画面の言葉を当てて要素を探す呼び出しの、探し方の部分。 */
export const TEXT_QUERY_NAME_PATTERN =
  /^(?:get|getAll|find|findAll|query|queryAll)By(Role|Text|LabelText|Label|PlaceholderText|Placeholder|Title|AltText|DisplayValue)$/;

/**
 * §5.64 の例外の注記。直前の行に `// 文言の固定: 理由` と書く。「この日本語が出ること」自体を
 * 固定する回帰の検査だけに使う。
 */
export const TEXT_LOCK_NOTE = '文言の固定:';

/**
 * §5.39 の例外の注記。直前の行に `// キャストの例外: 理由` と書く。型を満たさない入力を
 * わざと渡す検査（読み込みの境界が壊れた入力を断るか、など）だけに使う。
 */
export const CAST_NOTE = 'キャストの例外:';

/**
 * 既存の違反の件数。増えたら赤。減らしたら赤にして、ここの数も下げさせる（下げ忘れると、
 * その分だけまた増やせてしまう）。
 */
export const VIOLATION_LIMITS = {
  /** §5.64 テストの中で、要素を探す言葉に日本語を直書きしている所。 */
  textQueryLiterals: 215,
  /** §5.39 オブジェクトリテラルをドメイン型へキャストしている所。 */
  domainLiteralCasts: 39,
};

// ---- §5.65 見た目のベースラインの置き場 ----

/** `playwright.config.ts` の `snapshotPathTemplate` のあるべき値。 */
export const SNAPSHOT_PATH_TEMPLATE =
  '{snapshotDir}/{testFileDir}/{testFileName}-snapshots/{arg}{-snapshotSuffix}{ext}';

/** `e2e/` の下にあるべきベースラインの全部。足すときはここにも足す。 */
export const SNAPSHOT_FILES = {
  'sidebar-property.spec.ts-snapshots': [
    'sidebar-empty-win32.png',
    'sidebar-property-populated-win32.png',
  ],
  'ux-cluster.spec.ts-snapshots': ['shell-no-scrollbars-win32.png', 'timeline-readable-win32.png'],
};

// ---- A1 App の頂点の削除の束ね ----

/**
 * App が頂点の削除に使う束ねは `createVertexDeleteBinding` 1 本（形を変える編集の束ね。凹みを埋める削除が
 * 後の年の面を覆う形を板で止める）。単体テストはこの関数を直接呼ぶので、App の結線だけを別の束ねへ
 * 戻しても単体では捕まらない（GPT の審査）。App の変数の初期化がこの関数を呼ぶことをソースの走査で見る。
 */
export const VERTEX_DELETE_BINDING_WIRING = {
  file: 'src/ui/App.tsx',
  variable: 'vertexDeleteBinding',
  factory: 'createVertexDeleteBinding',
  /** 戻してはいけない束ね（全部の組を調べる束ね・形を変える編集の束ねを直に呼ぶ形）。 */
  forbidden: ['createLiveEditBinding', 'createLiveShapeEditBinding'],
};

// ---- §5.60 大規模データの E2E ----

/**
 * 5,000 件の合成データを載せて一覧の件数に出るまでの上限（ミリ秒）。実測は単独で 0.3 秒弱、
 * 全件の E2E と単体を同時に回しても 0.4 秒弱。崩れた形（1 本の錨に全部詰める）は 10 分でも
 * 終わらないので、その間の十分に余裕のある値にする。
 */
export const SYNTHETIC_LOAD_LIMIT_MS = 30_000;
