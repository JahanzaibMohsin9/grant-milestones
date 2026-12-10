# Demo video

The demo video is generated from [narration.json](narration.json): one scene per line of narration, each with its visual (a page of [../pitch.pdf](../pitch.pdf), a screen of the web app, or a live run's log). The output goes to `out/` (not committed).

```bash
python docs/video/tts.py              # voice-over, out/audio/*.wav (Gemini TTS; GEMINI_API_KEY)
python docs/video/check_audio.py      # transcribes each clip and diffs it against the script
cd docs/video && npm i --no-save puppeteer-core && cd -
just frontend                         # another terminal
node docs/video/capture.mjs           # app screens, out/frames/*.png (installed Chrome or Edge)
python docs/video/terminal.py off-chain/.demo-logs/dao.log dao-run \
  "just -f off-chain/Justfile demo-dao" "preprod · 10 Dec 2026 · every line is a confirmed transaction"
python docs/video/make_video.py       # out/grantmilestones-demo.mp4 (ffmpeg, pypdfium2)
```

The screens show live preprod data, so a later capture shows whatever grants exist then. `TTS_VOICE` picks the voice (default Charon).
