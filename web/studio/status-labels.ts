import type { nodeStatus } from "../../shared/flow";
export const statusLabels = {
  waiting: "等待",
  start: "执行中",
  done: "已完成",
  interrupted: "已中断",
  skipped: "未执行",
  paused: "待审批",
  declined: "已拒绝",
} satisfies Record<ReturnType<typeof nodeStatus>, string>;
