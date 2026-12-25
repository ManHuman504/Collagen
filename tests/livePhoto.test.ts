import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildMotionPhotoJpeg, extractMotionPhoto, isJpeg } from '../src/lib/livePhoto';
import type { ExtractedMotionPhoto } from '../src/lib/livePhoto';

// ---------------------------------------------------------------------------
// Фикстуры и независимые от реализации помощники сборки тестовых файлов
// ---------------------------------------------------------------------------

function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
}

const sunset = fixture('sunset.jpg');
const clip = fixture('clip.mp4');

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const XMP_HEADER = encoder.encode('http://ns.adobe.com/xap/1.0/\0');

function expectBytesEqual(actual: Uint8Array, expected: Uint8Array): void {
  expect(actual.length).toBe(expected.length);
  expect(Buffer.compare(Buffer.from(actual), Buffer.from(expected))).toBe(0);
}

function extractOrThrow(file: Uint8Array): ExtractedMotionPhoto {
  const result = extractMotionPhoto(file);
  expect(result).not.toBeNull();
  if (result === null) throw new Error('extractMotionPhoto вернул null');
  return result;
}

/** Вставляет XMP APP1 сразу после SOI и приклеивает tail (MP4 или мусор). */
function assembleJpeg(still: Uint8Array, xmpXml: string, tail: Uint8Array = new Uint8Array(0)): Uint8Array {
  const xmpBytes = encoder.encode(xmpXml);
  const payloadLength = XMP_HEADER.length + xmpBytes.length;
  if (payloadLength > 65533) throw new Error('XMP payload too large');
  const segmentLength = payloadLength + 2;
  const out = new Uint8Array(still.length + 4 + payloadLength + tail.length);
  out[0] = 0xff;
  out[1] = 0xd8;
  out[2] = 0xff;
  out[3] = 0xe1;
  out[4] = (segmentLength >> 8) & 0xff;
  out[5] = segmentLength & 0xff;
  out.set(XMP_HEADER, 6);
  out.set(xmpBytes, 6 + XMP_HEADER.length);
  out.set(still.subarray(2), 6 + payloadLength);
  out.set(tail, 6 + payloadLength + still.length - 2);
  return out;
}

/** Обёртка XMP-пакета с объявленными namespace'ами Google Camera. */
function wrapXmp(attrs: string, body = ''): string {
  return `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:GCamera="http://ns.google.com/photos/1.0/camera/"
    xmlns:Container="http://ns.google.com/photos/1.0/container/"
    xmlns:Item="http://ns.google.com/photos/1.0/container/item/"
    ${attrs}>
   ${body}
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
}

function containerDirectory(items: string[]): string {
  return `<Container:Directory>
    <rdf:Seq>
      ${items.map((item) => `<rdf:li rdf:parseType="Resource">${item}</rdf:li>`).join('\n      ')}
    </rdf:Seq>
  </Container:Directory>`;
}

function deterministicGarbage(length: number, seed = 0x12345678): Uint8Array {
  const out = new Uint8Array(length);
  let x = seed >>> 0;
  for (let i = 0; i < length; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out[i] = (x >>> 24) & 0xff;
  }
  return out;
}

// ---------------------------------------------------------------------------
// isJpeg
// ---------------------------------------------------------------------------

describe('isJpeg', () => {
  it('принимает валидный JPEG и минимальный SOI+EOI', () => {
    expect(isJpeg(sunset)).toBe(true);
    expect(isJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))).toBe(true);
    expect(isJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02, 0xff, 0xd9]))).toBe(true);
  });

  it('отклоняет пустые/обрезанные/не-JPEG данные', () => {
    expect(isJpeg(new Uint8Array(0))).toBe(false);
    expect(isJpeg(new Uint8Array([0xff, 0xd8]))).toBe(false);
    expect(isJpeg(new Uint8Array([0xff, 0xd8, 0xff]))).toBe(false);
    expect(isJpeg(sunset.subarray(0, sunset.length - 1))).toBe(false);
    expect(isJpeg(sunset.subarray(0, sunset.length - 2))).toBe(false);
    expect(isJpeg(sunset.subarray(1))).toBe(false);
    expect(isJpeg(clip)).toBe(false);
    expect(isJpeg(deterministicGarbage(64))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// buildMotionPhotoJpeg + round-trip
// ---------------------------------------------------------------------------

describe('buildMotionPhotoJpeg', () => {
  it('валидирует аргументы', () => {
    expect(() => buildMotionPhotoJpeg(clip, clip)).toThrow();
    expect(() => buildMotionPhotoJpeg(sunset.subarray(0, sunset.length - 2), clip)).toThrow();
    expect(() => buildMotionPhotoJpeg(sunset, new Uint8Array(0))).toThrow();
    expect(() => buildMotionPhotoJpeg(sunset, new Uint8Array(4096))).toThrow();
    // ftyp дальше первых 64 байт не принимается
    const lateFtyp = new Uint8Array(128);
    lateFtyp.set([0x00, 0x00, 0x00, 0x10, 0x66, 0x74, 0x79, 0x70], 80);
    expect(() => buildMotionPhotoJpeg(sunset, lateFtyp)).toThrow();
  });

  it('вставляет XMP APP1 после SOI, приклеивает MP4 и проходит round-trip', () => {
    expect(Buffer.from(clip.subarray(4, 8)).toString('latin1')).toBe('ftyp');

    const built = buildMotionPhotoJpeg(sunset, clip);
    expect(built.length).toBeGreaterThan(sunset.length + clip.length);

    // SOI + APP1
    expect(built[0]).toBe(0xff);
    expect(built[1]).toBe(0xd8);
    expect(built[2]).toBe(0xff);
    expect(built[3]).toBe(0xe1);
    const segmentLength = (built[4] << 8) | built[5];
    const payload = built.subarray(6, 4 + segmentLength);
    expect(payload.length).toBe(segmentLength - 2);

    // Заголовок APP1 (29 байт с NUL) + XMP
    expectBytesEqual(payload.subarray(0, 29), XMP_HEADER);
    const xmpText = decoder.decode(payload.subarray(29));

    const finalStillLength = built.length - clip.length;
    expect(xmpText).toContain('xmlns:GCamera="http://ns.google.com/photos/1.0/camera/"');
    expect(xmpText).toContain('xmlns:Container="http://ns.google.com/photos/1.0/container/"');
    expect(xmpText).toContain('xmlns:Item="http://ns.google.com/photos/1.0/container/item/"');
    expect(xmpText).toContain('GCamera:MotionPhoto="1"');
    expect(xmpText).toContain('GCamera:MotionPhotoVersion="1"');
    expect(xmpText).toContain('GCamera:MotionPhotoPresentationTimestampUs="0"');
    expect(xmpText).toContain(`GCamera:MicroVideoOffset="${clip.length}"`);
    expect(xmpText).toContain(
      `<Container:Item Item:Mime="video/mp4" Item:Semantic="MotionPhoto" Item:Length="${clip.length}" Item:Padding="0"/>`,
    );
    expect(xmpText).toContain(
      `<Container:Item Item:Mime="image/jpeg" Item:Semantic="Primary" Item:Length="${finalStillLength}" Item:Padding="0"/>`,
    );
    expect(xmpText).toContain('<Container:Directory>');
    expect(xmpText).toContain('<x:xmpmeta');
    expect(xmpText).toContain('</x:xmpmeta>');

    // Файл заканчивается байтами MP4
    expectBytesEqual(built.subarray(built.length - clip.length), clip);

    // Round-trip
    const extracted = extractOrThrow(built);
    expectBytesEqual(extracted.motion, clip);
    expect(extracted.motionLength).toBe(clip.length);

    expect(isJpeg(extracted.still)).toBe(true);
    expect(extracted.still.length).toBe(finalStillLength);
    expectBytesEqual(extracted.still, built.subarray(0, finalStillLength));
    // Исходные данные JPEG после вставленного сегмента не пострадали
    expectBytesEqual(extracted.still.subarray(4 + segmentLength), sunset.subarray(2));
    // XMP остаётся в still
    expect(decoder.decode(extracted.still)).toContain('GCamera:MotionPhoto');

    // Повторная сборка из извлечённого still тоже даёт рабочий Motion Photo
    const rebuilt = buildMotionPhotoJpeg(extracted.still, clip);
    const extractedAgain = extractOrThrow(rebuilt);
    expectBytesEqual(extractedAgain.motion, clip);
    expect(isJpeg(extractedAgain.still)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Разные варианты XMP
// ---------------------------------------------------------------------------

describe('extractMotionPhoto: варианты XMP', () => {
  it('понимает старый формат только с MicroVideoOffset (без Container)', () => {
    // Чистый старый формат: GCamera:MicroVideo="1" + MicroVideoOffset
    const oldXmp = wrapXmp(
      `GCamera:MicroVideo="1" GCamera:MicroVideoVersion="1" GCamera:MicroVideoOffset="${clip.length}"`,
    );
    expect(oldXmp).not.toContain('Container:Directory');
    const oldFile = assembleJpeg(sunset, oldXmp, clip);

    const oldRes = extractOrThrow(oldFile);
    expectBytesEqual(oldRes.motion, clip);
    expect(oldRes.motionLength).toBe(clip.length);
    expect(isJpeg(oldRes.still)).toBe(true);
    expectBytesEqual(oldRes.still, oldFile.subarray(0, oldFile.length - clip.length));

    // MotionPhoto="1" + MicroVideoOffset, но без Container
    const mixedXmp = wrapXmp(`GCamera:MotionPhoto="1" GCamera:MicroVideoOffset="${clip.length}"`);
    expect(mixedXmp).not.toContain('Container:Directory');
    const mixedFile = assembleJpeg(sunset, mixedXmp, clip);

    const mixedRes = extractOrThrow(mixedFile);
    expectBytesEqual(mixedRes.motion, clip);
    expect(mixedRes.motionLength).toBe(clip.length);
    expect(isJpeg(mixedRes.still)).toBe(true);
  });

  it('понимает новый формат только с Container:Directory (без MicroVideoOffset)', () => {
    const directory = containerDirectory([
      `<Container:Item Item:Mime="image/jpeg" Item:Semantic="Primary" Item:Length="${sunset.length}" Item:Padding="0"/>`,
      `<Container:Item Item:Mime="video/mp4" Item:Semantic="MotionPhoto" Item:Length="${clip.length}" Item:Padding="0"/>`,
    ]);
    const xmp = wrapXmp(
      `GCamera:MotionPhoto="1" GCamera:MotionPhotoVersion="1" GCamera:MotionPhotoPresentationTimestampUs="0"`,
      directory,
    );
    expect(xmp).not.toContain('MicroVideoOffset');
    expect(xmp).not.toContain('MicroVideo');

    const file = assembleJpeg(sunset, xmp, clip);
    const res = extractOrThrow(file);
    expectBytesEqual(res.motion, clip);
    expect(res.motionLength).toBe(clip.length);
    expect(isJpeg(res.still)).toBe(true);
    expectBytesEqual(res.still, file.subarray(0, file.length - clip.length));
  });

  it('выбирает video-элемент, даже если primary-элемент идёт первым и его Length другой', () => {
    const directory = containerDirectory([
      `<Container:Item Item:Mime="image/jpeg" Item:Semantic="Primary" Item:Length="12345" Item:Padding="0"/>`,
      `<Container:Item Item:Mime="video/mp4" Item:Semantic="MotionPhoto" Item:Length="${clip.length}" Item:Padding="0"/>`,
    ]);
    const xmp = wrapXmp('GCamera:MotionPhoto="1"', directory);
    const res = extractOrThrow(assembleJpeg(sunset, xmp, clip));
    expectBytesEqual(res.motion, clip);
    expect(isJpeg(res.still)).toBe(true);
  });

  it('понимает другой порядок атрибутов, одинарные кавычки и пробелы вокруг =', () => {
    const xmp = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=''
    xmlns:GCamera="http://ns.google.com/photos/1.0/camera/"
    xmlns:Container="http://ns.google.com/photos/1.0/container/"
    xmlns:Item="http://ns.google.com/photos/1.0/container/item/"
    GCamera:MotionPhoto = '1'
    GCamera:MotionPhotoVersion = '1'>
   <Container:Directory>
    <rdf:Seq>
     <rdf:li rdf:parseType = 'Resource'>
      <Container:Item
        Item:Padding = '0'
        Item:Mime = 'image/jpeg'
        Item:Length = '${sunset.length}'
        Item:Semantic = 'Primary'/>
     </rdf:li>
     <rdf:li rdf:parseType = 'Resource'>
      <Container:Item
        Item:Length = '${clip.length}'
        Item:Mime = 'video/mp4'
        Item:Padding = '0'
        Item:Semantic = 'MotionPhoto'/>
     </rdf:li>
    </rdf:Seq>
   </Container:Directory>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
    expect(xmp).not.toContain('MicroVideoOffset');

    const file = assembleJpeg(sunset, xmp, clip);
    const res = extractOrThrow(file);
    expectBytesEqual(res.motion, clip);
    expect(res.motionLength).toBe(clip.length);
    expect(isJpeg(res.still)).toBe(true);
    expectBytesEqual(res.still, file.subarray(0, file.length - clip.length));
  });

  it('понимает другие ns-префиксы и атрибуты без префикса (Mime, Length, Padding)', () => {
    const xmp = wrapXmp(
      `xmlns:ns="http://ns.google.com/photos/1.0/container/" GCamera:MotionPhoto='1'`,
      `<ns:Directory>
        <rdf:Seq>
          <rdf:li rdf:parseType="Resource">
            <ns:Item Length="${clip.length}" Mime="video/mp4" Padding="0" Semantic="MotionPhoto"/>
          </rdf:li>
        </rdf:Seq>
      </ns:Directory>`,
    );
    const res = extractOrThrow(assembleJpeg(sunset, xmp, clip));
    expectBytesEqual(res.motion, clip);
    expect(res.motionLength).toBe(clip.length);
    expect(isJpeg(res.still)).toBe(true);
  });

  it('понимает MicroVideoOffset с одинарными кавычками и пробелами вокруг =', () => {
    const xmp = wrapXmp(`GCamera:MicroVideo = '1' GCamera:MicroVideoOffset = '${clip.length}'`);
    const res = extractOrThrow(assembleJpeg(sunset, xmp, clip));
    expectBytesEqual(res.motion, clip);
    expect(res.motionLength).toBe(clip.length);
    expect(isJpeg(res.still)).toBe(true);
  });

  it('учитывает Item:Padding (видео не в самом конце файла)', () => {
    const padding = new Uint8Array(16).fill(0x5a);
    const directory = containerDirectory([
      `<Container:Item Item:Mime="video/mp4" Item:Semantic="MotionPhoto" Item:Length="${clip.length}" Item:Padding="${padding.length}"/>`,
    ]);
    const xmp = wrapXmp('GCamera:MotionPhoto="1"', directory);
    const tail = new Uint8Array(clip.length + padding.length);
    tail.set(clip, 0);
    tail.set(padding, clip.length);
    const file = assembleJpeg(sunset, xmp, tail);

    const res = extractOrThrow(file);
    expect(res.motionLength).toBe(clip.length + padding.length);
    expectBytesEqual(res.motion.subarray(0, clip.length), clip);
    expect(isJpeg(res.still)).toBe(true);
    expectBytesEqual(res.still, file.subarray(0, file.length - clip.length - padding.length));
  });

  it('если offset битый, но XMP подтверждает Motion Photo, находит MP4 по ftyp в хвосте', () => {
    // Смещение «от конца» на 10000 больше нужного — мимо окна ±4096,
    // но валидный ftyp в хвосте позволяет восстановить начало видео.
    const xmp = wrapXmp(`GCamera:MicroVideo="1" GCamera:MicroVideoOffset="${clip.length + 10000}"`);
    const file = assembleJpeg(sunset, xmp, clip);
    const res = extractOrThrow(file);
    expectBytesEqual(res.motion, clip);
    expect(res.motionLength).toBe(clip.length);
    expect(isJpeg(res.still)).toBe(true);
  });

  it('поддерживает HEIC Motion Photo (XMP + MP4 в конце, still без обрезки по EOI)', () => {
    const heicHeader = new Uint8Array([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, // size 24, 'ftyp'
      0x68, 0x65, 0x69, 0x63, 0x00, 0x00, 0x00, 0x00, // 'heic', minor 0
      0x6d, 0x69, 0x66, 0x31, 0x68, 0x65, 0x69, 0x63, // 'mif1', 'heic'
    ]);
    const directory = containerDirectory([
      `<Container:Item Item:Mime="video/mp4" Item:Semantic="MotionPhoto" Item:Length="${clip.length}" Item:Padding="0"/>`,
    ]);
    const xmp = wrapXmp('GCamera:MotionPhoto="1"', directory);
    const xmpBytes = encoder.encode(xmp);

    // В HEIC XMP-пакет лежит внутри неподвижной части (до видео).
    const stillPart = new Uint8Array(heicHeader.length + xmpBytes.length);
    stillPart.set(heicHeader, 0);
    stillPart.set(xmpBytes, heicHeader.length);
    const file = new Uint8Array(stillPart.length + clip.length);
    file.set(stillPart, 0);
    file.set(clip, stillPart.length);

    const res = extractOrThrow(file);
    expectBytesEqual(res.motion, clip);
    expect(res.motionLength).toBe(clip.length);
    expectBytesEqual(res.still, stillPart);
    expect(isJpeg(res.still)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Отрицательные случаи
// ---------------------------------------------------------------------------

describe('extractMotionPhoto: отрицательные случаи', () => {
  it('возвращает null для обычного JPEG без XMP', () => {
    expect(extractMotionPhoto(sunset)).toBeNull();
    // Даже если к обычному JPEG приклеить MP4, но без XMP — это не Motion Photo
    const concatenated = new Uint8Array(sunset.length + clip.length);
    concatenated.set(sunset, 0);
    concatenated.set(clip, sunset.length);
    expect(extractMotionPhoto(concatenated)).toBeNull();
  });

  it('возвращает null для не-JPEG/не-HEIC: MP4, мусор, HEIC без XMP', () => {
    expect(extractMotionPhoto(clip)).toBeNull();
    expect(extractMotionPhoto(new Uint8Array(0))).toBeNull();
    expect(extractMotionPhoto(deterministicGarbage(4096))).toBeNull();

    // Мусор, начинающийся как JPEG (FF D8), но без XMP
    const fakeJpeg = deterministicGarbage(8192);
    fakeJpeg[0] = 0xff;
    fakeJpeg[1] = 0xd8;
    expect(extractMotionPhoto(fakeJpeg)).toBeNull();

    // HEIC-заголовок без XMP
    const plainHeic = new Uint8Array([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0x00, 0x00, 0x00, 0x00,
      0x6d, 0x69, 0x66, 0x31, 0x68, 0x65, 0x69, 0x63,
    ]);
    expect(extractMotionPhoto(plainHeic)).toBeNull();
  });

  it('возвращает null для JPEG с XMP, но без признаков Motion Photo', () => {
    const plainXmp = wrapXmp(
      `xmlns:dc="http://purl.org/dc/elements/1.1/" dc:format="image/jpeg"`,
      `<dc:title><rdf:Alt><rdf:li xml:lang="x-default">Sunset</rdf:li></rdf:Alt></dc:title>`,
    );
    expect(extractMotionPhoto(assembleJpeg(sunset, plainXmp))).toBeNull();
    // XMP без Motion Photo, но с приклеенным MP4 — не извлекаем
    expect(extractMotionPhoto(assembleJpeg(sunset, plainXmp, clip))).toBeNull();
  });

  it('возвращает null, если MotionPhoto="0" (явно не Motion Photo)', () => {
    const directory = containerDirectory([
      `<Container:Item Item:Mime="video/mp4" Item:Semantic="MotionPhoto" Item:Length="${clip.length}" Item:Padding="0"/>`,
    ]);
    const xmp = wrapXmp(`GCamera:MotionPhoto="0"`, directory);
    const file = assembleJpeg(sunset, xmp, clip);
    expect(extractMotionPhoto(file)).toBeNull();
  });

  it('возвращает null при битом offset, если валидного MP4 в файле нет', () => {
    // Offset указывает в середину JPEG, видео нет
    const microNoVideo = wrapXmp(`GCamera:MicroVideo="1" GCamera:MicroVideoOffset="${clip.length}"`);
    expect(extractMotionPhoto(assembleJpeg(sunset, microNoVideo))).toBeNull();

    // Offset указывает на случайный мусор в хвосте
    const junkTail = new Uint8Array(4096).fill(0xab);
    const microJunk = wrapXmp(`GCamera:MicroVideo="1" GCamera:MicroVideoOffset="2048"`);
    expect(extractMotionPhoto(assembleJpeg(sunset, microJunk, junkTail))).toBeNull();

    // Container: video-элемент с правдоподобной длиной, но в хвосте не MP4
    const directory = containerDirectory([
      `<Container:Item Item:Mime="video/mp4" Item:Semantic="MotionPhoto" Item:Length="${junkTail.length}" Item:Padding="0"/>`,
    ]);
    const containerJunk = wrapXmp(`GCamera:MotionPhoto="1"`, directory);
    expect(extractMotionPhoto(assembleJpeg(sunset, containerJunk, junkTail))).toBeNull();

    // MotionPhoto="1" без offset/Container и без ftyp в хвосте
    const noOffset = wrapXmp(`GCamera:MotionPhoto="1"`);
    expect(extractMotionPhoto(assembleJpeg(sunset, noOffset, junkTail))).toBeNull();

    // Offset за пределами файла
    const outOfRange = wrapXmp(`GCamera:MicroVideo="1" GCamera:MicroVideoOffset="99999999"`);
    expect(extractMotionPhoto(assembleJpeg(sunset, outOfRange))).toBeNull();
  });
});
