/** Monochrome single-color Orbit mark (open-line terminal, tilted orbit, and satellite). */
export function OrbitMark({ className = 'orbit-mark' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 64 64" fill="none" role="img" aria-label="Orbit">
      <g transform="rotate(-28 32 32)">
        <g stroke="currentColor" strokeWidth="3.6" strokeLinecap="round" fill="none">
          <path d="M 39.207 16.911 A 28.400 15.600 0 0 1 51.022 20.416" />
          <path d="M 60.372 31.306 A 28.400 15.600 0 0 1 45.289 45.787" />
          <path d="M 24.793 47.089 A 28.400 15.600 0 0 1 18.711 18.213" />
        </g>
        <circle cx="57.076" cy="24.676" r="4.6" fill="currentColor" />
      </g>
      <rect x="18" y="19.5" width="28" height="25" rx="7" stroke="currentColor" strokeWidth="3.6" fill="none" />
      <path
        d="M 24.8 27.4 L 30.0 32.0 L 24.8 36.6"
        stroke="currentColor"
        strokeWidth="3.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <line x1="33.2" y1="36.0" x2="39.4" y2="36.0" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" />
    </svg>
  );
}
