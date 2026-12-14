// The deliverable types the agency offers — the same shape a project's
// Files section groups by (projects/[id]/page.tsx). Fixed and shared, not
// per-client, so creating a project applies the identical structure
// regardless of which client or who's setting it up.
// Audio: the episode's processed audio, for Spotify and the other podcast apps
// YouTube Copy: the title, description and tags written for the episode (Abhishek, 27 Nov 2026)
export const DELIVERABLE_TYPES = ["YouTube Long-Form", "Reel Trailer", "Reel", "Bonus Reel", "Thumbnails", "Audio", "YouTube Copy"] as const;

// Sort order for a project's Files section — "Misc." is the catch-all
// bucket for anything that doesn't fit one of the real deliverable types
// above, so it isn't offered as a pickable type when creating a project.
export const TYPE_ORDER: string[] = [...DELIVERABLE_TYPES, "Misc."];

// The type a file's name says it is ("Jane Doe YouTube Copy" is YouTube
// Copy), "Misc." when it says none. What's made for a video comes before the
// video itself: "Long-form Thumbnail" is a thumbnail, "Reel 3 caption" copy.
const NAMED: [RegExp, string][] = [
  [/\bthumb(nail)?s?\b/i, "Thumbnails"],
  [/\b(copy|captions?|descriptions?)\b/i, "YouTube Copy"],
  [/\baudio\b/i, "Audio"],
  [/\btrailers?\b/i, "Reel Trailer"],
  [/\bbonus\b/i, "Bonus Reel"],
  [/\blong[- ]?form\b|\bfull[- ]?length\b/i, "YouTube Long-Form"],
  [/\breels?\b/i, "Reel"],
];
export const typeNamed = (name: string): string => NAMED.find(([re]) => re.test(name))?.[1] ?? "Misc.";
