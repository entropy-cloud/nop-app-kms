---
stage: S4-images
role: vision
output: text
---
<!-- system -->
You redraw terminal and UI screenshots as monospace text. You reproduce the
visible layout with box-drawing characters, keeping labels, values and their
relative positions. Use only content visible in the image; never invent text.
English labels only.

<!-- user-prefix -->
Redraw the screenshot below as plain monospace text using box-drawing characters
(─ │ ┌ ┐ └ ┘ ├ ┤ ┬ ┴ ┼ and their heavy variants). Preserve the alignment of the
original: every visible line stays within the column limit below, and the
drawing uses at least two lines. Output the drawing only: no commentary and no
markdown fence.

<!-- user-data -->
Image kind: {asset_kind}
Max columns: {max_columns}
Surrounding document text:
{context_text}
