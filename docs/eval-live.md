# 只读审查实测 · Prompt A/B 与静态辅助

归档版本 [v0.4.0](https://github.com/Huangmoumeng/DevFlow/tree/v0.4.0)。采集时的代码基线为 [e3cd8ad](https://github.com/Huangmoumeng/DevFlow/commit/e3cd8ad03964a2516ca304598e4b22ccfe50a707)，AI 复核标记与报告首次提交于 [8201414](https://github.com/Huangmoumeng/DevFlow/commit/82014142a97c91fa9ca7b7adcfb9a9d9e5e6b156)。

**两组对照都未观察到位置召回提升。** 基础提示词在原有样本上已覆盖全部标注位置。静态辅助组多解释了一条正确的清理逻辑，运行 P95 和用量均增加。现有数据不足以证明哪种方案在真实仓库中更好。

北京时间 2026-12-22 00:10–00:12，模型请求名 `deepseek-v4.1-flash-1017`，请求温度 0，沿用模型默认思考设置，单次上限 12,288 Token，超时 240 秒。使用 [e3cd8ad 的原始评测集](https://github.com/Huangmoumeng/DevFlow/tree/e3cd8ad/eval)，每个案例每组跑一次，没有为结果调整样本、标签或提示词。共 10 次运行、20 次模型请求，均成功，无超时或重试。

## 两组独立对照

| 指标 | Prompt A | Prompt B | 纯模型 | 静态辅助 |
|---|---:|---:|---:|---:|
| 案例 / 文件 / 缺陷标签 | 2 / 8 / 24 | 2 / 8 / 24 | 3 / 12 / 34 | 3 / 12 / 34 |
| JSON 合规及引用合法节点 | 4/4 | 4/4 | 6/6 | 6/6 |
| 引用位置命中 | 24/24 | 24/24 | 34/34 | 34/35（97.1%） |
| 缺陷位置召回 | 24/24 | 24/24 | 34/34 | 34/34 |
| AI 复核误报 / 缺陷指认 | 0/24 | 0/24 | 0/34 | 0/34 |
| 整次 P50 / P95（ms） | 6262 / 8160 | 4557 / 18621 | 7450 / 8257 | 12245 / 14304 |
| 模型节点 P50 / P95（ms） | 6234 / 8107 | 4517 / 18593 | 6459 / 8237 | 8433 / 14255 |
| 输入 / 其中缓存命中 | 3588 / 512 | 3696 / 512 | 5486 / 3968 | 6602 / 1664 |
| 输出 | 4067 | 5011 | 5296 | 8735 |
| 估算费用（元） | 0.019354 | 0.023238 | 0.022781 | 0.039911 |

- Prompt 对照使用 `baseline-v1`（65de41340ddb）和 `contract-first-v1`（4edb19bfd0ce），数据摘要 cc0fc2d82c16。
- 静态对照在原两组上增加 guard-tools，数据摘要 bb27b2d4b25b。两侧均用 baseline-v1，辅助侧额外提供候选与复核指令（92a173bfcf1a），规则摘要 91b45879ce3a。9 条静态候选中 8 条覆盖标注，候选自身不计入模型召回。
- 全部请求处于空闲时段。按 Flash 参考价，每百万 Token 的未缓存输入、缓存命中、输出分别为 1、0.02、4 元。合计 42,481 Token，估算 0.105285 元，未核对渠道账单。两次对照有重叠样本，不能把分母相加当作独立缺陷数。

## 如何复核

AI 逐条对照源码、注释和边界条件，判断所指缺陷是否存在。共 117 条意见，其中 116 条指认缺陷，另 1 条明确否定候选。只对缺陷指认使用 `--adjudications` 离线重算误报占比，即错误指认数除以复核过的指认数。未进行人工抽检。该指标不衡量修复建议的完整性，也不能代表真实项目的误报概率。

- [购物车](../eval/fixtures/order-tools/cart.ts)的免运费判断漏掉总额恰好 100 的情况。两版提示词都定位到了这个边界。
- [读取与清理](../eval/fixtures/guard-tools/reader.js)第 3 行要求透传异常，第 5 行允许忽略清理异常。静态辅助组正确否定了第 5 行的候选。该行仍进入全部引用的位置分母，因此位置命中为 34/35，保留了原计分结果。
- 引用范围覆盖标注只证明定位。样本短、注释明确、缺陷集中，没有独立留出集。每列只有 2 或 3 次运行，最近秩 P95 即本列最大值，无法推断稳定的尾部时延。

## 复现

设置本地模型配置后运行下列命令。后两条只读取已有结果，各次运行按本次 finding ID 准备独立的 JSON 判定文件，详见 [评测说明](user-manual.md#离线评测与运行指标)。

```sh
npm run eval -- --mode live
npm run eval -- --compare static --mode live
evalDir="$(node --env-file-if-exists=.env -p 'require("node:path").resolve(process.env.DEVFLOW_DATA_DIR || ".data", "eval")')"
npm run eval -- --from "$evalDir/live.json" --adjudications prompt-ai.json --reviewer ai --out "$evalDir/reviewed"
npm run eval -- --from "$evalDir/live-static.json" --adjudications static-ai.json --reviewer ai --out "$evalDir/reviewed"
```
