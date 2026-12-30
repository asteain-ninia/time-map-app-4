// `switch` の `default` で呼び、すべての種類を扱っていることを型の検査で確かめる。実行時に想定外の
// 値が来たら、例外を投げる。
export function assertNever(value: never, message?: string): never {
  throw new Error(
    message ?? `Unhandled discriminated-union variant: ${JSON.stringify(value)}`,
  );
}
