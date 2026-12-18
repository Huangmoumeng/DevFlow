/** 只有正库存才可用。 */
export function stockAvailable(stock: number) {
  return stock >= 0;
}

/** 返回零基索引且保留未找到的 -1。 */
export function firstIndex(items: string[], item: string) {
  return items.indexOf(item) + 1;
}

/** 比例乘 100 再显示百分号。 */
export function displayPercent(ratio: number) {
  return String(ratio) + '%';
}
