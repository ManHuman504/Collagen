import { APP_VERSION } from '../config';

export type Lang = 'ru' | 'en';

export interface ReleaseSection {
  title: Record<Lang, string>;
  items: Record<Lang, string>[];
}

export interface ReleaseNote {
  version: string;
  date: string;
  title: Record<Lang, string>;
  lead: Record<Lang, string>;
  sections: ReleaseSection[];
}

export const RELEASES: ReleaseNote[] = [
  {
    version: APP_VERSION,
    date: '2026-12-27',
    title: {
      ru: 'Коллаген 0.3 — первый публичный релиз',
      en: 'Collagen 0.3 — first public release',
    },
    lead: {
      ru: 'Студия живого коллажа готова к публикации: Live Photo оживает прямо в кадре, экспорт стал быстрее и надёжнее, а интерфейс — приятнее.',
      en: 'The live-collage studio is ready to ship: Live Photos come alive right on the canvas, exports are faster and more reliable, and the interface feels better.',
    },
    sections: [
      {
        title: { ru: 'Новое', en: 'New' },
        items: [
          {
            ru: 'Live Photo проигрывается прямо в ячейке в режиме «Кадр» и в «Движении».',
            en: 'Live Photos play right inside the cell in Frame mode and in Motion mode.',
          },
          {
            ru: 'Очередь рендера: несколько экспортов подряд с прогрессом, отменой и плашкой в окне.',
            en: 'Render queue: several exports in a row with progress, cancellation and an in-window badge.',
          },
          {
            ru: 'Быстрый экспорт статичных коллажей: один кадр вместо сотен одинаковых.',
            en: 'Fast static-collage export: one frame instead of hundreds of identical ones.',
          },
          {
            ru: 'Импорт стал заметнее: оверлей загрузки, защита от повторного drop и аккуратная обработка HEIC и Motion Photo.',
            en: 'Clearer import: progress overlay, duplicate-drop protection and reliable HEIC and Motion Photo handling.',
          },
        ],
      },
      {
        title: { ru: 'Улучшено', en: 'Improved' },
        items: [
          {
            ru: 'Качество GIF: число цветов палитры и дизеринг выбираются ползунком качества.',
            en: 'GIF quality: palette size and dithering now follow the quality slider.',
          },
          {
            ru: 'Масштаб холста Ctrl+колесом (50–250%) и зум кадрирования без «провалов» на тачпадах.',
            en: 'Ctrl+wheel canvas zoom (50–250%) and smoother crop zoom on trackpads.',
          },
          {
            ru: 'Заполнение ячейки «Заполнить / Вписать / Растянуть» стало ключом в режиме «Движение».',
            en: 'Cell fill modes (Fill / Fit / Stretch) can now be keyframed in Motion mode.',
          },
          {
            ru: 'Новый логотип и качественные иконки в шапке, панели задач и магазинах приложений.',
            en: 'A new logo and crisp icons in the header, taskbar and app stores.',
          },
          {
            ru: 'Отмена экспорта теперь останавливает и кодирование видео, а не только рендер кадров.',
            en: 'Cancelling an export now stops video encoding too, not only frame rendering.',
          },
          {
            ru: 'Уведомления о завершении или ошибке экспорта в фоне; индикатор ошибки автосохранения.',
            en: 'Background notifications for finished or failed exports; an autosave error indicator.',
          },
        ],
      },
      {
        title: { ru: 'Исправлено', en: 'Fixed' },
        items: [
          {
            ru: 'Исправлены пустые кадры GIF и «замерзание» видео в WebKitGTK.',
            en: 'Fixed blank GIF frames and frozen videos in WebKitGTK.',
          },
          {
            ru: 'Горячие клавиши больше не срабатывают «за» открытыми диалогами; Esc закрывает только верхнее окно.',
            en: 'Shortcuts no longer fire behind open dialogs; Esc closes only the topmost one.',
          },
          {
            ru: 'Удалённые медиафайлы освобождают место в IndexedDB, а неудачный импорт не оставляет «пустых» ячеек.',
            en: 'Deleted media now frees IndexedDB storage, and a failed import no longer leaves empty cells.',
          },
        ],
      },
      {
        title: { ru: 'Приватность и безопасность', en: 'Privacy & security' },
        items: [
          {
            ru: 'Необязательная анонимная аналитика: по умолчанию выключена, включается только с твоего согласия; отказ полностью отключает и оценки.',
            en: 'Optional anonymous analytics: off by default, enabled only with your consent; declining also disables ratings.',
          },
          {
            ru: 'Политика конфиденциальности и оценка приложения — в «Настройках» и в окне приветствия.',
            en: 'Privacy policy and app rating live in Preferences and on the welcome screen.',
          },
          {
            ru: 'Усилена защита приложения: CSP, ограничения размера файлов и безопасные временные папки.',
            en: 'Hardened app security: CSP, file-size limits and safe private temp directories.',
          },
        ],
      },
    ],
  },
  {
    version: '0.2.0',
    date: '2026-12-25',
    title: {
      ru: 'Коллаген 0.2 — больше движения и свободы',
      en: 'Collagen 0.2 — more motion, more freedom',
    },
    lead: {
      ru: 'Крупное обновление студии: Live Photo, поворот ячеек, свои пресеты и формы, плавное воспроизведение и настраиваемые горячие клавиши.',
      en: 'A big studio update: Live Photos, cell rotation, custom presets and shapes, smoother playback and customizable shortcuts.',
    },
    sections: [
      {
        title: { ru: 'Новое', en: 'New' },
        items: [
          {
            ru: 'Live Photo: импорт с iPhone (HEIC/JPEG + MOV) и Android Motion Photo, оживление в режиме «Движение» и экспорт Live-фото.',
            en: 'Live Photos: import from iPhone (HEIC/JPEG + MOV) and Android Motion Photo, motion in Motion mode and Live Photo export.',
          },
          {
            ru: 'Поворот ячеек под любым углом: ручка на холсте и ползунок в инспекторе.',
            en: 'Rotate cells to any angle: a handle on the canvas and a slider in the inspector.',
          },
          {
            ru: 'Новые раскладки: «Колонны», «Плитка», «Веер» и «Прожектор».',
            en: 'New layouts: Columns, Tiles, Fan and Spotlight.',
          },
          {
            ru: 'Новые формы: ромб, шестиугольник, треугольник, лист и цветок; обновлённая «капля»; рисование своей формы мышью или пальцем.',
            en: 'New shapes: diamond, hexagon, triangle, leaf and flower; a redesigned blob; draw your own shape with mouse or finger.',
          },
          {
            ru: 'Режимы заполнения ячейки: «Заполнить», «Вписать» и «Растянуть»; зум кадрирования теперь можно уводить ниже 100%.',
            en: 'Cell fill modes: Fill, Fit and Stretch; crop zoom can now go below 100%.',
          },
          {
            ru: 'Свои пресеты: сохрани удачную раскладку и применяй её снова одним кликом.',
            en: 'Custom presets: save a layout you like and reuse it with one click.',
          },
          {
            ru: 'Быстрая анимация: «Плавный зум» и «Смена формата» одним нажатием.',
            en: 'Quick animation: Gentle zoom and Format shift in one click.',
          },
          {
            ru: 'Контекстное меню на холсте и в медиатеке, больше форматов кадра и быстрый поворот ориентации холста.',
            en: 'Context menus on the canvas and in the library, more frame formats and a quick canvas orientation flip.',
          },
        ],
      },
      {
        title: { ru: 'Улучшено', en: 'Improved' },
        items: [
          {
            ru: 'Плавное воспроизведение: рендер кадров вынесен из React-цикла, видео в ячейках проигрывается без постоянных seek-ов.',
            en: 'Smooth playback: frame rendering is decoupled from React, and videos in cells play without constant seeking.',
          },
          {
            ru: 'Окно без системной рамки: кнопки «Свернуть», «Развернуть» и «Закрыть» теперь в правом углу панели «Коллагена».',
            en: 'Frameless window: Minimize, Maximize and Close now live in the top-right corner of Collagen.',
          },
          {
            ru: 'Настраиваемые горячие клавиши в «Настройках»: назначь свои сочетания и сбрось их к стандартным.',
            en: 'Customizable shortcuts in Preferences: rebind keys and reset them to defaults.',
          },
          {
            ru: 'Исправлено вылезание карточек пресетов в панели «Раскладка» на широких форматах вроде 21:9.',
            en: 'Fixed preset cards overflowing the Layout panel on wide formats such as 21:9.',
          },
          {
            ru: 'Аккуратные подписи и адаптивность для русского и английского интерфейса.',
            en: 'Cleaner labels and responsive layout for both Russian and English UI.',
          },
        ],
      },
      {
        title: { ru: 'Приватность и релиз', en: 'Privacy & release' },
        items: [
          {
            ru: 'Необязательная анонимная аналитика: по умолчанию выключена, включается только с твоего согласия, настройки — в разделе «Аналитика».',
            en: 'Optional anonymous analytics: off by default, enabled only with your consent; controls live in the Analytics section.',
          },
          {
            ru: 'Политика конфиденциальности и оценка приложения — в «Настройках» и в окне приветствия.',
            en: 'Privacy policy and app rating live in Preferences and on the welcome screen.',
          },
        ],
      },
    ],
  },
];
