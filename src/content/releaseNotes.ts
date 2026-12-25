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
            ru: 'Политика конфиденциальности, кнопка поддержки проекта и оценка приложения — в «Настройках» и в окне приветствия.',
            en: 'Privacy policy, project support button and app rating — in Preferences and on the welcome screen.',
          },
        ],
      },
    ],
  },
];
