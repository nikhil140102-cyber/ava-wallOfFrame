"use client";

import { useId } from "react";

// The Wall of Frames logo: a photo frame with a star, inside a gold laurel wreath.
// The same artwork is used for the favicon (app/icon.svg) and the phone icons (public/icons).
export function Logo({ size = 32, className = "", title }) {
  const u = useId().replace(/:/g, "");
  return (
    <svg
      viewBox="0 0 64 64"
      width={size}
      height={size}
      className={`logo ${className}`}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      <defs>
        <linearGradient id={`${u}-bg`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#2a3fb8" />
          <stop offset="1" stopColor="#0f1633" />
        </linearGradient>
        <linearGradient id={`${u}-gold`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffe08a" />
          <stop offset=".55" stopColor="#e3a63b" />
          <stop offset="1" stopColor="#b87420" />
        </linearGradient>
        <linearGradient id={`${u}-sky`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#5b7cff" />
          <stop offset="1" stopColor="#2238b8" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="15" fill={`url(#${u}-bg)`} />
      <path d="M21.4 50 A20 20 0 0 1 14 23" fill="none" stroke="#e3a63b" strokeWidth="1.4" />
      <path
        d="M0 0 C 2.6 -2.4 2.6 -6 0 -8.2 C -2.6 -6 -2.6 -2.4 0 0Z"
        transform="translate(21.4 50.0) rotate(-293)"
        fill={`url(#${u}-gold)`}
      />
      <path
        d="M0 0 C 2.6 -2.4 2.6 -6 0 -8.2 C -2.6 -6 -2.6 -2.4 0 0Z"
        transform="translate(16.9 46.1) rotate(-276)"
        fill={`url(#${u}-gold)`}
      />
      <path
        d="M0 0 C 2.6 -2.4 2.6 -6 0 -8.2 C -2.6 -6 -2.6 -2.4 0 0Z"
        transform="translate(13.7 41.1) rotate(-259)"
        fill={`url(#${u}-gold)`}
      />
      <path
        d="M0 0 C 2.6 -2.4 2.6 -6 0 -8.2 C -2.6 -6 -2.6 -2.4 0 0Z"
        transform="translate(12.1 35.4) rotate(-242)"
        fill={`url(#${u}-gold)`}
      />
      <path
        d="M0 0 C 2.6 -2.4 2.6 -6 0 -8.2 C -2.6 -6 -2.6 -2.4 0 0Z"
        transform="translate(12.3 29.5) rotate(-225)"
        fill={`url(#${u}-gold)`}
      />
      <path
        d="M0 0 C 2.6 -2.4 2.6 -6 0 -8.2 C -2.6 -6 -2.6 -2.4 0 0Z"
        transform="translate(14.2 23.9) rotate(-208)"
        fill={`url(#${u}-gold)`}
      />
      <path d="M42.6 50 A20 20 0 0 0 50 23" fill="none" stroke="#e3a63b" strokeWidth="1.4" />
      <path
        d="M0 0 C 2.6 -2.4 2.6 -6 0 -8.2 C -2.6 -6 -2.6 -2.4 0 0Z"
        transform="translate(42.6 50.0) rotate(-67)"
        fill={`url(#${u}-gold)`}
      />
      <path
        d="M0 0 C 2.6 -2.4 2.6 -6 0 -8.2 C -2.6 -6 -2.6 -2.4 0 0Z"
        transform="translate(47.1 46.1) rotate(-84)"
        fill={`url(#${u}-gold)`}
      />
      <path
        d="M0 0 C 2.6 -2.4 2.6 -6 0 -8.2 C -2.6 -6 -2.6 -2.4 0 0Z"
        transform="translate(50.3 41.1) rotate(-101)"
        fill={`url(#${u}-gold)`}
      />
      <path
        d="M0 0 C 2.6 -2.4 2.6 -6 0 -8.2 C -2.6 -6 -2.6 -2.4 0 0Z"
        transform="translate(51.9 35.4) rotate(-118)"
        fill={`url(#${u}-gold)`}
      />
      <path
        d="M0 0 C 2.6 -2.4 2.6 -6 0 -8.2 C -2.6 -6 -2.6 -2.4 0 0Z"
        transform="translate(51.7 29.5) rotate(-135)"
        fill={`url(#${u}-gold)`}
      />
      <path
        d="M0 0 C 2.6 -2.4 2.6 -6 0 -8.2 C -2.6 -6 -2.6 -2.4 0 0Z"
        transform="translate(49.8 23.9) rotate(-152)"
        fill={`url(#${u}-gold)`}
      />

      <rect x="21.5" y="16" width="21" height="26" rx="2" fill="#fbf7ee" />

      <rect x="24.5" y="19" width="15" height="15" rx="1" fill={`url(#${u}-sky)`} />

      <path d="M32.00,20.90 L33.41,25.09 L37.60,26.50 L33.41,27.91 L32.00,32.10 L30.59,27.91 L26.40,26.50 L30.59,25.09Z" fill="#ffe08a" />
    </svg>
  );
}
