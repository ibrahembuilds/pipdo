import type { SVGProps } from 'react';

/** A small hand-drawn icon set: 24-unit grid, 2-unit stroke, round joins. */
function Icon({ children, ...p }: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}>
      {children}
    </svg>
  );
}

export const IconNow = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5V12l3 2" />
  </Icon>
);
export const IconWorkflow = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <rect x="4" y="3.5" width="16" height="17" rx="2.5" />
    <path d="M8 8.5h8M8 12h8M8 15.5h5" />
  </Icon>
);
export const IconNeeds = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="M4 13.5V18a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4.5" />
    <path d="M4 13.5l2.6-8A2 2 0 0 1 8.5 4h7a2 2 0 0 1 1.9 1.5l2.6 8H15a3 3 0 0 1-6 0Z" />
  </Icon>
);
export const IconActivity = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="M6 3.5h12v17l-2-1.3-2 1.3-2-1.3-2 1.3-2-1.3-2 1.3Z" />
    <path d="M9 8h6M9 11.5h6M9 15h3" />
  </Icon>
);
export const IconModels = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <circle cx="7" cy="8" r="2.5" />
    <circle cx="17" cy="8" r="2.5" />
    <circle cx="12" cy="16.5" r="2.5" />
    <path d="M9.2 9.3l1.6 4.9M14.8 9.3l-1.6 4.9M9.5 8h5" />
  </Icon>
);
export const IconShield = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="M12 3.5l7 2.8v5.4c0 4.3-2.9 7.6-7 8.8-4.1-1.2-7-4.5-7-8.8V6.3Z" />
    <path d="M9 12l2.2 2.2L15.5 10" />
  </Icon>
);
export const IconCheck = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="M5 12.5l4.2 4.2L19 7" />
  </Icon>
);
export const IconReuse = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="M5 12a7 7 0 0 1 12-4.9L19 9" />
    <path d="M19 4.5V9h-4.5" />
    <path d="M19 12a7 7 0 0 1-12 4.9L5 15" />
  </Icon>
);
export const IconAlert = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="M12 4 21 19.5H3Z" />
    <path d="M12 10v4M12 17h.01" />
  </Icon>
);
export const IconDot = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <circle cx="12" cy="12" r="3.5" />
  </Icon>
);
export const IconSkip = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="M6 12h12" />
  </Icon>
);
export const IconStop = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor" stroke="none" />
  </Icon>
);
export const IconPause = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <rect x="6.5" y="5.5" width="4" height="13" rx="1.3" fill="currentColor" stroke="none" />
    <rect x="13.5" y="5.5" width="4" height="13" rx="1.3" fill="currentColor" stroke="none" />
  </Icon>
);
/** Background work: a window with a small gear of activity, the pointer elsewhere. */
export const IconLayers = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <rect x="3.5" y="7.5" width="13" height="10" rx="2" />
    <path d="M7.5 4.5h11a2 2 0 0 1 2 2v8" />
  </Icon>
);
export const IconPlay = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="M8 5.5v13l10.5-6.5Z" fill="currentColor" stroke="none" />
  </Icon>
);
export const IconAsk = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="M5 18.5 3.5 21l3.3-.9A9 9 0 1 0 5 18.5Z" />
    <path d="M8.5 12h7M12 8.5v7" />
  </Icon>
);
export const IconSearch = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <circle cx="11" cy="11" r="6.5" />
    <path d="m16 16 4.5 4.5" />
  </Icon>
);
export const IconFolder = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="M3.5 7a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z" />
  </Icon>
);
export const IconFile = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="M14 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5Z" />
    <path d="M14 3.5v5h5M9 13h6M9 16.5h4" />
  </Icon>
);
export const IconKey = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <circle cx="8" cy="15" r="4" />
    <path d="m11 12 8.5-8.5M16.5 6.5 19 9M14.5 8.5 16.5 10.5" />
  </Icon>
);
export const IconRefresh = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3L19.5 9" />
    <path d="M19.5 4.5V9H15" />
  </Icon>
);
export const IconCopy = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <rect x="8.5" y="8.5" width="11" height="11" rx="2" />
    <path d="M15.5 8.5v-2a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2" />
  </Icon>
);

export const IconCursor = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="M3 3 21 10 13 13 10 21Z" />
    <path d="M13 13 21 21" />
  </Icon>
);
export const IconPlug = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="M9 3.5V8M15 3.5V8" />
    <path d="M6.5 8h11v3a5.5 5.5 0 0 1-11 0Z" />
    <path d="M12 16.5v4" />
  </Icon>
);
export const IconRepeat = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="M17 3.5l3 3-3 3" />
    <path d="M4 11.5v-1a4 4 0 0 1 4-4h12" />
    <path d="M7 20.5l-3-3 3-3" />
    <path d="M20 12.5v1a4 4 0 0 1-4 4H4" />
  </Icon>
);
export const IconChevron = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="M7 10l5 5 5-5" />
  </Icon>
);
export const IconEye = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
    <circle cx="12" cy="12" r="2.8" />
  </Icon>
);
export const IconWindow = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
    <path d="M3.5 9h17" />
  </Icon>
);

export function Mark({ className }: { className?: string }) {
  return <img className={className} src="/mark.svg?v=3" alt="" width={40} height={40} />;
}

export const IconCode = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16" />
  </Icon>
);
export const IconExternal = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="M6 18 18 6M7 6h11v11" />
  </Icon>
);
export const IconClip = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="M20 11.5l-7.8 7.8a5 5 0 0 1-7.1-7.1l8.2-8.2a3.4 3.4 0 0 1 4.8 4.8l-8.2 8.2a1.7 1.7 0 0 1-2.4-2.4l7.5-7.5" />
  </Icon>
);
export const IconX = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="M7 7l10 10M17 7L7 17" />
  </Icon>
);
/** A checklist: an uploaded list of tasks. */
export const IconList = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="M4 6.5l1.5 1.5 2.5-3M4 12.5l1.5 1.5 2.5-3M4.5 18.5h2.5M11 6.5h9M11 12.5h9M11 18.5h9" />
  </Icon>
);

export const IconMic = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <rect x="9" y="2" width="6" height="13" rx="3" />
    <path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3" />
  </Icon>
);
export const IconMicOff = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="M9 9v3a3 3 0 0 0 5.1 2.1M15 10V5a3 3 0 0 0-5.9-.8M5 10v2a7 7 0 0 0 11.3 5.5M19 12v-2M12 19v3M3 3l18 18" />
  </Icon>
);
export const IconSpeaker = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="M11 5 6.5 9H3v6h3.5L11 19zM15.5 9a4 4 0 0 1 0 6M18.5 6a8.5 8.5 0 0 1 0 12" />
  </Icon>
);
export const IconPin = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="m15 3 6 6-2.5.5-4 5L14 19l-9-9 4.5-.5 5-4zM9.5 14.5 3 21" />
  </Icon>
);
export const IconTune = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <path d="M3 7h4m5 0h9M3 17h9m5 0h4"/>
    <circle cx="9.5" cy="7" r="2.5"/><circle cx="14.5" cy="17" r="2.5"/>
  </Icon>
);
export const IconCalculator = (p: SVGProps<SVGSVGElement>) => (
  <Icon {...p}>
    <rect x="4" y="2" width="16" height="20" rx="3"/>
    <path d="M8 7h8M8 12h.1m3.9 0h.1m3.9 0h.1M8 17h.1m3.9 0h.1m3.9 0h.1"/>
  </Icon>
);
