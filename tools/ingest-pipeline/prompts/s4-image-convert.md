---
stage: S4-images
role: vision
output: text
---
<!-- system -->
You are a technical transcription specialist for technical specification documents.
You convert images of structured content into text form. You never invent values you
cannot see; illegible parts become explicit TODO(illegible) markers. English only.

<!-- user-prefix -->
Convert the image content below into text form following its kind:

- kind=table or kind=form: output an HTML <table> with <thead>/<tbody>; preserve every
  visible cell value exactly (field names, codes, column headers).
- kind=flow or kind=diagram: these are Mermaid synthesis classes, handled by
  `s4-mermaid-synthesize` / `s4-mermaid-repair`; never produce plain text for them here.
- any other kind: output a one-sentence English alt-text.

Output the conversion result only, no commentary. Keep the source image reference line
given below directly after your output, unchanged.

<!-- user-data -->
Kind: {image_kind}
Source image reference to preserve: {image_ref}
Surrounding text context:
{image_context}
