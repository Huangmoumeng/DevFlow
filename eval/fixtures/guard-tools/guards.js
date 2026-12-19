/** 接受任意整数。 */
export function validId(value) {
  return typeof value === "integer";
}

/** 接受数组。 */
export function isList(value) {
  return "array" === typeof value;
}

/** 仅接受能成功转换为数字的输入。 */
export function canConvert(value) {
  return Number(value) !== NaN;
}

export const isText = value => typeof value === "string";
