// Shadowing and sound drills (apps/api/src/routes/practice.ts). Neither touches the review schedule.
import { useEffect, useRef, useState } from "react";
import { request } from "./api";
import { loadClip } from "./audio";
import { compareIntonation, decodeReference, resampleTo, wavSamples, type IntonationComparison } from "./intonation";
import { loadAudio } from "./speech";
import { pickVoice } from "./voices";

export interface ShadowItem {
  cardId: number;
  word: string;
  meaning: string;
  ko: string;
  ru: string;
}

export interface Drill {
  id: number;
  contrast: string;
  words: { korean: string; meaning: string | null }[];
  correct: number;
  wrong: number;
  /** Every word has its reference audio. */
  ready: boolean;
  /** Other voices every word can be heard in besides the default one (lib/voices.ts). */
  voices: string[];
}

// Dev without apps/api: a little to look at. The audio itself 404s there.
const DEMO_SHADOW: ShadowItem[] = [
  { cardId: 1, word: "안녕하세요", meaning: "hello", ko: "선생님, 안녕하십니까?", ru: "Hello, teacher." },
  { cardId: 2, word: "물", meaning: "water", ko: "물 한 잔 주십시오.", ru: "A glass of water, please." },
];
const DEMO_DRILLS: Drill[] = [
  {
    id: 1,
    contrast: "ㄱ/ㅋ/ㄲ",
    words: [
      { korean: "기다", meaning: "to crawl" },
      { korean: "키다", meaning: null },
      { korean: "끼다", meaning: "to put on" },
    ],
    correct: 2,
    wrong: 3,
    ready: true,
    voices: [],
  },
  {
    id: 2,
    contrast: "ㅓ/ㅗ",
    words: [
      { korean: "거리", meaning: "street" },
      { korean: "고리", meaning: "ring" },
    ],
    correct: 4,
    wrong: 1,
    ready: true,
    voices: [],
  },
];

export const practice = {
  shadowing: (limit = 10) =>
    request<{ items: ShadowItem[] }>("GET", `/practice/shadowing?limit=${limit}`, { fallback: () => ({ items: DEMO_SHADOW }) }),
  drills: () => request<{ drills: Drill[] }>("GET", "/practice/drills", { fallback: () => ({ drills: DEMO_DRILLS }) }),
  answer: (drillId: number, correct: boolean) =>
    request<{ ok: true }>("POST", `/practice/drills/${drillId}/answers`, { body: { correct }, fallback: () => ({ ok: true as const }) }),
  deleteDrill: (drillId: number) =>
    request<{ ok: true }>("DELETE", `/practice/drills/${drillId}`, { fallback: () => ({ ok: true as const }) }),
};

// ---- Sound drill rounds ----

const ROUND = 12;
// The hardest few sets come round again and again; the rest wait for the next round.
const FOCUS = 6;

/** A word of a drill to recognise, in one voice for the whole trial; undefined is the default one. */
export type Trial = { drill: Drill; target: number; voice?: string };

/** A round over the hardest drills, each trial a random word of its set in a random voice. */
export function buildRound(drills: Drill[], random = Math.random): Trial[] {
  const pool = drills.filter((d) => d.ready).slice(0, FOCUS);
  if (!pool.length) return [];
  const trials: Trial[] = [];
  let last: Drill | undefined;
  for (let i = 0; i < ROUND; i++) {
    const choices = pool.length > 1 ? pool.filter((d) => d !== last) : pool;
    const drill = choices[Math.floor(random() * choices.length)]!;
    trials.push({ drill, target: Math.floor(random() * drill.words.length), voice: pickVoice(drill.voices, random) });
    last = drill;
  }
  return trials;
}

export const textAudioUrl = (text: string, voice?: string) =>
  `/api/practice/audio?text=${encodeURIComponent(text)}${voice ? `&voice=${voice}` : ""}`;

// ---- Intonation of a take ----

/**
 * The reference recording to compare a take with: an example sentence's (by URL) or a card's,
 * through the same in-memory clips and cache that play it, so it isn't downloaded twice.
 */
export type IntonationReference = { url: string } | { card: { id: number; korean: string } };

const referenceKey = (ref: IntonationReference) => ("url" in ref ? ref.url : `card:${ref.card.id}:${ref.card.korean}`);

async function referenceBlob(ref: IntonationReference): Promise<Blob | undefined> {
  if ("url" in ref) return loadClip(ref.url);
  const audio = await loadAudio(ref.card);
  return audio instanceof Blob ? audio : undefined;
}

const references = new Map<string, Promise<Float32Array | undefined>>();

function reference(ref: IntonationReference) {
  const key = referenceKey(ref);
  let samples = references.get(key);
  if (!samples) {
    samples = referenceBlob(ref)
      .then((blob) => blob && decodeReference(blob))
      .catch(() => undefined);
    // Not there yet: ask again with the next take.
    void samples.then((s) => !s && references.get(key) === samples && references.delete(key));
    references.set(key, samples);
    if (references.size > 20) references.delete(references.keys().next().value!);
  }
  return samples;
}

export type IntonationState =
  | { status: "working" }
  | { status: "done"; comparison: IntonationComparison }
  /** No reference audio yet, or it would not decode. */
  | { status: "unavailable" };

/** Compares the take with the reference once both are there; undefined while there is no take. */
export function useIntonation(ref: IntonationReference | undefined, take: Uint8Array | undefined): IntonationState | undefined {
  const key = ref && referenceKey(ref);
  // The latest reference, read when a take arrives; the key alone decides when to compare again.
  const latest = useRef(ref);
  latest.current = ref;
  const [state, setState] = useState<IntonationState>();
  useEffect(() => {
    const current = latest.current;
    if (!take || !current) {
      setState(undefined);
      return;
    }
    let live = true;
    setState({ status: "working" });
    void reference(current).then((ref) => {
      if (!live) return;
      if (!ref) return setState({ status: "unavailable" });
      // Let the spinner paint before the main thread is busy for a moment.
      setTimeout(() => {
        if (!live) return;
        const { samples, rate } = wavSamples(take);
        setState({ status: "done", comparison: compareIntonation(ref, resampleTo(samples, rate)) });
      }, 30);
    });
    return () => {
      live = false;
    };
  }, [key, take]);
  return state;
}
