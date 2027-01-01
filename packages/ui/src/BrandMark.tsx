/**
 * Lumir 品牌矢量徽标（晨光落影 L）：
 * 与 public/lumir-icon.svg 及 src-tauri/icons 保持像素级一致。
 */

import { useId } from 'react';

export interface BrandMarkProps {
  className?: string;
}

export function BrandMark({ className = 'h-[21px] w-[21px]' }: BrandMarkProps) {
  const uid = useId().replace(/:/g, '');
  const sqId = `lumir-sq-${uid}`;
  const roomId = `lumir-room-${uid}`;
  const shaftId = `lumir-shaft-${uid}`;
  const floorId = `lumir-floor-${uid}`;
  const glowId = `lumir-glow-${uid}`;
  const blurId = `lumir-blur-${uid}`;

  return (
    <svg
      viewBox="0 0 120 120"
      aria-hidden="true"
      className={className}
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <clipPath id={sqId}>
          <rect x="4" y="4" width="112" height="112" rx="26" />
        </clipPath>
        <linearGradient id={roomId} x1="0" y1="0" x2="0.4" y2="1">
          <stop offset="0%" stopColor="#1E1D1B" />
          <stop offset="100%" stopColor="#0E0D0C" />
        </linearGradient>
        <linearGradient id={shaftId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="55%" stopColor="#FFF7E6" />
          <stop offset="100%" stopColor="#F6DFB3" />
        </linearGradient>
        <linearGradient id={floorId} x1="0" y1="0.5" x2="1" y2="0.5">
          <stop offset="0%" stopColor="#FCE8C0" />
          <stop offset="55%" stopColor="#E7C284" stopOpacity="0.88" />
          <stop offset="100%" stopColor="#C99A54" stopOpacity="0.22" />
        </linearGradient>
        <radialGradient id={glowId} cx="38%" cy="76%" r="52%">
          <stop offset="0%" stopColor="#FDE6B6" stopOpacity="0.34" />
          <stop offset="55%" stopColor="#D99B4E" stopOpacity="0.1" />
          <stop offset="100%" stopColor="#0E0D0C" stopOpacity="0" />
        </radialGradient>
        <filter id={blurId} x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="4.5" />
        </filter>
      </defs>
      <g clipPath={`url(#${sqId})`}>
        <rect x="4" y="4" width="112" height="112" fill={`url(#${roomId})`} />
        <rect x="4" y="4" width="112" height="112" fill={`url(#${glowId})`} />
        <path
          d="M32 18 H52 V76 H96 L88 96 H32 Z"
          fill="#FDE6B6"
          fillOpacity="0.28"
          filter={`url(#${blurId})`}
        />
        <polygon points="32,20 52,20 52,76 32,94" fill={`url(#${shaftId})`} />
        <polygon points="52,76 96,76 86,94 32,94" fill={`url(#${floorId})`} />
        <line
          x1="32.5"
          y1="93.5"
          x2="52"
          y2="76"
          stroke="#FFFFFF"
          strokeOpacity="0.72"
          strokeWidth="1.2"
        />
      </g>
      <rect
        x="4"
        y="4"
        width="112"
        height="112"
        rx="26"
        fill="none"
        stroke="#35312B"
        strokeWidth="1.5"
      />
      <rect
        x="5.5"
        y="5.5"
        width="109"
        height="109"
        rx="24.5"
        fill="none"
        stroke="#FFFFFF"
        strokeOpacity="0.12"
        strokeWidth="1"
      />
    </svg>
  );
}
