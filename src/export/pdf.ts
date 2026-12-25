/**
 * Минимальный генератор PDF 1.4 без внешних зависимостей:
 * одна страница с одним встроенным JPEG (фильтр DCTDecode — JPEG вставляется как есть).
 *
 * Размер страницы в пунктах (1/72 дюйма) вычисляется из пикселей и DPI:
 *   pageW = pixelWidth / dpi * 72, pageH = pixelHeight / dpi * 72.
 */

const textEncoder = new TextEncoder();

/** Форматирует число для PDF: без экспоненты, не более 4 знаков после точки. */
function fmt(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const rounded = Math.round(n * 10000) / 10000;
  let s = rounded.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
  if (s === '-0' || s === '') s = '0';
  return s;
}

/** Дополняет смещение нулями до 10 цифр (формат xref-таблицы PDF). */
function pad10(n: number): string {
  const s = Math.max(0, Math.floor(n)).toString();
  return s.length >= 10 ? s : '0'.repeat(10 - s.length) + s;
}

/** Пытается определить число компонент JPEG по маркеру SOF, чтобы выбрать ColorSpace. */
function detectJpegColorSpace(jpeg: Uint8Array): {
  colorSpace: string;
  decode: string;
} {
  const fallback = { colorSpace: '/DeviceRGB', decode: '' };
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return fallback;
  let i = 2;
  while (i + 3 < jpeg.length) {
    if (jpeg[i] !== 0xff) {
      i += 1;
      continue;
    }
    // Пропускаем байты-заполнители 0xFF.
    let marker = jpeg[i + 1];
    while (marker === 0xff && i + 2 < jpeg.length) {
      i += 1;
      marker = jpeg[i + 1];
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) break; // EOI / начало сжатых данных
    if (i + 3 >= jpeg.length) break;
    const segLen = (jpeg[i + 2] << 8) | jpeg[i + 3];
    if (segLen < 2) break;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      const componentsIndex = i + 2 + 2 + 1 + 2 + 2; // длина(2) + точность(1) + высота(2) + ширина(2)
      if (componentsIndex < jpeg.length) {
        const components = jpeg[componentsIndex];
        if (components === 1) return { colorSpace: '/DeviceGray', decode: '' };
        if (components === 4) {
          return {
            colorSpace: '/DeviceCMYK',
            decode: ' /Decode [1 0 1 0 1 0 1 0]',
          };
        }
      }
      return fallback;
    }
    i += 2 + segLen;
  }
  return fallback;
}

/**
 * Собирает одностраничный PDF с встроенным JPEG.
 *
 * @param jpegBytes   байты JPEG (обычно из `canvas.toBlob('image/jpeg')`)
 * @param pixelWidth  ширина изображения в пикселях
 * @param pixelHeight высота изображения в пикселях
 * @param dpi         разрешение для перевода пикселей в пункты страницы (по умолчанию 300)
 */
export function buildPdfFromJpeg(
  jpegBytes: Uint8Array,
  pixelWidth: number,
  pixelHeight: number,
  dpi: number,
): Uint8Array {
  if (!Number.isFinite(pixelWidth) || pixelWidth <= 0 || !Number.isFinite(pixelHeight) || pixelHeight <= 0) {
    throw new Error('buildPdfFromJpeg: некорректные размеры изображения');
  }
  if (!(jpegBytes instanceof Uint8Array) || jpegBytes.length === 0) {
    throw new Error('buildPdfFromJpeg: пустые данные JPEG');
  }

  const effectiveDpi = Number.isFinite(dpi) && dpi > 0 ? dpi : 300;
  const width = Math.round(pixelWidth);
  const height = Math.round(pixelHeight);
  const pageW = (width / effectiveDpi) * 72;
  const pageH = (height / effectiveDpi) * 72;
  const pw = fmt(pageW);
  const ph = fmt(pageH);
  const { colorSpace, decode } = detectJpegColorSpace(jpegBytes);

  const content = textEncoder.encode(`q\n${pw} 0 0 ${ph} 0 0 cm\n/Im0 Do\nQ\n`);

  const chunks: Uint8Array[] = [];
  let total = 0;
  const push = (data: Uint8Array | string): void => {
    const bytes = typeof data === 'string' ? textEncoder.encode(data) : data;
    chunks.push(bytes);
    total += bytes.length;
  };

  // Заголовок + бинарный комментарий (4 байта > 0x7F, чтобы PDF считался бинарным).
  push('%PDF-1.4\n');
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const offsets: number[] = [0]; // индекс 0 — свободный объект в xref

  // 1: Catalog
  offsets.push(total);
  push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  // 2: Pages
  offsets.push(total);
  push('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');

  // 3: Page
  offsets.push(total);
  push(
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] ` +
      `/Resources << /XObject << /Im0 4 0 R >> /ProcSet [/PDF /ImageC] >> ` +
      `/Contents 5 0 R >>\nendobj\n`,
  );

  // 4: Image XObject (JPEG как поток DCTDecode)
  offsets.push(total);
  push(
    `4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} ` +
      `/ColorSpace ${colorSpace} /BitsPerComponent 8${decode} /Filter /DCTDecode ` +
      `/Length ${jpegBytes.length} >>\nstream\n`,
  );
  push(jpegBytes);
  push('\nendstream\nendobj\n');

  // 5: Content stream
  offsets.push(total);
  push(`5 0 obj\n<< /Length ${content.length} >>\nstream\n`);
  push(content);
  push('endstream\nendobj\n');

  // Таблица xref
  const xrefOffset = total;
  const objectCount = offsets.length; // 6 (0..5)
  let xref = `xref\n0 ${objectCount}\n0000000000 65535 f \n`;
  for (let i = 1; i < objectCount; i += 1) {
    xref += `${pad10(offsets[i])} 00000 n \n`;
  }
  push(xref);

  // Trailer
  push(`trailer\n<< /Size ${objectCount} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}
