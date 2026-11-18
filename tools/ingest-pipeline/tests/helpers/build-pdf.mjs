// tests/helpers/build-pdf.mjs — minimal PDF fixture builder with outline + text content.
//
// Assembles objects with a correct xref table so pdfjs-dist parses without recovery.
// pages: [{ text: 'line\nline' }]; outline: flat list [{ title, page(1-based), depth }].

const ENC = 'latin1';

function escapePdfText(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function contentStream(text) {
  const lines = String(text).split('\n');
  const body = lines
    .map((l, i) => `1 0 0 1 72 ${720 - i * 16} Tm (${escapePdfText(l)}) Tj`)
    .join('\n');
  return `BT /F1 11 Tf\n${body}\nET`;
}

export function buildPdf({ pages, outline = [] }) {
  const objects = new Map(); // num -> string (without "N 0 obj" wrapper)
  const next = (() => {
    let n = 0;
    return () => ++n + 4; // reserve 1..4 for catalog/pages/outlines/font
  })();

  const pageIds = pages.map(() => next());
  const contentIds = pages.map(() => next());

  // outline nodes
  const outlineIds = outline.map(() => next());

  objects.set(1, `<< /Type /Catalog /Pages 2 0 R /Outlines 3 0 R /PageMode /UseOutlines >>`);
  objects.set(2, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`);
  objects.set(3, `<< /Type /Outlines /First ${outlineIds[0] ?? 0} 0 R /Last ${outlineIds[outlineIds.length - 1] ?? 0} 0 R /Count ${outline.length} >>`);
  objects.set(4, `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`);

  pageIds.forEach((id, i) => {
    objects.set(id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents ${contentIds[i]} 0 R >>`);
  });
  contentIds.forEach((id, i) => {
    const s = contentStream(pages[i].text || '');
    objects.set(id, `<< /Length ${Buffer.byteLength(s, ENC)} >>\nstream\n${s}\nendstream`);
  });

  outline.forEach((e, i) => {
    const dest = `[${
      e.page >= 1 && e.page <= pageIds.length ? pageIds[e.page - 1] : pageIds[0]
    } 0 R /XYZ null null null]`;
    const prev = i > 0 ? ` /Prev ${outlineIds[i - 1]} 0 R` : '';
    const nextRef = i + 1 < outline.length ? ` /Next ${outlineIds[i + 1]} 0 R` : '';
    objects.set(outlineIds[i], `<< /Title (${escapePdfText(e.title)}) /Parent 3 0 R${prev}${nextRef} /Dest ${dest} >>`);
  });

  // serialize with xref
  const nums = [...objects.keys()].sort((a, b) => a - b);
  let out = '%PDF-1.4\n';
  const offsets = new Map();
  for (const n of nums) {
    offsets.set(n, Buffer.byteLength(out, ENC));
    out += `${n} 0 obj\n${objects.get(n)}\nendobj\n`;
  }
  const xrefStart = Buffer.byteLength(out, ENC);
  const max = nums[nums.length - 1];
  let xref = `xref\n0 ${max + 1}\n0000000000 65535 f \n`;
  for (let n = 1; n <= max; n++) {
    if (offsets.has(n)) {
      xref += `${String(offsets.get(n)).padStart(10, '0')} 00000 n \n`;
    } else {
      xref += '0000000000 65535 f \n';
    }
  }
  out += xref;
  out += `trailer\n<< /Size ${max + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(out, ENC);
}
