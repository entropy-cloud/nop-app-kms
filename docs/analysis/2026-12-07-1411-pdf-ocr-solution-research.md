# PDF OCR 识别方案调研报告

> Date: 2026-12-07  
> Status: research completed; no product implementation or MinerU provisioning change  
> Target repo: `nop-app-kms`  
> Evidence date: current web sources checked + local source inspection + local experiments  
> Scope: PDF OCR / document parsing accuracy, current PaddleOCR, alternatives, repo PDF inventory, KMS integration implications

---

## 0. 执行摘要

### 结论

**“PDF OCR 最优”没有脱离场景的单一答案。** 对 `nop-app-kms`，最重要的第一步是 **逐页区分 born-digital PDF 与真正 scanned / image-only pages**：

1. **已有可靠 text layer 的页面不要 OCR。** 直接抽取 embedded text；OCR 重做会引入识别错误。只有无文本、扫描、图片型、文本层损坏或必须核对图形内容的页面才进入 OCR。
2. **自托管通用文档解析首选试验 PaddleOCR-VL-1.8。**  
   当前 PaddleOCR 旗舰 document parsing pipeline；**0.9B recognition model**；**PP-DocLayoutV4**；文本、表格、公式、图表、印章等；版面、阅读顺序、rectification；输出 **Markdown / JSON**；**Apache-2.0**。官方报告 **OmniDocBench v1.6 `v1.6_full` Overall 97.44**，并报告多个独立 benchmark 第一，但这是 vendor-reported SOTA，不等于在 `nop-app-kms` 语料上绝对最优。
3. **轻量纯文本 / 高吞吐首选 PP-OCRv6。**  
   detector + recognizer；**50 languages**；tiny / small / medium；medium 约 **34.5M**；输出文字、坐标、confidence，**不重建 table / formula / layout**。适合 CPU、边缘、OCR layer、简单 scanned pages、大批量纯文字。
4. **当前 KMS 不是空白：S2 已经使用 MinerU CLI。**  
   Registered **S2 convert** adapter 是 **MinerU**，默认 `engines.converter.adapter: mineru`、`mode: cli`、`tier: standard`；**per-page checkpoint**、page anchors、failed-page marker、image locator registry；**S4 images** 再做 crop 导出、视觉分类、table/form/flow textify。  
   本机实际 CLI / pip package 为 **MinerU 4.3.0**；repo `docs/context/public-tool-locations.md` 记录 **MinerU 4.0.12**。当前 shared Doclib server 与新 CLI 不兼容：`mineru config show` / `mineru server status` 报 `This Doclib server predates token authentication. Stop it with the previous CLI and start updated server.`  
   因此：**不能只凭公开 leaderboard 断言换 PaddleOCR 一定更好；也不能把 repo 文档版本当作当前 server 版本。**
5. **推荐先做 A/B evaluation，不直接替换 S2。**  
   用 `nop-app-kms` 代表性 PDF，在相同页面、相同 render DPI、相同输出清洗下比较：  
   **current MinerU `standard` vs PaddleOCR-VL-1.8 vs PP-OCRv6 vs MinerU2.5-Pro**（以及资源允许时 GLM-OCR / OvisOCR3 / TeleOCR）。  
   指标不能只看 CER：还要看 table accuracy、formula、reading order、hallucination / missing、scan robustness、Chinese + English、页码、图像块、跨页表格、人工修正、latency、cost、license、部署。  
   实际替换或新增 adapter 是 **external integration / architecture change**；MinerU server provisioning 在 repo policy 下 **ask-first**；本调研没有重启 server、改 config、改 adapter。

### 场景选型

| 任务 | 推荐 |
|---|---|
| born-digital PDF，text layer 可靠 | 直接 per-page extraction；不 OCR |
| scanned Chinese + English，复杂 tables / formulas / layout → Markdown | PaddleOCR-VL-1.8 |
| 轻量 OCR，纯 printed text，CPU / edge / searchable text | PP-OCRv6 |
| 干净 printed scans + 输出 **searchable PDF** | OCRmyPDF + Tesseract；或 Azure Document Intelligence 等支持 searchable PDF 的服务；清洁英文印刷也可用 Tesseract |
| 长文档、跨页表格、跨页段落、层级标题 | PaddleOCR-VL-1.8 `restructure_pages(merge_tables=True, relevel_titles=True, concatenate_pages=True)`；或 MinerU2.5-Pro；按 accuracy / license / hardware 测试 |
| 其他开源 document VLM / pipeline | GLM-OCR、OvisOCR3、TeleOCR、MinerU、Docling、Marker、Surya、Chandra OCR 2、dots.mocr、olmOCR / olmOCR-2 |
| scanned page 需要图内文字 + 正文 | VL-1.8 `use_ocr_for_image_block=True`；diagram 可能还需独立 vision / image extraction |
| 手写、拍照、倾斜、弯曲、光照问题 | VL-1.8 `use_doc_orientation_classify=True`、`use_doc_unwarping=True`、`use_layout_deform=True`；必要时 cloud VLM / Reducto / Mistral；先实测 |
| 不想自托管，数据可外发 | Mistral OCR、Reducto、Google Document AI、Azure Document Intelligence、AWS Textract、Adobe、LlamaParse；也可评估 PaddleOCR hosted API |
| KMS 已经运行 MinerU | 先修复/核实当前 MinerU version + server + output accuracy；再决定是否加第二 OCR engine；保留 MinerU output 与 PaddleOCR output 做对照 |

---

## 1. PaddleOCR 最新状态

### 1.1 不要把 PaddleOCR 当成单一 OCR 模型

当前 PaddleOCR 3.8.0 至少有两条主要本地路线，加上 hosted API：

#### PaddleOCR-VL-1.8

- **Release**：PaddleOCR GitHub 记录 **2026-12-03**；PaddleOCR **3.8.0**；`PaddleOCRVL` `pipeline_version="v1.8"`；official tutorial 说明 `v1.8` + PP-DocLayoutV4 是默认。  
- **Pipeline version checked locally**：PaddleOCR pip package `3.8.0`；本机 introspection 显示 `PaddleOCRVL.__init__(pipeline_version="v1.8", ...)`；PaddleX cache model `PaddleOCR-VL-1.8`；recognition model `PaddleOCR-VL-1.8-0.9B`。  
- **Model**：two-stage document parsing：layout analysis + VLM recognition；PP-DocLayoutV4；region-level recognition；multi-page post-processing。完整 pipeline 必须一起用，不能只调 0.9B VLM 而省略 layout / ordering。
- **Input / output**：PDF、images；structured Markdown / JSON；coordinates；HTML tables inside Markdown；Word / HTML / XLSX / DOCX 等版本相关导出；`save_to_markdown`、`save_to_json`。  
- **Page processing**：每页独立处理；PDF 输出每页 Markdown；可 `restructure_pages()`；`merge_tables`、`relevel_titles`、`concatenate_pages`；跨页表格和标题重建。  
- **Languages**：PaddleOCR-VL series 官方 tutorial 说明 109 languages；VL-1.8 release 进一步补充 ethnic-minority scripts；不要把 PP-OCRv6 的 50 languages 与 VL 的语言数混用。  
- **Hardware**：CPU / GPU / NPU 等；**x64 CPU quick start**；**Apple Silicon** 有官方指南，支持 PaddlePaddle / MLX-VLM / llama.cpp / Transformers 等路线；我本机实测是 **Apple Silicon PaddlePaddle CPU**。  
- **Production**：官方 quick-start 警告 inference speed / memory / stability 不一定满足 production；推荐 **dedicated VLM inference service**，例如 vLLM / SGLang / FastDeploy 路线；PaddleOCR + vLLM 时 layout 在 client，VLM 在独立 service。  
- **License**：Apache-2.0。

#### PP-OCRv6

- PaddleOCR **3.7.0** released **2026-06-11**；`ocr_version="PP-OCRv6"`。  
- `_SUPPORTED_OCR_VERSIONS` 包含 PP-OCRv3 / v4 / v5 / v6；PP-OCRv6 默认模型为 `PP-OCRv6_medium_det` + `PP-OCRv6_medium_rec`。  
- 支持 `ch`、`en`、`japan`、`chinese_cht`、Latin 等；PP-OCRv6 `_PPOCRV6_LANGS` 与官方说明共 **50 languages**；单模型覆盖 Chinese / English / Japanese + 46 Latin-script languages。  
- **Accuracy claims（vendor）**：medium 相比 PP-OCRv5_server **+4.6% detection**、**+5.1% recognition**；官方指出其中 34.5M medium 在该项 accuracy 上超过部分大 VLM，但这不是 full document parse 对比。  
- **Speed claims（vendor）**：CPU OpenVINO **5.2×**；Apple M4 tiny **6.1×**；A100 **0.13s** per page；tiny / small / medium for edge / mobile / server。这些数字不是本机测量。  
- **输出**：`rec_texts`、`rec_scores`、`dt_polys` / `rec_polys` / `rec_boxes`、page info；不直接给出 table / formula structure。  
- **No embedded OCR in KMS checked**：KMS S2 calls MinerU; KMS `nop-pdf` check concerns separate Nop repo; PP-OCRv6 needs an adapter if introduced.

### 1.2 PaddleOCR-VL-1.8 官方 benchmark

官方 arXiv report `PaddleOCR-VL-1.8: Higher Accuracy, Faster Inference and Broader Language Coverage for Document Parsing`（arXiv:2612.04209）报告：

| Benchmark | Result |
|---|---:|
| OmniDocBench v1.6 `v1.6_full`, Overall | **97.44** |
| OmniDocBench Text Edit ↓ | 0.0258 |
| OmniDocBench Formula CDM ↑ | 98.35 |
| OmniDocBench Table TEDS ↑ | 96.56 |
| OmniDocBench Table TEDS-S ↑ | 98.31 |
| OmniDocBench Reading Order Edit ↓ | 0.1131 |
| Real5-OmniDocBench | **94.67** |
| Wild-OmniDocBench | **91.18** |
| MDPBench, 17-language | **91.02** |
| CMLOCRBench, 1-CER | **0.868** |
| Single A100 throughput | **4.34 pages/s** at concurrency 160; **3.22 / 3.87 / 4.34** at concurrency **16 / 100 / 160** |
| in-house Hard Tables | TEDS / TEDS-S **93.06 / 95.93** |
| in-house Ancient Chinese Books | Char Acc. **92.27**; Read. Order NED **0.0623** |
| in-house Rare Chinese Characters | 1-CER **98.91** |

**OmniDocBench details checked**：

- Version **1.6**；**1,651 pages**；v1.6_full；scenarios include academic papers, textbooks, exam papers, financial reports, newspapers, magazines, books, slides；content includes text / formulas / tables / reading order。
- Overall formula：`((1 - Text Edit) × 100 + Formula CDM + Table TEDS) / 3`；**Table TEDS-S**、**Reading Order Edit** separately reported。
- The paper says VL-1.8 has highest score among evaluated specialized OCR / document parsing + general-purpose multimodal systems on OmniDocBench v1.6 / Real5 / Wild / MDPBench **in its evaluation set**.
- OmniDocBench v1.6 itself does not prove **all** scans, handwriting, vertical text, arbitrary languages, KMS legacy COBOL / PL/I / REXX manuals, or your render DPI / crop pipeline.

### 1.3 强对照，而不是“PaddleOCR 独占第一”

Same PaddleOCR-VL-1.8 paper’s OmniDocBench table lists:

| Model | Overall | Notes |
|---|---:|---|
| **PaddleOCR-VL-1.8** | **97.44** | this report |
| OXR-1.0 | 97.03 | independently listed; **check license**; some third-party sources say paid license above $2M revenue/funding |
| TeleOCR | 96.91 | 1.2B; permissive according to third-party source; verify current license |
| Xiaomi-OCR-0 | 96.85 | verify deployment / license |
| OvisOCR3 | 96.69 | 0.8B; verify license |
| MiniCPM-OCR-1.0 | 96.44 | verify deployment / license |
| PaddleOCR-VL-1.6 | 96.33 | previous PaddleOCR-VL |
| MinerU2.5-Pro-2605 | 95.75 | 1.2B; cross-page tables / formula / layout; check license extras |
| GLM-OCR | 95.22 | 0.9B; verify license and output contract |
| Gemini 4 Argon | 94.49 | general-purpose multimodal; API / cloud terms |
| Claude Opus 5.5 | 94.64 | general-purpose multimodal; API / cloud terms |
| Qwen3.8-Max-0902 | 94.82 | general-purpose multimodal; check deployment |
| GPT-6 Astra | 94.31 | general-purpose multimodal; check API terms |

Other sources checked have **different dated snapshots**, some still reporting PaddleOCR-VL-1.5 / 1.6 or VL-1.8-era leaderboards, and list Sangfor-OCR / Youtu-Parsing-Omni / OXR / TeleOCR / OvisOCR2 / OvisOCR3 / MiniCPM / GLM-OCR / MinerU etc.  
**Do not merge all “OmniDocBench first” claims without matching version, date, `v1.6_full`, protocol and model variant.**  
On separate **olmOCR-Bench**, leaders reported include Chandra OCR 2 / olmOCR / LightOnOCR / Infinity-Parser / olmOCR-2 etc.; **olmOCR-Bench scores cannot be numerically compared with OmniDocBench.**

### 1.4 周边 open-source 与 cloud 方案

| Category | Options | Best fit | Caveats |
|---|---|---|---|
| lightweight OCR | **PP-OCRv6**, RapidOCR, EasyOCR, Tesseract, Surya OCR | CPU / printed text / searchable layer / basic scans | weaker tables / formula / layout; confidence and render quality matter |
| searchable PDF | **OCRmyPDF + Tesseract**, Azure Document Intelligence, Adobe, Nutrient, Tesseract itself | preserve original PDF + invisible text; clean scans; compliance pipelines | not necessarily best Markdown; hOCR / ALTO; inspect accuracy + PDF/A; don’t overwrite source |
| document VLM | **PaddleOCR-VL-1.8**, MinerU2.5-Pro, GLM-OCR, OvisOCR3, TeleOCR, Chandra, dots.mocr, DeepSeek-OCR-2 | complex tables / formulas / layout / multilingual scans / RAG Markdown | GPU / VRAM; hallucination; reading order; license; model version; production serving |
| pipeline | **MinerU**, Docling, Marker, olmOCR, PP-StructureV3 | layout-aware conversion; CPU fallback; batch | backend model varies; version drift; commercial license; quality depends on scan |
| cloud | **Mistral OCR**, Reducto, Google Document AI, Azure Document Intelligence, AWS Textract, LlamaParse, Adobe, PaddleOCR API | no self-host; enterprise support; complex documents | data residency; per-page / per-feature pricing; version changes; accuracy claims vary; no API key tested locally |
| tables / forms | Azure prebuilt tables / forms, Google form parser, AWS tables / forms, Reducto, MinerU2.5-Pro, PaddleOCR-VL, GLM-OCR | field extraction; cells; schemas; cross-page tables | separate evaluation required; verify hallucinated cells |
| handwriting | cloud VLMs / Mistral / Reducto; PaddleOCR-VL-1.8; GLM-OCR; Google / Azure where supported | poor printed pipeline may fail | test your handwriting; don’t infer handwriting from printed benchmarks |

**Tesseract alone** shouldn’t be called best on complex scanned tables, handwriting, low-quality scans, or formula-heavy pages.  
**MinerU** claims in third-party sources sometimes refer to MinerU-Pipeline vs MinerU2.5 vs MinerU2.5-Pro vs MinerU4; don’t mix scores or licenses.  
**Cloud scores** in third-party articles often come from different harnesses / dates; verify vendor current version and reproduce on your documents.

---

## 2. Repo PDF inventory

### 2.1 `nop-app-kms` repo itself

Full filesystem search of **`nop-app-kms`** for `*.pdf` / `*.PDF`, including `_tmp`, `analyzed`, `extracted`, `docs`, `tools`, vendor dirs, with `.git` / node_modules excluded.

**Initial scan:** 0 PDFs.  
**After adding official card-network references:** **4 original PDFs in `docs/references/card-networks/`**, all **TEXT**, **0 purely image scanned**, **0 image-only pages**, **0 blank pages**.  
No PDFs were taken from `_tmp`.  
No previously tracked PDFs existed; the four added files are present in repo working tree, not ignored, and are pending inclusion / commit unless separately committed.  
KMS tests are documented as **generated programmatically**; generated test PDFs are scratch, not committed references.

#### Added card-network reference documents

Provenance, editions, source URLs, copyright / redistribution caveats: [`docs/references/card-networks/README.md`](../references/card-networks/README.md); repo-relative `docs/references/card-networks/README.md`.  
Source retrieval date: **2026-12-07**.  
Original PDF bytes are unmodified; only filenames are normalized.

| Card organization | Document | Pages | Repo file |
|---|---|---:|---|
| Visa | **Visa Dispute Management Guide for Merchants — Best Practices, Tools and Resources**, **October 2026** | 112 | `docs/references/card-networks/visa-dispute-management-guide-for-merchants-2026-10.pdf` |
| American Express | **Merchant Regulations International**, **April 17 2026** | 136 | `docs/references/card-networks/american-express-merchant-regulations-international-2026-04.pdf` |
| Discover Global Network | **Contactless for Merchants and Payment Enablers**; no separate source edition/version printed; PDF metadata July 2026 | 1 | `docs/references/card-networks/discover-contactless-for-merchants-and-payment-enablers.pdf` |
| JCB | **JCB加盟店様 お取り扱いガイド**, **2026 July edition**; Japanese | 56 | `docs/references/card-networks/jcb-merchant-guide-2026-07.pdf` |

**Direct source URLs**

- Visa: <https://usa.visa.com/dam/VCOM/global/support-legal/documents/merchants-dispute-management-guidelines.pdf>
- American Express: <https://www.americanexpress.com/content/dam/amex/us/merchant/new-merchant-regulations/Regs_EN.pdf>
- Discover: <https://www.discoverglobalnetwork.com/content/dam/discover/en_us/dgn/docs/contactless-for-merchants-and-enablers.pdf>
- JCB: <https://www.jcb.co.jp/merchant/pop/pdf/jcb-merchant-guide.pdf>

**Mastercard was not included:** tested public Mastercard URLs returned HTTP 403 / no verified original PDF; no unverified mirror or converted copy was substituted.  
**Other `_tmp` PDFs are not part of repo inventory or KMS references.**

### 2.2 `nop-app-kms` real source PDFs referenced by `analyzed/`

`analyzed/` contains generated conversion outputs, not original PDFs. But six `state.yaml` `source` references point to original PDFs on external disk / other local repos; **all six exist**. Scanning them separately:

| Source PDF | Pages | Pages with embedded text | Pages with images | Image-only pages | Blank no-text pages | Class |
|---|---:|---:|---:|---:|---:|---|
| `ent-pli-language-reference-v5r3.pdf` | 724 | 723 | 12 | 0 | 1 | MIXED |
| `guardian-programmers-guide.pdf` | 970 | 970 | 90 | 0 | 0 | TEXT |
| `natural-statements-9.2.3.pdf` | 1194 | 1194 | 286 | 0 | 0 | TEXT |
| `rexx400-reference-sc41-5729.pdf` | 233 | 230 | 0 | 0 | 3 | MIXED |
| `tcp-ip-programming-manual.pdf` | 286 | 286 | 5 | 0 | 0 | TEXT |
| `tsoe-rexx-reference-ikja300.pdf` | 530 | 529 | 15 | 0 | 1 | MIXED |
| **Total** | **3,937** | **3,932** | **408** | **0** | **5** | — |

Classification:

- **No source PDF is purely image scanned.**
- No page satisfies `no embedded text + page has image`.
- MIXED here means **some blank no-text pages**, not scanned image pages in this six-PDF KMS corpus.
- Original source PDFs for `analyzed/` are **outside `nop-app-kms` repo**; they are separate from the four added official references in §2.1.
- `MIXED` pages without text and without image should be verified visually before deciding if OCR or rendering recovery is needed; inspection shows no image-only scanned pages in this sample.
- The presence of embedded text does not guarantee text correctness / reading order; current KMS itself uses MinerU rather than trusting naive `pdftotext`.

### 2.3 Separate `nop-entropy` scan performed for the original investigation

To satisfy the original PDF search in the current working repo, a separate repo-wide scan was run in  
`external:nop-entropy-wt/nop-entropy-master`, not in `nop-app-kms`.

#### Tracked PDFs

Only one tracked PDF:

```text
external:nop-entropy/nop-format/nop-pdf/src/test/resources/io/nop/pdf/extract/test.pdf
```

Correct repo-relative path inside that repo:

```text
nop-format/nop-pdf/src/test/resources/io/nop/pdf/extract/test.pdf
```

- **Title**：MasterCard SecureCode Merchant Implementation Guide  
- **PDF version**：PDF-1.6  
- **Pages**：72  
- **Pages with embedded text**：72 / 72  
- **Pages containing images**：14  
- **Image-only pages**：0  
- **Embedded text**：137,523 characters  
- **Class**：TEXT, not purely image scanned  
- **Separate Nop module**：`nop-format/nop-pdf` uses **Apache PDFBox**; no PaddleOCR / Tesseract / MinerU / OCRmyPDF integration was found there.

#### Scope limit for `nop-entropy`

The separate `nop-entropy` check is **tracked repo content**, not permission to reuse scratch documents.  
No `_tmp` PDFs were moved into KMS, added as KMS references, or counted as KMS repo deliverables.  
OCR accuracy experiments are separate from KMS reference sourcing.  
The relevant verified result for this separate repo is the single tracked born-digital PDF above; no purely image scanned PDF was found there.

### 2.4 PDF scan method

Per page checked:

```text
page.get_text().strip()
page.get_images()
```

Classification:

```text
TEXT                 all pages have embedded text
MIXED                some pages have text; some don't
PURE_IMAGE_SCANNED   no text anywhere + every page has image(s)
IMAGE_PARTIAL_NOTEXT no text anywhere + some pages have image(s)
BLANK...             no text + no images
EMPTY / damaged      no readable pages
```

More precisely, `PURE_IMAGE_SCANNED` requires `text_pages == 0 && image_pages == pages`.  
`image_only_page_nums` records **pages inside otherwise mixed PDFs** where no embedded text + page image(s).  
Blank no-text pages are tracked separately.  
No OCR was used in the classification; “page has image XObjects” does not itself prove visible ink, and blank pages need visual check if rendering recovery matters.

---

## 3. What `nop-app-kms` currently uses

### 3.1 Current S2 MinerU adapter

Relevant verified files:

- `docs/architecture/ingest-pipeline.md`
- `tools/ingest-pipeline/config.default.yaml`
- `tools/ingest-pipeline/src/core/stages/s2-convert.mjs`
- `tools/ingest-pipeline/src/core/stages/s4-images.mjs`
- `tools/ingest-pipeline/src/core/stages/index.mjs`
- `docs/context/public-tool-locations.md`

Current pipeline:

```text
S0 structure-source
  PDF outline extraction via pdfjs-dist + TOC crosscheck;
  outline-less fallback: TOC regex / AI reconstruction / line chunks
S1 classify
  document class A-E; outputs engine-route; KMS evaluation treats A/B/D as mineru,
  C as legacy-pipeline in classify output; registered S2 converter inspected is MinerU
S2 convert
  MinerU CLI adapter
  per-page read -> conversion/full.md
  <a id="pdf-page-N"></a>
  per-page checkpoint conversion/pages/pNNNN.md
  failed read -> <!-- mineru read failed -->
  image references -> images/image-registry.yaml
S3 split
S4 images
  export MinerU locator crops
  vision classify
  table/form/flow textify to HTML / Mermaid
  source link kept / photo kept / logo + decorative removed
  re-split + sidecar refresh
S5 summaries
S6 acceptance
```

Config:

```yaml
engines:
  converter:
    adapter: mineru
    mode: cli                   # http reserved / not implemented in S2
    endpoint: ${MINERU_CLI:-vendor/mineru-venv/bin/mineru}
    tier: standard
    read-timeout-ms: 120000
    parse-timeout-ms: 600000
    poll-interval-ms: 5000
    poll-max: 60
    prime-pages: 100
    prime-poll-max: 240
```

Details:

- `mode=http` is **not implemented** in S2, even though provisioning docs mention CLI **or HTTP service URL**.
- CLI path resolution checks packageRoot first, repo root fallback; `MINERU_CLI` can override.
- `mineru read doc:<docId>/tier:<tier>/page:<p>` per page.
- On read failure, `ensurePage` first primes whole-document batches with `mineru parse ... --no-wait`, then polls, then per-page `mineru parse ... --pages N`, then returns null → **`<!-- mineru read failed -->`, not silently empty page**.
- `mineru read` per-page output is checkpointed; killed runs can `--resume`.
- KMS **does not show** inspected code adding PaddleOCR; current converter is MinerU.
- KMS **does not show** inspected code skipping OCR for born-digital pages itself; MinerU may internally shortcut, but KMS S2 still calls MinerU per page.
- KMS **does not show** inspected code applying PaddleOCR-VL-1.8 to scanned pages.

### 3.2 MinerU version and environment checks

Documented in repo `docs/context/public-tool-locations.md`:

```text
MinerU CLI: tools/ingest-pipeline/vendor/mineru-venv/bin/mineru
MinerU version recorded: 4.0.12
Python: 3.14.3
MINERU_HOME: /Volumes/data/kms-shared/mineru-home
models: /Volumes/data/kms-shared/mineru-home/models -> ~/.mineru/models
output: /Volumes/data/kms-shared/mineru-output
```

Safe checks run (no provisioning changes):

```bash
tools/ingest-pipeline/vendor/mineru-venv/bin/mineru --version
tools/ingest-pipeline/vendor/mineru-venv/bin/mineru config show
tools/ingest-pipeline/vendor/mineru-venv/bin/mineru server status
tools/ingest-pipeline/vendor/mineru-venv/bin/mineru parse --help
tools/ingest-pipeline/vendor/mineru-venv/bin/mineru read --help
```

Observed:

```text
MinerU version: 4.3.0
Python version: 3.14.3
pip package name: mineru
pip package version: 4.3.0
pip license expression: LicenseRef-MinerU-Open-Source-License
```

But:

```text
mineru config show:
  error: This Doclib server predates token authentication.
  Stop it with previous CLI and start updated server.

mineru server status:
  error: This Doclib server predates token authentication.
  Stop it with previous CLI and start updated server.
```

**Version drift**：repo doc says 4.0.12, local installed CLI says 4.3.0; shared running Doclib server appears older than token-authenticated CLI.  
**Not verified**：active server version, active backend, model names, model cache, OCR engine config, output accuracy, server ownership / currently running jobs.  
**No action taken**：no `server stop`, `server restart`, `config set`, model download, shared directory changes.  
Changing shared MinerU provisioning would require human approval and a plan under repo policy.

**No current-MinerU benchmark was run.** Public MinerU2.5-Pro numbers in §1.3 are not proof about currently provisioned MinerU 4.3.0 `standard` tier. KMS adapter has compatibility code for both MinerU 4.0 `任务 ID` and 4.x `Parse IDs`, and today's repo logs mention MinerU 4.0.x; that is not a live 4.3 accuracy test.

### 3.3 Existing `analyzed/` outputs are not a clean scanned-PDF benchmark

Six source PDFs referenced in `analyzed/` all have embedded text on nearly all pages; **no purely scanned source PDF was found**.  
Existing `full.md`, split chapters, S4 outputs and summaries prove output was generated historically, but without clean source-PDF + page-level ground truth + same-version re-run, they cannot prove current OCR accuracy.  
Some generated outputs contain OCR-prompt-looking artifacts in unrelated image handling; no conclusion about S2 OCR accuracy can be drawn from those snippets.  
No `<!-- mineru read failed -->` marker was found in current `analyzed/**` outputs in the quick check. S4 non-blocking image-processing failures documented in repo logs are separate from S2 page-read failures.

---

## 4. Local PaddleOCR experiments

### 4.1 Environment

```text
Platform: Apple Silicon arm64 Mac16,9; 128 GB RAM
Python: 3.11
PaddleOCR: 3.8.0
PaddlePaddle: 3.3.1 CPU
PaddleOCR-VL: pipeline_version="v1.8"; PaddleOCR-VL-1.8-0.9B
PP-OCRv6: PP-OCRv6_medium_det + PP-OCRv6_medium_rec
GPU: not used
Machine load: shared / non-idle; timings are not rigorous
Experiment directory in original repo scratch: _tmp/ocr-test
```

`paddlex[ocr]` / `paddleocr[doc-parser]` extras were required for PaddleOCR-VL; base `paddleocr` alone was insufficient in my Python 3.11 venv.  
PaddleOCR was run in its **full pipeline**, not by calling only the 0.9B VLM.  
`use_doc_orientation_classify` / `use_doc_unwarping` were disabled for clean generated test pages and can be enabled for real scans.  
**I could not directly view image input.** Results were verified through OCR output, plain text / Markdown / JSON `parsing_res_list`, coordinates, known generated truth, original embedded text; not visual inspection.  
The earlier image-read attempts in the interface returned “model does not support image input”; no visual claim is made.

### 4.2 Reproducible installation and API

Official recommended PaddleOCR-VL installation (pin versions in production):

```bash
python -m venv .venv
source .venv/bin/activate
python -m pip install -U paddlepaddle
python -m pip install -U "paddleocr[doc-parser]>=3.8.0,<3.9.0"
```

I additionally verified `paddlex[ocr]==3.8.0` can satisfy extras; official `paddleocr[doc-parser]` is preferred.  
Official Apple Silicon instructions should be followed rather than assuming PaddlePaddle GPU.  
Local experiment actually used Python 3.11 + PaddlePaddle 3.3.1; official docs list verified Python 3.9–3.13 and PaddlePaddle ≥3.2.1; pin compatible versions.

#### PP-OCRv6

```python
from paddleocr import PaddleOCR

ocr = PaddleOCR(
    ocr_version="PP-OCRv6",
    lang="ch",
    use_doc_orientation_classify=True,
    use_doc_unwarping=True,
    use_textline_orientation=True,
)

for res in ocr.predict("scan.pdf"):
    print(res.json)  # rec_texts / rec_scores / dt_polys / rec_polys ...
```

#### PaddleOCR-VL-1.8

```python
from pathlib import Path
from paddleocr import PaddleOCRVL

out = Path("ocr_out"); out.mkdir(exist_ok=True)

pipeline = PaddleOCRVL(
    pipeline_version="v1.8",
    use_doc_orientation_classify=True,
    use_doc_unwarping=True,
    # markdown_ignore_labels=[],      # retain header/footer/number etc.
    # use_ocr_for_image_block=True,   # OCR inside image blocks
)

pages = list(pipeline.predict("scan.pdf"))
for res in pages:
    res.print()
    res.save_to_json(save_path=out)
    res.save_to_markdown(save_path=out)

merged = pipeline.restructure_pages(
    pages,
    merge_tables=True,
    relevel_titles=True,
    concatenate_pages=True,
)
for res in merged:
    res.save_to_markdown(save_path=out)
```

### 4.3 Test construction

PDFs generated specifically for testing were **image-only PDFs**; original embedded text was removed.  
Full-page test pages rendered at **300 DPI**.  
No repo PDF was modified.  
Original repo tracked PDF used for construction checks was not itself scanned; **rendered copies** were OCR’d.  
Real scanned page test rendered an already image-only scanned page at 300 DPI into a new image-only PDF; no independent human-verified truth.  
All test artifacts were scratch only.

**Test pages**:

1. `plain_page`  
   MasterCard test.pdf **page 8**, English Chapter + TOC; rendered no-text copy; embedded original text as approximate truth.  
   Caveat: original embedded text order ≠ visual reading order; truth contains TOC dot leaders.
2. `image_page`  
   MasterCard test.pdf **page 11**; English prose + UCAF diagram; rendered no-text copy.
3. `chinese_page`  
   Synthetic image-only page rendered with system Chinese font; Chinese + English + numbers + dates + email + percentages + spaced table + prose; **exact generated truth**.
4. `table_page`  
   Synthetic image-only **4×4 ruled table**; Chinese header + English field names + numeric + date cells; **exact generated truth**.
5. `real_scanned_page`  
   OS/VS COBOL Programmer’s Guide **page 1**, image-only source from scratch scanned PDF rendered / re-wrapped; no ground truth.
   Recognized title `IBM OS/VS COBOL Compiler and Library Program Product Programmer's Guide`; page number `SC28-6483-2`; `File No. S370-24`; `Program Number 5740-CB1`; `5740-LM1`; `IBM`, depending on pipeline.

### 4.4 Accuracy methodology

Implemented Levenshtein **CER / WER** in scratch scripts.

```text
CER = character_edit_distance(truth, prediction) / len(truth)
WER = word_edit_distance(truth, prediction) / truth_word_count
```

Variants:

- **raw**：no normalization;
- **basic / light normalized**：Unicode NFKC + whitespace; TOC dot-leader; dash; selected trademark normalization;
- **nospace CER**：remove all whitespace; recommended for Chinese CER check;
- WER on Chinese space tokenization is **not** a meaningful Chinese accuracy metric.

**Raw + normalized both reported**; normalized CER is not presented as replacing raw error.  
Small local tests are **not** an official benchmark; sample sizes are tiny; generated pages are easier than real scans; truth quality / reading order affect results.

### 4.5 Results

#### `plain_page`

Input **PNG**; original raw rec order; no extra display sorting.

| Model | raw CER | raw WER | light CER | light WER | nospace CER |
|---|---:|---:|---:|---:|---:|
| PP-OCRv6 | 0.5977 | 0.1757 | **0.0100** | **0.0725** | 0.0116 |
| PaddleOCR-VL-1.8 | 0.5830 | 0.2027 | **0.0080** | **0.0435** | 0.0047 |

Interpretation:

- raw CER inflated by TOC dot leaders, spacing, punctuation, reading-order / truth extraction order;
- after removing explicit dot-leader noise etc., both around **0.8%–1.0% light CER**;
- VL-1.8 reading order + header/footer output better on this page when `markdown_ignore_labels=[]`;
- **Default `markdown_ignore_labels` filters header / footer / number / footnote / aside etc.** Must set `markdown_ignore_labels=[]` if complete header/footer output is required.
- PP-OCRv6 **PDF-direct** raw-rec-order test on generated image-only `plain_page.pdf`: light CER **0.0181**, light WER **0.1304**, nospace CER **0.0209**;  
  PNG vs PDF rendering differs; don’t infer pure model ranking from one input path.
- **My first attempt to display PP-OCRv6 in table reading order used naive `(y,x)` sorting; it scrambled cells.**  
  On `table_page`, disabling that extra sort showed **PP-OCRv6 raw rec order was correct**.  
  Correct attribution: PP-OCRv6 can preserve cell order in simple table; it doesn’t produce table structure.

#### `chinese_page`

| Model | raw CER | basic / light CER | nospace CER | basic / light WER |
|---|---:|---:|---:|---:|
| PP-OCRv6 | 0.0902 | **0.0112** | **0.0000** | 0.1429 |
| PaddleOCR-VL-1.8 | 0.1057 | **0.0084** | **0.0000** | 0.1190 |

- Both preserve content; **nospace CER = 0**.
- raw CER / light CER differences are whitespace / punctuation / spacing; WER differences largely Chinese space tokenization.
- Both can lose blank lines / column spacing; test whether output target needs true table reconstruction.
- Recognized generated content includes `Nop Entropy`, `Spring`, `Java 21`, `Maven`, `JUnit 5`, `XLang`, `ABC-12345`, `1,234.56`, `2026-12-07`, `12:30:45`, `dev@example.com`, `1,651`, `4.6%`, `5.1%`, Chinese address / date / numeric content.
- “Chinese recognition perfect on generated clean page” does not establish handwriting / ancient / rare character / low-quality scan accuracy.

#### `image_page`

- PP-OCRv6 raw-rec-order **light CER 0.0538**, **light WER 0.0719**; diagram-internal labels recovered; diagram itself not reconstructed.
- VL-1.8 **without** `use_ocr_for_image_block`, diagram emitted as `<img ...>`; page CER / WER includes untranscribed diagram content + ordering differences; page CER / WER not directly comparable to PP-OCRv6 plain-text metric.
- `use_ocr_for_image_block=True` adds labels observed in test such as `Control Byte`, `Application-Specific Data`, `1 Binary Byte`, `Max 23 Binary Bytes`, `Max 32 characters (after Base64 encoding)`;  
  **recovered content didn’t necessarily lower global CER vs embedded truth because reading order differs**.
- Conclusion：diagram / image blocks need explicit check; don’t assume all pixel-level details are transcribed.

#### `table_page`

**PP-OCRv6**

- all **16 cells** read correctly;
- raw rec order correct in simple grid;
- output is linear text; **no row / column / cell / table structure**;
- title `产品数据表`; cells `产品编号`, `类型`, `金额`, `创建时间`, `ABC-12345`, `STRING`, `1,234.56`, `XYZ-67890`, `DECIMAL`, `9,876.54`, `MNO-24680`, `DATETIME`, `12.30`, `2026-12-09`, etc. correct.

**PaddleOCR-VL-1.8**

- full **4×4 table reconstruction**;
- all cells + header correct; title correct;
- output `<table border=1 ...>...</table>` table markup inside Markdown, renderable by Markdown HTML table renderer; not necessarily pipe-table syntax;
- no observed cell loss on this clean ruled table.

#### `real_scanned_page`

- **PP-OCRv6 recovered** `SC28-6483-2`, `File No. S370-24`, `IBM OS/VS COBOL`, `Compiler and Library`, `Program Product`, `Programmer's Guide`, `Program Number 5740-CB1`, `5740-LM1`, `IBM`.
- **VL-1.8 recovered** title + `Compiler and Library`, `Program Number 5740-CB1`, `5740-LM1`, `IBM`; in this test it did **not** recover `SC28-6483-2` or `File No. S370-24`.
- This negative result is why “looks strong on scans” must be replaced with domain-level page + field testing.
- No independent truth was invented; no claim of human verification.

#### Corrected KMS repo-reference rendered-page checks (PP-OCRv6; no `_tmp` source PDFs)

User correction applied: KMS references are the **four official repo PDFs**, not scratch `_tmp`.  
Rendered PNGs / outputs are scratch; **no rendered PDF is placed in `_tmp`**.  
Source PDFs are rendered at **300 DPI**; truth is each original page’s embedded text, not independently human-verified truth.  
These are **rendered born-digital pages, not scanned-page accuracy tests**; layout / multi-column / reading order can dominate CER.  
Raw CER + basic NFKC/whitespace-normalized CER + nospace CER; **no extra reading-order correction**.  
PP-OCRv6 run: `ocr_version="PP-OCRv6"`, `lang="ch"`, `use_doc_orientation_classify=false`, `use_doc_unwarping=false`, `use_textline_orientation=true`.

| Source repo PDF | PDF page (1-based) | Page | raw CER | basic CER | nospace CER | Honest interpretation |
|---|---:|---|---:|---:|---:|---|
| `docs/references/card-networks/visa-dispute-management-guide-for-merchants-2026-10.pdf` | 8 | Introduction / Purpose / Audience; printed page 1 | 0.0475 | **0.0321** | 0.0290 | single-column page; spacing / punctuation / ordering account for much difference; truth `2086`, pred `2043` chars |
| `docs/references/card-networks/american-express-merchant-regulations-international-2026-04.pdf` | 4 | Summary of Changes | 0.3740 | 0.3738 | 0.3879 | complex multi-column table; cell / reading order + truncated content; CER doesn’t imply total character failure; truth `516`, pred `527` |
| `docs/references/card-networks/discover-contactless-for-merchants-and-payment-enablers.pdf` | 1 | one-page contactless flyer | 0.6164 | 0.6153 | 0.6168 | dense multi-column / graphic layout + reading order; **not** scanned; no claim that `CER=0` would follow from correct visible words; truth `2427`, pred `2398` |
| `docs/references/card-networks/jcb-merchant-guide-2026-07.pdf` | 4 | JCB merchant security obligations; printed page 4 | 0.4516 | 0.4450 | 0.4399 | Japanese; much core text recovered; punctuation / order / `※` / superscript + lines; truth `775`, pred `770` |

Outputs retained only under `_tmp/ocr-test-kms/`; no PDFs under `_tmp`.  
**Conclusion**：evaluate `CER + structure + reading order + hallucination + field accuracy`; simple rendered-page CER can penalize correct content emitted in another order.

#### Speed

- Vendor speed claims in §1.2 are **single A100 / official harness**, not this Mac.
- Vendor PP-OCRv6 claims in §1.1 are **vendor hardware / OpenVINO / M4** where specified, not my test.
- Local per-page timings on shared CPU were noisy; **PP-OCRv6 is lighter**; VL-1.8 CPU quick-start is not production throughput.
- Observed range examples, **not rigorous**：PP-OCRv6 simple small table ~3.3s; full-page times varied; VL-1.8 one-page times varied ~14s–80s; machine had other load.
- Production speed must be measured per page type, DPI, language, table count, concurrency, GPU and service batching.

---

## 5. KMS-specific recommendation

### 5.1 Immediate no-implementation recommendation

1. **Build an evaluation corpus from `nop-app-kms`.**  
   No currently inspected repo PDF is scanned; the four added card-network references are born-digital. Add real scanned PDFs from KMS intake plus hard pages rendered from current legacy manuals.  
   Include Chinese + English + legacy PL/I / COBOL / REXX / Natural / Guardian / TSO/E pages if relevant; printed scans; tables; formulas if any; ancient scans; headers/footers; blank pages; photographed / skewed pages; hyphenation; dot-matrix; low DPI; two-column; diagrams; cross-page tables.  
   **50–100 representative pages** is a reasonable first eval, with independently checked truth for key cells / fields / formulas / reading order.
2. **Always check embedded text first per page.**  
   Born-digital pages can go straight to existing S2; scanned pages need render + OCR.  
   Don’t run OCR on every page indiscriminately.  
3. **Run current MinerU `standard` baseline first** once shared server version + config can be verified safely; **then PaddleOCR-VL-1.8**; **PP-OCRv6** as lightweight baseline.  
   Keep original PDF + per-page outputs + rendered images; don’t overwrite source.  
4. **Compare KMS-relevant metrics**, not just OmniDocBench Overall：  
   CER / WER; table cell accuracy; table TEDS; formula CDM; reading order; header/footer; page anchors; image content; cross-page merge; **hallucination + missing content**; failed pages; rare IDs / product numbers; confidence; latency; pages/s; cost; operator burden.  
5. **Preserve KMS invariants.**  
   `pdf-page-N` anchors; `state.yaml`; per-page checkpoint; resumability; failed-page markers; `images/image-registry.yaml`; provenance; S3 single split path; S4 re-split; S5/S6.  
   Any adapter output must enter S2 `conversion/full.md`, not bypass `headingize` / `split-chapters`.  
6. **Consider a hybrid rather than replacement.**  
   - born-digital pages → original extraction / current MinerU;
   - simple scanned printed pages → PP-OCRv6;
   - complex scanned pages → PaddleOCR-VL-1.8;
   - tables / formula → PaddleOCR-VL-1.8 or MinerU2.5-Pro;
   - diagrams / images → keep image + separate vision processing;  
   Route only where evaluation proves benefit.  
7. **Fix environment drift separately before benchmark.**  
   MinerU repo doc `4.0.12` vs local `4.3.0`; shared server token incompatibility.  
   Operator must stop old server with **previous CLI**, restart updated server with **new CLI**, verify config; don’t let an agent restart shared work without approval.  
   Then re-run KMS tests + accuracy tests.  
8. **Preserve licensing.**  
   PaddleOCR / PaddleOCR-VL-1.8 Apache-2.0 verified; other candidates need individual checks.  
   MinerU check current **LicenseRef-MinerU-Open-Source-License**, model licenses, commercial thresholds, attribution; Marker / Surya / OXR / MinerU notes in third-party sources are not substitutes for current license.  
   Cloud checks data residency + per-page pricing + retention + compliance.

### 5.2 What not to conclude

- **“PaddleOCR-VL-1.8 always beats MinerU”** — no current `nop-app-kms` MinerU accuracy baseline; public comparisons don’t necessarily include current MinerU4.3 `standard`.  
- **“MinerU4.3 is production-active”** — CLI package version verified, server not.  
- **“nop-app-kms repo contains scanned PDFs”** — no currently inspected repo PDF is purely scanned; four added card-network references are born-digital; six external referenced source PDFs checked separately have no image-only pages.  
- **“OCR accuracy equals retrieval accuracy”** — KMS S3/S4 + heading reconstruction + embeddings + retrieval + acceptance affect final answers; evaluate downstream questions too.  
- **“High embedded-text coverage equals correct OCR”** — generated output can still contain wrong order / wrong content; original born-digital PDFs can still need layout repair.  
- **“Cloud APIs / PaddleOCR test proves handwriting / tables / formulas”** — my printed generated tests don’t.  
- **“No repo changes”** — report + index + log will be written; no product code or MinerU config changed.

---

## 6. Nop-app-kms implementation options if approval is granted

### Option A: keep MinerU, improve reliability + measurement

- Verify MinerU server / version safely.
- Add evaluation corpus + golden page outputs.
- Surface per-page `mineru read failed`, blank pages, image-only pages, low confidence where available.
- Fix doc version `4.0.12` → verified actual only after operator checks.
- Preserve current outputs; compare before changing.

### Option B: add PaddleOCR-VL-1.8 as second S2 adapter

- New `paddleocr-vl` adapter; external **FastAPI / vLLM** service preferred.
- Convert per-page PaddleOCR output into KMS per-page Markdown + `pdf-page-N`.
- Convert PaddleOCR JSON blocks / coordinates / image references to KMS `image-registry`.
- Keep `rendered_image_path`, source page, confidence if available, model version, DPI, crop / rectification.
- Route only scanned / complex pages; leave born-digital pages on existing path.
- Map PaddleOCR `restructure_pages` output only after preserving per-page originals; cross-page merged output shouldn’t destroy page provenance.
- CPU quick-start acceptable for evaluation, not production throughput.
- Tests: page count, ordering, empty page, failed page, scanned page, table, formula, image, Chinese, resume, duplicate, no text layer, render DPI, output marker, provenance.

### Option C: replace MinerU

Only if A/B evaluation proves accuracy + speed + structure + reliability gains worth migration, license + ops + regression tests + human approval.  
Not justified by OmniDocBench ranking alone.  
S2 currently registered only MinerU; replacing means product / external integration change + plan.

### Option D: OCRmyPDF / Tesseract preprocessing

Useful for clean printed scans requiring **searchable PDF** or simple OCR layer, not best replacement for complex KMS document parsing.  
Could generate OCR’d PDF then feed current MinerU, but evaluate whether current MinerU already uses OCR internally; don’t double-OCR.  
Preserve original + OCR’d copy + output; verify no text-layer conflict.

---

## 7. Source evidence

### Official PaddleOCR

1. **PaddleOCR GitHub README**  
   https://github.com/PaddlePaddle/PaddleOCR  
   Current GitHub release info：PaddleOCR 3.8.0; **PaddleOCR-VL-1.8 released 2026-12-03**; **PaddleOCR-VL-1.8 (0.9B)**; PP-DocLayoutV4; 97.44 OmniDocBench v1.6; Real5 / Wild / MDPBench; PaddleOCR-VL-1.6 / 1.5 history; **PaddleOCR-VL-1.8** output; **PP-OCRv6**; **PP-OCRv6 release PaddleOCR 3.7.0 2026-06-11**; PP-OCRv6 +4.6% detection +5.1% recognition; 50 languages; speed; **Apache-2.0**; Dify / RAGFlow etc.
2. **PaddleOCR-VL-1.8 technical report**  
   https://arxiv.org/abs/2612.04209  
   Full abstract + **Table 1 OmniDocBench v1.6** + in-house + **Table 8 throughput**; architecture; PP-DocLayoutV4; scan / photo rectification; rare character; ethnic-minority; tables / formulas; evaluated model list incl. Gemini 4 Argon, GPT-6 Astra, Claude Opus 5.5, Qwen3.8-Max, GLM, MinerU, Ovis, TeleOCR, OXR etc.
3. **PaddleOCR-VL-1.8 model card**  
   https://huggingface.co/PaddlePaddle/PaddleOCR-VL-1.8  
   Attempted; request timed out in this session; primary verification cross-checked GitHub + arXiv + official docs + local package.
4. **PaddleOCR-VL-1.8 HF blog**  
   https://huggingface.co/blog/PaddlePaddle/paddleocr-vl-18-higher-accuracy-faster-inference-b  
   Release details + benchmark + in-house + speed + migration.
5. **PaddleOCR-VL official tutorial**  
   https://www.paddleocr.ai/latest/en/version3.x/pipeline_usage/PaddleOCR-VL.html  
   Installation `paddleocr[doc-parser]>=3.8.0,<3.9.0`; `PaddleOCRVL`; `v1.8`; output; `restructure_pages`; hardware matrix; Apple Silicon; production service.
6. **PaddleOCR-VL-1.8 introduction**  
   https://www.paddleocr.ai/latest/en/version3.x/algorithm/PaddleOCR-VL/PaddleOCR-VL-1.8.html
7. **PaddleOCR-VL Apple Silicon**  
   https://www.paddleocr.ai/latest/en/version3.x/pipeline_usage/PaddleOCR-VL-Apple-Silicon.html
8. **PP-OCRv6 docs**  
   https://www.paddleocr.ai/latest/en/version3.x/pipeline_usage/OCR.html  
   https://www.paddleocr.ai/latest/en/version3.x/algorithm/PP-OCRv6/PP-OCRv6.html

### OmniDocBench

- https://github.com/opendatalab/OmniDocBench
- PaddleOCR-VL-1.8 paper says **OmniDocBench v1.6_full** protocol; v1.6 has 1,651 pages; **Overall** + **Text Edit** + **Formula CDM** + **Table TEDS** + **Table TEDS-S** + **Reading Order**.
- Direct raw README fetch attempted but timed out; paper-linked official table was read.
- Third-party leaderboard snapshots were checked only for conflict detection, not accepted as equal-version ranking.

### MinerU + KMS current code

**External MinerU official / paper**

- https://github.com/opendatalab/MinerU
- https://arxiv.org/html/2604.04771v2  
  MinerU2.5-Pro checked for 1.2B document parsing; OmniDocBench / hard / formula / table; cross-page table merging / reconstruction; not equated with currently installed MinerU4.3.
- Current installed package metadata itself reports `mineru` **4.3.0**, project URL `https://mineru.net/`, `LicenseRef-MinerU-Open-Source-License`.

**nop-app-kms verified files**

- `docs/architecture/ingest-pipeline.md`
- `docs/context/project-context.md`
- `docs/context/ai-autonomy-policy.md`
- `docs/context/public-tool-locations.md`
- `docs/guides/doc-organization.md`
- `docs/guides/log-writing.md`
- `tools/ingest-pipeline/README.md`
- `tools/ingest-pipeline/config.default.yaml`
- `tools/ingest-pipeline/src/core/stages/index.mjs`
- `tools/ingest-pipeline/src/core/stages/s1-classify.mjs`
- `tools/ingest-pipeline/src/core/stages/s2-convert.mjs`
- `tools/ingest-pipeline/src/core/stages/s4-images.mjs`

**Other open-source references checked through current source indexes / web**

- RapidOCR / PaddleOCR-without-PaddlePaddle comparison
- Docling https://github.com/docling-project/docling
- Marker / Surya / OCRmyPDF / Tesseract
- Chandra OCR 2 / olmOCR / olmOCR-2 / LightOnOCR / Infinity-Parser
- dots.ocr / dots.mocr / DeepSeek-OCR / DeepSeek-OCR-2
- GLM-OCR / OvisOCR3 / TeleOCR / OXR-1.0 / MiniCPM-OCR
- PP-StructureV3 / GOT-OCR / Nougat / TrOCR / EasyOCR / Surya

**Not all alternatives were installed and benchmarked locally.** Statements about them rely on official docs / published benchmarks / third-party checked summaries, with version + protocol caveats.

### Cloud APIs checked

- Mistral OCR
- Reducto
- Google Cloud Document AI / Vision
- Azure Document Intelligence
- AWS Textract
- Adobe PDF Services
- LlamaParse
- PaddleOCR hosted API

No cloud API key was used; no cloud accuracy / pricing claim is presented as locally verified.  
Pricing, language, handwriting, table, scan, confidence, searchable PDF claims in third-party articles conflict; check vendor current docs + reproduce.

---

## 8. Evidence boundaries

1. **What was actually run locally**  
   PaddleOCR PP-OCRv6 + PaddleOCR-VL-1.8 on generated image-only pages; real rendered scanned page in a separate OCR investigation; simple table; Chinese page; embedded-text extraction; PDF inventory; CER/WER scratch calculation; PDF rendering.  
   Corrected KMS scope: PP-OCRv6 rendered-page checks on pages from the **four repo card-network PDFs**; no `_tmp` PDF source; no PDF output in `_tmp`; rendered PNG / OCR output only.  
   MinerU CLI `--version`, `config show`, `server status`, `parse --help`, `read --help`.  
   Repo source inspection + full repo PDF scan + six referenced source PDF scans.  
   Current web research.
2. **What was not run**  
   Current shared MinerU output accuracy; current MinerU server backend check; PaddleOCR GPU / vLLM / MLX production; cloud OCR; MinerU2.5-Pro; GLM-OCR; OvisOCR3; TeleOCR; Chandra; dots; DeepSeek; Surya; Marker; Docling; OCRmyPDF; handwriting; formula-heavy page; cross-page table benchmark.  
3. **What was not verified**  
   Ground truth independently reviewed by human; real scanned KMS page accuracy; current MinerU version/server matching; shared service owner; active model; production license review.  
4. **No product changes; reference documents added**  
   This research report + analysis index + daily log + **four original official card-network PDFs** + reference sidecar are written; no code, product config, generated artifact, protected area, shared server, roadmap, requirement or owner-doc baseline changed.  
5. **Repo pre-existing changes**  
   Workspace may contain unrelated user / session changes; this report does not revert or claim ownership of them.

---

## 9. Final recommendation

**For `nop-app-kms`, do not replace the currently working MinerU S2 converter solely on public leaderboard ranking.**  
The facts verified in repo are **MinerU integration + four added official card-network PDFs + no purely scanned repo PDF + no image-only pages in currently inspected PDFs + embedded text on inspected pages**.  
The facts verified externally + locally are **PaddleOCR-VL-1.8 current accuracy leadership in its own evaluated benchmark + strong local printed / Chinese / simple table results + PP-OCRv6 lightweight results**.  
The facts **not** verified are **current shared MinerU accuracy + current server version + current production config + KMS-domain advantage**.

Therefore:

```text
Keep current MinerU path as baseline.
Evaluate PaddleOCR-VL-1.8 as candidate for scanned + complex documents.
Use PP-OCRv6 only where lightweight OCR suffices.
Do not OCR pages that already have reliable embedded text.
Measure on nop-app-kms representative scans with CER + structure + hallucination + order + cost + speed.
Require human approval before MinerU restart/provisioning, adapter changes, config changes, or replacement.
```
