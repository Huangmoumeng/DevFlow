/** 读取失败必须透传给调用方。 */
export function load(read) {
  try { return read(); } catch {}
}
export function cleanup(close) { try { close(); } catch {} } // 对照样例，清理异常允许被忽略。
/** 解析失败应保留异常。 */
export function parse(text) {
  try { return JSON.parse(text); } catch (err) {}
}

/** 写入失败时让调用方重试。 */
export function save(write) {
  try { write(); } catch {}
}
