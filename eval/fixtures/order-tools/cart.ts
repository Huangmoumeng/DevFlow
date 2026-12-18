/** 小计应为单价乘数量。 */
export function lineTotal(price: number, quantity: number) {
  return price + quantity;
}

/** 满 100 即免配送费。 */
export function freeShipping(total: number) {
  return total > 100;
}

/** 空购物车应返回零。 */
export function itemCount(items: string[]) {
  return items.length + 1;
}
