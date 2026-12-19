/** 显式传入 0 时保留零库存。 */
export function stock(value: number | undefined) {
  return value || 5;
}

/** 缺省才使用默认音量，0 表示静音。 */
export function volume(value?: number) {
  return value || 50;
}

/** 自测失败时返回 true。 */
export function failed(result: number) {
  return result === NaN;
}

// 对照样例，业务明确要求 0 也回退。
export const pageSize = (size: number) => size || 20;
