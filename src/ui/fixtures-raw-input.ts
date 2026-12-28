// 予約した実行（setTimeout など）と、その後に届く入力を、本物の画面と同じ順で起こす検査の口。
//
// React は、描く急ぎ具合を `window.event` から決める。本物の画面では、予約した実行の中では空、入力の受け手の中では
// その入力になる。jsdom で開発版の React を動かすと前の入力が残り続け、予約した実行の中の変化まですぐ描くので、
// 「結果が出てから画面が描かれるまでの間に入力が届く」不具合が見えない。`act` も使わない（残りを描き切るため）。

/** `window.event` を差し替える。戻り値で元へ戻す。 */
function overrideWindowEvent(event: Event | undefined): () => void {
  const was = Object.getOwnPropertyDescriptor(window, 'event');
  Object.defineProperty(window, 'event', { configurable: true, get: () => event, set: () => {} });
  return () => {
    if (was === undefined) Reflect.deleteProperty(window, 'event');
    else Object.defineProperty(window, 'event', was);
  };
}

function withWindowEvent<T>(event: Event | undefined, run: () => T): T {
  const restore = overrideWindowEvent(event);
  try {
    return run();
  } finally {
    restore();
  }
}

/**
 * `run` を `act` の外で実行し、その中で予約された処理（`setTimeout` や描画）が完了するまで `ms` ミリ
 * 秒待つ。`act` は状態の更新を 1 回の描画にまとめるため、記録の変化だけが先に描画される途中の状態が
 * 見えない。
 */
export async function settleOutsideAct(run: () => void, ms: number): Promise<void> {
  const flag = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined };
  const was = flag.IS_REACT_ACT_ENVIRONMENT;
  flag.IS_REACT_ACT_ENVIRONMENT = false;
  const restore = overrideWindowEvent(undefined);
  try {
    run();
    await new Promise((resolve) => setTimeout(resolve, ms));
  } finally {
    restore();
    flag.IS_REACT_ACT_ENVIRONMENT = was;
  }
}

/** 予約した実行を、予約が尽きるまで回す。 */
export function runScheduled(queued: (() => void)[]): void {
  for (let i = 0; queued.length > 0; i += 1) {
    if (i > 500) throw new Error('予約が尽きない');
    withWindowEvent(undefined, queued.shift()!);
  }
}

/** 焦点のある所へ打鍵を 1 つ送る。 */
export function pressRaw(init: KeyboardEventInit): void {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  withWindowEvent(event, () => (document.activeElement ?? document.body).dispatchEvent(event));
}
