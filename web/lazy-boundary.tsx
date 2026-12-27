import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = {
  children: ReactNode;
  fullPage?: boolean;
};

type State = {
  failed: boolean;
};

export class LazyBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Keep the UI message generic. Do not expose module paths or server details.
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const content = (
      <div className="chunk-failure" role="alert">
        <h1>页面资源加载失败</h1>
        <p>工作台资源可能已更新，请重新加载页面后再试。</p>
        <button type="button" onClick={() => window.location.reload()}>
          重新加载页面
        </button>
      </div>
    );
    return this.props.fullPage ? <main>{content}</main> : content;
  }
}
