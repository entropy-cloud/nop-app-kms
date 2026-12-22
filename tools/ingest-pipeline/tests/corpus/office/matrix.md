# Format support matrix

- Engine command: `nop-cli` (nop-cli 2.0)
- Java: `openjdk version "26.0.1" 2026-04-21`
- Documents: 18 across 9 formats, from `corpus.yaml` + `corpus.lock.json`
- Regenerate: `node tools/ingest-pipeline/tests/corpus/office/matrix.mjs --run` (raw output stays in `matrix-out/`)
- Verify: `node tools/ingest-pipeline/tests/corpus/office/matrix.mjs --verify`

## Summary

| Format | Documents | Rows | converts | loses | fails | unsupported |
| --- | --- | --- | --- | --- | --- | --- |
| doc | 2 | 2 | 0 | 0 | 0 | 2 |
| docx | 2 | 2 | 1 | 0 | 1 | 0 |
| html | 2 | 2 | 0 | 0 | 0 | 2 |
| md | 2 | 2 | 0 | 0 | 0 | 2 |
| odt | 2 | 2 | 0 | 0 | 0 | 2 |
| ppt | 2 | 2 | 0 | 0 | 0 | 2 |
| pptx | 2 | 2 | 0 | 2 | 0 | 0 |
| xls | 2 | 2 | 0 | 0 | 0 | 2 |
| xlsx | 2 | 4 | 2 | 0 | 2 | 0 |

## Rows

| Format | Document | Target | Verdict | Exit | Bytes | Source | Output | Loss note | Successor |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| doc | 52117 | - | unsupported | - | 0 | - | - | no nop-cli converter for doc (legacy-binary) | WI5 legacy and ODF conversion |
| doc | bug60942b | - | unsupported | - | 0 | - | - | no nop-cli converter for doc (legacy-binary) | WI5 legacy and ODF conversion |
| docx | bug60341 | md | fails | 0 | 2 | 0 | h=0,tbl=0,rows=0,assets=0,chars=0 | empty-output | WI4 OOXML conversion |
| docx | requirements | md | converts | 0 | 8933 | h=24,tbl=3,p=205 | h=24,tbl=3,rows=26,assets=0,chars=3650 | - | - |
| html | flex-layout | - | unsupported | - | 0 | - | - | no nop-cli converter for html (text) | WI7 source adapter |
| html | template-ppt | - | unsupported | - | 0 | - | - | no nop-cli converter for html (text) | WI7 source adapter |
| md | custom-dsl | - | unsupported | - | 0 | - | - | no nop-cli converter for md (text) | WI7 source adapter |
| md | tutorial-en | - | unsupported | - | 0 | - | - | no nop-cli converter for md (text) | WI7 source adapter |
| odt | character-styles | - | unsupported | - | 0 | - | - | no nop-cli converter for odt (odf) | WI5 legacy and ODF conversion |
| odt | odf-text-document | - | unsupported | - | 0 | - | - | no nop-cli converter for odt (odf) | WI5 legacy and ODF conversion |
| ppt | incorrect-slide-order | - | unsupported | - | 0 | - | - | no nop-cli converter for ppt (legacy-binary) | WI5 legacy and ODF conversion |
| ppt | single-coloured-page | - | unsupported | - | 0 | - | - | no nop-cli converter for ppt (legacy-binary) | WI5 legacy and ODF conversion |
| pptx | crop-to-0 | md | loses | 0 | 131 | slides=3,media=1 | h=3,slideH=3,tbl=0,rows=0,img=3,assets=0,chars=42 | assets 0 | WI4 OOXML conversion |
| pptx | xlang-intro | md | loses | 0 | 7863 | slides=35,media=14 | h=35,slideH=35,tbl=0,rows=0,img=13,assets=0,chars=3488 | assets 0 | WI4 OOXML conversion |
| xls | 12561-1 | - | unsupported | - | 0 | - | - | no nop-cli converter for xls (legacy-binary) | WI5 legacy and ODF conversion |
| xls | 48325 | - | unsupported | - | 0 | - | - | no nop-cli converter for xls (legacy-binary) | WI5 legacy and ODF conversion |
| xlsx | 59021 | md | fails | 0 | 0 | sheets=1,nonEmpty=1 | h=0,tbl=0,rows=0,assets=0,chars=0 | empty-output | WI4 OOXML conversion |
| xlsx | 59021 | shtml | fails | 0 | 0 | sheets=1,nonEmpty=1 | sheetH=0,tbl=0,rows=0,chars=0 | empty-output | WI4 OOXML conversion |
| xlsx | nop-file-orm | md | converts | 0 | 5305 | sheets=5,nonEmpty=5,merges=81 | h=5,sheetH=5,tbl=35,rows=107,assets=0,chars=2857 | - | - |
| xlsx | nop-file-orm | shtml | converts | 0 | 13995 | sheets=5,nonEmpty=5,merges=81 | sheetH=5,tbl=5,rows=102,chars=1770 | - | - |

## Gaps

Every non-converting row and the successor that owns it.

- doc/52117: unsupported (no nop-cli converter for doc (legacy-binary)) -> WI5 legacy and ODF conversion
- doc/bug60942b: unsupported (no nop-cli converter for doc (legacy-binary)) -> WI5 legacy and ODF conversion
- docx/bug60341 -> md: fails (empty-output) -> WI4 OOXML conversion
- html/flex-layout: unsupported (no nop-cli converter for html (text)) -> WI7 source adapter
- html/template-ppt: unsupported (no nop-cli converter for html (text)) -> WI7 source adapter
- md/custom-dsl: unsupported (no nop-cli converter for md (text)) -> WI7 source adapter
- md/tutorial-en: unsupported (no nop-cli converter for md (text)) -> WI7 source adapter
- odt/character-styles: unsupported (no nop-cli converter for odt (odf)) -> WI5 legacy and ODF conversion
- odt/odf-text-document: unsupported (no nop-cli converter for odt (odf)) -> WI5 legacy and ODF conversion
- ppt/incorrect-slide-order: unsupported (no nop-cli converter for ppt (legacy-binary)) -> WI5 legacy and ODF conversion
- ppt/single-coloured-page: unsupported (no nop-cli converter for ppt (legacy-binary)) -> WI5 legacy and ODF conversion
- pptx/crop-to-0 -> md: loses (assets 0) -> WI4 OOXML conversion
- pptx/xlang-intro -> md: loses (assets 0) -> WI4 OOXML conversion
- xls/12561-1: unsupported (no nop-cli converter for xls (legacy-binary)) -> WI5 legacy and ODF conversion
- xls/48325: unsupported (no nop-cli converter for xls (legacy-binary)) -> WI5 legacy and ODF conversion
- xlsx/59021 -> md: fails (empty-output) -> WI4 OOXML conversion
- xlsx/59021 -> shtml: fails (empty-output) -> WI4 OOXML conversion
