import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import importPlugin from 'eslint-plugin-import';
import globals from 'globals';

import {
  UI_TEXT_EXEMPT_FILES,
  UI_TEXT_TABLE_FILES,
  uiTextRestrictedSyntax,
} from './scripts/ui-text-rule.mjs';
import {
  CORE_MODULES,
  DEV_DEPENDENCY_FILES,
  TEST_ONLY_SOURCE_FILES,
  MEASUREMENT_ONLY_SOURCE_FILES,
  EFFECTIVE_END_OWNER_FILE,
  GEODESY_OWNER_FILE,
  PLANAR_AREA_OWNER_FILE,
  RAW_TEXT_READ_EXEMPT_FILES,
  RAW_TEXT_READ_FILES,
  RECORDED_AREA_OWNER_FILE,
  RING_NESTING_OWNER_FILE,
  RING_RELATION_OWNER_FILE,
  effectiveEndRestrictedSyntax,
  geodesyRestrictedSyntax,
  planarAreaRestrictedSyntax,
  rawTextReadRestrictedSyntax,
  ringNestingRestrictedSyntax,
  ringRelationRestrictedSyntax,
  loadingStyleRestrictedSyntax,
  reactWheelRestrictedSyntax,
} from './scripts/test-lesson-rules.mjs';

// 層の依存の向き。違反は下の import/no-restricted-paths が止める。
//
// - domain: ほかの層を読まない。
// - render: domain だけ。
// - ui: domain と render。
// - shell: domain だけ。
const layerBoundaries = {
  rules: {
    'import/no-restricted-paths': [
      'error',
      {
        zones: [
          { target: './src/domain', from: './src/render' },
          { target: './src/domain', from: './src/ui' },
          { target: './src/domain', from: './src/shell' },
          { target: './src/render', from: './src/ui' },
          { target: './src/render', from: './src/shell' },
          { target: './src/shell', from: './src/ui' },
          { target: './src/shell', from: './src/render' },
        ],
      },
    ],
  },
};

// 本体から、検査の部品と計測専用の入口を読まない。読み込み先のパスを解決して決めるので、
// 相対パスの別の書き方や再エクスポートも止まる。
const productionImportBoundary = {
  files: ['src/**/*.{ts,tsx,js,mjs}'],
  ignores: [...TEST_ONLY_SOURCE_FILES, ...MEASUREMENT_ONLY_SOURCE_FILES],
  rules: {
    'import/no-restricted-paths': [
      'error',
      {
        zones: [
          ...layerBoundaries.rules['import/no-restricted-paths'][1].zones,
          ...[...TEST_ONLY_SOURCE_FILES, ...MEASUREMENT_ONLY_SOURCE_FILES].map((file) => ({
            target: './src',
            from: `./${file}`,
            message: '本体から検査・計測専用の部品を読まない。',
          })),
        ],
      },
    ],
  },
};

// 外から来たデータは、必ず `parseManifest`（Zod の検査）を通して読む。`deserialize` は検査済みの
// `Manifest` を受け取る前提なので、生の値を渡すと、検査していないデータが入る。そこで、
// persistence の外からは `deserialize` も `./persistence/serialize` も読めないようにする。
const persistenceBoundary = {
  files: ['src/**/*.{ts,tsx}'],
  ignores: ['src/domain/persistence/**'],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        paths: [
          {
            name: '@/domain/persistence/serialize',
            importNames: ['deserialize'],
            message:
              'External input must pass through parseManifest (the Zod boundary), not deserialize directly (R8 / FR-104).',
          },
          {
            // index は今 `deserialize` を出していないが、また出しても通らないように、
            // 名前でも止める。
            name: '@/domain/persistence',
            importNames: ['deserialize'],
            message:
              'deserialize is persistence-internal; external input must pass through parseManifest (the Zod boundary) (R8 / 受け入れ基準8).',
          },
        ],
        patterns: [
          {
            group: ['**/persistence/serialize', '**/persistence/serialize.*'],
            importNames: ['deserialize'],
            message:
              'Import parseManifest from persistence (the Zod boundary); deserialize must not be called on unvalidated input (R8).',
          },
          {
            // index を通した読み込みも、どの書き方でも止める。
            group: [
              '**/persistence',
              '**/persistence/index',
              '**/persistence/index.*',
            ],
            importNames: ['deserialize'],
            message:
              'deserialize must not be imported via the persistence barrel; route external input through parseManifest (the Zod boundary) (R8 / 受け入れ基準8).',
          },
        ],
      },
    ],
  },
};

// 分割・穴あけ・結合の案を確定まで通す検査は、画面と同じ頂点の判定を渡す
// `src/test-support/screen-proposals.ts` を使う。案の関数を直接呼ぶと、判定を渡し忘れても型では
// 気付けず、画面では起きない番号の使い方を確かめてしまう。形だけを調べる単体（domain の
// knife・drill・merge・geo・__bughunt__）は対象にしない。
const screenProposals = {
  files: ['src/**/*.test.{ts,tsx}', 'src/**/fixtures*.{ts,tsx}', 'src/test-support/**/*.ts'],
  ignores: ['src/domain/{knife,drill,merge,geo,__bughunt__}/**', 'src/test-support/screen-proposals.ts'],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        ...persistenceBoundary.rules['no-restricted-imports'][1],
        patterns: [
          ...persistenceBoundary.rules['no-restricted-imports'][1].patterns,
          {
            regex: '(^|/)((knife|drill|merge)(/index|/proposal)?|drill/drill)$',
            importNames: ['assembleSplitProposal', 'drillRegion', 'buildMergeProposal'],
            message: '検査では src/test-support/screen-proposals.ts の splitOnScreen・drillOnScreen・mergeOnScreen を使う（画面と同じ頂点の判定を渡す）。',
          },
        ],
      },
    ],
  },
};

export default tseslint.config(
  {
    // 対象にしないもの。
    //
    // - derle-import: デーレ界の実データと、それを調べる補助。
    // - `_*`: 調べものの使い捨てのスクリプト。外さないと、本物の指摘が埋もれる。
    // - manual/dist: マニュアルの書き出し。元は manual/site と manual/tools にある。
    ignores: ['out/**', 'dist/**', 'build/**', 'node_modules/**', 'derle-import/**', 'manual/dist/**', '_*'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx}'],
    plugins: {
      import: importPlugin,
    },
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        ...globals.node,
        ...globals.browser,
      },
    },
    settings: {
      'import/resolver': {
        typescript: {
          project: ['./tsconfig.node.json', './tsconfig.web.json', './tsconfig.e2e.json'],
        },
        node: true,
      },
    },
    ...layerBoundaries,
  },
  productionImportBoundary,
  persistenceBoundary,
  screenProposals,
  {
    // 画面に出す文字列は、文言の表から引く。文字の範囲・表のファイル・除外の一覧は
    // scripts/ui-text-rule.mjs にだけ書き、単体の検査（src/ui/shell/ui-text-tables.test.ts）も
    // 同じものを読む。
    files: ['src/**/*.{ts,tsx}'],
    ignores: [...UI_TEXT_TABLE_FILES, ...UI_TEXT_EXEMPT_FILES],
    rules: {
      // ほかの `no-restricted-syntax` の条件（輪の入れ子と面積の写し・React の onWheel・画像を
      // 読み込める CSS）も、ここに並べる。後の設定が丸ごと上書きするので、分けて書くと前の条件が
      // 消える。
      'no-restricted-syntax': [
        'error',
        ...uiTextRestrictedSyntax(),
        ...ringNestingRestrictedSyntax(),
        ...geodesyRestrictedSyntax(),
        ...planarAreaRestrictedSyntax(),
        ...ringRelationRestrictedSyntax(),
        ...effectiveEndRestrictedSyntax(),
        ...reactWheelRestrictedSyntax(),
        ...loadingStyleRestrictedSyntax(),
      ],
    },
  },
  {
    // 入れ子を決める関数は、ここにだけ書く。
    files: [RING_NESTING_OWNER_FILE],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...uiTextRestrictedSyntax(),
        ...geodesyRestrictedSyntax(),
        ...planarAreaRestrictedSyntax(),
        ...ringRelationRestrictedSyntax(),
        ...effectiveEndRestrictedSyntax(),
      ],
    },
  },
  {
    // 輪が輪に収まるか・土地が重なるかを決める関数は、ここにだけ書く。
    files: [RING_RELATION_OWNER_FILE],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...uiTextRestrictedSyntax(),
        ...ringNestingRestrictedSyntax(),
        ...geodesyRestrictedSyntax(),
        ...planarAreaRestrictedSyntax(),
        ...effectiveEndRestrictedSyntax(),
      ],
    },
  },
  {
    // 面積・長さ・距離を測る関数は、ここにだけ書く。
    files: [GEODESY_OWNER_FILE],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...uiTextRestrictedSyntax(),
        ...ringNestingRestrictedSyntax(),
        ...geodesyRestrictedSyntax(GEODESY_OWNER_FILE),
        ...planarAreaRestrictedSyntax(),
        ...ringRelationRestrictedSyntax(),
        ...effectiveEndRestrictedSyntax(),
      ],
    },
  },
  {
    // 記録された輪の面積を求める関数は、ここにだけ書く。
    files: [RECORDED_AREA_OWNER_FILE],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...uiTextRestrictedSyntax(),
        ...ringNestingRestrictedSyntax(),
        ...geodesyRestrictedSyntax(RECORDED_AREA_OWNER_FILE),
        ...planarAreaRestrictedSyntax(),
        ...ringRelationRestrictedSyntax(),
        ...effectiveEndRestrictedSyntax(),
      ],
    },
  },
  {
    // 地図の座標の上で輪の面積を求める関数は、ここにだけ書く。
    files: [PLANAR_AREA_OWNER_FILE],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...uiTextRestrictedSyntax(),
        ...ringNestingRestrictedSyntax(),
        ...geodesyRestrictedSyntax(),
        ...ringRelationRestrictedSyntax(),
        ...effectiveEndRestrictedSyntax(),
      ],
    },
  },
  {
    // 歴史の錨が実際に終わる年を求める関数は、ここにだけ書く。
    files: [EFFECTIVE_END_OWNER_FILE],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...uiTextRestrictedSyntax(),
        ...ringNestingRestrictedSyntax(),
        ...ringRelationRestrictedSyntax(),
        ...geodesyRestrictedSyntax(),
        ...planarAreaRestrictedSyntax(),
      ],
    },
  },
  {
    files: ['*.config.{js,ts}'],
    languageOptions: {
      globals: { ...globals.node },
    },
  },
  {
    // Node で動かすスクリプト。
    files: ['scripts/**/*.{js,mjs}'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.node },
    },
  },
  {
    // 計算ライブラリの写し。元のコードと見比べられるように、書き方の規則だけを外す。
    files: ['src/domain/geometry/polygon-clipping/*.js'],
    languageOptions: { globals: { process: 'readonly' } },
    rules: { '@typescript-eslint/no-this-alias': 'off', '@typescript-eslint/no-unused-vars': 'off' },
  },
  {
    // マニュアルのサイトの中で、読者のブラウザが読むスクリプト。
    files: ['manual/site/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: { ...globals.browser },
    },
  },
  {
    // E2E。Node で動き、画面の中でもコードを動かすので、両方のグローバルを使う。
    files: ['e2e/**/*.ts'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.node, ...globals.browser },
    },
  },
  {
    // 読み込むパッケージは package.json に直接書く。検査・設定ファイル・スクリプト・E2E も
    // 対象にする。一覧は scripts/test-lesson-rules.mjs にある。
    files: ['**/*.{js,mjs,ts,tsx}'],
    plugins: {
      import: importPlugin,
    },
    settings: {
      'import/core-modules': CORE_MODULES,
      'import/resolver': {
        typescript: {
          project: ['./tsconfig.node.json', './tsconfig.web.json', './tsconfig.e2e.json'],
        },
        node: true,
      },
    },
    rules: {
      'import/no-extraneous-dependencies': [
        'error',
        {
          devDependencies: [...DEV_DEPENDENCY_FILES],
          optionalDependencies: false,
          peerDependencies: false,
          includeTypes: true,
        },
      ],
    },
  },
  {
    // テストはソースや CSS を生のまま読まない。
    files: [...RAW_TEXT_READ_FILES],
    ignores: [...RAW_TEXT_READ_EXEMPT_FILES],
    rules: {
      'no-restricted-syntax': ['error', ...rawTextReadRestrictedSyntax()],
    },
  },
);
