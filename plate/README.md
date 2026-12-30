# Number plate tools

- `plate_upscale.py` upscales a tiny plate and scores every character by rendering it and comparing pixels.
- `plate_cnn.py` trains a CNN on fake plates made to look like the photo, then reads the real one.

## plate_upscale.py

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

The self-test leaves out compression damage and assumes the corners are exact, so real accuracy is lower than it reports.

## plate_cnn.py

Needs `torch` and a folder of at least three sans-serif font families (`.ttf` or `.otf`).

```bash
python3 plate/plate_cnn.py photo.png --corners 78,45 252,70 252,124 77,97 --format LLNNLL --groups 2,2,2 --font-dir fonts --minutes 14 --out out
```

- The network is trained for one photo: its angle, lighting and plate position. Retrain for a new photo.
- A third of the font families are held out: half to correct the confidence, half to measure accuracy.
- Open `fakes.png` first. If the fake plates do not look like the real one, ignore the reading.
- `--resume` continues from `cnn.pt` in the output folder.

## guess.py

Combines both readings into one ranked list of plates.

```bash
python3 plate/guess.py out/reading.json out/cnn_reading.json
```

## Trusting the output

Readings are leads, not identification. Neither tool can recover detail the pixels do not hold. Compare a reading with the measured accuracy printed beside it.
