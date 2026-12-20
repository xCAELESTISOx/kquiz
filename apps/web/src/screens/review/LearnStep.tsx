import type { RefObject } from "react";
import { canRecord, type Recorder } from "../../lib/recorder";
import type { Card, ChoiceOption, PhraseTiles, QueueItem } from "../../lib/types";
import { ChoiceCard } from "../Choice";
import { PhraseCard } from "../Phrase";
import { SpeechCard } from "../Speech";
import { TypeCard } from "../Typing";
import { BuildCard } from "./BuildCard";
import { IntroCard } from "./IntroCard";

/** A new word can be said and scored right after meeting it. */
export const canSay = (card: Card): boolean => canRecord() && card.kind === "word" && card.speakable && card.readyForSpeech;

/** One step of learning a new word in a session: met, built, picked out by ear or written. */
export function LearnStep({
  item,
  options,
  tiles,
  recorder,
  onDone,
  onSkip,
  onNoNew,
  onCantListen,
}: {
  item: QueueItem;
  options: ChoiceOption[];
  tiles: PhraseTiles | undefined;
  recorder: RefObject<Recorder | undefined>;
  /** `quiet`: the word can't be said now, and nothing more is to be said this session. */
  onDone: (ok: boolean, quiet?: boolean) => void;
  /** Leaves a word just met for later; another new word comes instead. */
  onSkip?: () => void;
  onNoNew?: () => void;
  /** "Can't listen now": the ear step is written from the translation instead. */
  onCantListen?: () => void;
}) {
  const kind = item.learn!.kind;
  const { card } = item;
  if (kind === "intro") return <IntroCard card={card} onDone={() => onDone(true)} onSkip={onSkip} onNoNew={onNoNew} />;
  if (kind === "choose") return <ChoiceCard item={item} options={options} practice instant onDone={(r) => onDone(r !== "again")} />;
  if (kind === "aloud")
    return (
      <SpeechCard
        item={item}
        recorder={recorder}
        practice
        onRated={(r) => onDone(r !== "again")}
        onCantSpeak={() => onDone(true, true)}
      />
    );
  if (card.kind === "phrase")
    return <PhraseCard item={item} tiles={tiles} ask={kind === "dictation" ? "sound" : "meaning"} practice onDone={(r) => onDone(r !== "again")} onCantListen={onCantListen} />;
  if (kind === "build") return <BuildCard card={card} options={options} onDone={onDone} />;
  return <TypeCard item={item} ask={kind === "dictation" ? "sound" : "meaning"} practice onDone={(r) => onDone(r === "good")} onCantListen={onCantListen} />;
}
