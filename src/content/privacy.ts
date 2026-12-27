import { ANALYTICS_ENDPOINT, APP_VERSION, DONATE_URL, PRIVACY_DATE_ISO, PRIVACY_EMAIL } from '../config';
import type { Lang } from './releaseNotes';

export interface PolicySection {
  title: Record<Lang, string>;
  paragraphs: Record<Lang, string>[];
}

export interface PrivacyPolicy {
  version: string;
  date: string;
  title: Record<Lang, string>;
  intro: Record<Lang, string>;
  sections: PolicySection[];
}

const endpointLabel = ANALYTICS_ENDPOINT || 'сервер аналитики (указывается при сборке)';
const contactRu = PRIVACY_EMAIL || 'GitHub-профиль разработчика: https://github.com/ManHuman504';
const contactEn = PRIVACY_EMAIL || 'developer GitHub profile: https://github.com/ManHuman504';
const donateParagraphRu = DONATE_URL
  ? `Кнопка «Поддержать проект» открывает внешний сайт (${DONATE_URL}) в системном браузере. Переход и любая оплата происходят на стороне этого сервиса по его собственным правилам и политике конфиденциальности; «Коллаген» не получает платёжные данные.`
  : 'Кнопка «Поддержать проект» появится в приложении после публикации ссылки; до этого она не отображается. Когда ссылка появится, переход и любая оплата будут происходить на стороне сервиса по его собственным правилам; «Коллаген» не получает платёжные данные.';
const donateParagraphEn = DONATE_URL
  ? `The “Support the project” button opens an external site (${DONATE_URL}) in your system browser. The visit and any payment happen on that service under its own terms and privacy policy; Collagen never receives payment data.`
  : 'The “Support the project” button will appear in the app once the link is published; until then it is not shown. When available, the visit and any payment will happen on that service under its own terms; Collagen never receives payment data.';

export const PRIVACY_POLICY: PrivacyPolicy = {
  version: APP_VERSION,
  date: PRIVACY_DATE_ISO,
  title: {
    ru: 'Политика конфиденциальности «Коллагена»',
    en: 'Collagen Privacy Policy',
  },
  intro: {
    ru: '«Коллаген» — локальная студия коллажей. Твои проекты, фотографии, видео и результаты экспорта остаются на устройстве. Ниже описано, какие данные могут передаваться разработчику, зачем и как это отключить.',
    en: 'Collagen is a local collage studio. Your projects, photos, videos and exports stay on your device. Below is what may be sent to the developer, why, and how to opt out.',
  },
  sections: [
    {
      title: { ru: '1. Кто обрабатывает данные', en: '1. Who processes the data' },
      paragraphs: [
        {
          ru: `Приложение «Коллаген» развивает независимый автор проекта. По вопросам конфиденциальности и удаления данных: ${contactRu}.`,
          en: `Collagen is developed by an independent author. Privacy and data-deletion requests: ${contactEn}.`,
        },
        {
          ru: 'Политика применяется к приложению «Коллаген» версии ' + APP_VERSION + '. Дата вступления в силу: ' + PRIVACY_DATE_ISO + '.',
          en: 'This policy applies to Collagen version ' + APP_VERSION + '. Effective date: ' + PRIVACY_DATE_ISO + '.',
        },
      ],
    },
    {
      title: { ru: '2. Что хранится только на устройстве', en: '2. What stays on your device only' },
      paragraphs: [
        {
          ru: 'Проекты, медиафайлы, превью, история изменений, настройки интерфейса, горячие клавиши, свои пресеты и формы хранятся локально (в памяти приложения и IndexedDB/localStorage) и не отправляются разработчику.',
          en: 'Projects, media files, previews, undo history, interface settings, shortcuts, custom presets and shapes are stored locally (in app memory and IndexedDB/localStorage) and are never sent to the developer.',
        },
        {
          ru: 'Приложение не загружает твои фото и видео в облако, не требует аккаунта и не использует рекламные идентификаторы.',
          en: 'The app does not upload your photos or videos to the cloud, requires no account and uses no advertising identifiers.',
        },
      ],
    },
    {
      title: { ru: '3. Необязательная аналитика', en: '3. Optional analytics' },
      paragraphs: [
        {
          ru: 'При первом запуске приложение спрашивает разрешение на отправку анонимной статистики. До твоего согласия ничего не отправляется. Отказ никак не ограничивает функции «Коллагена». Решение можно изменить в любой момент: «Настройки → Аналитика».',
          en: 'On first launch the app asks for permission to send anonymous statistics. Nothing is sent before you agree. Declining does not limit Collagen in any way. You can change your choice anytime in Preferences → Analytics.',
        },
        {
          ru: `При включённой аналитике на сервер: ${endpointLabel} отправляются: случайный идентификатор установки (генерируется на устройстве, не связан с личностью), версия приложения, платформа и архитектура, часовой пояс устройства (только для приблизительной оценки региона), события запуска и активности, приблизительная длительность сессий, а также обезличенные счётчики использования: созданные проекты, выбранные пресеты и формы, инструменты редактирования, режим «Движение», успешные экспорты и их форматы, импорт Live Photo.`,
          en: `With analytics enabled, the following is sent to ${endpointLabel}: a random installation identifier (generated on-device, not linked to your identity), app version, platform and architecture, device time zone (only for approximate region estimates), launch and activity events, approximate session duration, and aggregated usage counters: projects created, chosen presets and shapes, editing tools, Motion mode, successful exports and their formats, Live Photo imports.`,
        },
        {
          ru: 'Оценка и текстовый отзыв отправляются только по твоему явному действию — после нажатия кнопки «Отправить» и показа того, что именно будет передано. Текст отзыва виден разработчику, поэтому не указывай в нём личные данные.',
          en: 'A rating and text review are sent only when you explicitly press “Send”, after seeing exactly what will be transmitted. The review text is visible to the developer, so please do not include personal data in it.',
        },
      ],
    },
    {
      title: { ru: '4. Что не собирается', en: '4. What is never collected' },
      paragraphs: [
        {
          ru: 'Мы не собираем и не передаём: фотографии и видео, содержимое коллажей и проектов, названия файлов и проектов, пути к файлам, личные документы, имя пользователя ОС, имя компьютера, серийные номера, точные координаты и адреса, контакты и иные персональные данные. Сервер аналитики не сохраняет IP-адрес в базе и журналах, не использует cookies и не строит поведенческие профили; журнал доступа веб-сервера для домена аналитики отключён.',
          en: 'We never collect or transmit: photos or videos, collage or project contents, file or project names, file paths, personal documents, OS user name, computer name, serial numbers, precise location or addresses, contacts or other personal data. The analytics server does not store IP addresses in its database or logs, uses no cookies and builds no behavioural profiles; access logging on the analytics web server is disabled.',
        },
      ],
    },
    {
      title: { ru: '5. Зачем это нужно', en: '5. Why we collect it' },
      paragraphs: [
        {
          ru: 'Анонимная статистика нужна, чтобы понимать аудиторию приложения, востребованность функций и форматов экспорта, стабильность версий и принимать решения о развитии «Коллагена». Оценки помогают понять удовлетворённость пользователей. Сырые события, реестр установок, суточные агрегаты и оценки с отзывами используются для сводной статистики и показа отзывов в панели разработчика; сроки их хранения указаны ниже.',
          en: 'Anonymous statistics help us understand the app audience, which features and export formats are used, version adoption, and guide Collagen’s development. Ratings help us gauge satisfaction. Raw events, the installation registry, daily aggregates and ratings with reviews are used for summary statistics and to show reviews in the developer dashboard; retention periods are listed below.',
        },
      ],
    },
    {
      title: { ru: '6. Передача и хранение', en: '6. Transmission and retention' },
      paragraphs: [
        {
          ru: 'Данные отправляются небольшими пакетами с согласия пользователя; при недоступности сети или сервера приложение продолжает работать как обычно и не пытается обходить сетевые ограничения. Сырые события хранятся на сервере до 90 дней. Реестр установок (случайный идентификатор, версия, платформа, время активности), суточные агрегаты и оценки с отзывами хранятся не долее 24 месяцев с последней активности, после чего удаляются.',
          en: 'Data is sent in small batches with your consent; if the network or server is unavailable, the app keeps working normally and does not bypass network restrictions. Raw events are kept on the server for up to 90 days. The installation registry (random ID, version, platform, activity times), daily aggregates, and ratings with reviews are kept for no more than 24 months since the last activity, then deleted.',
        },
        {
          ru: 'Данные не продаются и не передаются третьим лицам для рекламы. Возможна только техническая обработка на сервере/хостинге, обслуживающем приём статистики.',
          en: 'Data is never sold or shared with third parties for advertising. Only technical processing on the server/hosting that receives the statistics takes place.',
        },
      ],
    },
    {
      title: { ru: '7. Твои права и контроль', en: '7. Your rights and control' },
      paragraphs: [
        {
          ru: PRIVACY_EMAIL
            ? `Ты можешь в любой момент отключить аналитику в «Настройках → Аналитика» — сбор и отправка прекратятся сразу. Там же можно сбросить идентификатор установки. Чтобы запросить удаление уже отправленных данных, напиши на ${PRIVACY_EMAIL}; поскольку данные обезличены, для удаления может потребоваться указать идентификатор установки из настроек.`
            : 'Ты можешь в любой момент отключить аналитику в «Настройках → Аналитика» — сбор и отправка прекратятся сразу. Там же можно сбросить идентификатор установки. Чтобы запросить удаление уже отправленных данных, воспользуйся GitHub-профилем разработчика (https://github.com/ManHuman504); поскольку данные обезличены, для удаления может потребоваться указать идентификатор установки из настроек.',
          en: PRIVACY_EMAIL
            ? `You can turn analytics off anytime in Preferences → Analytics — collection and transmission stop immediately. You can also reset the installation identifier there. To request deletion of data already sent, email ${PRIVACY_EMAIL}; since the data is anonymised, you may need to provide the installation ID shown in Preferences.`
            : 'You can turn analytics off anytime in Preferences → Analytics — collection and transmission stop immediately. You can also reset the installation identifier there. To request deletion of data already sent, use the developer’s GitHub profile (https://github.com/ManHuman504); since the data is anonymised, you may need to provide the installation ID shown in Preferences.',
        },
      ],
    },
    {
      title: { ru: '8. Поддержка проекта и внешние ссылки', en: '8. Supporting the project & external links' },
      paragraphs: [
        {
          ru: donateParagraphRu,
          en: donateParagraphEn,
        },
        {
          ru: '«Что нового» и политика конфиденциальности открываются внутри приложения. Внешние ссылки открываются только по нажатию пользователя.',
          en: 'Release notes and the privacy policy open inside the app. External links open only when you click them.',
        },
      ],
    },
    {
      title: { ru: '9. Изменения политики', en: '9. Policy changes' },
      paragraphs: [
        {
          ru: 'При изменении состава собираемых данных или способов их использования политика обновляется вместе с версией приложения; актуальная редакция всегда доступна в «Настройках → О приложении → Политика конфиденциальности».',
          en: 'If the data we collect or how we use it changes, this policy is updated together with the app version; the current revision is always available in Preferences → About → Privacy Policy.',
        },
      ],
    },
  ],
};
