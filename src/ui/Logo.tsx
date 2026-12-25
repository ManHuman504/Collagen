export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className="logo-mark"
    >
      <rect x="1" y="1" width="30" height="30" rx="9.5" fill="var(--accent)" />
      <rect x="5.8" y="5.8" width="11.2" height="11.2" rx="4.2" fill="#151517" />
      <circle cx="22" cy="11.4" r="5.6" fill="#151517" fillOpacity="0.58" />
      <path d="M5.8 24.4c0-4.2 3.3-6.8 7.2-6.8s7.2 2.6 7.2 6.8v1.8H5.8v-1.8z" fill="#151517" fillOpacity="0.9" />
      <rect x="22.4" y="18.6" width="4.6" height="7.6" rx="2.3" fill="#ff7a59" />
    </svg>
  );
}
