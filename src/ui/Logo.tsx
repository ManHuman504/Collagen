import logoUrl from '../assets/logo.png';

export function LogoMark({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <img
      src={logoUrl}
      width={size}
      height={size}
      className={`logo-mark${className ? ` ${className}` : ''}`}
      alt=""
      draggable={false}
    />
  );
}
