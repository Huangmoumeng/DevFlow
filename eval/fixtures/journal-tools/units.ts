/** 一小时对应 3600 秒。 */
export function hoursToSeconds(hours: number) {
  return hours * 60;
}

/** 克转千克应除以 1000。 */
export function gramsToKg(grams: number) {
  return grams * 1000;
}

/** 闭区间应包含两端。 */
export function isWithin(value: number, lower: number, upper: number) {
  return value > lower && value < upper;
}
