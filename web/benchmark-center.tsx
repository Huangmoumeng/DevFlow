import { useEffect, useMemo, useState } from "react";
import { BarChart3, Download, Loader, X } from "lucide-react";
import {
  getBenchmarkCenter,
  getBenchmarkDetail,
} from "./api";
import type {
  BenchmarkCenter,
  BenchmarkCenterItem,
  BenchmarkDetail,
  BenchmarkKind,
} from "../shared/benchmark-center";

export function BenchmarkCenter({ close }: { close: () => void }) {
  const [center, setCenter] = useState<BenchmarkCenter>();
  const [detail, setDetail] = useState<BenchmarkDetail>();
  const [selected, setSelected] = useState<BenchmarkCenterItem>();
  const [error, setError] = useState("");
  useEffect(() => {
    getBenchmarkCenter().then(setCenter).catch((e) => setError(e.message));
  }, []);
  const items = useMemo(
    () =>
      center
        ? [...center.experiments, ...center.matrices, ...center.comparisons]
        : [],
    [center],
  );
  async function open(item: BenchmarkCenterItem) {
    setSelected(item);
    setDetail(undefined);
    setError("");
    try {
      setDetail(await getBenchmarkDetail(item.kind, item.id));
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const percent = (v: unknown) =>
    typeof v === "number" ? (v * 100).toFixed(1) + "%" : "未测";
  const number = (v: unknown) =>
    typeof v === "number" ? v.toLocaleString() : "未测";
  return (
    <div className="mask benchmark-mask" onClick={close}>
      <article
        className="benchmark-center"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="line">
          <h3>
            <BarChart3 size={17} /> 评测中心
          </h3>
          <button onClick={close} aria-label="关闭评测中心">
            <X /> 关闭
          </button>
        </div>
        <p className="benchmark-note">
          只读查看外部数据目录中的评测摘要和报告，不会加载模型密钥或原始提示词。
        </p>
        {error && <p className="error">{error}</p>}
        {!center && !error && (
          <p>
            <Loader className="spin" size={15} /> 正在读取评测记录…
          </p>
        )}
        {center && (
          <div className="benchmark-layout">
            <div className="benchmark-list">
              {!items.length && <p>还没有可查看的评测记录。</p>}
              {items.map((item) => (
                <button
                  className={selected?.id === item.id ? "selected" : ""}
                  key={item.kind + item.id}
                  onClick={() => void open(item)}
                >
                  <strong>
                    {item.kind === "benchmark"
                      ? "单次评测"
                      : item.kind === "matrix"
                        ? "预算矩阵"
                        : "对照实验"}
                  </strong>
                  <small>{new Date(item.created).toLocaleString()}</small>
                  <span>
                    {item.model} · {item.status}
                  </span>
                  <span>
                    通过率 {percent(item.passRate)} · P95 {number(item.p95Ms)} ms
                  </span>
                </button>
              ))}
            </div>
            <div className="benchmark-detail">
              {!detail && <p>选择左侧记录查看详情。</p>}
              {detail && selected && (
                <>
                  <div className="line">
                    <div>
                      <h4>{selected.model}</h4>
                      <small>{selected.id}</small>
                    </div>
                    <span className="pill">{selected.mode}</span>
                  </div>
                  <div className="benchmark-metrics">
                    <span>
                      计划 <b>{selected.planned}</b>
                    </span>
                    <span>
                      完成 <b>{selected.completed}</b>
                    </span>
                    <span>
                      通过率 <b>{percent(selected.passRate)}</b>
                    </span>
                    <span>
                      可运行率 <b>{percent(selected.runnableRate)}</b>
                    </span>
                    <span>
                      Token <b>{number(detail.summary.tokens)}</b>
                    </span>
                    <span>
                      费用 <b>¥{number(detail.summary.estimatedCny)}</b>
                    </span>
                    <span>
                      P95 <b>{number(selected.p95Ms)} ms</b>
                    </span>
                  </div>
                  {detail.config && (
                    <p>
                      需求 {Array.isArray(detail.config.cases)
                        ? detail.config.cases.map((c) => c.id).join("、")
                        : "—"}
                      {typeof detail.config.repeat === "number" &&
                        " · 重复 " + detail.config.repeat + " 次"}
                    </p>
                  )}
                  <div className="benchmark-report">
                    <pre>{detail.reportMarkdown || "暂无 Markdown 报告"}</pre>
                  </div>
                  {detail.reportCsv && (
                    <a
                      className="benchmark-download"
                      download={selected.id + ".csv"}
                      href={
                        "data:text/csv;charset=utf-8," +
                        encodeURIComponent(detail.reportCsv)
                      }
                    >
                      <Download size={14} /> 下载 CSV
                    </a>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </article>
    </div>
  );
}
