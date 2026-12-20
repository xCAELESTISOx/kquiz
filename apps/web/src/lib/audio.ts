// Every sound the app plays goes through one <audio> element: card words (speech.ts), example
// sentences and drill words (practice.ts) and the user's own takes. iOS gives each media element
// with a source a player of its own, and an element dropped from use keeps it until a garbage
// collection that may not come for minutes: one element per clip made the app slower and slower over
// a long session (bugs.md, #134). One element also keeps the permission the first tap gave it.
//
// Clips are fetched into memory as blobs ahead of the tap (iOS plays only inside it), the few recent
// ones kept by URL.
import { shortClip } from "./audioSession";

const hasAudio = () => typeof Audio !== "undefined";

let element: HTMLAudioElement | undefined;

/** The one element everything plays through; unloaded after each clip so it leaves the lock screen. */
export const sharedPlayer = () => (element ??= shortClip(new Audio()));

// Only the latest play may sound: one still loading or retrying when another started stays silent.
let turn = 0;

/** Takes the player for a new play; `isTurn` says later whether nothing else has played since. */
export function claimPlayer(): number {
  element?.pause();
  return ++turn;
}

export const isTurn = (mine: number) => mine === turn;

/** play() was cut short by our own pause() or the next play, or refused outside a tap. */
export const harmless = (e: unknown) => e instanceof DOMException && (e.name === "AbortError" || e.name === "NotAllowedError");

/** Plays `src` from the start on the shared element; the promise is play()'s. */
export function startPlayer(src: string): Promise<void> {
  const audio = sharedPlayer();
  audio.src = src;
  audio.currentTime = 0;
  return audio.play();
}

export function stopPlayback() {
  if (element) {
    turn++;
    element.pause();
  }
}

// ---- Clips by URL ----

// Each is a few dozen KB.
const MAX_CLIPS = 20;
type UrlClip = { loaded: Promise<Blob | undefined>; objectUrl?: string };
const urlClips = new Map<string, UrlClip>();

/** The clip at `url` in memory, fetched once; undefined if it isn't there (yet). Recent ones are kept. */
export function loadClip(url: string): Promise<Blob | undefined> {
  const known = urlClips.get(url);
  if (known) {
    urlClips.delete(url);
    urlClips.set(url, known);
    return known.loaded;
  }
  const clip: UrlClip = { loaded: Promise.resolve(undefined) };
  clip.loaded = fetch(url, { credentials: "same-origin" })
    .then((res) => (res.ok ? res.blob() : undefined))
    .then((blob) => {
      if (!blob?.size) {
        // Not made yet or a network hiccup: ask again next time.
        if (urlClips.get(url) === clip) urlClips.delete(url);
        return undefined;
      }
      if (urlClips.get(url) === clip) clip.objectUrl = URL.createObjectURL(blob);
      return blob;
    })
    .catch(() => {
      if (urlClips.get(url) === clip) urlClips.delete(url);
      return undefined;
    });
  urlClips.set(url, clip);
  for (const [key, old] of urlClips) {
    if (urlClips.size <= MAX_CLIPS) break;
    if (old.objectUrl) URL.revokeObjectURL(old.objectUrl);
    urlClips.delete(key);
  }
  return clip.loaded;
}

/** Starts fetching a clip so a later tap plays it at once. */
export function preload(url: string) {
  if (hasAudio()) void loadClip(url);
}

/** Plays a clip from the start; iOS only allows this inside a tap. Resolves false if it can't play. */
export function play(url: string): Promise<boolean> {
  if (!hasAudio()) return Promise.resolve(false);
  const mine = claimPlayer();
  const clip = urlClips.get(url);
  // Not in memory yet: stream it, inside the tap.
  return startPlayer(clip?.objectUrl ?? url).then(
    () => true,
    (e: unknown) => harmless(e) && !isTurn(mine),
  );
}

/** Plays a one-off clip, such as the user's own take (a blob: URL). */
export function playOnce(url: string) {
  if (!hasAudio()) return;
  claimPlayer();
  void startPlayer(url).catch(() => {});
}
