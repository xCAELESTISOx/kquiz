import io

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from app import tts
from app.main import app

RATE = 44_100


class FakeSynth:
    """Half a second of silence, a 220 Hz tone with a 20 Hz hum, then silence again."""

    sample_rate = RATE

    def __init__(self, silent: bool = False):
        self.silent = silent
        self.calls: list[tuple[str, str]] = []

    def synthesize(self, text: str, voice: str) -> np.ndarray:
        self.calls.append((text, voice))
        t = np.arange(RATE) / RATE
        tone = 0.0 if self.silent else 0.3 * np.sin(2 * np.pi * 220 * t) + 0.05 * np.sin(2 * np.pi * 20 * t)
        pad = np.zeros(RATE // 2)
        return np.concatenate([pad, tone, pad]).astype(np.float32)


def band_power(x: np.ndarray, lo: float, hi: float) -> float:
    spectrum = np.abs(np.fft.rfft(x)) ** 2
    freqs = np.fft.rfftfreq(len(x), 1 / RATE)
    return float(spectrum[(freqs >= lo) & (freqs < hi)].sum())


def test_highpass_removes_hum_keeps_voice():
    x = FakeSynth().synthesize("", "F1")
    y = tts.highpass(x, RATE)
    assert band_power(y, 10, 30) < band_power(x, 10, 30) * 1e-3
    assert band_power(y, 200, 240) == pytest.approx(band_power(x, 200, 240), rel=0.01)


def test_trim_cuts_padding():
    y = tts.trim(FakeSynth().synthesize("", "F1"), RATE)
    assert 1.0 <= len(y) / RATE < 1.15
    assert y[0] == 0 and y[-1] == 0  # faded edges, no clicks


def test_speak_returns_mp3():
    synth = FakeSynth()
    mp3 = tts.speak(synth, "국물", "M1")
    audio, rate = sf.read(io.BytesIO(mp3))
    assert rate == RATE
    assert 1.0 <= len(audio) / rate < 1.3
    assert synth.calls == [("국물", "M1")]


class RepeatingSynth:
    """Says the word twice, with a 0.5 s pause, for the first `repeats` calls, then once."""

    sample_rate = RATE

    def __init__(self, repeats: int):
        self.repeats = repeats
        self.calls = 0

    def synthesize(self, text: str, voice: str) -> np.ndarray:
        self.calls += 1
        t = np.arange(RATE // 4) / RATE
        word = (0.3 * np.sin(2 * np.pi * 220 * t)).astype(np.float32)
        pause = np.zeros(RATE // 2, dtype=np.float32)
        parts = [pause, word, pause, word, pause] if self.calls <= self.repeats else [pause, word, pause]
        return np.concatenate(parts)


def duration(mp3: bytes) -> float:
    audio, rate = sf.read(io.BytesIO(mp3))
    return len(audio) / rate


def test_speak_makes_a_doubled_word_again():
    synth = RepeatingSynth(repeats=1)
    assert duration(tts.speak(synth, "옷", "M1")) < 0.5
    assert synth.calls == 2


def test_speak_keeps_the_first_take_when_every_attempt_repeats():
    synth = RepeatingSynth(repeats=99)
    assert duration(tts.speak(synth, "옷", "M1")) < 0.5
    assert synth.calls == tts.ATTEMPTS


class Ear:
    """Hears 책 twice in the first `doubles` takes, then 책 or 체 (no final) from `then`."""

    def __init__(self, doubles: int, then: list[list[str]] | None = None):
        self.doubles = doubles
        self.then = then or [["tɕʰ", "e", "k"]]
        self.calls = 0

    def __call__(self, audio: np.ndarray, rate: int) -> list[str]:
        self.calls += 1
        if self.calls <= self.doubles:
            return ["tɕʰ", "e", "k", "tɕʰ", "e", "k"]
        return self.then[min(self.calls - self.doubles - 1, len(self.then) - 1)]


def test_said_twice_tells_a_repeat_from_a_slip():
    chaek = ["tɕʰ", "e", "k"]
    assert tts.said_twice(["tɕʰ", "e", "k", "tɕʰ", "e", "k"], chaek)
    assert tts.said_twice(["m", "i", "m", "i"], ["m", "i", "t"])  # 밑 밑, finals swallowed
    assert not tts.said_twice(["tɕʰ", "e"], chaek)
    assert not tts.said_twice(["t͈ɕ", "a", "l", "p", "t͈", "t͈", "a"], ["t͈ɕ", "a", "l", "t͈", "a"])  # 짧다
    assert not tts.said_twice([], chaek)
    # 앞 앞 with the ㅍ unreleased: one sound off from the word once and from it twice alike.
    assert tts.said_twice(["a", "a"], ["a", "p"], paused=True)
    assert tts.said_twice(["a", "m", "a"], ["a", "p"], paused=True)
    assert not tts.said_twice(["a", "a"], ["a", "p"])
    assert not tts.said_twice(["i", "ʌ"], ["jʌ", "p"])  # 옆 with its glide heard as a vowel
    assert not tts.said_twice(["a"], ["a", "p"])
    assert not tts.said_twice(["a", "n", "t͈", "a"], ["a", "n", "t͈", "a"])  # 앉다


def test_speak_listens_for_a_word_said_twice_even_with_a_short_pause():
    # One take, as far as the pause check can tell: the ear has to catch it.
    synth = FakeSynth()
    ear = Ear(doubles=1)
    tts.speak(synth, "책", "M1", ear)
    assert len(synth.calls) == 2 and ear.calls == 2


def test_speak_keeps_the_take_heard_closest_to_the_word():
    synth = FakeSynth()
    ear = Ear(doubles=0, then=[["tɕʰ", "e"], ["tɕʰ", "e"], ["tɕʰ", "e"], ["tɕʰ", "e"]])
    tts.speak(synth, "책", "M1", ear)
    assert len(synth.calls) == tts.ATTEMPTS
    ear = Ear(doubles=0, then=[["tɕʰ", "e"], ["tɕʰ", "e", "k"]])
    synth = FakeSynth()
    tts.speak(synth, "책", "M1", ear)
    assert len(synth.calls) == 2


def test_speak_does_not_listen_to_sentences():
    ear = Ear(doubles=99)
    tts.speak(FakeSynth(), "책을 읽습니다.", "M1", ear)
    assert ear.calls == 0


def test_duration_cap_is_for_single_words():
    assert tts.duration_cap("책") == tts.MAX_SYLLABLE_S
    assert tts.duration_cap("딱딱하다") == 4 * tts.MAX_SYLLABLE_S
    assert tts.duration_cap("책을 읽습니다.") is None


def test_capped_durations_shorten_only_what_is_too_long():
    class Predictor:
        def run(self, outputs, feeds):
            return [np.array([1.34], dtype=np.float32), "rest"]

    capped = tts.CappedDurations(Predictor(), speed=0.7)
    assert capped.run(None, {})[0][0] == pytest.approx(1.34)
    capped.cap = 1.2
    duration, rest = capped.run(None, {})
    assert duration[0] == pytest.approx(1.2 * 0.7) and rest == "rest"
    capped.cap = 5.0
    assert capped.run(None, {})[0][0] == pytest.approx(1.34)


def test_speak_leaves_pauses_in_sentences():
    synth = RepeatingSynth(repeats=99)
    assert duration(tts.speak(synth, "옷을 샀습니다.", "M1")) > 0.9
    assert synth.calls == 1


def test_takes_splits_on_long_pauses_only():
    word = RepeatingSynth(repeats=0).synthesize("", "F1")
    assert len(tts.takes(tts.trim(word, RATE), RATE)) == 1
    assert len(tts.takes(tts.trim(RepeatingSynth(repeats=1).synthesize("", "F1"), RATE), RATE)) == 2


def test_speak_rejects_silence():
    with pytest.raises(ValueError):
        tts.speak(FakeSynth(silent=True), "국물")


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("SCORER_LOAD_MODEL", "0")
    app.state.synth = FakeSynth()
    with TestClient(app) as c:
        yield c
    del app.state.synth


def test_tts_endpoint(client):
    r = client.post("/tts", params={"text": " 국물 "})
    assert r.status_code == 200
    assert r.headers["content-type"] == "audio/mpeg"
    assert app.state.synth.calls == [("국물", tts.DEFAULT_VOICE)]


def test_tts_endpoint_takes_a_voice(client):
    r = client.post("/tts", params={"text": "국물", "voice": "M3"})
    assert r.status_code == 200
    assert r.headers["x-tts-voice"] == "M3"
    assert app.state.synth.calls == [("국물", "M3")]
    assert client.post("/tts", params={"text": "국물", "voice": "X9"}).status_code == 422


def test_tts_endpoint_rejects_bad_text(client):
    assert client.post("/tts", params={"text": "  "}).status_code == 422
    assert client.post("/tts", params={"text": "가" * (tts.MAX_TEXT + 1)}).status_code == 422


def test_idle_model_is_unloaded(client):
    from app.main import TTS_IDLE_S, unload_idle_synth

    state = app.state
    client.post("/tts", params={"text": "국물"})
    used = state.synth_used_at
    assert not unload_idle_synth(state, used + TTS_IDLE_S - 1)
    assert state.synth is not None
    # A hair past the limit: `used + TTS_IDLE_S - used` can round to just under TTS_IDLE_S.
    assert unload_idle_synth(state, used + TTS_IDLE_S + 0.01)
    assert state.synth is None
    app.state.synth = FakeSynth()  # the fixture's teardown expects one
