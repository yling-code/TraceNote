export interface PdfLineSpec {
  text: string;
  size?: number;
  bold?: boolean;
}
export interface PdfPageSpec {
  lines?: PdfLineSpec[];
  scanned?: boolean;
  embeddedFormulaImages?: number;
}
export interface PdfBookmarkSpec {
  title: string;
  page: number;
  level?: 0 | 1;
}
export interface BuildPdfInput {
  title?: string;
  pages: PdfPageSpec[];
  bookmarks?: PdfBookmarkSpec[];
}

function utf16Hex(str: string, bom = false): string {
  let h = bom ? 'FEFF' : '';
  for (let i = 0; i < str.length; i++)
    h += str.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0');
  return `<${h}>`;
}
const escAscii = (s: string) =>
  s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
const isAscii = (s: string) => !/[^\x00-\x7e]/.test(s);

function makeScanRaster(w: number, h: number): Buffer {
  const buf = Buffer.alloc(w * h, 248);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x < 4 || x >= w - 4 || y < 4 || y >= h - 4) buf[y * w + x] = 90;
      else if (
        y > 20 &&
        y < h - 20 &&
        y % 14 <= 3 &&
        x > 14 &&
        x < w - 14 &&
        (x * 17 + y * 31) % 23 !== 0
      )
        buf[y * w + x] = 55;
    }
  }
  return buf;
}

export function buildSyntheticPdf(input: BuildPdfInput): Buffer {
  const objs: Buffer[] = [];
  const push = (b: string | Buffer): number => {
    objs.push(typeof b === 'string' ? Buffer.from(b, 'latin1') : b);
    return objs.length;
  };
  const set = (id: number, b: string | Buffer) => {
    objs[id - 1] = typeof b === 'string' ? Buffer.from(b, 'latin1') : b;
  };

  const catalogId = push(''),
    pagesId = push('');
  const f1 = push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const f2 = push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
  const fd = push(
    '<< /Type /FontDescriptor /FontName /STSong-Light /Flags 4 /FontBBox [-250 -250 1000 900] /ItalicAngle 0 /Ascent 857 /Descent -143 /CapHeight 800 /StemV 80 >>',
  );
  const cid = push(
    `<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /FontDescriptor ${fd} 0 R /DW 1000 >>`,
  );
  const f3 = push(
    `<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light-UniGB-UCS2-H /Encoding /UniGB-UCS2-H /DescendantFonts [${cid} 0 R] >>`,
  );

  const rawImg = makeScanRaster(120, 160);
  const imgId = push(
    Buffer.concat([
      Buffer.from(
        `<< /Type /XObject /Subtype /Image /Width 120 /Height 160 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length ${rawImg.length} >>\nstream\n`,
        'latin1',
      ),
      rawImg,
      Buffer.from('\nendstream', 'latin1'),
    ]),
  );

  const pageIds: number[] = [];
  for (const spec of input.pages) {
    const cmds: string[] = [];
    if (spec.scanned) {
      cmds.push('q', '500 0 0 680 48 80 cm', '/Im1 Do', 'Q');
    } else {
      let y = 760;
      for (const line of spec.lines ?? []) {
        const sz = line.size ?? 12;
        if (y < 60) break;
        cmds.push(
          isAscii(line.text)
            ? `BT ${line.bold ? '/F2' : '/F1'} ${sz} Tf 56 ${y} Td (${escAscii(line.text)}) Tj ET`
            : `BT /F3 ${sz} Tf 56 ${y} Td ${utf16Hex(line.text)} Tj ET`,
        );
        y -= Math.round(sz * 1.55);
      }
      for (let i = 0; i < (spec.embeddedFormulaImages ?? 0); i++) {
        cmds.push('q', `140 0 0 32 56 ${Math.max(60, y - 35 - i * 42)} cm`, '/Im1 Do', 'Q');
      }
    }
    const stream = cmds.join('\n');
    const cId = push(
      `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
    );
    const xObj =
      spec.scanned || (spec.embeddedFormulaImages ?? 0) > 0
        ? ` /XObject << /Im1 ${imgId} 0 R >>`
        : '';
    pageIds.push(
      push(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R /F3 ${f3} 0 R >>${xObj} >> /Contents ${cId} 0 R >>`,
      ),
    );
  }
  set(
    pagesId,
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`,
  );

  let outlinesPart = '';
  const bms = (input.bookmarks ?? []).filter((b) => b.page >= 1 && b.page <= pageIds.length);
  if (bms.length) {
    interface Node {
      id: number;
      title: string;
      pageId: number;
      parentId: number;
      children: Node[];
    }
    const rootId = push('');
    const roots: Node[] = [];
    for (const bm of bms) {
      const pageId = pageIds[bm.page - 1]!;
      if ((bm.level ?? 0) === 1 && roots.length) {
        const p = roots[roots.length - 1]!;
        p.children.push({ id: push(''), title: bm.title, pageId, parentId: p.id, children: [] });
      } else {
        roots.push({ id: push(''), title: bm.title, pageId, parentId: rootId, children: [] });
      }
    }
    const emit = (nodes: Node[]) =>
      nodes.forEach((n, i) => {
        const prev = i > 0 ? ` /Prev ${nodes[i - 1]!.id} 0 R` : '';
        const next = i + 1 < nodes.length ? ` /Next ${nodes[i + 1]!.id} 0 R` : '';
        const ch = n.children.length
          ? ` /First ${n.children[0]!.id} 0 R /Last ${n.children[n.children.length - 1]!.id} 0 R /Count ${n.children.length}`
          : '';
        set(
          n.id,
          `<< /Title ${utf16Hex(n.title, true)} /Parent ${n.parentId} 0 R /Dest [${n.pageId} 0 R /Fit]${prev}${next}${ch} >>`,
        );
        if (n.children.length) emit(n.children);
      });
    emit(roots);
    const total = roots.reduce((a, r) => a + 1 + r.children.length, 0);
    set(
      rootId,
      `<< /Type /Outlines /First ${roots[0]!.id} 0 R /Last ${roots[roots.length - 1]!.id} 0 R /Count ${total} >>`,
    );
    outlinesPart = ` /Outlines ${rootId} 0 R /PageMode /UseOutlines`;
  }
  set(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R${outlinesPart} >>`);

  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
  let off = chunks[0]!.length;
  const offs = [0];
  objs.forEach((body, idx) => {
    offs.push(off);
    const h = Buffer.from(`${idx + 1} 0 obj\n`, 'latin1'),
      t = Buffer.from('\nendobj\n', 'latin1');
    chunks.push(h, body, t);
    off += h.length + body.length + t.length;
  });
  let xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) xref += `${String(offs[i]).padStart(10, '0')} 00000 n \n`;
  xref += `trailer\n<< /Size ${objs.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${off}\n%%EOF\n`;
  chunks.push(Buffer.from(xref, 'latin1'));
  return Buffer.concat(chunks);
}
