# Validation for 1.8.0

The release was tested on Windows 11 with Zotero 10.0.12 and an NVIDIA GeForce RTX 5090. The release asset is [zotero-mineru.xpi](https://github.com/linyang78/zotero-mineru/releases/download/v1.8.0/zotero-mineru.xpi). It preserves the extension ID so existing links and preferences remain usable.

## Language and application tests

- The English README passed a scan for Han and full-width CJK characters. The [Simplified Chinese guide](../README.zh-CN.md) remains separate.
- A clean en-US Zotero profile showed all four English commands without an explicit language preference. The Settings pane was switched between English, Simplified Chinese and the Zotero locale. The tests checked unsaved inputs, accessibility labels, validation errors, the Tools menu, cloud confirmation and the Gemini Notebook picker.
- The Windows desktop app was exercised using real, hidden Tk widgets and synthetic service responses. The language switch preserved the current mode and file list. Native file pickers, third-party diagnostic messages and document titles may retain their original language.
- 92 project tests and 4 Agentero bridge tests passed. Separate Zotero runs passed 99 offline checks, 41 loopback checks, and the menu and export smoke test. The suites overlap, so these counts should not be summed.

## Update verification

The XPI declares a GitHub-hosted update feed. The release test rebuilds the package, checks the archive entries, verifies that the ID is unchanged, and compares the versioned download URL and digest with the committed feed. The distribution file is named `zotero-mineru.xpi`. Earlier versions need a one-time manual upgrade. An update of the extension does not replace the service or desktop app.

## Scheduler stress and recovery

The regression suite reproduced and corrected three issues. A previous large document could prevent cold starts even after its worker exited. An idle primary could remain resident while a secondary was busy under pressure. Switching from two documents sharing a model to multiple instances could dispatch a third document. The scheduler now clears retired GPU peak estimates, reclaims idle processes first, and caps simultaneous GPU documents at two.

The deterministic suite ran 30 checks per round for 20 rounds. Each round submitted 512 requests from 16 threads through the local path and upload-stream entry points. Each set of 32 distinct documents produced exactly 32 snapshots. Tests completed work out of order, checked that results belonged to the right inputs, and exercised retries, promotion and recovery. All 600 checks passed across 10,240 submissions. GPU counters, worker completion and out-of-memory faults were simulated in this suite.

Two additional runs used real GPU inference on the same six generated PDFs, totaling 22 pages. Each run started with a fresh queue and empty output directory. The quality checks compared page counts, display formulas, equation numbers and two numerical table rows against the serial reference.

| Starting free VRAM | Maximum active documents | Batch time including cold start | Worker peak | Minimum free VRAM |
| ---: | ---: | ---: | ---: | ---: |
| 16,412 MiB | 1 | 29.44 s | 10,468 MiB | 5,946 MiB |
| 24,462 MiB | 2 sharing one model | 24.97 s | 10,518 MiB | 13,933 MiB |

These are individual observations under different background loads. They show adaptive admission, not a controlled throughput comparison. Dual replicas remained disabled by the existing calibration on this machine.

An external CUDA process allocated 1,320 MiB and performed a matrix multiplication. With a warm but idle inference worker present, the service confirmed that worker had released its VRAM 2.68 seconds after the external task became ready. This was one controlled run. It cannot guarantee immediate capacity for another application's allocation.

A separate Zotero and GPU lifecycle run passed 18 checks including release, resubmission with the original job ID, cache hits without model loading and guarded shutdown. The test used a 30-second idle limit. Resource pressure caused early release in this run, so the exact idle deadline was checked separately with a controlled clock.

## Document handling and the official API

Two private CAJ inputs were processed entirely on the local machine. Both had continuous page indices and all referenced images were available. The source hashes remained unchanged. Two cases do not establish compatibility with all CAJ variants or mathematical accuracy. No source document, extracted content, local path, credentials or private logs are included in this release.

A separate one-page generated PDF was submitted to the official MinerU Precision API using the configured credential. Upload, polling, download and extraction succeeded without a cache hit. Expected text, formula, table values and a local image reference were present. This verifies the account at the time of testing only. The Google upload flow remained simulated.
