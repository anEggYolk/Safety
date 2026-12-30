# plate_upscale

Upscales a tiny number plate and gives a probability for each character.

```bash
pip install -r plate/requirements.txt
```

```bash
python3 plate/plate_upscale.py photo.png --corners 78,45 252,70 252,124 77,97 --format LLNNLL --groups 2,2,2 --selftest 20 --out out
```

- `--corners`: plate corners in image pixels, in order top-left, top-right, bottom-right, bottom-left. Leave it out to only upscale.
- `--format`: `L` letter, `N` digit, `?` either. A wrong format gives a confident wrong answer.
- `--selftest N`: reads N fake plates with known text at the photo's size, blur and noise. Check this accuracy before believing a reading.
- `--test-font`: draws the fake plates in a font the reader does not use, which is a fairer test.

Outputs in `--out`: `native.png`, `lanczos.png`, `deconvolved.png`, `comparison.png`, `reading.json`.

Readings are leads, not identification. The self-test leaves out compression damage and assumes the corners are exact, so real accuracy is lower than it reports. Below about 8 real pixels per character, expect wrong characters.
