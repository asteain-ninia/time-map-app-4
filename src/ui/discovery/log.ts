// 診断ログと、診断情報の画面へ出す内容（FR-117）。外部へは送らない（FR-02）。
//
// `recordedAtMs` は実際の時刻、`contextTime` は作中の時刻。混同しない。

export const LOG_LEVEL = {
  Info: 'info',
  Warning: 'warning',
  Error: 'error',
} as const;

export type LogLevel = (typeof LOG_LEVEL)[keyof typeof LOG_LEVEL];

/** 記録に添える操作の文脈。企画の中身や個人の情報は書かない。 */
export interface LogContext {
  /** 操作したときの作中の時刻（表示用の文字列）。 */
  readonly contextTime?: string;
  /** 操作の要約（操作の名前など）。 */
  readonly summary?: string;
  /** 原因やスタック。 */
  readonly cause?: string;
}

export interface LogEntry {
  readonly level: LogLevel;
  readonly message: string;
  /** 記録した実際の時刻（ミリ秒）。 */
  readonly recordedAtMs: number;
  readonly context: LogContext;
}

/** 記録の保存先。失敗しても呼び出し側へ例外を出さない。外部へは送らない（FR-02）。 */
export interface LogSink {
  write(entry: LogEntry): void;
}

export type Clock = () => number;

/** 記録が変わったことだけを知らせる購読者。値は {@link DiagnosticLogger.getSnapshot} から取る。 */
export type DiagnosticLogListener = () => void;

export interface DiagnosticLoggerOptions {
  /** 保持する件数。超えたら古いものから捨てる。 */
  readonly capacity?: number;
  readonly clock?: Clock;
  /** 保存先。無ければメモリだけ。 */
  readonly sink?: LogSink;
}

export const DEFAULT_LOG_CAPACITY = 100;

/** 診断ログの本体。直近の記録をメモリに持ち、保存先があれば渡す。 */
export class DiagnosticLogger {
  private readonly capacity: number;
  private readonly clock: Clock;
  private readonly sink: LogSink | undefined;
  private readonly entries: LogEntry[] = [];
  private readonly listeners = new Set<DiagnosticLogListener>();

  /**
   * `getSnapshot` が返す配列。記録が変わるまで同じ参照を返す。毎回新しい配列を返すと、
   * `useSyncExternalStore` が再描画を繰り返して止まらなくなる。
   */
  private cachedSnapshot: readonly LogEntry[] | null = null;

  constructor(options: DiagnosticLoggerOptions = {}) {
    this.capacity = options.capacity ?? DEFAULT_LOG_CAPACITY;
    this.clock = options.clock ?? Date.now;
    this.sink = options.sink;
  }

  log(level: LogLevel, message: string, context: LogContext = {}): LogEntry {
    const entry: LogEntry = {
      level,
      message,
      recordedAtMs: this.clock(),
      context,
    };
    this.entries.push(entry);
    if (this.entries.length > this.capacity) {
      this.entries.shift();
    }
    this.cachedSnapshot = null;
    if (this.sink !== undefined) {
      try {
        this.sink.write(entry);
      } catch {
        // 保存の失敗で、呼び出し側のエラー処理を止めない。
      }
    }
    // 記録し終えてから知らせる（購読者が読むのは確定後の内容だけ）。
    this.emit();
    return entry;
  }

  /** 記録が変わったら呼ばれる購読を登録する。戻り値で解除する。 */
  subscribe(listener: DiagnosticLogListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** いまの記録の写し。記録が変わらない限り同じ参照を返す。 */
  getSnapshot(): readonly LogEntry[] {
    this.cachedSnapshot ??= [...this.entries];
    return this.cachedSnapshot;
  }

  /** {@link getSnapshot} と同じ。 */
  snapshot(): readonly LogEntry[] {
    return this.getSnapshot();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

/** アプリの概況。件数と状態だけを入れ、地物の名前など企画の中身は入れない（FR-117 / FR-02）。 */
export interface AppOverview {
  readonly featureCount: number;
  /** 現在時刻（作中）の表示用の文字列。 */
  readonly currentTimeLabel: string;
  readonly hasUnsavedChanges: boolean;
}

export interface DiagnosticsSnapshot {
  readonly log: readonly LogEntry[];
  readonly overview: AppOverview;
}

export function buildDiagnosticsSnapshot(
  logger: DiagnosticLogger,
  overview: AppOverview,
): DiagnosticsSnapshot {
  return { log: logger.snapshot(), overview };
}
