// `*.test.tsx`（jsdom）だけに、DOM の準備（`src/test-support/dom-setup.ts`）を読み込む。
// `@testing-library/react` は読むのに 1 ファイルあたり 0.6 秒ほどかかるので、DOM を使わない
// テストでは読まない。
if (typeof document !== 'undefined') {
  await import('./test-support/dom-setup');
}
