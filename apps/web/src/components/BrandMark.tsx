import { useId } from "react";
import { cn } from "@/lib/utils";

export function BrandMark({ className }: { className?: string }) {
  const id = useId().replace(/:/g, "");
  const bgId = `${id}-bg`;
  const ambientId = `${id}-ambient`;
  const rimId = `${id}-rim`;
  const backId = `${id}-back`;
  const midId = `${id}-mid`;
  const frontId = `${id}-front`;
  const shadowId = `${id}-shadow`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className={cn("size-7 shrink-0 rounded-lg", className)}
    >
      <defs>
        <linearGradient id={bgId} x1="6" y1="0" x2="58" y2="64" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1E212E" />
          <stop offset="100%" stopColor="#0C0D14" />
        </linearGradient>
        <radialGradient
          id={ambientId}
          cx="0"
          cy="0"
          r="1"
          gradientUnits="userSpaceOnUse"
          gradientTransform="translate(16 10) rotate(52) scale(60)"
        >
          <stop offset="0%" stopColor="#00E8E8" stopOpacity="0.28" />
          <stop offset="52%" stopColor="#7B61FF" stopOpacity="0.16" />
          <stop offset="100%" stopColor="#0C0D14" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={rimId} x1="32" y1="0" x2="32" y2="64" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.24" />
          <stop offset="55%" stopColor="#FFFFFF" stopOpacity="0.07" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.03" />
        </linearGradient>
        <linearGradient id={backId} x1="25" y1="10" x2="53" y2="38" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#B99BFF" />
          <stop offset="100%" stopColor="#694BFF" />
        </linearGradient>
        <linearGradient
          id={midId}
          x1="18.5"
          y1="18.5"
          x2="46.5"
          y2="46.5"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#00EBE9" />
          <stop offset="100%" stopColor="#1982FF" />
        </linearGradient>
        <linearGradient id={frontId} x1="12" y1="27" x2="40" y2="55" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor="#D4F4FF" />
        </linearGradient>
        <filter id={shadowId} x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow
            dx="1.2"
            dy="-1.2"
            stdDeviation="1.6"
            floodColor="#06070C"
            floodOpacity="0.45"
          />
        </filter>
      </defs>
      <rect width="64" height="64" rx="16" fill={`url(#${bgId})`} />
      <rect width="64" height="64" rx="16" fill={`url(#${ambientId})`} />
      <rect
        x="0.75"
        y="0.75"
        width="62.5"
        height="62.5"
        rx="15.25"
        stroke={`url(#${rimId})`}
        strokeWidth="1.5"
      />
      <rect x="25" y="10" width="27" height="27" rx="7.5" fill={`url(#${backId})`} />
      <rect
        x="18.5"
        y="18.5"
        width="27"
        height="27"
        rx="7.5"
        fill={`url(#${midId})`}
        filter={`url(#${shadowId})`}
      />
      <g filter={`url(#${shadowId})`}>
        <rect x="12" y="27" width="27" height="27" rx="7.5" fill={`url(#${frontId})`} />
        <rect x="19.75" y="34.75" width="11.5" height="11.5" rx="3.5" fill="#10131F" />
      </g>
    </svg>
  );
}
