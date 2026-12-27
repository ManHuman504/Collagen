import logo256 from '../assets/logo-256.png';
import logo128 from '../assets/logo-128.png';
import logo64 from '../assets/logo-64.png';
import logo32 from '../assets/logo-32.png';

const LOGO_SRCSET = `${logo32} 32w, ${logo64} 64w, ${logo128} 128w, ${logo256} 256w`;

export function LogoMark({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <img
      src={logo256}
      srcSet={LOGO_SRCSET}
      sizes={`${size}px`}
      width={size}
      height={size}
      className={`logo-mark${className ? ` ${className}` : ''}`}
      alt=""
      draggable={false}
    />
  );
}
