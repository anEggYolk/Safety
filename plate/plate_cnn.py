#!/usr/bin/env python3
"""Read a tiny number plate with a CNN trained for that exact photo.

There is no dataset of plates at this size, blur and angle, so this makes one:
hundreds of thousands of fake plates with known text, drawn at the photo's
position and angle, lit like the photo, then blurred, shrunk, sharpened, given
noise and JPEG-compressed. The CNN learns pixels -> characters from those and
is then shown the real plate.

It is tested on fake plates drawn in fonts it never trained on, and its
confidence is corrected (temperature scaling) on a second held-out font set.
A CNN cannot recover detail the pixels do not hold: the held-out accuracy
printed next to each position is the ceiling on how far to trust the reading.

Example:
  python3 plate_cnn.py photo.png --corners 78,45 252,70 252,124 77,97 \\
      --format LLNNLL --groups 2,2,2 --font-dir fonts/ --out out/
"""
import argparse, glob, json, os, re, time
from concurrent.futures import ProcessPoolExecutor
import cv2
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from PIL import Image, ImageDraw, ImageFont

from plate_upscale import ALPH, FONTS, find_scale, native_pixels

PW, PH = 372, 107                    # NSW standard plate in mm = hi-res canvas
WIN_H, WIN_W = 16, 28                # native pixels the CNN sees
cv2.setNumThreads(1)


# ------------------------------------------------------------ fake plates
def glyph_bank(font):
    f = ImageFont.truetype(font, 100)
    bank = {}
    for ch in ALPH:
        im = Image.new("L", (200, 200))
        ImageDraw.Draw(im).text((50, 30), ch, 255, font=f)
        a = np.asarray(im)
        ys, xs = np.where(a > 127)
        bank[ch] = a[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    return bank


class Faker:
    """Draws fake plates into the photo at (roughly) the real plate's place."""

    def __init__(self, nat, corners, fmt, groups, fonts):
        self.nat, self.c, self.fmt, self.groups = nat.astype(np.float32), np.float32(corners), fmt, groups
        self.allow = [[c for c in ALPH if f == "?" or (f == "L") == c.isalpha()] for f in fmt]
        self.banks = [glyph_bank(f) for f in fonts]
        H, W, _ = nat.shape
        mask = cv2.fillConvexPoly(np.zeros((H, W), np.uint8), np.int32(np.round(self.c)), 1) > 0
        px = nat[mask]
        lum = px.mean(1)
        self.plate_col = px[lum > np.percentile(lum, 60)].mean(0)
        self.dark_col = np.percentile(nat.reshape(-1, 3), 3, axis=0)
        mid = self.c.mean(0)
        self.win = (int(np.clip(round(mid[1] - WIN_H / 2), 0, H - WIN_H)),
                    int(np.clip(round(mid[0] - WIN_W / 2), 0, W - WIN_W)))

    def crop(self, im):
        y, x = self.win
        return im[y:y + WIN_H, x:x + WIN_W]

    def ink(self, text, rng):
        """Ink coverage of a plate, hi-res and head-on."""
        bank = self.banks[rng.integers(len(self.banks))]
        a = np.zeros((PH, PW), np.uint8)
        h = rng.uniform(.56, .74) * PH
        n, ng = len(text), len(self.groups)
        gap = rng.uniform(.25, .75)
        pitch = rng.uniform(.86, .96) * PW / (n + gap * (ng - 1))
        wid = rng.uniform(.62, .88) * pitch
        mean_w = np.mean([g.shape[1] for g in bank.values()])
        y = PH * rng.uniform(.38, .50) - h / 2
        x = PW / 2 - (n + gap * (ng - 1)) * pitch / 2 + rng.normal() * 4
        ends = set(np.cumsum(self.groups)[:-1])
        for i, ch in enumerate(text):
            if i in ends:
                if rng.random() < .3:       # some plates print a dot or dash here
                    cv2.circle(a, (int(x + gap * pitch / 2), int(y + h / 2)), int(rng.uniform(3, 8)), 255, -1)
                x += gap * pitch
            g = bank[ch]
            w = int(np.clip(g.shape[1] / mean_w * wid, 4, pitch * .98))
            g = cv2.resize(g, (w, int(h)), interpolation=cv2.INTER_AREA)
            y0, x0 = max(int(y), 0), int(np.clip(x + (pitch - w) / 2, 0, PW - w))
            g = g[:PH - y0]
            a[y0:y0 + g.shape[0], x0:x0 + w] = np.maximum(a[y0:y0 + g.shape[0], x0:x0 + w], g)
            x += pitch
        t = rng.integers(-1, 3)
        if t:                                # embossed stroke thicker / thinner
            k = np.ones((abs(t) + 1,) * 2, np.uint8)
            a = cv2.dilate(a, k) if t > 0 else cv2.erode(a, k)
        a = a.astype(np.float32) / 255
        if rng.random() < .7:                # small state name along the bottom
            yb = int(PH * rng.uniform(.84, .90))
            x0 = int(PW * rng.uniform(.15, .35))
            a[yb:yb + int(rng.uniform(5, 9)), x0:PW - x0] = rng.uniform(.2, .55)
        return a

    def make(self, rng):
        text = "".join(c[rng.integers(len(c))] for c in self.allow)
        S = 4                                # supersampling of a native pixel
        H, W, _ = self.nat.shape
        c = self.c + rng.normal(size=(4, 2)) * .30 + rng.normal(size=2) * .45
        src = np.float32([[0, 0], [PW, 0], [PW, PH], [0, PH]])
        y0, x0 = self.win
        pad = 5
        dst = np.float32((c - [x0 - pad, y0 - pad] + .5) * S)
        M = cv2.getPerspectiveTransform(src, dst)
        size = ((WIN_W + 2 * pad) * S, (WIN_H + 2 * pad) * S)
        ink = cv2.warpPerspective(self.ink(text, rng), M, size, flags=cv2.INTER_AREA)
        on = cv2.warpPerspective(np.ones((PH, PW), np.float32), M, size)
        # surroundings: the photo itself, scrambled a little so it is no cue
        ys = np.clip(np.arange(y0 - pad, y0 + WIN_H + pad), 0, H - 1)
        xs = np.clip(np.arange(x0 - pad, x0 + WIN_W + pad), 0, W - 1)
        scene = cv2.resize(self.nat[np.ix_(ys, xs)], size, interpolation=cv2.INTER_CUBIC)
        col = self.plate_col * rng.uniform(.88, 1.15) + rng.normal(size=3) * 12
        dark = self.dark_col * rng.uniform(.2, 1.2) + rng.uniform(0, 30)
        gx, gy = np.meshgrid(np.linspace(-1, 1, size[0]), np.linspace(-1, 1, size[1]))
        shade = 1 + rng.normal() * .08 * gx + rng.normal() * .10 * gy
        plate = (col * (1 - ink[..., None]) + dark * ink[..., None]) * shade[..., None]
        im = (scene * (1 - on[..., None]) + plate * on[..., None]).astype(np.float32)
        if rng.random() < .8:                # shadow of the recess above the plate
            t = rng.uniform(.3, 1.3) * S
            cv2.line(im, tuple(int(v) for v in dst[0] + [0, -t / 2]), tuple(int(v) for v in dst[1] + [0, -t / 2]),
                     [float(v) for v in dark], max(1, int(t)))
        sx, sy = rng.uniform(.20, .60, 2)
        im = cv2.GaussianBlur(im, (0, 0), sigmaX=sx * S, sigmaY=sy * S)
        if rng.random() < .3:                # slight motion blur
            L = int(rng.uniform(1, 1.6) * S)
            im = cv2.blur(im, (L, 1)) if rng.random() < .6 else cv2.blur(im, (1, L))
        im = cv2.resize(im, (WIN_W + 2 * pad, WIN_H + 2 * pad), interpolation=cv2.INTER_AREA)
        im = im + rng.normal(size=im.shape[:2] + (1,)) * rng.uniform(1, 11) + rng.normal(size=im.shape) * rng.uniform(0, 7)
        if rng.random() < .9:                # phone cameras oversharpen
            im = im + rng.uniform(.3, 2.2) * (im - cv2.GaussianBlur(im.astype(np.float32), (0, 0), .9))
        g = im.mean(2, keepdims=True)        # saturation, which phones also boost
        im = g + (im - g) * rng.uniform(.9, 1.7)
        if rng.random() < .85:               # JPEG, with the 8x8 grid anywhere
            oy, ox = rng.integers(0, pad + 1, 2)
            j = np.clip(im[oy:, ox:], 0, 255).astype(np.uint8)
            j = cv2.imdecode(cv2.imencode(".jpg", j, [cv2.IMWRITE_JPEG_QUALITY, int(rng.uniform(35, 95))])[1], 1)
            im = im.copy()
            im[oy:, ox:] = j
        im = np.clip(im[pad:pad + WIN_H, pad:pad + WIN_W], 0, 255).astype(np.uint8)
        return im, [ALPH.index(ch) for ch in text]


_F = {}


def _init(args):
    _F.update({k: Faker(*a) for k, a in args.items()})


def _batch(job):
    kind, n, seed = job
    rng = np.random.default_rng(seed)
    d = [_F[kind].make(rng) for _ in range(n)]
    return np.stack([a for a, _ in d]), np.array([b for _, b in d])


def dataset(pool, kind, n, seed, chunk=1000):
    parts = list(pool.map(_batch, [(kind, chunk, (seed, i)) for i in range(n // chunk)]))
    return torch.from_numpy(np.concatenate([p[0] for p in parts])), torch.from_numpy(np.concatenate([p[1] for p in parts]))


# -------------------------------------------------------------------- CNN
class Res(nn.Module):
    def __init__(self, c):
        super().__init__()
        self.f = nn.Sequential(nn.Conv2d(c, c, 3, padding=1, bias=False), nn.BatchNorm2d(c), nn.ReLU(),
                               nn.Conv2d(c, c, 3, padding=1, bias=False), nn.BatchNorm2d(c))

    def forward(self, x):
        return F.relu(x + self.f(x))


class PlateCNN(nn.Module):
    """No early pooling: each character is only ~3 pixels wide."""

    def __init__(self, slots, w=32):
        super().__init__()
        self.slots = slots
        self.body = nn.Sequential(
            nn.Conv2d(5, w, 3, padding=1, bias=False), nn.BatchNorm2d(w), nn.ReLU(), Res(w), Res(w),
            nn.Conv2d(w, 2 * w, 3, stride=2, padding=1, bias=False), nn.BatchNorm2d(2 * w), nn.ReLU(), Res(2 * w), Res(2 * w))
        # squeeze channels before the dense layer: a big un-normalised dense
        # head dies at this learning rate and never leaves chance level
        self.head = nn.Sequential(
            nn.Conv2d(2 * w, 24, 1, bias=False), nn.BatchNorm2d(24), nn.ReLU(), nn.Flatten(), nn.Dropout(.1),
            nn.Linear(24 * (WIN_H // 2) * (WIN_W // 2), slots * len(ALPH)))
        gy, gx = torch.meshgrid(torch.linspace(-1, 1, WIN_H), torch.linspace(-1, 1, WIN_W), indexing="ij")
        self.register_buffer("pos", torch.stack([gx, gy])[None])

    def forward(self, x):
        x = x.permute(0, 3, 1, 2).float().contiguous(memory_format=torch.channels_last)
        x = (x - x.mean((2, 3), keepdim=True)) / (x.std((1, 2, 3), keepdim=True) + 8)
        x = torch.cat([x, self.pos.expand(len(x), -1, -1, -1)], 1)
        return self.head(self.body(x)).view(-1, self.slots, len(ALPH))


def predict(net, x, mask, bs=1000):
    net.eval()
    with torch.no_grad():
        return torch.cat([net(x[i:i + bs]).masked_fill(~mask, -1e4) for i in range(0, len(x), bs)])


def score(logits, y):
    rank = (logits > logits.gather(2, y[..., None])).sum(2)
    p = logits.softmax(2).max(2).values
    return rank, p


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("image")
    ap.add_argument("--corners", nargs=4, required=True, metavar="X,Y")
    ap.add_argument("--format", default="LLNNLL")
    ap.add_argument("--groups", default="2,2,2")
    ap.add_argument("--font-dir", help="folder of .ttf/.otf fonts; a third of the families are held out")
    ap.add_argument("--minutes", type=float, default=8, help="training time")
    ap.add_argument("--resume", action="store_true", help="continue from OUT/cnn.pt")
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--out", default="out")
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    torch.manual_seed(a.seed)
    img = cv2.imread(a.image, cv2.IMREAD_COLOR)
    if img is None:
        ap.error(f"cannot read {a.image}")
    img = img.astype(float)
    s, ox, oy = find_scale(img)
    nat = np.clip(native_pixels(img, s, ox, oy), 0, 255)
    if nat.shape[0] < WIN_H or nat.shape[1] < WIN_W:
        ap.error(f"image must be at least {WIN_W}x{WIN_H} real pixels")
    cor = (np.array([[float(v) for v in c.split(",")] for c in a.corners]) + [ox, oy]) / s
    if np.ptp(cor[:, 0]) > WIN_W or np.ptp(cor[:, 1]) > WIN_H:
        ap.error("plate is larger than the CNN window; shrink the image first (or just read it by eye)")
    groups = [int(g) for g in a.groups.split(",")]
    if sum(groups) != len(a.format):
        ap.error("--groups must add up to the length of --format")
    fonts = sorted(glob.glob(f"{a.font_dir}/*.[to]tf")) if a.font_dir else FONTS
    # split by family, so no weight of a test font is ever seen in training
    fam = {}
    for f in fonts:
        stem = os.path.splitext(os.path.basename(f))[0]
        fam.setdefault(re.split(r"-latin|[-_ ]?(?:Bold|Regular|Medium|SemiBold|bd$)", stem)[0], []).append(f)
    if len(fam) < 3:
        ap.error(f"need at least 3 font families, found {sorted(fam)}: some to train on, one to calibrate, one to test")
    k = max(1, len(fam) // 6)
    order = [sorted(fam)[i] for i in np.random.default_rng(7).permutation(len(fam))]
    split = {n: sum((fam[x] for x in o), []) for n, o in
             (("test", order[:k]), ("cal", order[k:2 * k]), ("train", order[2 * k:]))}
    print({n: [os.path.basename(f) for f in v] for n, v in split.items() if n != "train"}, len(split["train"]), "training fonts")

    args = {n: (nat, cor, a.format, groups, f) for n, f in split.items()}
    fk = Faker(*args["test"])
    mask = torch.tensor([[c in al for c in ALPH] for al in fk.allow])
    net = PlateCNN(len(a.format)).to(memory_format=torch.channels_last)
    cores = os.cpu_count() or 2
    drawers = max(1, cores // 3)             # processes drawing plates while the rest train
    torch.set_num_threads(max(1, cores - drawers))
    if a.resume:
        net.load_state_dict(torch.load(f"{a.out}/cnn.pt", weights_only=True))
    opt = torch.optim.AdamW(net.parameters(), lr=2e-3, weight_decay=.02)
    with ProcessPoolExecutor(drawers, initializer=_init, initargs=(args,)) as pool:
        xt, yt = dataset(pool, "test", 4000, 11)
        xc, yc = dataset(pool, "cal", 4000, 12)
        cv2.imwrite(f"{a.out}/fakes.png", contact(fk.crop(nat), xt[:23].numpy(), yt[:23].numpy()))
        t0, seen, rnd = time.time(), 0, 0
        nextset = lambda r: [pool.submit(_batch, ("train", 1000, (a.seed + 100, a.resume, r, i))) for i in range(10)]
        fut = nextset(0)
        while True:
            parts = [f.result() for f in fut]
            rnd += 1
            fut = nextset(rnd)               # draw the next plates while training on these
            x = torch.from_numpy(np.concatenate([p[0] for p in parts]))
            y = torch.from_numpy(np.concatenate([p[1] for p in parts]))
            net.train()
            tot = 0
            for b in torch.randperm(len(x)).split(256):
                frac = min(1, (time.time() - t0) / (a.minutes * 60))
                for g in opt.param_groups:
                    g["lr"] = 2e-3 * min(1, (seen + 256) / 2e4) * (.5 + .5 * np.cos(np.pi * frac)) + 1e-5
                loss = F.cross_entropy(net(x[b]).masked_fill(~mask, -1e4).flatten(0, 1), y[b].flatten())
                opt.zero_grad(); loss.backward(); opt.step()
                tot += loss.item() * len(b); seen += len(b)
            rank, _ = score(predict(net, xc[:1000], mask), yc[:1000])
            print(f"{time.time() - t0:5.0f}s {seen:8d} plates  loss {tot / len(x):.3f}  unseen-font characters right "
                  f"{(rank == 0).float().mean():.1%}", flush=True)
            torch.save(net.state_dict(), f"{a.out}/cnn.pt")
            if time.time() - t0 > a.minutes * 60:
                break
        for f in fut:
            f.cancel()

    # temperature scaling on the calibration fonts
    lc = predict(net, xc, mask)
    T = min(np.arange(.6, 4, .05), key=lambda t: F.cross_entropy((lc / t).flatten(0, 1), yc.flatten()).item())
    lt = predict(net, xt, mask) / T
    rank, conf = score(lt, yt)
    top1, top3 = (rank == 0).float(), (rank < 3).float()
    whole = (rank == 0).all(1).float().mean().item()
    sure = conf > .8
    print(f"\nheld-out test, {len(yt)} fake plates in unseen fonts (temperature {T:.2f}):")
    print(f"  characters right: {top1.mean():.0%}   in top three: {top3.mean():.0%}   whole plate: {whole:.1%}   "
          f"claimed: {conf.mean():.0%}")
    if sure.any():
        print(f"  when over 80% sure it was right {top1[sure].mean():.0%} of the time")

    # the real plate, averaged over one-third-pixel shifts of the photo
    shifts = [(0, 0)] + [(dx, dy) for dx in (-.33, 0, .33) for dy in (-.33, 0, .33) if dx or dy]
    real = torch.from_numpy(np.stack([fk.crop(np.clip(cv2.warpAffine(nat.astype(np.float32), np.float32([[1, 0, dx], [0, 1, dy]]),
                            nat.shape[1::-1], flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE), 0, 255)).astype(np.uint8)
                            for dx, dy in shifts]))
    P = (predict(net, real, mask) / T).softmax(2)
    p0, p = P[0], P.mean(0)
    print("\nreal plate (probability | how often this position is right in the test):")
    for i in range(len(a.format)):
        o = p[i].argsort(descending=True)[:5]
        print(f"  {i + 1}: " + "  ".join(f"{ALPH[k]} {p[i, k]:.0%}" for k in o) +
              f"   | {top1[:, i].mean():.0%}   (unshifted photo: {ALPH[p0[i].argmax()]} {p0[i].max():.0%})")
    # is the real photo unlike anything it trained on? compare its confidence
    ent = lambda q: -(q * q.clamp_min(1e-9).log()).sum(-1).sum(-1)
    et, er = ent(lt.softmax(2)), ent(p0[None])[0]
    pct = (et < er).float().mean().item()
    print(f"  the CNN finds the real photo harder to read than {pct:.0%} of its fake plates")
    json.dump(dict(marginals=[{ALPH[k]: round(float(v), 4) for k, v in enumerate(r) if v > 5e-4} for r in p],
                   char_top1=top1.mean().item(), char_top3=top3.mean().item(), whole_plate=whole,
                   per_position=top1.mean(0).tolist(), temperature=float(T), plates_trained=seen,
                   harder_than=pct), open(f"{a.out}/cnn_reading.json", "w"), indent=1)
    np.save(f"{a.out}/cnn_probs.npy", p.numpy())


def contact(real, fakes, labels, z=9):
    """Real photo first, then fakes, so you can judge whether they look alike."""
    tiles = []
    for i, im in enumerate([np.clip(real, 0, 255).astype(np.uint8)] + list(fakes)):
        t = cv2.resize(im, None, fx=z, fy=z, interpolation=cv2.INTER_NEAREST)
        t = cv2.copyMakeBorder(t, 24, 4, 4, 4, cv2.BORDER_CONSTANT, value=(255, 255, 255))
        name = "REAL PHOTO" if i == 0 else "fake " + "".join(ALPH[k] for k in labels[i - 1])
        tiles.append(cv2.putText(t, name, (6, 18), cv2.FONT_HERSHEY_SIMPLEX, .55, (0, 0, 200) if i == 0 else (0, 0, 0), 1, cv2.LINE_AA))
    return np.vstack([np.hstack(tiles[i:i + 4]) for i in range(0, len(tiles), 4)])


if __name__ == "__main__":
    main()
