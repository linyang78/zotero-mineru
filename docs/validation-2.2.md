# GPU scheduling measurements · 2.2.0 性能与调度验证

The main benefit for an interactive session is being able to load the model before selecting a paper. No consistent improvement in end-to-end batch throughput was established. This report describes 2.2. For current GPU memory behavior see the [2.6.1 guide](../README.md#gpu-management-and-cli).

## Same-machine comparison / 同机对照

Windows 11, RTX 5090, driver 621.47, Python 3.12, identical weights and pinned dependencies. A was 2.1.0 and B was the 2.2.0 scheduling candidate. Three pairs ran in AB, BA, AB order on separate loopback servers with independent caches. Each used Balanced, one worker and a 5120 MiB reserve. The same synthetic inputs were verified by digest. Each cell gives the median followed by the range.

| Measure / 指标 | A | B |
| --- | --- | --- |
| Service startup / 服务启动 (s) | 1.311 [1.255–1.317] | 1.285 [1.254–1.287] |
| First two pages including model load / 首次双页 (s) | 32.97 [32.79–37.93] | 33.67 [32.29–33.81] |
| LMDeploy initialization within that interval / 其中引擎初始化 (s) | 18.58 [17.45–20.38] | 18.45 [18.27–18.69] |
| Warm two-page motor paper, Advanced / 双栏热识别 (s) | 4.05 [3.93–5.61] | 4.00 [3.87–5.37] |
| Warm two-page motor paper, Standard / 双栏热识别 (s) | 1.69 [1.69–2.68] | 1.63 [1.56–2.56] |
| Six documents, 22 pages / 六份合成文档 (s) | 12.22 [11.96–17.57] | 12.48 [11.84–13.83] |
| Throughput / 吞吐量 (pages/s) | 1.80 [1.25–1.84] | 1.76 [1.59–1.86] |
| Cross-folder cache hit / 跨目录缓存 (ms) | 7.23 [6.70–8.67] | 6.31 [5.96–9.10] |
| Sampled worker peak / 进程显存峰值 (MiB) | 10574 [10413–10574] | 10574 [10574–10574] |
| Sampled minimum free / 最低剩余 (MiB) | 13695 [13658–13817] | 13681 [13657–13780] |

All 54 measured parses finished without errors or cache hits. One Standard result differed in the font of the imaginary unit in equation 5. One Advanced result differed in automatic delimiter sizing in equation 4. Both were retained in the comparison. The two motor tiers kept all 16 tags and the known split across pages. See [the formula workload](validation-2.1.md) for the limits of these checks.

上述结果不能证明整批识别稳定提速。54 次实算均成功，缓存另测。逐式核对发现虚数单位正斜体、括号伸缩命令各有一次差异。编号齐全不能证明符号完全正确。

## Warm-up and resource use / 预热与资源

A separate run spent 31.64 seconds on a generated page. The first real two-page request then took 2.00 seconds, or 33.64 seconds combined. Warm-up must finish before that latency is available. It consumes GPU memory. The synthetic job does not enter document history.

最终源码另外复测了服务预热和 5 页小批次。预热 30.20 秒，随后首次双页请求 1.88 秒，5 页小批次 3.56 秒。这次结果单独记录，未计入三轮对照。

预热会提前占用显存。此处记录的是 2.2 当时的进程名筛选策略，已由 [2.6.1 的显存监测](../README.zh-CN.md#任务中心与-gpu-策略)替代。目标占用达到 1024 MiB，或达到 256 MiB 且显存压力上升时，暂停分派。持续 2 秒后回收工作进程，未完成任务从快照重排。稳定 30 秒后才允许恢复，手动暂停始终保留。紧急显存保护独立生效。无法确认进程归属时，请主动让出并核对可用显存。

## Interpretation / 验证范围

- A controlled 5 ms worker simulation measured completion detection lag of 102.55 ms versus 25.37 ms. This measures scheduling latency only. Twenty rounds of 45 scheduler and policy checks passed, including 10,240 concurrent submissions.
- Six paired CPU trials reduced warm 22-page preflight from 19.86 ms to 11.24 ms using two independent processes. The process setup cost increased by about 126 ms. Single-thread preflight was about 0.16% of baseline batch time, so the service retains one PDFium thread. A 65-page input covered five native 16-page windows without omissions or duplication.
- The A/B code was held fixed during measurement. Final release checks separately covered UI controls, error paths and queue timing. The workload tests used synthetic process and memory readings. Multiple GPU attribution, 65-page GPU inference and production-library performance were not tested.
- 显存为轮询采样，短峰值可能未捕获。显存压力为模拟，未实测多卡归属。CPU 预检和长文分窗只测页面读取。保留现有文档成本调度、16 页窗口与跨目录内容复用，不增加额外常驻 PDFium 进程。
