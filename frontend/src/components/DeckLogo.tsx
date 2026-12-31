interface Props {
  className?: string;
}

/** Minimal geometric stacked server-deck logo with terminal chevron & status dot. */
export function DeckLogo({ className = 'h-5 w-5' }: Props) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <rect
        x="2.5"
        y="4.25"
        width="19"
        height="8.5"
        rx="2.6"
        stroke="currentColor"
        strokeWidth="1.9"
      />
      <path
        d="M6.75 6.85L8.95 8.5L6.75 10.15"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="16.75" cy="8.5" r="1.45" fill="currentColor" />
      <rect
        x="4.5"
        y="15.25"
        width="15"
        height="4.5"
        rx="2.1"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeOpacity="0.6"
      />
      <line
        x1="8.25"
        y1="17.5"
        x2="13.25"
        y2="17.5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeOpacity="0.55"
      />
    </svg>
  );
}
