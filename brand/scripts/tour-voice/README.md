# Regenerate the tour narration

From the repository root, run this command with `uv` and `ffmpeg` installed. Kokoro uses `espeak-ng` as a pronunciation fallback.

```sh
uv run brand/scripts/tour-voice/generate.py
```

The first run downloads the Python dependencies, the Kokoro model, and two American English voices. Kokoro blends `af_heart` and `af_bella` equally for the whole tour. The script renders the 57-second [voice track](../../demo/voice.mp3) and writes matching [caption cues](../../demo/story.js) from each scene's phrases and word timings. Edit `SCENES` in [generate.py](generate.py) to update the spoken copy, then regenerate both files together.

Every line uses the same voice speed. Each entry in `SCENES` sets the start time in seconds and the caption phrases for one line. If a line runs into the next cue, the generator stops. Shorten the line or move the cue, then check the timing against the animation in [motion.js](../../demo/motion.js).
