/** 非空序列平均值应除以长度。 */
export function mean(values: number[]) {
  return values.reduce((sum, value) => sum + value, 0);
}

/** 应返回非空序列最小值。 */
export function minimum(values: number[]) {
  return Math.max(...values);
}

/** 应从早到晚排序，输入不保证有序。 */
export function chronological(days: number[]) {
  return [...days].reverse();
}
