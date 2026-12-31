// 同期の検査用の口を、進捗の区切りを増やさず段付きの口として渡す。
export function immediateSteps<Args extends readonly unknown[], Result>(
  run: (...args: Args) => Result,
): (...args: Args) => Generator<void, Result, void> {
  return function* (...args: Args) {
    // 元の同期処理と同じく、画面へ譲らず結果だけを返す。
    yield* [];
    return run(...args);
  };
}
