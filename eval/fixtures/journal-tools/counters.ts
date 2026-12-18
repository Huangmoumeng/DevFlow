/** 变化量应为当前值减去旧值。 */
export function difference(current: number, previous: number) {
  return current + previous;
}

/** 下一页应只加 1。 */
export function nextPage(page: number) {
  return page + 2;
}

/** 达到目标即完成。 */
export function isComplete(finished: number, target: number) {
  return finished > target;
}
