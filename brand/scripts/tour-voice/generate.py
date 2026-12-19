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
VOICE = "af_heart,af_bella"
VOICE_SPEED = 1.03

# Start times cue the animation. Keep one voice speed and adjust the copy or cue instead.
SCENES = (
    (0.25, ("If you're already using Paseo, Herdr, or Orca,",)),
    (4.35, ("Caffeine can turn the way you build software", "into a reusable Blueprint.")),
    (9.43, ("Pick a runtime, add a unit test,", "and choose a model for each step.")),
    (14.83, ("Now you've got a software factory,", "with Blueprints for triage,", "delivery, and review.")),
    (20.74, ("Let's say a new coding model comes out.", "Would you switch?")),
    (24.93, ("Here, Benchmark runs three of your tasks", "twice on each model.")),
    (29.87, ("Model C looks like the winner, right?", "Except it broke a test.")),
    (34.42, ("Model D passed all six runs", "in twenty percent less time.")),
    (38.91, ("Upgrade checks your team's rules.", "This one's a match.")),
    (42.88, ("With auto-upgrades on,", "your next build runs on Model D.")),
    (47.36, ("The goal? A factory that finds new models,", "tests them on your code,", "and only switches if they pass.")),
    (54.25, ("Get your Caffeine today.",)),
)


def synthesize(pipeline, phrases):
    script = " ".join(phrases)
    # Misaki phoneme overrides keep real product spellings in the caption tokens.
    script = script.replace("Paseo", "[Paseo](/pɑsˈAO/)").replace("Herdr", "[Herdr](/hˈɜɹdəɹ/)")
    speech, = pipeline(script, voice=VOICE, speed=VOICE_SPEED)
    return speech.audio.numpy(), speech.tokens


def time_captions(phrases, tokens, offset, stop):
    remaining = iter(tokens)
    starts = []
    for phrase in phrases:
        first = next(remaining)
        starts.append(offset + first.start_ts)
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
    torch.manual_seed(0)
    pipeline = KPipeline(lang_code="a", repo_id="hexgrad/Kokoro-82M", device="cpu")
    track = np.zeros(DURATION * RATE, dtype=np.float32)
    cues = []
    for index, (offset, phrases) in enumerate(SCENES):
        audio, tokens = synthesize(pipeline, phrases)
        next_start = SCENES[index + 1][0] if index + 1 < len(SCENES) else DURATION
        first_sample = round(offset * RATE)
        last_sample = first_sample + len(audio)
        if last_sample > round(next_start * RATE):
            raise ValueError(f"Shorten the line at {offset}s or move the next cue.")
        track[first_sample:last_sample] = audio
        speech_end = last_sample / RATE
        cues.extend(time_captions(phrases, tokens, offset, min(next_start, speech_end + 0.22)))
        print(f"Speech {offset:5.2f}–{speech_end:5.2f}s  {' '.join(phrases)}")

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
