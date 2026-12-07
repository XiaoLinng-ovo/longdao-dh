export type CaptionContentCue = { text: string; startSeconds?: number; endSeconds?: number };
export function parseCaptionContent(value: unknown): { cues: CaptionContentCue[]; notes: string[] };
export function resolveCaptionContent(value: unknown, duration: number, shotStart?: number): {
  cues: { text: string; startSeconds: number; endSeconds: number }[]; notes: string[]; unresolvedTiming: boolean;
};
