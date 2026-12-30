// 描画中の例外を捕まえて、アプリ全体を落とさず日本語の画面へ切り替える（FR-117）。描画の外（非同期・
// イベント・IPC）の例外は `global-handlers.ts` が捕まえる。
//
// React のエラー境界はクラスでしか作れない。

import { Component, type ErrorInfo, type ReactNode } from 'react';

import { handleRenderError, type UserNotification } from './errors';
import type { DiagnosticLogger } from './log';
import { ERROR_HANDLING_STRINGS } from './strings';

export interface ErrorBoundaryProps {
  readonly logger: DiagnosticLogger;
  readonly children: ReactNode;
  readonly contextTimeLabel?: () => string;
}

interface ErrorBoundaryState {
  readonly notification: UserNotification | null;
}

export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { notification: null };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    const contextTime = this.props.contextTimeLabel?.();
    const notification = handleRenderError(
      this.props.logger,
      info.componentStack != null
        ? new Error(`${error.message}\n${info.componentStack}`, { cause: error })
        : error,
      contextTime,
    );
    this.setState({ notification });
  }

  override render(): ReactNode {
    const { notification } = this.state;
    if (notification === null) {
      return this.props.children;
    }
    return (
      <div role="alert" className="error-boundary-fallback" data-testid="error-boundary-fallback">
        <h2>{ERROR_HANDLING_STRINGS.fallbackTitle}</h2>
        <p>{notification.message}</p>
      </div>
    );
  }
}
