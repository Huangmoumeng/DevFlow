import { Component, type ReactNode } from "react";
import { createPortal } from "react-dom";

type Props = {
  children: ReactNode;
  onDismiss?: () => void;
};

type State = {
  failed: boolean;
};

export class LazyBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const { onDismiss } = this.props;
    const content = (
      <div className="chunk-failure" role="alert">
        <h1>页面资源加载失败</h1>
        <p>
          {onDismiss
            ? "可先返回工作台保存修改，再重新加载页面。刷新会清除未保存的修改。"
            : "工作台资源可能已更新，请重新加载页面后再试。"}
        </p>
        {onDismiss && (
          <button type="button" onClick={onDismiss}>
            返回工作台
          </button>
        )}
        <button type="button" onClick={() => window.location.reload()}>
          重新加载页面
        </button>
      </div>
    );
    if (!onDismiss) return <main>{content}</main>;
    return createPortal(
      <dialog
        className="chunk-dialog"
        aria-label="资源加载失败"
        onCancel={onDismiss}
        ref={(element) => {
          if (element && !element.open) element.showModal();
        }}
      >
        {content}
      </dialog>,
      document.body,
    );
  }
}
