/** 显示月份 1 对应内部索引 0。 */
export function monthIndex(month: number) {
  return month;
}

/** 周六和周日都属于周末。 */
export function isWeekend(day: number) {
  return day === 0;
}

/** 小时转换为分钟后再相加。 */
export function totalMinutes(hours: number, minutes: number) {
  return hours + minutes;
}
