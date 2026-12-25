/**
 * Android Motion Photo (Google Camera / Samsung / Pixel) — чтение и сборка
 * контейнера «JPEG (или HEIC) + XMP + встроенный MP4».
 *
 * Формат метаданных XMP:
 *
 * 1. Новый формат (Pixel, MotionPhoto):
 *      GCamera:MotionPhoto="1"
 *      <Container:Directory><rdf:Seq>
 *        <rdf:li rdf:parseType="Resource">
 *          <Container:Item Item:Mime="video/mp4" Item:Semantic="MotionPhoto"
 *                          Item:Length="L" Item:Padding="P"/>
 *        </rdf:li>
 *      </rdf:Seq></Container:Directory>
 *    MP4 приклеен в конец файла, его начало: fileSize - L - P.
 *
 * 2. Старый формат (MicroVideo):
 *      GCamera:MicroVideo="1" GCamera:MicroVideoOffset="N"
 *    N — расстояние от конца файла до начала MP4: videoStart = fileSize - N.
 *
 * 3. Редкие поля GCamera:MotionPhotoOffset / Camera:MotionPhotoOffset —
 *    встречаются и как абсолютное смещение от начала файла, и как смещение
 *    от конца; проверяем обе трактовки по сигнатуре ftyp.
 *
 * MP4 всегда начинается с ISO BMFF бокса `ftyp`: 4 байта big-endian размера
 * (>= 8), затем ASCII "ftyp". Это используется для валидации/уточнения
 * videoStart, а также для поиска видео в хвосте, если метаданные смещение
 * не дали.
 *
 * Файл не использует DOM: только типизированные массивы и TextEncoder,
 * поэтому работает и в браузере, и в Node.
 */

export interface ExtractedMotionPhoto {
  /** JPEG/HEIC байты без встроенного видео (у JPEG хвост обрезан до EOI). */
  still: Uint8Array;
  /** Встроенный MP4 (subarray исходных байт, начиная с ftyp-бокса). */
  motion: Uint8Array;
  /** Длина видео в байтах. */
  motionLength: number;
}

// ---------------------------------------------------------------------------
// Константы и низкоуровневые помощники
// ---------------------------------------------------------------------------

/** Заголовок XMP APP1 (ASCII с завершающим NUL), ровно 29 байт. */
const XMP_APP1_HEADER_TEXT = 'http://ns.adobe.com/xap/1.0/\0';
const XMP_APP1_HEADER = asciiBytes(XMP_APP1_HEADER_TEXT);

const XMP_OPEN = asciiBytes('<x:xmpmeta');
const XMP_CLOSE = asciiBytes('</x:xmpmeta>');
const FTYP = asciiBytes('ftyp');

/** Максимальный размер XMP-пакета, который имеет смысл декодировать. */
const MAX_XMP_PACKET_BYTES = 512 * 1024;
/** Сколько XMP-пакетов просматриваем в одном файле (обычно он один). */
const MAX_XMP_PACKETS = 16;
/** Окно поиска ftyp вокруг ожидаемого начала видео. */
const FTYP_SEARCH_RADIUS = 4096;
/** Максимальная длина payload APP1: 65533 + 2 байта длины = 65535. */
const MAX_XMP_PAYLOAD = 65533;

const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1']);

function asciiBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0x7f;
  return out;
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
  );
}

/**
 * Поиск последовательности байт в диапазоне [from, to) через нативный
 * Uint8Array.indexOf по первому байту — быстро даже на многомегабайтных файлах.
 */
function indexOfBytes(haystack: Uint8Array, needle: Uint8Array, from: number, to: number): number {
  const n = needle.length;
  if (n === 0) return from <= to ? from : -1;
  const limit = to - n;
  if (limit < 0) return -1;
  const first = needle[0];
  let i = Math.max(0, from);
  while (i <= limit) {
    i = haystack.indexOf(first, i);
    if (i === -1 || i > limit) return -1;
    let j = 1;
    while (j < n && haystack[i + j] === needle[j]) j++;
    if (j === n) return i;
    i++;
  }
  return -1;
}

/**
 * Декодирует срез байт как Latin-1 (побайтово). XMP — это ASCII-разметка;
 * для разбора имён и числовых атрибутов Latin-1 достаточно и не требует
 * декодирования всего файла.
 */
function decodeLatin1(bytes: Uint8Array, start: number, end: number): string {
  const CHUNK = 0x2000;
  const parts: string[] = [];
  for (let i = start; i < end; i += CHUNK) {
    const stop = Math.min(end, i + CHUNK);
    let chunk = '';
    for (let j = i; j < stop; j++) chunk += String.fromCharCode(bytes[j]);
    parts.push(chunk);
  }
  return parts.join('');
}

function isHeic(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  if (bytes[4] !== 0x66 || bytes[5] !== 0x74 || bytes[6] !== 0x79 || bytes[7] !== 0x70) return false;
  // Бренд ftyp в нижнем регистре (ASCII-буквы).
  const brand = String.fromCharCode(bytes[8] | 0x20, bytes[9] | 0x20, bytes[10] | 0x20, bytes[11] | 0x20);
  return HEIC_BRANDS.has(brand);
}

/** Валидное ли начало ISO BMFF бокса с типом `ftyp` в позиции pos. */
function isMp4BoxStart(bytes: Uint8Array, pos: number): boolean {
  if (pos < 0 || pos + 8 > bytes.length) return false;
  if (
    bytes[pos + 4] !== 0x66 ||
    bytes[pos + 5] !== 0x74 ||
    bytes[pos + 6] !== 0x79 ||
    bytes[pos + 7] !== 0x70
  ) {
    return false;
  }
  const size = readU32BE(bytes, pos);
  return size >= 8 && size <= bytes.length - pos;
}

// ---------------------------------------------------------------------------
// isJpeg
// ---------------------------------------------------------------------------

/**
 * Проверка, что байты начинаются как JPEG (SOI = FF D8) и заканчиваются
 * EOI (FF D9). Составной Motion Photo (JPEG + MP4) этому не удовлетворяет.
 */
export function isJpeg(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[bytes.length - 2] === 0xff &&
    bytes[bytes.length - 1] === 0xd9
  );
}

// ---------------------------------------------------------------------------
// Разбор XMP
// ---------------------------------------------------------------------------

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseNonNegativeInt(value: string | null): number | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * Значения атрибута по локальному имени. Поддерживает:
 *  - произвольный ns-префикс (`Item:Mime`, `GCamera:MotionPhoto`) или его отсутствие (`Mime`);
 *  - одинарные и двойные кавычки;
 *  - пробелы вокруг `=`.
 * Ведущий символ `(^|[^\w.:-])` не позволяет совпасть с хвостом другого имени,
 * а `\s*=` сразу после имени отличает `MotionPhoto` от `MotionPhotoVersion`.
 */
function getAttrValues(text: string, localName: string): string[] {
  const re = new RegExp(
    `(^|[^\\w.:-])(?:[A-Za-z_][\\w.-]*:)?${escapeRegExp(localName)}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`,
    'g',
  );
  const values: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    values.push(m[2] !== undefined ? m[2] : (m[3] ?? ''));
  }
  return values;
}

function getFirstAttr(text: string, localName: string): string | null {
  const values = getAttrValues(text, localName);
  return values.length > 0 ? values[0] : null;
}

interface ContainerItemInfo {
  mime: string;
  semantic: string;
  length: number | null;
  padding: number;
}

/**
 * Элементы `<Container:Item .../>` (префикс Container может быть любым,
 * в т.ч. отсутствовать; атрибуты — в любом порядке).
 */
function parseContainerItems(xmp: string): ContainerItemInfo[] {
  const items: ContainerItemInfo[] = [];
  const tagRe = /<(?:[A-Za-z_][\w.-]*:)?Item(?=[\s/>])([^>]*)>/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(xmp)) !== null) {
    const attrs = m[1];
    items.push({
      mime: (getFirstAttr(attrs, 'Mime') ?? '').trim().toLowerCase(),
      semantic: (getFirstAttr(attrs, 'Semantic') ?? '').trim().toLowerCase(),
      length: parseNonNegativeInt(getFirstAttr(attrs, 'Length')),
      padding: parseNonNegativeInt(getFirstAttr(attrs, 'Padding')) ?? 0,
    });
  }
  return items;
}

interface MotionXmpInfo {
  videoItem: ContainerItemInfo | null;
  microVideoOffset: number | null;
  motionPhotoOffset: number | null;
}

/**
 * Проверяет, подтверждает ли XMP-пакет Motion Photo, и извлекает из него
 * параметры для вычисления начала видео. Возвращает null для обычного XMP.
 */
function analyzeXmp(xmp: string): MotionXmpInfo | null {
  const motionPhoto = getFirstAttr(xmp, 'MotionPhoto');
  const microVideo = getFirstAttr(xmp, 'MicroVideo');

  const items = parseContainerItems(xmp);
  const videoItems = items.filter((item) => item.mime === 'video/mp4' && item.length !== null && item.length > 0);
  const videoItem = videoItems.find((item) => item.semantic === 'motionphoto') ?? videoItems[0] ?? null;

  const motionFlag = motionPhoto !== null && motionPhoto.trim() === '1';
  const microFlag = microVideo !== null && microVideo.trim() === '1';
  // GCamera:MotionPhoto (присутствует и не "0") + Container:Directory с video/mp4.
  const motionWithContainer = motionPhoto !== null && motionPhoto.trim() !== '0' && videoItem !== null;

  if (!motionFlag && !microFlag && !motionWithContainer) return null;

  return {
    videoItem,
    microVideoOffset: parseNonNegativeInt(getFirstAttr(xmp, 'MicroVideoOffset')),
    motionPhotoOffset: parseNonNegativeInt(getFirstAttr(xmp, 'MotionPhotoOffset')),
  };
}

// ---------------------------------------------------------------------------
// Поиск начала MP4
// ---------------------------------------------------------------------------

/**
 * Уточняет позицию начала MP4 рядом с ожидаемой: сначала проверяет само
 * место, затем ищет `ftyp` в окне ±radius и выбирает ближайший валидный бокс.
 */
function locateFtypNear(bytes: Uint8Array, expected: number, radius: number): number | null {
  if (isMp4BoxStart(bytes, expected)) return expected;
  const minBoxStart = Math.max(0, expected - radius);
  const maxBoxStart = Math.min(bytes.length - 8, expected + radius);
  if (minBoxStart > maxBoxStart) return null;

  let best: number | null = null;
  let bestDistance = Infinity;
  // `ftyp` лежит в [boxStart + 4, boxStart + 8), поэтому ищем его на годном диапазоне.
  const searchTo = maxBoxStart + 8;
  let idx = indexOfBytes(bytes, FTYP, minBoxStart + 4, searchTo);
  while (idx !== -1) {
    const boxStart = idx - 4;
    if (boxStart >= minBoxStart && boxStart <= maxBoxStart && isMp4BoxStart(bytes, boxStart)) {
      const distance = Math.abs(boxStart - expected);
      if (distance < bestDistance) {
        best = boxStart;
        bestDistance = distance;
        if (distance === 0) break;
      }
    }
    idx = indexOfBytes(bytes, FTYP, idx + 1, searchTo);
  }
  return best;
}

/** Первый валидный ftyp-бокс, чья сигнатура `ftyp` начинается в [from, to). */
function findFtypInRange(bytes: Uint8Array, from: number, to: number): number | null {
  let idx = indexOfBytes(bytes, FTYP, Math.max(4, from), to);
  while (idx !== -1) {
    const boxStart = idx - 4;
    if (boxStart >= 4 && isMp4BoxStart(bytes, boxStart)) return boxStart;
    idx = indexOfBytes(bytes, FTYP, idx + 1, to);
  }
  return null;
}

/**
 * Запасной поиск, когда метаданные не дали валидного videoStart: сначала
 * смотрим последние 70% файла (видео обычно приклеено в хвост), затем —
 * начало: если still маленький, а ролик большой, видео может начинаться
 * раньше 30% файла. Поиск идёт через нативный indexOf по первому байту,
 * поэтому один проход по многомегабайтному файлу быстрый.
 */
function findFtypInTail(bytes: Uint8Array): number | null {
  const split = Math.max(4, Math.floor(bytes.length * 0.3));
  return (
    findFtypInRange(bytes, split, bytes.length) ??
    findFtypInRange(bytes, 4, Math.min(bytes.length, split + 4))
  );
}

/** Индекс сразу после последнего EOI (FF D9) в JPEG-части [0, end). */
function findLastJpegEoiEnd(bytes: Uint8Array, end: number): number | null {
  let i = bytes.lastIndexOf(0xd9, end - 1);
  while (i >= 2) {
    if (bytes[i - 1] === 0xff) return i + 1;
    i = bytes.lastIndexOf(0xd9, i - 1);
  }
  return null;
}

function extractWithXmp(
  bytes: Uint8Array,
  jpeg: boolean,
  info: MotionXmpInfo,
): ExtractedMotionPhoto | null {
  // Кандидаты начала видео в порядке приоритета: Container -> MicroVideoOffset ->
  // MotionPhotoOffset. Каждый проверяется по ftyp, так что неверная трактовка
  // или битый offset просто отбрасываются.
  const candidates: number[] = [];

  if (info.videoItem !== null && info.videoItem.length !== null) {
    // Новый формат: видео — последний элемент контейнера.
    candidates.push(bytes.length - info.videoItem.length - info.videoItem.padding);
  }
  if (info.microVideoOffset !== null && info.microVideoOffset > 0) {
    // Старый формат: смещение от конца файла до начала видео.
    candidates.push(bytes.length - info.microVideoOffset);
  }
  if (info.motionPhotoOffset !== null && info.motionPhotoOffset > 0) {
    // Редкое поле: пробуем как offset от начала, затем как offset от конца.
    candidates.push(info.motionPhotoOffset);
    candidates.push(bytes.length - info.motionPhotoOffset);
  }

  let videoStart: number | null = null;
  for (const candidate of candidates) {
    if (!Number.isFinite(candidate) || candidate < 4 || candidate > bytes.length - 8) continue;
    videoStart = locateFtypNear(bytes, candidate, FTYP_SEARCH_RADIUS);
    if (videoStart !== null) break;
  }
  if (videoStart === null) videoStart = findFtypInTail(bytes);
  if (videoStart === null) return null;

  const motion = bytes.subarray(videoStart);
  if (motion.length < 8) return null;

  let stillEnd = videoStart;
  if (jpeg) {
    // В JPEG между картинкой и MP4 может быть padding; картинка кончается EOI.
    const eoiEnd = findLastJpegEoiEnd(bytes, videoStart);
    if (eoiEnd !== null) stillEnd = eoiEnd;
  }

  return {
    still: bytes.subarray(0, stillEnd),
    motion,
    motionLength: motion.length,
  };
}

// ---------------------------------------------------------------------------
// extractMotionPhoto
// ---------------------------------------------------------------------------

/**
 * Извлекает встроенное видео из Android Motion Photo (JPEG/HEIC + XMP + MP4).
 * Возвращает null, если файл не является Motion Photo или метаданные/видео
 * не прошли валидацию.
 */
export function extractMotionPhoto(bytes: Uint8Array): ExtractedMotionPhoto | null {
  if (bytes.length < 16) return null;

  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
  if (!jpeg && !isHeic(bytes)) return null;

  // Обычно XMP один; перебираем пакеты, пока не найдём подтверждающий Motion Photo.
  let searchFrom = 0;
  for (let packet = 0; packet < MAX_XMP_PACKETS; packet++) {
    const open = indexOfBytes(bytes, XMP_OPEN, searchFrom, bytes.length);
    if (open === -1) return null;

    const closeSearchEnd = Math.min(bytes.length, open + MAX_XMP_PACKET_BYTES);
    const close = indexOfBytes(bytes, XMP_CLOSE, open + XMP_OPEN.length, closeSearchEnd);
    if (close === -1) return null;
    const xmpEnd = close + XMP_CLOSE.length;

    const info = analyzeXmp(decodeLatin1(bytes, open, xmpEnd));
    if (info !== null) return extractWithXmp(bytes, jpeg, info);

    searchFrom = xmpEnd;
  }
  return null;
}

// ---------------------------------------------------------------------------
// buildMotionPhotoJpeg
// ---------------------------------------------------------------------------

/**
 * Собирает XMP-пакет для Android Motion Photo. Значения — только десятичные
 * числа, поэтому экранирование XML не требуется; имена и namespace'ы
 * соответствуют формату Google Camera.
 *
 * stillLength — длина итогового JPEG (с вставленным XMP APP1) до MP4:
 * по ней парсеры, суммирующие элементы Container:Directory, тоже находят
 * начало видео.
 */
function buildMotionPhotoXmp(stillLength: number, mp4Length: number): string {
  return `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:GCamera="http://ns.google.com/photos/1.0/camera/"
    xmlns:Container="http://ns.google.com/photos/1.0/container/"
    xmlns:Item="http://ns.google.com/photos/1.0/container/item/"
    GCamera:MotionPhoto="1"
    GCamera:MotionPhotoVersion="1"
    GCamera:MotionPhotoPresentationTimestampUs="0"
    GCamera:MicroVideo="1"
    GCamera:MicroVideoVersion="1"
    GCamera:MicroVideoOffset="${mp4Length}">
   <Container:Directory>
    <rdf:Seq>
     <rdf:li rdf:parseType="Resource">
      <Container:Item Item:Mime="image/jpeg" Item:Semantic="Primary" Item:Length="${stillLength}" Item:Padding="0"/>
     </rdf:li>
     <rdf:li rdf:parseType="Resource">
      <Container:Item Item:Mime="video/mp4" Item:Semantic="MotionPhoto" Item:Length="${mp4Length}" Item:Padding="0"/>
     </rdf:li>
    </rdf:Seq>
   </Container:Directory>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
}

/**
 * Собирает Android Motion Photo: JPEG с XMP-сегментом APP1 (сразу после SOI)
 * и приклеенным в конец MP4.
 *
 * Бросает Error, если stillJpeg не JPEG (FF D8 ... FF D9), mp4 пуст, в первых
 * 64 байтах mp4 нет `ftyp`, либо XMP-сегмент не помещается в APP1.
 */
export function buildMotionPhotoJpeg(stillJpeg: Uint8Array, mp4: Uint8Array): Uint8Array {
  if (!isJpeg(stillJpeg)) {
    throw new Error('buildMotionPhotoJpeg: stillJpeg должен быть JPEG (начинаться с FF D8 и заканчиваться FF D9)');
  }
  if (mp4.length === 0) {
    throw new Error('buildMotionPhotoJpeg: mp4 пуст');
  }
  if (indexOfBytes(mp4, FTYP, 0, Math.min(mp4.length, 64)) === -1) {
    throw new Error('buildMotionPhotoJpeg: в первых 64 байтах mp4 нет сигнатуры ftyp');
  }

  // Item:Length первичного изображения = длина JPEG вместе с нашим APP1.
  // Длина XMP слегка зависит от числа цифр в этом поле, поэтому сходимся
  // за пару итераций.
  const encoder = new TextEncoder();
  let stillLength = stillJpeg.length;
  let xmpBytes: Uint8Array;
  for (let attempt = 0; ; attempt++) {
    xmpBytes = encoder.encode(buildMotionPhotoXmp(stillLength, mp4.length));
    const finalJpegLength = stillJpeg.length + 4 + XMP_APP1_HEADER.length + xmpBytes.length;
    if (finalJpegLength === stillLength || attempt >= 8) break;
    stillLength = finalJpegLength;
  }

  // payload APP1 = заголовок "http://ns.adobe.com/xap/1.0/\0" + XMP (UTF-8).
  const payloadLength = XMP_APP1_HEADER.length + xmpBytes.length;
  if (payloadLength > MAX_XMP_PAYLOAD) {
    throw new Error(
      `buildMotionPhotoJpeg: XMP-сегмент слишком велик (${payloadLength} байт, максимум ${MAX_XMP_PAYLOAD})`,
    );
  }
  const segmentLength = payloadLength + 2; // 2 байта уходят на само поле длины

  // SOI (2) + FF E1 (2) + длина (2) + payload + остаток JPEG без SOI + MP4.
  const out = new Uint8Array(stillJpeg.length + 4 + payloadLength + mp4.length);
  out[0] = 0xff; // SOI
  out[1] = 0xd8;
  out[2] = 0xff; // APP1
  out[3] = 0xe1;
  out[4] = (segmentLength >> 8) & 0xff;
  out[5] = segmentLength & 0xff;
  out.set(XMP_APP1_HEADER, 6);
  out.set(xmpBytes, 6 + XMP_APP1_HEADER.length);
  out.set(stillJpeg.subarray(2), 6 + payloadLength);
  out.set(mp4, 6 + payloadLength + stillJpeg.length - 2);
  return out;
}
