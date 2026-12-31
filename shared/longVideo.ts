// What a person is told at upload about a long video (10 minutes or more), before they send it.
// Pure, one list for the Dump screen and its test (tests/unit/long-video.test.ts).
//
// Facts, and where each comes from:
//  - "A full video for YouTube" posts the video whole, uncut (validator `full-video-uncut`); the upload
//    is deleted once the finished copy is made (worker/jobs/fullvideo.ts) and a trim is a plan applied
//    to that copy (worker/jobs/longedit.ts), so it can be undone.
//  - Posting limits: Buffer posts a vertical video of 3 minutes or less to YouTube as a Short; a longer or
//    landscape one is an upload you do yourself (guides/post-a-full-video.md), unless the studio has its own YouTube connection
//    (guides/connect-youtube-full-videos.md); Buffer posts only Shorts to YouTube (developers.buffer.com).
//  - YouTube's own rule (support.google.com/youtube/answer/71673): a channel that has not verified its phone
//    number can upload videos up to 15 minutes; longer needs the verification at youtube.com/verify.
export const LONG_MINUTES = 10;
export const YOUTUBE_UNVERIFIED_MAX_MINUTES = 15;
export const BUFFER_SHORT_MAX_MINUTES = 3;

export type DumpDoor = "new" | "recycle" | "youtube";

export interface LongChoice {
  /** The one sentence about this video, shown under the file list. */
  line: string;
  /** What YouTube and Buffer will and will not do with a video this long, plain words. */
  limits: string | null;
  /** The one-tap switch to the other way to handle this video (the door picker sits under "More options", so the note carries it). */
  switchTo: { door: "new" | "youtube"; label: string };
}

export function minutesLabel(seconds: number): string {
  const m = Math.round(seconds / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ""}`.trim() : `${m} min`;
}

/** The longest picked video's note, or null when none is long (or its length could not be read: say nothing rather than guess). */
export function longChoice(longestSeconds: number | null, door: DumpDoor): LongChoice | null {
  if (!longestSeconds || !Number.isFinite(longestSeconds) || longestSeconds < LONG_MINUTES * 60) return null;
  const len = minutesLabel(longestSeconds);
  const minutes = longestSeconds / 60;
  if (door === "youtube") {
    const verify = minutes > YOUTUBE_UNVERIFIED_MAX_MINUTES ? ` YouTube only accepts a video over ${YOUTUBE_UNVERIFIED_MAX_MINUTES} minutes from a channel whose phone number is verified (youtube.com/verify).` : "";
    return {
      line: `This video runs ${len}. It stays long: posted whole, never cut up, and you can undo any trim. Your upload is deleted once the studio has made its finished copy.`,
      switchTo: { door: "new", label: "Cut it into short clips instead" },
      limits: `At ${BUFFER_SHORT_MAX_MINUTES} minutes or less and vertical it posts through Buffer. Longer or landscape, it goes up through your own YouTube connection if you have set one up; if not, you upload it yourself after you approve it, because Buffer only posts Shorts to YouTube.${verify}`,
    };
  }
  if (door === "recycle") return null;
  return {
    line: `This video runs ${len}. We cut it into short clips. Your whole original is not changed.`,
    limits: null,
    switchTo: { door: "youtube", label: "Post it whole on YouTube instead" },
  };
}
