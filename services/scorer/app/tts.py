"""Reference audio for cards: Supertonic 3 text-to-speech on the CPU.

The API asks for each card once and stores the MP3, so speed matters less than
quality: 32 denoising steps instead of the default 8 remove the hiss the model
leaves in quiet parts, and a slower speed suits a learner.
"""

from __future__ import annotations

import io
import os
from collections.abc import Callable
from typing import Protocol

import numpy as np
import soundfile as sf

# Built-in voices: F1–F5, M1–M5.
VOICE_PATTERN = r"^[FM][1-5]$"
DEFAULT_VOICE = os.environ.get("TTS_VOICE", "F1")
STEPS = int(os.environ.get("TTS_STEPS", "32"))
SPEED = float(os.environ.get("TTS_SPEED", "0.7"))
MAX_TEXT = 200

# Rumble below this is model noise, not voice: the lowest male voices start around 80 Hz.
HIGHPASS_HZ = 70.0
# Frames quieter than this are the silence the model pads each clip with.
SILENCE_DB = -45.0
# A pause this long inside a single word means the model said it twice. Supertonic gives even a
# one-syllable word about 1.9 s at speed 0.7 (its duration predictor barely scales down), and now
# and then it fills the spare time with a second take: 옷 came out as "옷 … 옷" in about 1 of 100.
REPEAT_GAP_S = 0.3
ATTEMPTS = 4
# The gap is not enough on its own: 책 and 밑 come out as "책책" with only 0.2 s between the takes,
# while 앉다 and 짧다 have stops that long inside them. With the scoring model at hand the takes are
# counted by ear instead: the phones it hears are matched against the word once and twice.

# A silence this long between two takes, with the vowels doubled, is a repeat (said_twice): 앞 … 앞
# came out with 0.26 s between the takes, while one-syllable words have no gap over 0.15 s.
PAUSE_S = 0.15

# Hears a clip at the given sample rate and returns the phones in it (the scorer's recognizer).
Listener = Callable[[np.ndarray, int], list[str]]


class Synthesizer(Protocol):
    sample_rate: int

    def synthesize(self, text: str, voice: str) -> np.ndarray: ...


# The root of the doubled words: Supertonic's duration predictor gives any single word about 1.9 s
# at speed 0.7, while one syllable takes 0.25 s to say, and the model now and then fills the spare
# time with a second take (책 … 책, 앞 … 앞: 20 of 160 one-syllable takes). Capped at 1.2 s per
# syllable there was none in 320 takes, none came out silent, and Whisper read them as well as
# before; at 1.0 s and less the model starts to mumble or stay silent.
MAX_SYLLABLE_S = 1.2


def syllables(text: str) -> int:
    return sum("\uac00" <= c <= "\ud7a3" for c in text)


def duration_cap(text: str) -> float | None:
    """The longest a single word may last, in seconds; None leaves sentences as predicted."""
    n = syllables(text)
    return MAX_SYLLABLE_S * n if n and is_single_word(text) else None


class CappedDurations:
    """Wraps the duration predictor's ONNX session, so a capped prediction reaches the model."""

    def __init__(self, session, speed: float):
        self._session = session
        self._speed = speed
        self.cap: float | None = None

    def run(self, outputs, feeds):
        duration, *rest = self._session.run(outputs, feeds)
        if self.cap is not None:
            # The model divides the prediction by the speed afterwards.
            duration = np.minimum(duration, np.float32(self.cap * self._speed))
        return [duration, *rest]


class SupertonicSynthesizer:
    """Loads the ONNX model on first use; it downloads into SUPERTONIC_CACHE_DIR once."""

    def __init__(self, threads: int | None = None):
        from supertonic import TTS

        self._tts = TTS(intra_op_num_threads=threads, inter_op_num_threads=1)
        self.sample_rate = self._tts.sample_rate
        self._styles: dict = {}
        self._durations = CappedDurations(self._tts.model.dp_ort, SPEED)
        self._tts.model.dp_ort = self._durations

    def synthesize(self, text: str, voice: str) -> np.ndarray:
        style = self._styles.get(voice)
        if style is None:
            style = self._styles[voice] = self._tts.get_voice_style(voice)
        self._durations.cap = duration_cap(text)
        try:
            wav, _ = self._tts.synthesize(text, voice_style=style, lang="ko", total_steps=STEPS, speed=SPEED)
        finally:
            self._durations.cap = None
        return np.asarray(wav, dtype=np.float32).reshape(-1)


def highpass(x: np.ndarray, rate: int, cutoff: float = HIGHPASS_HZ) -> np.ndarray:
    """Removes low-frequency rumble with a short ramp in the spectrum, so no ringing."""
    if len(x) == 0:
        return x
    spectrum = np.fft.rfft(x)
    freqs = np.fft.rfftfreq(len(x), 1 / rate)
    spectrum *= np.clip((freqs - cutoff / 2) / (cutoff / 2), 0.0, 1.0)
    return np.fft.irfft(spectrum, n=len(x)).astype(np.float32)


def trim(x: np.ndarray, rate: int, threshold_db: float = SILENCE_DB) -> np.ndarray:
    """Cuts the padded silence around the speech, keeping a short margin, and fades the edges."""
    frame = max(1, int(rate * 0.01))
    n = len(x) // frame
    if n == 0:
        return x
    rms = np.sqrt(np.mean(x[: n * frame].reshape(n, frame) ** 2, axis=1))
    loud = np.flatnonzero(20 * np.log10(rms + 1e-9) > threshold_db)
    if len(loud) == 0:
        return x[:0]
    start = max(0, (loud[0] - 3) * frame)
    end = min(len(x), (loud[-1] + 8) * frame)
    y = x[start:end].copy()
    fade_in, fade_out = min(len(y), int(rate * 0.01)), min(len(y), int(rate * 0.04))
    y[:fade_in] *= np.linspace(0, 1, fade_in, dtype=np.float32)
    y[len(y) - fade_out :] *= np.linspace(1, 0, fade_out, dtype=np.float32)
    return y


def takes(
    x: np.ndarray, rate: int, threshold_db: float = -40.0, gap_s: float = REPEAT_GAP_S
) -> list[tuple[int, int]]:
    """The voiced stretches of a trimmed clip, split wherever it is quiet for longer than gap_s."""
    frame = max(1, int(rate * 0.01))
    n = len(x) // frame
    if n == 0:
        return []
    rms = np.sqrt(np.mean(x[: n * frame].reshape(n, frame) ** 2, axis=1))
    loud = np.flatnonzero(20 * np.log10(rms + 1e-9) > threshold_db)
    if len(loud) == 0:
        return []
    breaks = np.flatnonzero(np.diff(loud) * frame > gap_s * rate)
    starts = [loud[0], *loud[breaks + 1]]
    ends = [*loud[breaks], loud[-1]]
    return [(int(a) * frame, (int(b) + 1) * frame) for a, b in zip(starts, ends, strict=True)]


def is_repeat(parts: list[tuple[int, int]]) -> bool:
    """Two takes of about the same length: a word said twice, not a word with a long stop in it
    (붓다 can come out as 붓 … 다, whose halves differ a lot)."""
    if len(parts) != 2:
        return False
    a, b = (end - start for start, end in parts)
    return 0.6 <= a / b <= 1 / 0.6


def first_take(x: np.ndarray, rate: int) -> np.ndarray:
    """The clip up to the first quiet stretch, for a word said twice in every attempt."""
    parts = takes(x, rate, gap_s=0.08)
    return trim(x[: parts[0][1] + int(rate * 0.1)], rate) if len(parts) >= 2 else x


def distance(a: list[str], b: list[str]) -> int:
    """Edit distance between two phone sequences."""
    row = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        prev, row[0] = row[0], i
        for j, y in enumerate(b, 1):
            prev, row[j] = row[j], min(row[j] + 1, row[j - 1] + 1, prev + (x != y))
    return row[-1]


def vowels(phones: list[str]) -> int:
    from .phones import VOWEL_PHONES

    nuclei = {p for v in VOWEL_PHONES.values() for p in v}
    return sum(p in nuclei for p in phones)


def said_twice(heard: list[str], expected: list[str], paused: bool = False) -> bool:
    """The phones heard are closer to the word said twice than once (밑 heard as "mimi" ties, and
    is told apart by its length), or, across a pause, hold twice the word's vowels: a final stop
    like the ㅍ of 앞 is barely released, so "앞 … 앞" is heard as "aa", one sound off from the word
    either way. The pause keeps out a glide heard as a vowel (옆 as "iʌ") or a trailing ㅡ (상)."""
    if not heard or not expected:
        return False
    once, twice = distance(heard, expected), distance(heard, expected * 2)
    if twice < once or (twice == once and len(heard) > len(expected) * 1.3):
        return True
    return paused and vowels(heard) >= 2 * max(vowels(expected), 1)


def expected_phones(text: str) -> list[str] | None:
    from .g2p import reference

    try:
        return [p.phone for p in reference(text).phones] or None
    except Exception:  # text the g2p can't read: fall back to the gap
        return None


def is_single_word(text: str) -> bool:
    return not any(c.isspace() or c in ",.?!…~" for c in text.strip())


def to_mp3(x: np.ndarray, rate: int) -> bytes:
    buf = io.BytesIO()
    sf.write(buf, np.clip(x, -1, 1), rate, format="MP3")
    return buf.getvalue()


def speak(synth: Synthesizer, text: str, voice: str = DEFAULT_VOICE, listen: Listener | None = None) -> bytes:
    """Text -> cleaned-up MP3. A single word said twice is made again; with `listen`, the attempt
    heard closest to the word wins. If every attempt repeats it, only the first take is kept."""
    rate = synth.sample_rate
    single = is_single_word(text)
    expected = expected_phones(text) if single and listen else None
    best: tuple[int, np.ndarray] | None = None
    doubled = None
    for _ in range(ATTEMPTS if single else 1):
        audio = trim(highpass(synth.synthesize(text, voice), rate), rate)
        if len(audio) == 0:
            continue
        if not single:
            return to_mp3(audio, rate)
        if listen and expected:
            heard = listen(audio, rate)
            paused = len(takes(audio, rate, gap_s=PAUSE_S)) >= 2
            if not said_twice(heard, expected, paused):
                off = distance(heard, expected)
                if off == 0:
                    return to_mp3(audio, rate)
                # Equally close (앞 is mostly heard as "a"): the shorter take, a doubled one runs long.
                if best is None or (off, len(audio)) < (best[0], len(best[1])):
                    best = (off, audio)
                continue
        elif not is_repeat(takes(audio, rate)):
            return to_mp3(audio, rate)
        doubled = doubled if doubled is not None else audio
    if best is not None:
        return to_mp3(best[1], rate)
    if doubled is None:
        raise ValueError("the model produced only silence")
    return to_mp3(first_take(doubled, rate), rate)
