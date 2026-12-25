interface NexoraBrandMarkProps {
  size?: number;
  className?: string;
}

/**
 * Minimal sculptural geometric mark exclusive to NEXORA AI in official dark burgundy glass palette.
 */
export function NexoraBrandMark({ size = 40, className = '' }: NexoraBrandMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={className}
    >
      <defs>
        <linearGradient id="nexoraRing" x1="8" y1="8" x2="56" y2="56" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#F1DDE0" />
          <stop offset="45%" stopColor="#D28B96" />
          <stop offset="78%" stopColor="#A64C61" />
          <stop offset="100%" stopColor="#702B40" />
        </linearGradient>
        <radialGradient id="nexoraCore" cx="40%" cy="35%" r="60%">
          <stop offset="0%" stopColor="#F1DDE0" stopOpacity="0.96" />
          <stop offset="48%" stopColor="#A64C61" stopOpacity="0.82" />
          <stop offset="100%" stopColor="#421B29" stopOpacity="0.16" />
        </radialGradient>
      </defs>
      <circle cx="32" cy="32" r="26" stroke="url(#nexoraRing)" strokeWidth="1.4" strokeOpacity="0.78" />
      <ellipse
        cx="32"
        cy="32"
        rx="22"
        ry="10.5"
        transform="rotate(-32 32 32)"
        stroke="url(#nexoraRing)"
        strokeWidth="1.25"
        strokeOpacity="0.68"
      />
      <ellipse
        cx="32"
        cy="32"
        rx="22"
        ry="10.5"
        transform="rotate(32 32 32)"
        stroke="url(#nexoraRing)"
        strokeWidth="1.25"
        strokeOpacity="0.46"
      />
      <circle cx="32" cy="32" r="9.5" fill="url(#nexoraCore)" />
      <circle cx="32" cy="32" r="3.4" fill="#F1DDE0" fillOpacity="0.95" />
    </svg>
  );
}
