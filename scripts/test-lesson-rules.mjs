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

/** 検査のためだけにあるソース。本体からの参照を禁止する。 */
export const TEST_ONLY_SOURCE_FILES = [
  'src/**/*.test.{ts,tsx}',
  'src/**/*.test-d.ts',
  'src/**/__bughunt__/**',
  'src/test-support/**',
  'src/test-setup.ts',
  'src/test-setup-dom.ts',
  'src/**/fixtures*.{ts,tsx}',
  'src/**/{arbitraries,*-arbitraries,*.arbitraries}.{ts,tsx}',
  'src/render/fake-canvas.ts',
];

/** 計測用の入口は描画を検査する道具で、本体からは読まない。
 *  計測側には FakeCanvasSurface を使う意図がある。domain/perf は除外せず検査する。 */
export const MEASUREMENT_ONLY_SOURCE_FILES = [
  'src/render/feature-benchmark.ts',
  'src/render/perf/**',
];

/**
 * package.json に載らなくてよい読み込み先。`electron` は開発依存に置くのが通例で、本体側
 * （`src/shell/**`）が実行時に読むのはアプリに同梱された実行環境なので、依存宣言の検査から外す。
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
 * ESLint の no-restricted-syntax に渡す条件。入れ子判定の重複実装を、よく使われる名前で禁止する
 * （分割・結合・穴あけの 3 か所にコピーがあり、穴あけのものだけが古い判定のまま残って B109
 * になった）。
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

// ---- §5.44 輪どうしの関係（収まる・重なる）の写しを作らない ----

/** 輪が別の輪に収まるか・土地が重なるかを判定する唯一の定義場所。このファイルでのみ該当の名前を定義できる。 */
export const RING_RELATION_OWNER_FILE = 'src/domain/geometry/ring-relation.ts';

/**
 * ESLint の no-restricted-syntax に渡す条件。輪どうしの関係の重複実装を、これまで使われてきた名前で禁止する
 * （重なりの判定が集合演算の結果の検査と輪の入れ子の検査の 2 か所にあり、片方だけを直して B613 と B635 に
 * 分かれた）。テストでは後の設定でルールを上書きするため、照合用の独自関数を持てる。別の名前で書いた
 * 重複実装は検出できない。
 */
export function ringRelationRestrictedSyntax() {
  const message =
    '輪が輪に収まるか・土地が重なるかは src/domain/geometry/ring-relation.ts の関数を使い、写しを作らない（開発ガイド §5.44）';
  const names =
    '/^(ringsOverlap|piecesSolidOverlap|landsOverlap|ringsProperlyCross|ringContainment|ringStrictlyContains|ringLiesWithinRing)$/';
  return [
    { selector: `FunctionDeclaration[id.name=${names}]`, message },
    // 判定の結果を同じ名前の変数で受けるのは写しではないので、関数の定義だけを止める。
    { selector: `VariableDeclarator[id.name=${names}][init.type=/Function/]`, message },
  ];
}

// ---- §5.44 面積・長さ・距離の写しを作らない（B325） ----

/** 面積・線の長さ・距離を測る唯一の置き場。ここだけが同じ名前を定義できる。 */
export const GEODESY_OWNER_FILE = 'src/domain/geo/geodesy.ts';
/** 記録された輪（世界を一周する輪を含む）の面積の唯一の置き場。輪 1 本の測り方は {@link GEODESY_OWNER_FILE} を呼ぶ。 */
export const RECORDED_AREA_OWNER_FILE = 'src/domain/world-ring/recorded-shape.ts';
const GEODESY_NAMES = 'ringAreaKm2|multiPolygonAreaKm2|lineLengthKm|equirectangularDistanceKm|greatCircleDistanceKm';
const RECORDED_AREA_NAMES = 'polygonAreaKm2|shapeAreaKm2';

/**
 * ESLint の no-restricted-syntax に渡す条件。計測処理の重複実装を、測地関数の名前で禁止する（刃物の
 * 片の面積に `multiPolygonAreaKm2` のコピーが残っており、面積を球面上で計測する形に直す際に取り
 * 残されかけた。B325）。定義元のファイルでは、自身が持たないほうの名前だけを禁止する。
 */
export function geodesyRestrictedSyntax(ownerFile) {
  const message =
    '面積・長さ・距離は src/domain/geo/geodesy.ts と src/domain/world-ring/recorded-shape.ts の関数を使い、写しを作らない（開発ガイド §5.44）';
  const names =
    ownerFile === GEODESY_OWNER_FILE ? `/^(${RECORDED_AREA_NAMES})$/`
    : ownerFile === RECORDED_AREA_OWNER_FILE ? `/^(${GEODESY_NAMES})$/`
    : `/^(${GEODESY_NAMES}|${RECORDED_AREA_NAMES})$/`;
  return [
    { selector: `FunctionDeclaration[id.name=${names}]`, message },
    { selector: `VariableDeclarator[id.name=${names}]`, message },
  ];
}

/** 地図の座標（経度・緯度の平面）上の輪の面積を求める唯一の定義場所。このファイルでのみ該当の名前を定義できる。 */
export const PLANAR_AREA_OWNER_FILE = 'src/domain/geo/planar-area.ts';

/**
 * ESLint の no-restricted-syntax に渡す条件。平面の面積（靴紐公式）のコピーを、使われてきた名前で
 * 検出して止める（同じ式が 5 つのファイルにコピーされており、そのうち 2 つは同じ名前だった）。
 * 惑星上の面積は上の `geodesyRestrictedSyntax` が止める。テスト（`RAW_TEXT_READ_FILES`）は後の設定で
 * 規則が丸ごと上書きされるため対象外となり、本体とは別に面積を求める自前の関数を持てる。名前の無い
 * 式で書いたコピーは検出できない。
 */
export function planarAreaRestrictedSyntax() {
  const message =
    '地図の座標の上の輪の面積は src/domain/geo/planar-area.ts の planarRingSignedAreaX2 を使い、写しを作らない（開発ガイド §5.44）';
  const names = '/^(planarRingSignedAreaX2|ringSignedAreaX2|planarRingArea2|ringAreaAbs|ringArea)$/';
  return [
    { selector: `FunctionDeclaration[id.name=${names}]`, message },
    { selector: `VariableDeclarator[id.name=${names}]`, message },
  ];
}

// ---- §5.44 錨が実際に効く終わりの写しを作らない ----

/** 錨が実際に効く終わり（`effectiveEnd`）の唯一の置き場。ここだけが同じ名前を定義できる。 */
export const EFFECTIVE_END_OWNER_FILE = 'src/domain/anchor-series.ts';

/**
 * ESLint の no-restricted-syntax に渡す条件。歴史の錨が実際に有効な終了年を求める処理のコピーを、
 * 使われてきた名前で検出して止める（同じ本体の関数が 3 つのファイルに別名でコピーされており、その
 * 配置が循環 import も生んでいた）。名前の無い式で書いたコピーは検出できない。
 */
export function effectiveEndRestrictedSyntax() {
  const message =
    '錨が実際に効く終わりは src/domain/anchor-series.ts の effectiveEnd を使い、写しを作らない（開発ガイド §5.44）';
  const names = '/^(effectiveEnd|entryEffectiveEnd|effectiveEndIn)$/';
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

/** 値に `url()` を書けて、画像などの読み込みが起きる CSS の欄。 */
const LOADING_STYLE_KEYS = '^(background|backgroundImage|borderImage|borderImageSource|listStyle|listStyleImage|mask|maskImage|content|cursor|filter)$';

/**
 * `style` のうち画像を読み込めるプロパティへ値を渡すことの禁止（§5.126）。ファイル内の文字列に
 * `url("file://相手のPC/…")` と書かれていると、表示しただけで相手の PC へ接続してしまう。
 */
export function loadingStyleRestrictedSyntax() {
  return [
    {
      selector: `JSXAttribute[name.name='style'] Property[key.name=/${LOADING_STYLE_KEYS}/]:not([value.type='Literal'])`,
      message:
        'この CSS の欄は url() を受け付けるので、値を渡さない。色は backgroundColor に渡す（開発ガイド §5.126）。',
    },
  ];
}

/**
 * 点の包含判定を行う関数。輪の包含を「先頭の頂点 1 点」だけでこの関数に渡すと、先頭の頂点が境界に
 * 乗ったときに「含まれない」と判定される（B109。bughunt2 でも結合と刃物で同じ問題を直した）。
 * 輪どうしの判定には `ringStrictlyContains` を使う。走査は
 * `src/test-support/test-lesson-rules.test.ts`。
 */
export const POINT_CONTAINMENT_PREDICATES = ['pointInPolygon', 'pointInCells', 'locatePointInMultiPolygon'];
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
  'src/ui/property/anchor-edit-values.ts': 'ほかの錨から項目を写す表に、歴史の錨に書いてある上位領域をそのまま見せる（写す値そのもの）',
  'src/ui/add-settle-note.ts':
    '描いた地物の記録の上位領域が、どこかの年に下位領域を持つ末端地物のまま残ったかを見る（年をまたぐ問いで、記録の所属で引く）',
  'src/ui/add/snap-ports.ts':
    '当たった面を指す地物がその年に居るかを見る（その面はその年に居るので実効と同じ）。断り文の親の名前はその年で引き直し、居なければ出さない。描いた形を含む面は effectiveParentId でたどる',
  'src/ui/vertex-divergence-gate.ts':
    '確定の関門で、直轄領の記録の所属から、境目を足す上位領域を拾う（記録をまたいで拾う。その年に存在するかは断面で引き直す）',
  'src/ui/consistency-overlap-detector.ts':
    '確定の前後の記録どうしの比較。下位領域を持つかを引くのはその年に居る地物だけなので、居ない親の id が集合に混じっても効かない',
  'src/ui/discovery/ledger-source.ts':
    '一覧の材料へ記録の所属を写す（親子は森で引く）。代表点の子の束は集約地物の側から引くので、居ない親の束は使われない',
  'src/ui/discovery/ledger.ts':
    '同名の見分けの親の名前を、その年の一覧の行から引く。引けなければ「最上位」と出す',
  'src/ui/property/derived-values.ts':
    '右サイドバーと詳細パネルの上位領域の欄。名前はその年の地物で引き直し（featureAt）、居なければ最上位と出す',
  'src/ui/property/anchor-diff.ts': '錨と錨の差分。記録どうしの比較なので生の値が正しい',
  'src/ui/merge/MergeOptionsDialog.tsx':
    '地物の記録ではなく、ダイアログで選んだまとめ方（MergeCarriedChoice）の値。その年の候補に居なければ既定へ戻す',
  'src/ui/reparent/useReparentTool.ts':
    '地物の記録ではなく、確定へ渡した行き先の選択（ParentDecision）の値。重なりの画面をやめたとき、選んでいた行き先へ戻す',
  'src/ui/reparent/ParentTreePicker.tsx': '親選びの木の材料へ記録の所属を写す。木は森（buildForest）で組む',
  'src/ui/reparent/record-preview.ts': '試した提案で新設する段のIDをたどり、差分の直轄領の記録が指す上位領域の記録名を parentLookAt で読む。実効の親子や存在の断面は判定しない',
  'src/ui/property/unend-confirm.ts':
    '終わりを外す・延ばす前の確認の材料。記録どうしの所属の比較（後の記録・下位領域がこの地物を指すか・直轄領が指すか）と、指す上位領域が延ばした期間に存在するかの区間計算（existenceIntervals）で、年の断面の上位領域そのものは読まない。所属の言い方は記録の所属で引く（存在しない期間は「戻らない上位領域」の行で別に言う）',
  'src/ui/consistency-interval-binding.ts':
    '終わりを延ばすときの所属の選び方を書き込む側。後の記録の所属（laterDifferentParentOf が記録から引いた値）を延ばした期間の錨へ書くので、生の値が正しい',
};

/**
 * §5.107: 経度の継ぎ目を畳まない座標の比べ（この名前の関数）を呼んでよい本体のファイルと、その理由。
 *
 * 記録の中の同じ点は、経度 180 と -180 の 2 通りの表記と、目盛りの外と上の 2 通りの末尾の桁を持ちうる。
 * 「同じ点か」「動いていないか」を問う比べは `src/domain/geo/seam.ts` の `samePointAcrossSeam`（文字列の鍵は
 * `samePointKey`）を使う。畳まない比べで足りるのは、同じ id の体の記録が表記まで揃っているかを問う所・連続の
 * 座標に揃えた後の幾何・画面のポインタの位置どうしだけで、その理由をここに書く。走査は
 * `src/test-support/test-lesson-rules.test.ts`。一覧に無いファイルで呼ぶと落ち、一覧にあるのに呼ばなくなった
 * ファイルも落ちる（一覧を実態に合わせる）。
 *
 * 名前で拾うので、`a.lon === b.lon` と直に書いた比べ・座標を文字列にして比べる鍵は拾わない。
 */
export const UNFOLDED_COORDINATE_COMPARES = ['quantizedEqual', 'coordinatesEqual'];
export const UNFOLDED_COORDINATE_COMPARE_FILES = {
  'src/domain/affiliation/returned-corners.ts':
    '再び存在する地物と隣で、同じ年に同じ id の体の記録が割れるかを問う。整合性の検査（`consistency.ts`）と同じ比べ（B730）',
  'src/domain/editing/drag-session.ts':
    'ポインタを押した位置と今の位置（どちらも画面から取った連続の座標）。記録の体どうしの比べではない',
  'src/domain/editing/shape-neutral-vertex.ts':
    '形を変えない頂点の部品。入れる前に同じ点の体の表記を揃えたか・揃えた後も記録が割れるかを問う所と、付け替え・落とす所で、同じ年に同じ id の体の記録が割れるかを問う（B357・B368）',
  'src/domain/editing/later-bodies.ts':
    '後の錨へ体を写す所（`vertex-track-follow.ts`）が集める動きの有無を先に答える。同じ問いなので、表記の違いも違いと読む（B344・B490）',
  'src/domain/editing/settle-after-add.ts':
    '下位領域の形が変わる年を、直轄領の錨を割る年の候補にする。直轄領は下位領域の頂点を id で引くので、体の表記だけが変わる年も候補に入れる',
  'src/domain/editing/vertex-track-follow.ts':
    '後の錨へ体を写す所。同じ id の体の記録を年の中で表記まで揃えるので、表記の違いも違いと読む（B344）',
  'src/domain/editing/vertex-carry-forward.ts':
    '記録の体が変わるか（ビット）を問う。表記だけが変わる移動も後ろの錨へ配って揃える（B344）',
  'src/domain/geometry/predicates.ts':
    '長さ 0 の辺の数。連続の座標に戻した輪を渡す約束（`ui/ring-hierarchy-gate.ts` の `ringFlaws`・集合演算の出力）',
  'src/domain/knife/split-geometry.ts': '分ける線の切り口どうし・切り口と輪。面の基準の経度へ揃えた連続の座標で比べる',
  'src/domain/persistence/consistency.ts':
    '同じ年に効いている錨どうしで、同じ id の体の記録が揃っているか（表記の違いも食い違い。末尾の桁の違いは同じ座標）',
  'src/domain/persistence/repair.ts':
    '食い違いの検出と同じ判定で修復の対象を選び、正の体とビットで違う体を書き換える（記録を揃える）。「動かした記録か」は samePointAcrossSeam',
  'src/domain/promotion/fill-released-land.ts': '空いた土地の輪で、隣り合う角が同じ点になったか。集合演算の出力のままの連続の座標で比べる',
  'src/domain/shape-record.ts':
    '輪を作る頂点の記録が表記まで同じかを問う。新しく傷ができた輪を、保存済みの輪の持ち越しと混ぜない（B322）',
  'src/domain/vertex.ts': '頂点の値どうしの等しさ（id と体のビット）',
  'src/domain/vertex-coordinate-invariant.ts':
    '同じ番号の体の表記の割れ（同じ点だが表記が違う）を数える検査。同じ点かは samePointKey で先に分け、表記まで揃っているかだけを coordinatesEqual で問う',
  'src/domain/vertex-reuse.ts':
    '結合の結果地物が元の頂点の番号を使い回してよいかを、同じ id の体の記録が後ろの錨でも表記まで同じかで決める。表記が違うまま使い回すと、同じ年に同じ id の体の記録が割れる（B515）',
  'src/domain/spatial/overlap.ts':
    '経度をそろえる計算で座標が 1 つも変わらなかったかを問う（B819）。180 と -180 の違いは、そろえて変わったと読む',
  'src/domain/world-ring/world-land.ts':
    '土地の演算結果と読み直した記録の輪の表記が座標の末尾の桁まで一致した時だけ検算を省く。経度の表記や丸めが違えば省かない',
  'src/ui/map/edit-session-snapshot.ts':
    '動いた頂点に新しい番号を与えるか問う所。保存する体が動かす前の記録と表記まで同じなら旧番号を保つ。記録の経度が [-180, 180) の外にある頂点は、別に samePointAcrossSeam で同じ場所かを問う（頂点不変化）',
  'src/ui/consistency-command.ts':
    '確定の前後の錨で、同じ id の頂点の体の記録が変わったかを問う（取り消しの通知に、記録の変わった地物を入れる。B387）',
  'src/ui/vertex-divergence-gate.ts':
    '確定が作る同じ id の頂点の表記の食い違いを、データ整合性チェックと同じ比べで先に見つける',
};

// ---- §5.116 アプリが境へ出し入れする形を作らない頂点は、年を分けて持たない（B368） ----

/**
 * 表示中の年に歴史の錨を作成する書き込み（`anchor-series.ts` の `applyPastEdit`）を呼んでよいファイルと、その呼び出し
 * 回数。アプリが行う「形を作らない頂点（辺の途中に一直線に並ぶ頂点）の追加・削除」と「同じ位置の頂点の付け替え」は、
 * この関数を使わず `src/domain/editing/shape-neutral-vertex.ts` を使って前後の年の既存の歴史の錨へ書き込む（§5.116。
 * B368）。走査は `src/test-support/test-lesson-rules.test.ts` で行う。呼び出し回数が増えても減っても失敗するため、
 * 数と理由を実態に合わせること。
 */
export const PAST_EDIT_WRITE = 'applyPastEdit';
export const PAST_EDIT_WRITE_FILES = {
  'src/domain/editing/anchor-write.ts': {
    calls: 2,
    why: '形・属性が変わる地物の自分の歴史への書き込み（分割・穴あけで形を変える地物と、競合の解決で削る面の形は reshapeInOwnHistory。所属変更・合体（結合）で書き換える地物の記録は rewriteFeatureSnapshotAtTime）',
  },
  'src/domain/editing/apply-carve-proposal.ts': {
    calls: 1,
    why: '分割・穴あけの切り口を隣へ入れる所のうち、前の年へ入れると重なりや T 字ができるので部品が断った所（見ている年に錨を立てて入れる）',
  },
  'src/domain/editing/apply-proposal.ts': {
    calls: 2,
    why: '編集した地物の形・属性が変わる確定（利用者が自分でした頂点の削除・追加は、まっすぐな所でも見ている年から効く）。隣へ書くのは、形が本当に変わる所（動かした共有頂点）',
  },
  'src/domain/editing/recolor-at-time.ts': {
    calls: 1,
    why: '自動配色の色の書き込み（色が本当に変わる。見ている年から効く）',
  },
  'src/domain/editing/shared-edge-insert.ts': {
    calls: 1,
    why: '利用者が辺に足した頂点を、同じ辺を引く隣へ入れる（まっすぐな所でも見ている年から効く）。重なりのダイアログの削りと直轄領の交点は、前の年へ入れると重なりや T 字ができるので部品が断ったときだけ、ここで書く',
  },
  'src/domain/editing/connect-new-borders.ts': {
    calls: 1,
    why: '新しくできた境に、隣が途中の年から持つ（途中の年に無くす）頂点を、その年だけ入れる（原則 3。B815）',
  },
  'src/domain/editing/vertex-remap-snap.ts': {
    calls: 1,
    why: '頂点の付け替えを、見ている年から隣へ書く所。吸着で共有に変わる頂点（形が本当に変わる）と、分割・穴あけの角を前の年へ付け替えると重なりや T 字ができるので部品が断った所と、合体（結合）の頂点の付け替え（問 2 の段 Q2-9 で部品へ寄せる）',
  },
  'src/domain/editing/vertex-track-follow.ts': {
    calls: 1,
    why: '吸着先・使い回した頂点の後追い（後の年に相手の頂点が動く年で、追う側の錨を割る。形が本当に変わる）',
  },
  'src/domain/editing/shared-vertex-delete.ts': {
    calls: 1,
    why: '利用者が自分でした、一直線上の共有頂点の削除（見ている年から効く。所有者の答え 2026-12-13）',
  },
};

// ---- §5.114 その年に存在する地物は、記録から読み取る（問 2） ----

/**
 * 「記録が載っている区間」を返す関数。下位領域が 1 つも存在しない集約地物と、上位領域の記録がその年に集約地物として
 * 無い直轄領は、記録があっても存在しない（所有者の答え 2026-12-11。決まりは `src/domain/hierarchy/existence.ts`）。
 * 「その年に存在するか」「存在する区間」を判定する所では `existenceIntervals`（特定時点の一覧は `existingSliceAt`）を
 * 使う。記録の区間で足りるのは、記録を書く・揃える・記録そのものを表示する所だけで、その理由を下に書く。走査は
 * `src/test-support/test-lesson-rules.test.ts`。一覧に無いファイルで呼ぶとテストが失敗し、一覧にあるのに
 * 呼ばなくなったファイルも失敗する（一覧を実態に合わせる）。名前で検出するため、同じ名前の別の関数（`parent-carry.ts`
 * の中の `presenceOf`）も対象になる。
 */
export const RECORD_PRESENCE_READS = ['featurePresence', 'presenceOf'];
export const RECORD_PRESENCE_READ_FILES = {
  'src/domain/deletion/bundle.ts': '削除で終わったままでなくなる年に、切る記録が残っているかを問う。存在する年ではなく、記録のある年（B730）',
  'src/domain/affiliation/direct-domain-records.ts':
    '存在しなかった年の直轄領の記録を切るとき、切った後に自分の記録が 1 つでも残るかを見る（書く側。残らなければ切らない）',
  'src/domain/affiliation/interval-edit.ts':
    '存続期間の編集が、編集した地物自身の記録を切る・延ばす区間を数える（書く側）。合体が、合体した年から途切れずに続く主体の記録の区間を数える（`livePresence`。消える主体の記録を切る区間）',
  'src/domain/affiliation/own-series.ts': '記録の置き場を揃える（どの系列にどの年の記録があるか）',
  'src/domain/editing/apply-carve-proposal.ts':
    '分割・穴あけで新しくできた地物の終わりを、元の地物が自分の歴史で居なくなる年に合わせる（B77追記裁定。ほかの歴史の古い写しで不在が埋まらないよう自分の歴史だけを数える）',
  'src/domain/editing/settle-after-add.ts': '直轄領を削る年の境目（新しい面の記録が効く区間。書く側）',
  'src/domain/merge/result-direct-domain.ts':
    '合体（結合）の結果地物の直轄領に、主体の直轄領の番号を使い続けられるか（同じ番号の記録がほかの上位領域の下に残る区間。書く側）',
  'src/domain/promotion/fill-released-land.ts':
    '重なりの解決の前後の記録どうしを比べ、面の形が変わった区間を数える。土地と所属はその年の断面で読む',
};

/**
 * 画面（`src/ui`）と描画（`src/render`）の本体で、歴史の錨を 1 本ずつ `resolveAt` で参照してよいファイルと、その
 * 理由。`resolveAt` を包んでその年の記録を返す `RAW_RESOLVE_AT_WRAPPERS` の呼び出しも同じく数える（ラッパー経由で
 * チェックをすり抜けないようにするため）。その年の地物と頂点は `ui/live-lookup.ts` の `featuresAt`・`verticesAt`
 * （中核は `hierarchy/existence.ts` の `existingSliceAt`）で取得する。記録の錨そのものを扱う所（書き込み先の錨・
 * 記録どうしの比較・錨を表示する所）だけを並べる。走査は `src/test-support/test-lesson-rules.test.ts`。一覧に無い
 * ファイルで呼ぶとテストが失敗し、一覧にあるのに呼ばなくなったファイルも失敗する。
 */
/** `resolveAt` と、それを包んでその年の記録を返す関数（`domain/editing/containing-history.ts`）。 */
export const RAW_RESOLVE_AT_WRAPPERS = ['resolveAt', 'recordInSeriesAt', 'featureRecordAtIn'];

export const RAW_RESOLVE_AT_FILES = {
  'src/ui/same-records.ts': '編集の前後の記録どうしを比べる（極の頂点だけを動かして、どの年の形も変わらなかったか）',
  'src/ui/consistency-resolution.ts': 'B198: 切り口を後の年で引き直す前に、解決前の記録で同じ錨が効くことを確かめる（別の錨の形を戻さない）。削りを止める年に、直轄領の記録が続いているかを見る。地物の存在と座標は断面で読む',
  'src/ui/consistency-interval-binding.ts': '存続期間の編集の前後の記録どうしを比べる（新しく効くようになった区間）',
  'src/ui/vertex-divergence-gate.ts': '確定の前後の記録どうしを比べる（共有頂点の座標の食い違い）',
  'src/ui/followed-ring-checks.ts': '削った面が残した面の頂点に追従する前と後の、同じ年の記録どうしを比べる（輪が壊れたか）',
  'src/ui/consistency-overlap-detector.ts':
    '確定の前後の記録どうしを比べる（後の年の切れ目で、錨の変わる履歴の地物の形と所属が前の切れ目と同じか）',
  'src/ui/file-ops/FileOpsController.tsx': '保存の前の確認の文に出す名前を、その年の記録から引く（記録の食い違いを言う文）',
  'src/ui/property/PropertyPanel.tsx': '右の欄の歴史の錨の一覧で、その年に効いている錨に印を付ける（記録そのものを見せる）',
  'src/ui/property/edit-plan.ts': '「閲覧のみ」のとき、その年に効いている歴史の錨の開始年を言う（存在する年でだけ引く）',
  'src/ui/property/interval-edit.ts':
    '［○年で終了する］で終わりを書く錨を引く（書く側）。押せるかは、その年に存在するか（featureByIdAt）で決める',
  'src/ui/ring-hierarchy-gate.ts': '編集の前のその年の面を、編集した地物の自分の歴史の錨から引く（記録どうしの比べ）',
  'src/ui/property/useAnchorEdit.ts': 'ほかの錨から項目を写す錨（その年に効いている記録そのもの）を、編集メニューから引く',
  'src/ui/property/derived-values.ts':
    '選んだ面の輪郭の種類を、その面の自分の歴史の錨の輪から引く（一周と記録したか）。その年に存在しない地物では、右の欄がこの行を出さない。下位領域は断面で読む',
  'src/ui/time/governing-series.ts': 'その年に効いている錨の地物と頂点の数（記録そのものを見せる）',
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
 * §5.39 の例外用コメント。直前の行に `// キャストの例外: 理由` と書く。型を満たさない入力を
 * 意図的に渡すテスト（読み込み境界で壊れた入力を拒否できるか、など）にのみ使う。
 */
export const CAST_NOTE = 'キャストの例外:';

/**
 * 既存の違反の件数。増えたら失敗になる。減らした場合も失敗にして、ここの件数を下げるようにする
 * （下げ忘れると、その分だけ違反を再び増やせてしまう）。
 */
export const VIOLATION_LIMITS = {
  /** §5.64 テストの中で、要素を探す言葉に日本語を直書きしている所。 */
  textQueryLiterals: 94,
  /** §5.39 オブジェクトリテラルをドメイン型へキャストしている所。 */
  domainLiteralCasts: 35,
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
 * App が頂点の削除に使うバインディングは `createVertexDeleteBinding` 1 つ（形状を変更する編集の
 * バインディング。凹みを埋める削除がより新しい年の面を覆う形状をダイアログで止める）。単体テストはこの
 * 関数を直接呼ぶので、App の結線だけを別のバインディングへ戻しても単体テストでは検出できない（GPT の
 * 審査）。App の変数の初期化がこの関数を呼ぶことをソースコードの走査で確認する。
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
 * 5,000 件の合成データを読み込んで一覧の件数に表示されるまでの上限（ミリ秒）。実測は単独で 0.3
 * 秒弱、全件の E2E と単体テストを同時に実行しても 0.4 秒弱。問題のある形（1 本の錨に全部詰める）は
 * 10 分でも終わらないので、その間の十分に余裕のある値にする。
 */
export const SYNTHETIC_LOAD_LIMIT_MS = 30_000;
