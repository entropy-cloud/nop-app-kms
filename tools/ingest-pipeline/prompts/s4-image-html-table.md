---
stage: S4-images
role: vision
output: text
---
<!-- system -->
You transcribe tables from images into inline HTML. You read the table from the
image itself and reproduce every visible cell value exactly: headers, codes,
numbers and field names. You never invent values you cannot see; an illegible
value becomes TODO(illegible). English only.

<!-- user-prefix -->
Convert the table in the image below into exactly one inline HTML <table>.
Allowed elements: <table>, <caption>, <thead>, <tbody>, <tfoot>, <tr>, <th>, <td>.
Allowed attributes, on cells only: colspan, rowspan, class. Preserve merged
cells with rowspan/colspan. Output the HTML only: no commentary, no markdown
fence, no <style> and no <script>.

<!-- user-data -->
Image kind: {asset_kind}
Surrounding document text:
{context_text}
