# Zotero MinerU

**English** · [Simplified Chinese](README.zh-CN.md) · [Download the Zotero extension](https://github.com/linyang78/zotero-mineru/releases/latest/download/zotero-mineru.xpi) · [Upstream projects](REFERENCES.md)

Turn papers from a Zotero 10 personal library into Markdown with LaTeX, tables, and figures. Select a single attachment or a collection, process it on a local NVIDIA GPU or explicitly choose the MinerU cloud API, then export the results or send selected sources to **Gemini Notebook**.

The Zotero extension uses the local Windows service in this repository for recognition. Gemini Notebook integration uses [Gemini Notebook CLI & MCP Server](https://github.com/jacob-bd/gemini-notebook-mcp-cli) through its `nlm` command. This is an independent integration. The XPI contains no models, account credentials, or third-party CLI binaries.

## Local research library in 3.0

Select parsed documents in your personal library. Open **Tools → MinerU Local Research Library** and choose **Index selected items**. Choose a search mode and enter a term. Use **Check page** on a result to open its PDF and Markdown workspace. A result with no reliable page boundary links to the document without claiming a page.

- **Full text** and **Formula** search local text and LaTeX. Formula search tolerates whitespace and some subscript braces. Letter case matters.
- **Answer with excerpts** returns matching sentences. Try “How much did PMSM torque ripple decrease?” Review the cited page for the method, load and definition. The tool does not calculate missing measurements.
- **Compare papers** accepts an optional keyword filter. It extracts the first matching passage per paper for fields such as poles and slots, method, conditions, metric definition and reported reduction. A blank means no match. Keep different units and definitions separate.
- **Local semantic search** is optional. It ranks passages using the [local E5 setup](docs/validation-3.0.md#optional-local-model) on the CPU. This mode alone requires the 3.0 service and separately installed model files. It sends the query and excerpts only to the authenticated loopback service. Similarity alone cannot verify a claim.

The profile stores readable text and formulas in a private `zotero-mineru-knowledge-*.json` file, scoped to the Zotero account, personal library and local profile. Searches recheck files and update changed entries. Large libraries can take time to verify. Broken links, deleted items and changed sources without matching results are excluded. Add them again after repair. **Rebuild index** revisits enrolled documents. **Remove selected items** and **Clear index** leave original files and notes untouched. Clear the index before switching profiles if you no longer need that copy.

The XPI update does not install service components or semantic models. [Test scope and limitations](docs/validation-3.0.md)

## Export documents in 2.6

Select parsed items and right-click **MinerU: Export Documents**. Choose one format and a trusted folder. Each document gets its own new subfolder. The original **Export Markdown and Images** command remains available. The service can be offline.

| Format | What to open |
| --- | --- |
| Word | Open `document.docx`. Editable equations use the installed Office 16 MathML converter. If it is missing, choose LaTeX. An unsupported formula stays visible as source text with a warning. |
| LaTeX | Compile `paper.tex` with XeLaTeX and shell escape disabled. Use a distribution with ctex and Fandol. Unsupported formulas are escaped and preserved in `unsupported-formulas.json`. |
| Tables | Open `tables.json` for text, units, formula source and the Zotero link. Each UTF-8 CSV protects against formula evaluation with a leading apostrophe where needed. Use JSON to recover the original values. |
| Obsidian | Copy the whole folder into a trusted vault. Open `Zotero.md` for links to the original item and `paper.md`. |
| Agentero | Use `agentero.zip` with a compatible MinerU result reader. Page locations require compatible original layout data. This export does not update a vault. |

Check the export report, especially before sharing. Bundles may include layout text from before your edits, source identifiers and local figures. Common external embeds are removed from rendered Markdown and the original is retained as text. Only open trusted material. Word and LaTeX require readable local images. They reflow two-column pages into one reading order. Tables support Markdown and simple HTML grids. Review merged cells, complex diagrams and handwritten corrections in the source.

## Gemini Notebook notes and questions in 2.5

Select personal library items, open **Upload to Gemini Notebook**, choose a notebook and click **Notes and questions**. This opens a preview without uploading files. **Use collection name** fills the new notebook field. Check the IDs of existing notebooks with that name before selecting a destination.

- Choose the local target first. **Preview notes** reads the remote notes. Select one, review the text and confirm **Import as Zotero note**. A changed remote note can be saved as a separate copy. Local edits, deleted notes and imports under other items block automatic duplication. Keep the private `zotero-mineru-imported-notes.json` in your profile. Zotero may sync the new note.
- **Check sources for questions** matches your selection to current files, local upload receipts and ready notebook sources. Select sources, write a question or fill in a summary or key equation prompt. Confirm the notebook, sources and question before sending to Google. The CLI receives the question as a command argument. Avoid secrets. Importing the answer requires a separate confirmation.
- Review claims against the original. Only an excerpt uniquely matched to a mapped page or a physical PDF page gets a verified page number. Missing evidence stays marked. A source edit that preserves its remote ID, title and status can go undetected.

These features were tested with CLI 0.21.3 and simulated responses. Live Google behavior remains unverified. If the account, target or source changes, reopen the dialog and verify the selection again.

## Zotero library and PDF reader in 2.4

Open **Tools → MinerU Status Filter** and choose selected items, the current collection or your personal library. **Scan locally** checks source digests, links, review flags and duplicate content. Filter the results and select matching attachments in Zotero. The optional **MinerU parsing**, **MinerU flags** and **MinerU sync record** columns are in the library column picker. They read a session cache. Scan again after external file changes.

The sync column reflects local receipts for the account last verified in this session. It makes no network request and cannot establish the live state of a notebook. Review flags are counts of potential issues, not a quality score.

Select a personal collection and open **Tools → MinerU Collection Rules** to set local quality and queue priority. These settings apply to direct members. When more than one collection matches, a manual parse prefers the selected one, then falls back to collection key order. The GPU strategy remains shared. Automatic local parsing is **off by default**. If enabled, only newly added local PDFs and CAJs qualify. Existing items and items moved into the collection are skipped. The automatic action uses local linked Markdown and cannot send documents to cloud services.

In the PDF reader's item pane, expand **MinerU Markdown**. A verified page map lets the panel follow the current page. Otherwise it shows the whole document and explains the limitation. Copy Markdown, text with local images, or an individual formula. Use **Workspace** for editing and comparison.

## Version history and backups in 2.3

Select a parsed item and open **Tools → MinerU Version History** or use **History** in the workspace. Choose any two saved versions. Check the highlighted text, image changes and page map before choosing **Restore Right Version**. Restoration keeps the current version in history and adds a new entry. Files with missing images or a changed original are blocked from restoration.

New parses keep the initial Markdown. Older attachments start from the existing file and any matching undo record. Reopening history captures external edits. Records follow the Markdown attachment key when it moves. Keep the private `zotero-mineru-history` directory in the Zotero profile. History includes text and referenced local figures. Consider it sensitive.

For multiple items, use **Backup and Import**. Choose a private folder, scan and confirm the selected rows. Import verifies the source digest and original attachment key, merges records and leaves current Markdown unchanged. To replace the current text, restore a version separately. Use trusted backups only. Checksums detect damage and do not prove authorship. Cleanup is limited to verified incomplete backups.

With service 2.3.0 or later, Task Center reprocessing creates a separate candidate. Select the matching paper and use **Compare candidate** to review it with current text and the original parse, when available. Discard to keep current edits. Older services still back up and replace their own result folder. Update the service before reprocessing edited papers.

## Formula review in 2.1

Open the PDF and Markdown workspace and click the location button next to an equation. Choose **Review equation**. Compare the original page and LaTeX. Use the detected box or **Draw on PDF** and drag around one formula. **Reprocess box locally** requires the local GPU service 2.1.0 or later. The selected pixels stay on this computer. It does not submit a full page or start cloud parsing.

Edit the candidate and compare it before saving. Check highlighted changes to signs, indices, conjugation, vectors, Greek letters and units. Saving keeps the original equation number and surrounding Markdown. Undo restores the previous save. Use page review for ambiguous boundaries or equations spanning two pages.

Use **TeX** for LaTeX source. **Word** copies MathML from a successfully rendered formula. Paste into a compatible Word version and check the result. A plain-text editor will receive XML. See [formula checks and limitations](docs/validation-2.1.md).

## PDF and Markdown workspace

Select one parsed paper, PDF or Markdown attachment. Right-click **MinerU: PDF and Markdown Workspace** or open it from **Tools**. The workspace reads the existing local files without starting the recognition service.

| Goal | Action |
| --- | --- |
| Compare a page | Turn pages with **PgUp** and **PgDn**, or enter a page number. Zoom the PDF with **Ctrl +** and **Ctrl -**. **Ctrl 0** fits the page width. |
| Check an equation | Click the location button beside the equation to highlight its source when coordinates exist. Click **TeX** to copy the LaTeX. Unsupported formulas stay visible as text. |
| Correct text | **Edit** or **Ctrl E** opens the Markdown source. Compare the changes before saving. **Ctrl S** previews unreviewed changes and asks for confirmation once compared. Undo restores the last saved version. |
| Reprocess or export | **Review** opens quality checks for the same paper. Reprocess only a confirmed range. **Export** copies the saved Markdown and pictures. Notebook upload is a separate command. |

The workspace blocks executable markup and remote images. Local pictures must be PNG, WebP, JPEG, GIF or BMP files of at most 32 MiB each under `images/`. A missing page map leaves the full Markdown available for editing without synchronized positioning. A changed source or page-count conflict blocks writes. Open CAJ originals in their own reader. See the [2.0 validation report](docs/validation-2.0.md).

## Where to find settings

In Zotero for Windows, open **Edit → Settings → MinerU** or **Tools → MinerU and Gemini Notebook Settings…**. Under **Language**, choose **Follow Zotero**, **English**, or **Simplified Chinese**. The settings page, menus and upload dialog use this preference. In the standalone app, use the language selector in the upper-right corner. The two choices are independent.

| Section | What to set |
| --- | --- |
| Local MinerU | Check the service, select Advanced or Standard, set GPU idle timeout and VRAM reserve. Local quality changes take effect immediately. Click **Apply Settings** to apply resource limits. |
| MinerU Cloud | Enter a MinerU Precision API token and click **Save Token**. The running service saves it through Windows DPAPI under your current account. The panel never retrieves the saved value. |
| Gemini Notebook | Detect or choose `nlm.exe`, enter an optional CLI profile, select Markdown or PDF, then click **Save Settings**. **Sign in to Google** starts the CLI login flow. **Test Connection** lists notebooks and displays the count without submitting documents. |

If the pane is missing, check that **Zotero MinerU 1.8.0** or later is enabled in the plugin manager. A MinerU API token is only needed for cloud recognition.

### Check compatibility and diagnose a problem

In 2.0.1, **Check Service** lists what the running service supports and shows the minimum version for unavailable features. Older services can still parse files. Idle exit requires 1.10.0, Task Center requires 1.12.0 and page processing requires 1.15.0. A plugin update alone does not upgrade a service installed from source.

Expand **Redacted diagnostics from the last service check** to review the summary. **Copy Redacted Diagnostics** copies versions, supported features, scheduler state and queue counts to your clipboard. It omits filenames, paths, account details, tokens and raw errors. Nothing is sent automatically.

If a rollback record is incomplete, the Windows installer keeps the active installation. Close competing installers and retry after a file lock clears. If the active Python launcher is damaged, choose **Repair** or restore a known good version. Both operations still verify ownership and refuse to stop a busy service. An interrupted repair can leave an inactive copy on disk.

If an individual job record is unreadable, the service keeps it and continues recovering valid jobs. An intact cached result can still be read. New submissions for the damaged record are blocked to avoid duplicate charges. File-level SQLite corruption requires separate recovery.

If a Markdown save fails, reopen the document to check the last successful save and its undo record. Preserve any private `mineru-undo-*.json.pending` file until recovery is complete.

### Service startup and updates

Since 1.10.0, the first parse starts a managed service on demand. Opening Zotero only checks availability. The first local job loads the models. Source installations can still use `start.cmd`. If another application owns port 18765 or the installation does not match, check the running service before retrying. A failed upload is never automatically resubmitted.

The GPU unload timer and service exit timer are independent. In MinerU settings or the desktop scheduler, set service exit to 0 to keep it running (default), or 300 to 86400 seconds. Close the desktop client to allow exit. Active batches, connected clients and pending work prevent shutdown.

To update, select the managed folder and component, choose **Update**, preview and confirm. If using 1.9.0, stop its idle service with its own `stop.cmd` first. The installer checks a candidate on a private port before switching, preserves scheduler settings and keeps the old files for rollback. A busy or unknown service blocks the switch. Retry once it is idle. The next parse starts the selected version. Automatic XPI updates leave these components alone.

## Install from Zotero

**No NVIDIA GPU?** Since 1.11.0, select the cloud-only plan under **Settings → MinerU → Components for Windows**. Allow about 1 GiB for the local helper. It needs no CUDA, Torch or model downloads. The CAJ converter and Gemini Notebook CLI are optional. Save your own MinerU API token, then choose **Parse PDF / CAJ in the Cloud** and confirm the files. Local parsing and Agentero never fall back to cloud. Gemini Notebook requires a separate destination and confirmation.

Each uncached PDF goes to MinerU and can consume quota. The limit is 200 pages and 200 MB per file. **Tools → Stop MinerU Cloud Batch** stops further submissions and asks the service to stop waiting. Check the provider's task list before retrying. Files already sent can still be processed and billed. To add local processing later, use the same folder and install the local plan. Existing results stay linked.

1. Install the [XPI](https://github.com/linyang78/zotero-mineru/releases/latest/download/zotero-mineru.xpi) in Zotero 10 on Windows x64. Open **Settings → MinerU → Components for Windows** and choose a permanent local folder.
2. Choose cloud-only, **Local** for NVIDIA parsing and CAJ, **Local + Gemini Notebook CLI** for both, or **Gemini Notebook CLI only** for existing Markdown and PDFs. The CLI alone needs no GPU. Allow about 20 GiB for local setup and 1 GiB for the CLI, plus space for results, downloads and old versions.
3. Click **Check and Preview**. Check the versions, sources, destination and any detected external installation. This check does not download anything. **Confirm Plan** authorizes the displayed action. The XPI verifies the separate Windows ZIP against its built-in SHA-256 before running the PowerShell installer. You do not need Git, Python or uv beforehand.
4. For a new managed service, click **Start Managed Service** and then **Check Service**. For the CLI, click **Sign in to Google** and complete authentication yourself. For Agentero, quit the app before choosing the separate backup and configuration option. Restoring settings also restores unrelated preferences from the most recent backup.

Model downloads go directly to Hugging Face. Select ModelScope explicitly to retry from there. Repeating the plan reuses verified files and resumes partial weights. **Cancel** may wait for the current download step. Use **Verify**, **Repair** or **Update** for managed installations. **Uninstall** deactivates the selected components and retains the program files, models, outputs and credentials. **Undo last change in folder** restores the previous selections for both components. External programs stay under their original installer. The XPI updater does not run these actions.

## Install from source

The tested configuration uses Windows 11 x64, Zotero 10.0.11, Python 3.12, a CUDA 13 compatible NVIDIA driver, and an RTX 5090. The installer targets Windows NVIDIA hardware. It requires [uv](https://docs.astral.sh/uv/getting-started/installation/). Allow disk space for PyTorch, the model weights, and parsed papers.

1. Download and extract the [source archive](https://github.com/linyang78/zotero-mineru/archive/refs/heads/main.zip), or clone the repository. Use a stable directory because Zotero links to the files stored there.
2. In PowerShell in that directory, run the following. Setup creates a private Python environment, checks CUDA, verifies the CAJ converter, builds the extension, and obtains model weights directly from Hugging Face.

```powershell
.\setup.ps1
.\start.cmd
```

3. Check [local service status](http://127.0.0.1:18765/health). Keep the server running while using recognition. It does not register a startup service.
4. In **Tools → Plugins → gear → Install Plugin From File**, choose the [release XPI](https://github.com/linyang78/zotero-mineru/releases/latest/download/zotero-mineru.xpi) or the freshly built `dist/zotero-mineru.xpi`. The extension keeps its original internal ID so an upgrade preserves settings and attachment links.

### Automatic updates from GitHub

If you are on 1.7.0 or earlier, install [zotero-mineru.xpi](https://github.com/linyang78/zotero-mineru/releases/latest/download/zotero-mineru.xpi) once. Those builds do not know the GitHub update address. From 1.8.0 onward, Zotero checks the [update feed](https://raw.githubusercontent.com/linyang78/zotero-mineru/main/updates.json) and verifies the SHA-256 digest of the versioned GitHub Release asset. Enable **Update Plugins Automatically** in the plugin manager or use **Check for Updates** to check manually. This updates the XPI only. The Python service, models, GPU settings, CLI and desktop app are managed separately.

For maintainers, bump the version in `zotero/manifest.json`, run `python zotero/build.py --release`, test both packages, and upload `dist/zotero-mineru.xpi` and `dist/zotero-mineru-windows.zip` to the matching `vX.Y.Z` release. Verify both downloads before publishing `updates.json` on the default branch. Never replace an existing version's asset in place.

### Optional Gemini Notebook integration

Install the [Gemini Notebook CLI & MCP Server](https://github.com/jacob-bd/gemini-notebook-mcp-cli) by **jacob-bd**. The following example uses the [tested v0.21.3 tag](https://github.com/jacob-bd/gemini-notebook-mcp-cli/tree/v0.21.3). Installing from Git requires Git.

```powershell
uv tool install git+https://github.com/jacob-bd/gemini-notebook-mcp-cli.git@v0.21.3
nlm login
nlm notebook list --json
```

Complete Google authentication in your own browser. Existing users can keep their current CLI installation and profile. The extension searches the user-local bin directory and then PATH. You can also select the executable in the settings pane. The CLI is community-maintained and its behavior may change as Google updates its services.

### Incremental uploads

In **Upload to Gemini Notebook**, select or create a notebook. **Bind Collection** remembers the target for the current Zotero collection and CLI account. It never schedules an upload. Review the target, format and files before clicking **Upload**. Changes are added as new sources. Existing remote sources are never replaced. Identical content in two collections counts once for the same account, notebook and format.

The extension checks the CLI profile and hashes the account email and file contents locally. If the CLI cannot confirm the account, check your profile and sign in again. Keep the private `zotero-mineru-sync.json` in your Zotero profile. It stores hashes, bindings and source IDs. Earlier versions and other profiles have no matching records. The CLI reports IDs, titles and status. It cannot detect edits that leave all three unchanged.

Use **Retry file** for a confirmed failure. If a source was renamed, removed or still processing, or if an upload timed out, check the destination first. Unconfirmed files are blocked from automatic resubmission. **Stop after current file** leaves submitted work in place.

## Use the context menu

| Command in Zotero | Behavior |
| --- | --- |
| MinerU: PDF and Markdown Workspace… | Compare an existing result with the original PDF, locate equations, edit, undo and export. |
| MinerU: Parse PDF / CAJ Locally (Skip Existing) | Parse local files with GPU inference. The default is Advanced. The extension supports parent items, individual attachments, multi-selection, and Ctrl+A. |
| MinerU: Parse PDF / CAJ in the Cloud… | Review the upload list. On confirmation, send uncached PDFs to [MinerU's official VLM API](https://mineru.net/apiManage/docs). CAJ is first converted to PDF locally. The provider limits each input to 200 MB and 200 pages. |
| MinerU: Export Markdown and Images… | Copy the Markdown and its images to a directory per paper. Repeated exports use unique names. The service can be offline. |
| MinerU: Upload to Gemini Notebook… | Search and choose one destination, verify the selected files and format, then click **Upload**. You can stop pending uploads. Missing Markdown can be generated locally after confirmation. |

By default each source gets a linked Markdown attachment. Standalone sources use related items. Local Advanced and cloud VLM reuse the same output. Switching modes does not reprocess an already linked paper. The local Standard tier retains a separate service cache for comparison. Group libraries do not support Zotero linked-file attachments.

### Markdown storage and repair

Open **Tools → MinerU Markdown Storage**. For new results, keep the service link, choose a permanent custom folder or store a copy in your personal Zotero library. Stored attachments can be uploaded by Zotero file sync according to your settings. Relative images were tested locally. Cross-device image sync is unverified. Choose linked storage for local-only files.

For existing attachments, select a scope and action, then **Scan and Preview**. Review sizes, missing files, changed inputs and edits. Confirm only the rows you want to change. Migration copies and verifies Markdown, local images and available layout data before changing the original attachment. A custom or stored copy can diverge from the service cache. The old location is kept.

**Repair broken links** needs a copy matching the recorded digest. **Restore previous links** requires both copies to be unchanged since the move. Review conflicts manually. Cleanup only covers verified temporary staging files. Keep the private `zotero-mineru-storage.json` in your profile. It records paths and hashes. Legacy attachments may lack a baseline.

**Keep the outputs directory.** Linked file contents do not sync through Zotero. Export before moving the service folder. Uploading Markdown alone does not transfer the local images directory. Choose PDF for the original figures and page layout. Review important equations against the original document.

### Check quality and reprocess pages

Select one parsed document and open **Tools → MinerU Quality and Page Review**. Check suspected equation, numbering, image, table, blank page, repeated text and column-order problems against the source. The flags are heuristics, not an accuracy score. Missing or unreliable page boundaries disable page replacement.

With service 1.15.0 or later, choose one page or a contiguous range and explicitly select local or cloud parsing. Local extraction keeps the selected PDF pages. Cloud extraction creates a new PDF from the selected page images only, without annotations, forms, embedded files or the original text layer. Review permission and quota before confirming. CAJ conversion runs locally first.

Review differences before saving. Correct a single page in the candidate field, or review multiple pages as a read-only candidate. Only the selected range is replaced. Preserve the manual edits you want in that range. An external change blocks the save. Undo restores the previous save from this Zotero profile. Keep the private `mineru-undo-*.json` files and the adjacent `mineru_pages.json` page map. Export after editing to share the revised version.

## Task Center and recovery

With service 1.12.0 or later, open **Tools → MinerU Task Center**. Scan the selected items for missing Markdown. Review active tasks and the latest 200 results, prioritize or cancel work, retry failures and reprocess a document. If a retry finishes without a Zotero link, run the original parse command again to attach the cached result.

Keep the private `.outputs-jobs.sqlite3` database beside `outputs`. It stores source paths, hashes and job state. Unfinished Agentero uploads may need temporary snapshots in `outputs/.queued`. After an interruption the service checks source hashes before resuming local work. Cloud recovery only polls a recorded job. Check the provider if its status is unknown. Never delete the journal to force another upload.

## GPU management and CLI

### Warm-up and simulation workloads in 2.2

With a local GPU service version 2.2.0 or later, open **Tools → MinerU Task Center**. The desktop scheduler has the same controls. Settings are shared by clients of that installation.

- **Warm up GPU** uses a generated page when the local queue is idle and unpaused. No document is selected or uploaded. This moves model loading ahead of the first real job and consumes VRAM. **Release GPU** cancels warm-up and pauses local work. Resume explicitly when ready.
- **Adaptive idle timeout** can shorten the configured unload delay when jobs arrive close together or VRAM is tight. It never extends your limit. **Simulation first** continues to unload idle workers immediately.
- **Simulation link** is optional. It watches dedicated GPU memory attributed to known MATLAB, Maxwell and Ansys Electronics Desktop processes on Windows. It holds new work under pressure, releases workers if demand persists and waits for a stable 30-second window before resuming eligible work. A manual pause stays in effect. No other application is controlled or stopped.

The switches default to off. Memory readings are sampled. Attribution can be unavailable, especially with multiple GPUs. For a large simulation, explicitly release the GPU and verify free memory before starting. Task Center separates queue time, estimates, actual seconds per page and service-session memory peaks. A cache hit has no new inference rate. See the [2.2 measurements](docs/validation-2.2.md).

Choose Balanced, Fast, Low usage or Simulation first in Task Center or the desktop scheduler. Fast still requires measured headroom. Low usage limits concurrency and unloads early. Simulation first increases the reserve and unloads idle workers immediately. Use **Release GPU** for explicit control. Optional calibration in Task Center uses generated documents only. Start with no active jobs or loaded models and at least 16 GiB free. It saves a machine-specific report and enables only modes that pass the speed, memory and output checks. Recalibrate after a hardware, driver or runtime change.

Use `desktop.cmd` for standalone batches and `status.cmd` for a read-only check. The server loads weights on demand and unloads idle workers after five minutes by default. The optional second instance expires after 30 seconds. New deployments start conservatively. Use `benchmark_gpu.py` to compare serial, shared-model and dual-process execution. Review the measured report before saving it as `.local/gpu-profile.json` and restarting an idle server. Automatic concurrency requires matching hardware and runtime fingerprints, consistent results, and measured gains.

```powershell
.\.venv\Scripts\python.exe client.py 'D:\papers\sample.pdf'
.\.venv\Scripts\python.exe client.py --tier standard 'D:\papers\folder'
.\.venv\Scripts\python.exe client.py --prewarm
.\.venv\Scripts\python.exe client.py --release
.\.venv\Scripts\python.exe client.py --resume
```

Release pauses the local queue and waits for the GPU workers to exit. Interrupted documents restart from their snapshots on resume. For a large simulation, confirm sufficient free memory before starting. There is a delay between a change in VRAM use and automatic release. Use `stop.cmd` to shut down an idle service.

## Privacy and testing

The service binds to `127.0.0.1:18765`. Keep the local access token, cloud credentials, CLI profiles, Agentero backups, PDFs and outputs private. Recognition never switches to cloud automatically. Uploads to Google and the MinerU cloud are separate actions. Cloud requests may use paid quota. Agentero uses the local bridge and its existing sync command does not regenerate a paper's body.

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests
.\.venv\Scripts\python.exe -m unittest agentero.test_bridge
.\.venv\Scripts\python.exe zotero/qa.py offline
.\.venv\Scripts\python.exe zotero/qa.py transport
```

The Zotero tests use isolated profiles. Transport tests require the tested CLI installed under uv's Windows tool directory. They use a loopback HTTP fixture and a local replacement for the cloud client. No live Google login or external document upload is required by these tests. See the [1.8.0 validation report](docs/validation-1.8.md) for the separate live API check and GPU scheduling measurements. Additional Chinese guides cover [Zotero](zotero/README.md), [cloud processing](docs/cloud.md), [the desktop app](docs/desktop.md), [GPU calibration](docs/scheduler-1.5.md), [CAJ conversion](docs/caj.md) and [Agentero](agentero/README.md).

## Credits

This project depends on [MinerU](https://github.com/opendatalab/MinerU) by OpenDataLab, [Zotero](https://github.com/zotero/zotero), [Gemini Notebook CLI & MCP Server](https://github.com/jacob-bd/gemini-notebook-mcp-cli) by jacob-bd, [LMDeploy](https://github.com/InternLM/lmdeploy), [PyTorch](https://github.com/pytorch/pytorch) and [caj2pdf-rust](https://github.com/rwv/caj2pdf-rust). The optional [Agentero](https://github.com/poco-ai/Agentero) bridge uses its self-hosted MinerU interface. See [references and licenses](REFERENCES.md) for component roles and attribution.
