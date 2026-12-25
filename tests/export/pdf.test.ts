import { describe, expect, it } from 'vitest';
import { buildPdfFromJpeg } from '../../src/export/pdf';

// Крошечные настоящие JPEG (8×8), сгенерированы Pillow.
const RGB_JPEG_B64 =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAIAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDraKKK+ZPvz//Z';
const GRAY_JPEG_B64 =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/wAALCAAIAAgBAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/ACv/2Q==';

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function latin1(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 1) s += String.fromCharCode(bytes[i]);
  return s;
}

describe('buildPdfFromJpeg', () => {
  it('собирает валидный одностраничный PDF с корректной xref-таблицей', () => {
    const jpeg = fromBase64(RGB_JPEG_B64);
    const pdf = buildPdfFromJpeg(jpeg, 320, 180, 96);
    const text = latin1(pdf);

    expect(text.startsWith('%PDF-1.4\n')).toBe(true);
    expect(text.endsWith('%%EOF\n')).toBe(true);

    // Размер страницы: 320/96*72 = 240 pt, 180/96*72 = 135 pt.
    expect(text).toContain('/MediaBox [0 0 240 135]');
    expect(text).toContain('q\n240 0 0 135 0 0 cm\n/Im0 Do\nQ\n');
    expect(text).toContain('/Width 320 /Height 180');
    expect(text).toContain('/ColorSpace /DeviceRGB');
    expect(text).toContain('/Filter /DCTDecode');
    expect(text).toContain(`/Length ${jpeg.length} >>\nstream\n`);

    // JPEG встроен байт-в-байт.
    const jpegStart = text.indexOf('stream\n', text.indexOf('/DCTDecode')) + 'stream\n'.length;
    expect(Array.from(pdf.slice(jpegStart, jpegStart + jpeg.length))).toEqual(Array.from(jpeg));

    // startxref указывает на таблицу xref.
    const startxrefMatch = /startxref\n(\d+)\n%%EOF\n$/.exec(text);
    expect(startxrefMatch).not.toBeNull();
    const xrefOffset = Number(startxrefMatch![1]);
    expect(text.slice(xrefOffset, xrefOffset + 5)).toBe('xref\n');

    // Каждая запись xref (20 байт) указывает на начало соответствующего объекта.
    const header = /^xref\n0 6\n/.exec(text.slice(xrefOffset));
    expect(header).not.toBeNull();
    const entriesStart = xrefOffset + header![0].length;
    expect(text.slice(entriesStart, entriesStart + 20)).toBe('0000000000 65535 f \n');
    for (let obj = 1; obj <= 5; obj += 1) {
      const entry = text.slice(entriesStart + obj * 20, entriesStart + (obj + 1) * 20);
      expect(entry).toMatch(/^\d{10} 00000 n \n$/);
      const offset = Number(entry.slice(0, 10));
      expect(text.slice(offset, offset + `${obj} 0 obj\n`.length)).toBe(`${obj} 0 obj\n`);
    }

    // Смещения в xref — байтовые, а не символьные (проверяем через длину в байтах).
    const streamObj4Offset = Number(text.slice(entriesStart + 4 * 20, entriesStart + 4 * 20 + 10));
    const expectedObj4 = text.indexOf('4 0 obj\n');
    expect(streamObj4Offset).toBe(expectedObj4);
  });

  it('переводит пиксели в пункты через DPI', () => {
    const jpeg = fromBase64(RGB_JPEG_B64);
    const pdf = buildPdfFromJpeg(jpeg, 320, 180, 300);
    const text = latin1(pdf);
    // 320/300*72 = 76.8; 180/300*72 = 43.2
    expect(text).toContain('/MediaBox [0 0 76.8 43.2]');
    expect(text).toContain('76.8 0 0 43.2 0 0 cm');
  });

  it('определяет оттенки серого для одноканального JPEG', () => {
    const pdf = buildPdfFromJpeg(fromBase64(GRAY_JPEG_B64), 100, 100, 72);
    const text = latin1(pdf);
    expect(text).toContain('/ColorSpace /DeviceGray');
    expect(text).toContain('/MediaBox [0 0 100 100]');
  });

  it('отклоняет некорректные размеры и пустые данные', () => {
    const jpeg = fromBase64(RGB_JPEG_B64);
    expect(() => buildPdfFromJpeg(jpeg, 0, 100, 72)).toThrow();
    expect(() => buildPdfFromJpeg(jpeg, 100, -5, 72)).toThrow();
    expect(() => buildPdfFromJpeg(new Uint8Array(0), 100, 100, 72)).toThrow();
  });
});
