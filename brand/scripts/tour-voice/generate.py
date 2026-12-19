# /// script
# requires-python = "==3.12.*"
# dependencies = [
#   "kokoro==0.9.4",
#   "torch==2.8.0",
#   "en-core-web-sm @ https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl",
# ]
# ///

"""Generate the factory tour narration and its timed captions from one script."""

import json
import subprocess
import tempfile
import wave
from pathlib import Path
from shutil import copyfile

import numpy as np
import torch
from kokoro import KPipeline

DEMO = Path(__file__).resolve().parents[2] / "demo"
RATE = 24_000
DURATION = 57
SPEECH_TEMPO = 1.10

# Each scene gives its time window and the phrases displayed as captions.
SCENES = (
    (0, 5, ("Caffeine works with", "Paseo, Herdr, or Orca.")),
    (5, 10, ("Turn the way your team already works", "into a reusable Blueprint.")),
    (10, 15, ("Set the runtime. Add a check.", "Choose models for build and review.")),
    (15, 21, ("Now you have a software factory,", "with Blueprints for different jobs.")),
    (21, 25, ("Add Benchmark to try", "new models for the build step.")),
    (25, 30, ("Replay three past tasks", "twice on each model,", "with the same checks.")),
    (30, 35, ("Model C finishes first.", "But it breaks an existing test.")),
    (35, 39, ("Model D passes every check", "in twenty percent less time.")),
    (39, 43, ("Upgrade checks the results", "against your team's rules.")),
    (43, 47, ("With automatic upgrades on,", "the next build uses Model D.")),
    (47, 52, ("Our goal?", "A factory that discovers new tools", "and models on its own.")),
    (52, 57, ("It tests them on your work", "and upgrades itself under your rules.")),
)


def synthesize(pipeline, phrases, time_available):
    script = " ".join(phrases)
    # Misaki phoneme overrides keep real product spellings in the caption tokens.
    script = script.replace("Paseo", "[Paseo](/pɑsˈAO/)").replace("Herdr", "[Herdr](/hˈɜɹdəɹ/)")
    speed = 0.92
    for _ in range(4):
        speech, = pipeline(script, voice="af_heart", speed=speed)
        audio = speech.audio.numpy()
        duration = len(audio) / RATE
        if duration <= time_available:
            # Keep scene boundaries fixed so the YAML and charts stay readable.
            faster = subprocess.run(
                ["ffmpeg", "-loglevel", "error", "-f", "f32le", "-ar", str(RATE),
                 "-ac", "1", "-i", "pipe:0", "-af", f"atempo={SPEECH_TEMPO}",
                 "-f", "f32le", "pipe:1"],
                input=audio.astype("<f4").tobytes(), capture_output=True, check=True,
            )
            return np.frombuffer(faster.stdout, dtype="<f4"), speech.tokens
        speed *= duration / time_available * 1.04
    raise ValueError(f"Narration exceeds its scene: {script}")


def time_captions(phrases, tokens, offset, stop):
    remaining = iter(tokens)
    starts = []
    for phrase in phrases:
        first = next(remaining)
        starts.append(offset + first.start_ts / SPEECH_TEMPO)
        spoken = first.text
        last = first
        while spoken != phrase:
            if not phrase.startswith(spoken):
                raise ValueError(f"Token text {spoken!r} does not match {phrase!r}")
            token = next(remaining)
            spoken += last.whitespace + token.text
            last = token

    ends = starts[1:] + [stop]
    return [
        {"start": round(start, 3), "end": round(end, 3), "text": phrase.replace("'", "’")}
        for start, end, phrase in zip(starts, ends, phrases, strict=True)
    ]


def main():
    torch.set_num_threads(4)
    pipeline = KPipeline(lang_code="a", repo_id="hexgrad/Kokoro-82M", device="cpu")
    track = np.zeros(DURATION * RATE, dtype=np.float32)
    cues = []
    for start, end, phrases in SCENES:
        offset = start + 0.28
        audio, tokens = synthesize(pipeline, phrases, end - offset - 0.28)
        first_sample = round(offset * RATE)
        track[first_sample : first_sample + len(audio)] = audio
        speech_end = offset + len(audio) / RATE
        cues.extend(time_captions(phrases, tokens, offset, min(end, speech_end + 0.22)))
        print(f"{start:2}–{end:2}s  Speech {offset:5.2f}–{speech_end:5.2f}s  {' '.join(phrases)}")

    story = {"duration": DURATION, "cues": cues}
    story_js = (
        "// Generated with brand/scripts/tour-voice/generate.py.\n"
        f"window.tourStory = {json.dumps(story, ensure_ascii=False, indent=2)};\n"
    )
    with tempfile.TemporaryDirectory(prefix="caffeine-tour-voice-") as temporary:
        wav = Path(temporary) / "voice.wav"
        mp3 = Path(temporary) / "voice.mp3"
        with wave.open(str(wav), "wb") as file:
            file.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
            file.writeframes((np.clip(track, -1, 1) * 32767).astype("<i2").tobytes())
        subprocess.run(
            [
                "ffmpeg", "-hide_banner", "-loglevel", "error", "-i", str(wav),
                "-af", "highpass=f=75,acompressor=threshold=0.13:ratio=2:attack=8:release=90,"
                "loudnorm=I=-17:TP=-1.5:LRA=9",
                "-ar", "48000", "-codec:a", "libmp3lame", "-b:a", "96k", str(mp3),
            ],
            check=True,
        )
        copyfile(mp3, DEMO / "voice.mp3")
    (DEMO / "story.js").write_text(story_js, encoding="utf-8")


if __name__ == "__main__":
    main()
