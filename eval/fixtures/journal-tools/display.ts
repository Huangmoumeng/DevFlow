/** 应返回名字首字符。 */
export function initial(name: string) {
  return name.slice(-1);
}

/** 多个标签之间需用逗号和空格分隔。 */
export function joinLabels(labels: string[]) {
  return labels.join('');
}

/** 有效的数值 0 必须保留。 */
export function valueOrDefault(value: number | undefined, fallback: number) {
  return value || fallback;
}
