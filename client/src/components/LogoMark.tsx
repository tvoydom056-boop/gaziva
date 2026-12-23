interface LogoMarkProps {
  size?: number;
  className?: string;
}

export function LogoMark({ size = 48, className = '' }: LogoMarkProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 512 512"
      width={size}
      height={size}
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="gaziva-logo-grad" x1="18%" y1="12%" x2="84%" y2="88%">
          <stop offset="0%" stopColor="#7b98ff" />
          <stop offset="100%" stopColor="#3252d6" />
        </linearGradient>
      </defs>
      <rect width="512" height="512" rx="120" fill="#0b0b0f" />
      <rect
        x="10"
        y="10"
        width="492"
        height="492"
        rx="112"
        fill="none"
        stroke="#222431"
        strokeWidth="12"
      />
      <path
        d="M366 196A132 132 0 1 0 388 256H272"
        fill="none"
        stroke="url(#gaziva-logo-grad)"
        strokeWidth="56"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="368" cy="148" r="24" fill="#7b98ff" />
    </svg>
  );
}
