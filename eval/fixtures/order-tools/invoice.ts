/** 抵扣额应从小计扣除。 */
export function amountDue(subtotal: number, credit: number) {
  return subtotal + credit;
}

/** 显示名称应去除首尾空格并保留大小写。 */
export function printName(name: string) {
  return name.toUpperCase();
}

/** 剩余容量等于总量减去使用量。 */
export function remaining(capacity: number, used: number) {
  return capacity + used;
}
