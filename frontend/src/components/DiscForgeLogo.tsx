import { useId } from 'react'

interface DiscForgeLogoProps {
  className?: string
}

export function DiscForgeLogo({ className = 'h-7 w-7' }: DiscForgeLogoProps) {
  const uid = useId().replace(/:/g, '')
  const bgId = `df-bg-${uid}`
  const rimId = `df-rim-${uid}`
  const discId = `df-disc-${uid}`
  const glintId = `df-glint-${uid}`
  const maskId = `df-mask-${uid}`

  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={bgId} x1="8" y1="4" x2="56" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#262A34" />
          <stop offset="55%" stopColor="#16181E" />
          <stop offset="100%" stopColor="#0D0E12" />
        </linearGradient>

        <linearGradient id={rimId} x1="8" y1="4" x2="56" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.28" />
          <stop offset="50%" stopColor="#FFFFFF" stopOpacity="0.08" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.16" />
        </linearGradient>

        <linearGradient id={discId} x1="14" y1="12" x2="50" y2="52" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#C4CAD6" />
          <stop offset="32%" stopColor="#F4F6FA" />
          <stop offset="58%" stopColor="#DDE2EC" />
          <stop offset="100%" stopColor="#9FA7B5" />
        </linearGradient>

        <linearGradient id={glintId} x1="14" y1="50" x2="50" y2="14" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0" />
          <stop offset="44%" stopColor="#FFFFFF" stopOpacity="0.08" />
          <stop offset="50%" stopColor="#FFFFFF" stopOpacity="0.55" />
          <stop offset="56%" stopColor="#FFFFFF" stopOpacity="0.08" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>

        {/* Cuts center spindle hole, symmetric 45-deg radial notch outside hub, and fine optical groove */}
        <mask id={maskId}>
          <rect x="0" y="0" width="64" height="64" fill="white" />
          <circle cx="32" cy="32" r="5.4" fill="black" />
          <path d="M32 32 L43.63 11.01 L52.99 20.37 Z" fill="black" />
          <circle cx="32" cy="32" r="15.2" stroke="black" strokeWidth="1" fill="none" />
          <circle cx="32" cy="32" r="9.6" fill="white" />
          <circle cx="32" cy="32" r="5.4" fill="black" />
        </mask>
      </defs>

      {/* Squircle app tile matching DiscForge UI geometry */}
      <rect x="2" y="2" width="60" height="60" rx="15" fill={`url(#${bgId})`} />
      <rect x="2.6" y="2.6" width="58.8" height="58.8" rx="14.4" stroke={`url(#${rimId})`} strokeWidth="1.2" />

      {/* Optical disc with precision forged groove & spindle cutout */}
      <g mask={`url(#${maskId})`}>
        <circle cx="32" cy="32" r="20.5" fill={`url(#${discId})`} />
        <circle cx="32" cy="32" r="20.5" fill={`url(#${glintId})`} />
      </g>

      {/* Crisp inner clamping ring & spindle rim */}
      <circle cx="32" cy="32" r="9.6" stroke="#14161C" strokeOpacity="0.4" strokeWidth="1.1" />
      <circle cx="32" cy="32" r="5.4" stroke="#FFFFFF" strokeOpacity="0.35" strokeWidth="1" />

      {/* Centered forged bevel needle bisecting the 45-deg upper-right notch */}
      <path
        d="M41.19 22.81 L46.71 17.29"
        stroke="#F4F6FA"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
    </svg>
  )
}
