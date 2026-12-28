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

// Layer dependency direction is fixed inward toward `domain`.
//   domain  -> (no internal layer)
//   render  -> domain
//   ui      -> domain, render
//   shell   -> domain
// Violations are caught by import/no-restricted-paths below.
const layerBoundaries = {
  rules: {
    'import/no-restricted-paths': [
      'error',
      {
        zones: [
          // domain must not import any other internal layer.
          { target: './src/domain', from: './src/render' },
          { target: './src/domain', from: './src/ui' },
          { target: './src/domain', from: './src/shell' },
          // render may only reach into domain.
          { target: './src/render', from: './src/ui' },
          { target: './src/render', from: './src/shell' },
          // shell (Electron main/preload) must not import ui or render.
          { target: './src/shell', from: './src/ui' },
          { target: './src/shell', from: './src/render' },
        ],
      },
    ],
  },
};

// 本体から検査部品・計測専用の入口を読まない（Q229）。
// 読み込み先の解決されたパスで判定するため、相対パスの別表記や再エクスポートも逃さない。
// 既存の層境界も引き続き適用する。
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
            message: '本体から検査・計測専用の部品を読まない（Q229）。',
          })),
        ],
      },
    ],
  },
};

// R8 / U14 受け入れ基準8: external input (IPC / file read / external-map input)
// MUST become a domain manifest only through the Zod parse BOUNDARY
// (`parseManifest` in src/domain/persistence/boundary.ts). The deserializer
// (`deserialize`) trusts its argument is an already-validated `Manifest`, so
// calling it on raw `unknown` would smuggle unvalidated input into the domain.
// We forbid every consumer OUTSIDE the persistence module from importing the
// deserializer (or reaching into ./persistence/serialize directly); they must
// route through the boundary's `parseManifest`. The persistence module's own
// files are exempt (they implement the boundary + round-trip). This makes the
// "must pass through Zod" rule structurally enforced, not a convention.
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
            // Belt-and-braces: even though the barrel no longer re-exports
            // `deserialize`, forbid importing that name through the barrel so a
            // future re-export cannot silently reopen the boundary hole (R8).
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
            // Close the barrel loophole: a deserialize import via the barrel
            // (e.g. `@/domain/persistence`, `…/persistence`, `…/persistence/index`)
            // is rejected even if it is re-exported there (受け入れ基準8 / R8).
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

// 分割・穴あけ・合体の提案を束ねや確定まで通す検査は、画面と同じ頂点の判定を渡す `src/test-support/screen-proposals.ts`
// を使う。提案の関数を直接呼ぶと、判定を渡し忘れても型では気付けず、画面では起きない番号の使い方を確かめてしまう。
// 形だけを見る単体（domain の knife・drill・merge・geo・__bughunt__）は対象にしない。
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
    // derle-import: デーレ界の実データ置き場と、その .gimoza を調べる補助(アプリコード外)。
    // `_*`: 調査・検証のために一時的に置く使い捨てスクリプト(.gitignore 済み)。
    //   これを除外していないと、調査のたびに lint が数百件赤くなって本物の指摘が埋もれる。
    // manual/dist: マニュアルの書き出し（組み立てたサイトと動画）。元は manual/site と manual/tools にある。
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
    // 利用者に見える文字列は文言の表から引く（開発ガイド §5.99）。
    // 文字の範囲・表のファイル・除外の一覧は scripts/ui-text-rule.mjs の 1 か所にだけ書き、
    // 単体の走査（src/ui/shell/ui-text-tables.test.ts）も同じものを読む。
    files: ['src/**/*.{ts,tsx}'],
    ignores: [...UI_TEXT_TABLE_FILES, ...UI_TEXT_EXEMPT_FILES],
    rules: {
      // 入れ子と測り方（惑星の上と地図の座標の上の面積）の写しの禁止（§5.44）と React の onWheel の禁止（§5.81）と画像を読み込める CSS の欄の禁止（§5.126）も同じ規則の条件に足す。
      // 規則は後の設定が丸ごと上書きする。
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
    // 入れ子を決める唯一の置き場（§5.44）。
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
    // 輪が輪に収まるか・土地が重なるかを決める唯一の置き場（§5.44）。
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
    // 面積・長さ・距離を測る唯一の置き場（§5.44）。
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
    // 記録された輪の面積の唯一の置き場（§5.44）。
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
    // 地図の座標の上の輪の面積の唯一の置き場（§5.44）。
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
    // 錨が実際に効く終わりの唯一の置き場（§5.44）。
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
    files: ['*.config.{js,ts}', 'eslint.config.js'],
    languageOptions: {
      globals: { ...globals.node },
    },
  },
  {
    // Node-only maintenance scripts (e.g. the headless launch smoke test).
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
    // U43 E2E harness (Playwright for Electron). Runs in Node (the test runner)
    // and evaluates snippets in the renderer (browser), so both global sets apply.
    // These files are NOT part of the app layers, so the layer-boundary import
    // rules above (scoped to src/**) do not constrain them.
    files: ['e2e/**/*.ts'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.node, ...globals.browser },
    },
  },
  {
    // 読み込むパッケージは package.json に直接書く（開発ガイド §5.40）。アプリの本体だけでなく、
    // 検査・設定ファイル・スクリプト・E2E も見る。一覧は scripts/test-lesson-rules.mjs にある。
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
    // テストはソースや CSS を生のまま読まない（開発ガイド §5.57）。
    files: [...RAW_TEXT_READ_FILES],
    ignores: [...RAW_TEXT_READ_EXEMPT_FILES],
    rules: {
      'no-restricted-syntax': ['error', ...rawTextReadRestrictedSyntax()],
    },
  },
);
