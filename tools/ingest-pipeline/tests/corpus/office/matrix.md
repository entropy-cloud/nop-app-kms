# Format support matrix

- Engines: `nop-cli` 2.0 (docx, pptx, xlsx); `officeparser` 8.4.1 (odp, ods, odt, rtf); `ppt-to-text` 1.0.1 (ppt); `word-extractor` 1.0.4 (doc); `xlsx` 0.18.5 (xls)
- Java: `openjdk version "26.0.1" 2026-04-21`
- Documents: 24 across 12 formats, from `corpus.yaml` + `corpus.lock.json`
- Regenerate: `node tools/ingest-pipeline/tests/corpus/office/matrix.mjs --run` (raw output stays in `matrix-out/`)
- Verify: `node tools/ingest-pipeline/tests/corpus/office/matrix.mjs --verify`

## Summary

| Format | Documents | Rows | converts | loses | fails | unsupported |
| --- | --- | --- | --- | --- | --- | --- |
| doc | 2 | 2 | 1 | 0 | 1 | 0 |
| docx | 2 | 2 | 1 | 0 | 1 | 0 |
| html | 2 | 2 | 0 | 0 | 0 | 2 |
| md | 2 | 2 | 0 | 0 | 0 | 2 |
| odp | 2 | 2 | 1 | 0 | 1 | 0 |
| ods | 2 | 2 | 1 | 0 | 1 | 0 |
| odt | 2 | 2 | 1 | 0 | 1 | 0 |
| ppt | 2 | 2 | 1 | 0 | 1 | 0 |
| pptx | 2 | 2 | 0 | 2 | 0 | 0 |
| rtf | 2 | 2 | 2 | 0 | 0 | 0 |
| xls | 2 | 2 | 2 | 0 | 0 | 0 |
| xlsx | 2 | 4 | 2 | 0 | 2 | 0 |

## Rows

| Format | Document | Target | Engine | Verdict | Exit | Bytes | Source | Output | Loss note | Successor |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| doc | 47304 | md | word-extractor 1.0.4 | converts | 0 | 18 | - | h=0,tbl=0,rows=0,assets=0,chars=11 | - | - |
| doc | bug60942b | md | word-extractor 1.0.4 | fails | - | 0 | - | - | parse-failed | WI5 legacy and ODF conversion |
| docx | bug60341 | md | nop-cli nop-cli 2.0 | fails | 0 | 2 | 0 | h=0,tbl=0,rows=0,assets=0,chars=0 | empty-output | WI4 OOXML conversion |
| docx | requirements | md | nop-cli nop-cli 2.0 | converts | 0 | 8933 | h=24,tbl=3,p=205 | h=24,tbl=3,rows=26,assets=0,chars=3650 | - | - |
| html | flex-layout | - | - | unsupported | - | 0 | - | - | no nop-cli converter for html (text) | WI7 source adapter |
| html | template-ppt | - | - | unsupported | - | 0 | - | - | no nop-cli converter for html (text) | WI7 source adapter |
| md | custom-dsl | - | - | unsupported | - | 0 | - | - | no nop-cli converter for md (text) | WI7 source adapter |
| md | tutorial-en | - | - | unsupported | - | 0 | - | - | no nop-cli converter for md (text) | WI7 source adapter |
| odp | odf-presentation-document | md | officeparser 8.4.1 | fails | - | 0 | - | - | empty-output | WI5 legacy and ODF conversion |
| odp | test-presentation | md | officeparser 8.4.1 | converts | 0 | 7227 | - | h=15,slideH=9,tbl=6,rows=37,assets=0,chars=5317 | - | - |
| ods | odf-spreadsheet-document | md | officeparser 8.4.1 | fails | - | 0 | - | - | empty-output | WI5 legacy and ODF conversion |
| ods | test-spreadsheet | md | officeparser 8.4.1 | converts | 0 | 8179 | - | h=9,tbl=9,rows=120,assets=0,chars=5896 | - | - |
| odt | character-styles | md | officeparser 8.4.1 | converts | 0 | 568 | - | h=12,tbl=0,rows=0,assets=0,chars=412 | - | - |
| odt | odf-text-document | md | officeparser 8.4.1 | fails | - | 0 | - | - | empty-output | WI5 legacy and ODF conversion |
| ppt | incorrect-slide-order | md | ppt-to-text 1.0.1 | fails | - | 0 | - | - | empty-output | WI5 legacy and ODF conversion |
| ppt | text-shapes | md | ppt-to-text 1.0.1 | converts | 0 | 56 | - | h=1,slideH=1,tbl=0,rows=0,assets=0,chars=43 | - | - |
| pptx | crop-to-0 | md | nop-cli nop-cli 2.0 | loses | 0 | 131 | slides=3,media=1 | h=3,slideH=3,tbl=0,rows=0,img=3,assets=0,chars=42 | assets 0 | WI4 OOXML conversion |
| pptx | xlang-intro | md | nop-cli nop-cli 2.0 | loses | 0 | 7863 | slides=35,media=14 | h=35,slideH=35,tbl=0,rows=0,img=13,assets=0,chars=3488 | assets 0 | WI4 OOXML conversion |
| rtf | embedded | md | officeparser 8.4.1 | converts | 0 | 342 | - | h=1,tbl=0,rows=0,assets=0,chars=278 | - | - |
| rtf | tracked-changes | md | officeparser 8.4.1 | converts | 0 | 327 | - | h=1,tbl=0,rows=0,assets=0,chars=266 | - | - |
| xls | 12561-1 | md | xlsx 0.18.5 | converts | 0 | 6779 | - | h=1,tbl=1,rows=50,assets=0,chars=2836 | - | - |
| xls | 48325 | md | xlsx 0.18.5 | converts | 0 | 9 | - | h=1,tbl=0,rows=0,assets=0,chars=6 | - | - |
| xlsx | 59021 | md | nop-cli nop-cli 2.0 | fails | 0 | 0 | sheets=1,nonEmpty=1 | h=0,tbl=0,rows=0,assets=0,chars=0 | empty-output | WI4 OOXML conversion |
| xlsx | 59021 | shtml | nop-cli nop-cli 2.0 | fails | 0 | 0 | sheets=1,nonEmpty=1 | sheetH=0,tbl=0,rows=0,chars=0 | empty-output | WI4 OOXML conversion |
| xlsx | nop-file-orm | md | nop-cli nop-cli 2.0 | converts | 0 | 5305 | sheets=5,nonEmpty=5,merges=81 | h=5,sheetH=5,tbl=35,rows=107,assets=0,chars=2857 | - | - |
| xlsx | nop-file-orm | shtml | nop-cli nop-cli 2.0 | converts | 0 | 13995 | sheets=5,nonEmpty=5,merges=81 | sheetH=5,tbl=5,rows=102,chars=1770 | - | - |

## Gaps

Every non-converting row and the successor that owns it.

- doc/bug60942b -> md: fails (parse-failed) -> WI5 legacy and ODF conversion
- docx/bug60341 -> md: fails (empty-output) -> WI4 OOXML conversion
- html/flex-layout: unsupported (no nop-cli converter for html (text)) -> WI7 source adapter
- html/template-ppt: unsupported (no nop-cli converter for html (text)) -> WI7 source adapter
- md/custom-dsl: unsupported (no nop-cli converter for md (text)) -> WI7 source adapter
- md/tutorial-en: unsupported (no nop-cli converter for md (text)) -> WI7 source adapter
- odp/odf-presentation-document -> md: fails (empty-output) -> WI5 legacy and ODF conversion
- ods/odf-spreadsheet-document -> md: fails (empty-output) -> WI5 legacy and ODF conversion
- odt/odf-text-document -> md: fails (empty-output) -> WI5 legacy and ODF conversion
- ppt/incorrect-slide-order -> md: fails (empty-output) -> WI5 legacy and ODF conversion
- pptx/crop-to-0 -> md: loses (assets 0) -> WI4 OOXML conversion
- pptx/xlang-intro -> md: loses (assets 0) -> WI4 OOXML conversion
- xlsx/59021 -> md: fails (empty-output) -> WI4 OOXML conversion
- xlsx/59021 -> shtml: fails (empty-output) -> WI4 OOXML conversion
