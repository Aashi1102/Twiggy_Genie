export function Logo({ size = 30 }: { size?: number }) {
  return (
    <svg
      className="logo-mark"
      width={size}
      height={size}
      viewBox="0 0 32 32"
      aria-hidden="true"
    >
      <rect width="32" height="32" rx="9" fill="#e2580a" />
      <path d="M7 17h18a9 9 0 0 1-18 0Z" fill="#ffffff" />
      <path
        d="M11.2 13.2c0-1.7 1.5-1.9 1.5-3.3M16 13.2c0-1.7 1.5-1.9 1.5-3.3M20.8 13.2c0-1.7 1.5-1.9 1.5-3.3"
        stroke="#ffffff"
        strokeWidth="1.7"
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  );
}
