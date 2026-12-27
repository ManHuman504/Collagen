export const APP_VERSION = '0.3.0';
export const APP_ID = 'io.github.ManHuman504.Collagen';
export const APP_TITLE = 'Коллаген';

const env = import.meta.env ?? {};

/** Base URL of the Collagen Analytics server, e.g. https://analytics.example.org (empty = analytics transport disabled). */
export const ANALYTICS_ENDPOINT = String(env.VITE_ANALYTICS_ENDPOINT ?? '')
  .trim()
  .replace(/\/+$/, '');

/** External donation page. Set VITE_DONATE_URL at build time; empty = support buttons are hidden. */
export const DONATE_URL = String(env.VITE_DONATE_URL ?? '').trim();

/** Privacy contact shown in the policy. Optional — set VITE_PRIVACY_EMAIL before release. */
export const PRIVACY_EMAIL = String(env.VITE_PRIVACY_EMAIL ?? '').trim();

/** ISO date of the current privacy policy revision. */
export const PRIVACY_DATE_ISO = '2026-12-27';
