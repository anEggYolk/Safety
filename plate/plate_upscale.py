#!/usr/bin/env python3
"""Upscale a tiny, blurry number plate and estimate what it says.

Two different jobs, kept deliberately separate:

  1. UPSCALE  - undo any fake enlargement, then deconvolve. This only shows
                detail that is really in the pixels.
  2. READ     - analysis by synthesis. Every possible character is rendered,
                blurred and sampled down to the photo's real resolution, then
                scored against the real pixels. The output is a probability for
                each character, NOT a picture of a sharp plate, because at this
                size many different plates look the same.

`--selftest N` makes N fake plates with known text at the same size, blur and
noise as the photo and reports how often READ is right. Look at that number
before believing any reading.

Example:
  python3 plate_upscale.py photo.png --corners 78,45 252,70 252,124 77,97 \\
      --format LLNNLL --groups 2,2,2 --selftest 40 --out out/

Corners are in input-image pixels: top-left, top-right, bottom-right,
bottom-left. Format: L = letter, N = digit, ? = either.
"""
import argparse, json, os, string
from concurrent.futures import ProcessPoolExecutor
from functools import lru_cache
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ALPH = string.ascii_uppercase + string.digits
FONTS = [p for p in (
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "C:/Windows/Fonts/arialbd.ttf", "C:/Windows/Fonts/arial.ttf", "C:/Windows/Fonts/bahnschrift.ttf",
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
    "/System/Library/Fonts/Supplemental/Arial.ttf") if os.path.exists(p)]


# ---------------------------------------------------------------- 1. upscale
def tent(n, scale, off):
    """Matrix that bilinearly enlarges m native samples to n pixels."""
    pos = (np.arange(n) + off) / scale
    m = int(np.floor(pos[-1])) + 2
    return np.clip(1 - np.abs(pos[:, None] - np.arange(m)), 0, None)


def find_scale(img, max_scale=16):
    """Find the integer factor by which a bilinear resize already enlarged img.

    Returns scale and the x/y phase. Keeps the largest factor that still
    reproduces the image almost perfectly.
    """
    g = img.mean(2)

    def fit(a, s):
        res = []
        for off in np.arange(0, s, .5):
            A = tent(a.shape[0], s, off)
            r = a - A @ np.linalg.lstsq(A, a, rcond=1e-6)[0]
            res.append((float(np.sqrt((r ** 2).mean())), off))
        return min(res)
    best = (1, 0., 0.)
    for s in range(2, max_scale + 1):
        (ey, oy), (ex, ox) = fit(g, s), fit(g.T, s)
        if max(ex, ey) < 1.5:
            best = (s, ox, oy)
    return best


def native_pixels(img, s, ox, oy):
    if s == 1:
        return img.copy()
    Ay, Ax = tent(img.shape[0], s, oy), tent(img.shape[1], s, ox)
    py, px = np.linalg.pinv(Ay, rcond=1e-2), np.linalg.pinv(Ax, rcond=1e-2)
    return np.stack([py @ img[..., c] @ px.T for c in range(img.shape[2])], -1)


def deconvolve(nat, zoom=16, sigma=.6, lam=.02, iters=400):
    """Edge-preserving (Huber-TV) deconvolution of native pixels on a finer grid."""
    k = 4                                   # solve at 4x, then lanczos to zoom
    h, w, _ = nat.shape
    y = nat / 255.
    def down(z): return cv2.resize(cv2.GaussianBlur(z, (0, 0), sigma * k), (w, h), interpolation=cv2.INTER_AREA)
    def up(r): return cv2.GaussianBlur(np.repeat(np.repeat(r, k, 0), k, 1), (0, 0), sigma * k) / k ** 2
    x = cv2.resize(y, (w * k, h * k), interpolation=cv2.INTER_CUBIC)
    z, t, step, eps = x.copy(), 1., k ** 2 * .6, .02
    for _ in range(iters):
        dx, dy = np.diff(z, axis=1, append=z[:, -1:]), np.diff(z, axis=0, append=z[-1:])
        n = np.sqrt((dx ** 2 + dy ** 2).sum(2, keepdims=True) + eps ** 2)
        px, py = dx / n, dy / n
        div = np.diff(px, axis=1, prepend=0 * px[:, :1]) + np.diff(py, axis=0, prepend=0 * py[:1])
        new = np.clip(z - step * (up(down(z) - y) - lam / k ** 2 * div), 0, 1)
        t2 = (1 + np.sqrt(1 + 4 * t * t)) / 2
        z, x, t = new + (t - 1) / t2 * (new - x), new, t2
    out = cv2.resize(x, None, fx=zoom / k, fy=zoom / k, interpolation=cv2.INTER_LANCZOS4)
    return np.clip(out * 255, 0, 255).astype(np.uint8)


# ------------------------------------------------------------------- 2. read
@lru_cache(None)
def glyphs(font, gh=12, gw=10, ss=12):
    """36 x gh x gw ink coverage. Cap height fills gh; mean width fills ~gw*.7."""
    f = ImageFont.truetype(font, 200)
    raw = []
    for ch in ALPH:
        im = Image.new("L", (400, 400))
        ImageDraw.Draw(im).text((100, 60), ch, 255, font=f)
        a = np.asarray(im, float) / 255
        xs = np.where(a.max(0) > .5)[0]
        raw.append((a, xs[0], xs[-1] + 1))
    ys = np.where(raw[ALPH.index("H")][0].max(1) > .5)[0]
    y0, y1 = ys[0], ys[-1] + 1
    mean_w = np.mean([b - a for _, a, b in raw])
    half = mean_w / .7 / 2
    out = []
    for a, xa, xb in raw:
        c = (xa + xb) / 2
        M = np.float32([[gw * ss / (2 * half), 0, -(c - half) * gw * ss / (2 * half)],
                        [0, gh * ss / (y1 - y0), -y0 * gh * ss / (y1 - y0)]])
        g = cv2.warpAffine(a, M, (gw * ss, gh * ss), flags=cv2.INTER_AREA)
        out.append(cv2.resize(g, (gw, gh), interpolation=cv2.INTER_AREA))
    return np.clip(np.stack(out), 0, 1)


class Reader:
    """Pixel evidence for one plate. theta (native px):
       cx, cy   centre of the text      pitch  distance between characters
       gap      extra space per group   h      cap height
       wid      glyph width / pitch     slope  dy/dx of the text line
       lsx, lsy log blur sigma          ink    how black the ink is (0..1)
       lnoise   log pixel noise
    """
    NAMES = "cx cy pitch gap h wid slope lsx lsy ink lnoise".split()

    def __init__(self, gray, corners, fmt, groups):
        self.g, self.fmt = gray, fmt
        c = self.c = np.asarray(corners, float)
        H, W = gray.shape
        X, Y = np.meshgrid(np.arange(W), np.arange(H))
        inside = np.ones(gray.shape, bool)
        for a, b in zip(c, np.roll(c, -1, 0)):       # signed distance to each edge
            e = b - a
            inside &= (e[0] * (Y - a[1]) - e[1] * (X - a[0])) / np.hypot(*e) > .55
        self.X, self.Y, self.y = X[inside] * 1., Y[inside] * 1., gray[inside]
        self.mid = c.mean(0)
        self.dark = np.percentile(gray, 2)
        off, k = [], 0                                # group index of each slot
        for i, n in enumerate(groups):
            off += [i] * n
        self.grp = np.array(off) - (len(groups) - 1) / 2
        self.idx = np.arange(len(fmt)) - (len(fmt) - 1) / 2
        self.allow = [np.array([i for i, ch in enumerate(ALPH) if f == "?" or (f == "L") == ch.isalpha()])
                      for f in fmt]            # candidate characters for each slot
        pw = (np.hypot(*(c[1] - c[0])) + np.hypot(*(c[2] - c[3]))) / 2
        ph = (np.hypot(*(c[3] - c[0])) + np.hypot(*(c[2] - c[1]))) / 2
        sl = ((c[1] - c[0])[1] / (c[1] - c[0])[0] + (c[2] - c[3])[1] / (c[2] - c[3])[0]) / 2
        n = len(fmt) + .45 * (len(groups) - 1)
        p = .92 * pw / n
        self.mu = np.array([self.mid[0], self.mid[1] - .06 * ph, p, .45 * p, .66 * ph, .95, sl,
                            np.log(.5), np.log(.5), .85, np.log(13)])
        self.sd = np.array([.7, .5, .06 * p, .15 * p, .08 * ph, .1, .025, .25, .25, .12, .35])

    def templates(self, th, G):
        cx, cy, pitch, gap, h, wid, sl, lsx, lsy, *_ = th
        _, gh, gw = G.shape
        sx, sy = np.exp(lsx), np.exp(lsy)
        u = ((np.arange(gw) + .5) / gw - .5) * pitch * wid / .7
        v = ((np.arange(gh) + .5) / gh - .5) * h
        ctr = self.idx * pitch + self.grp * gap
        T = []
        du, dv = u[1] - u[0], v[1] - v[0]
        for s, c in enumerate(ctr):
            gx = np.exp(-.5 * ((self.X[:, None] - cx - c - u) / sx) ** 2) * du / sx / 2.5066
            yy = self.Y[:, None] - cy - sl * (self.X[:, None] - cx) - v
            gy = np.exp(-.5 * (yy / sy) ** 2) * dv / sy / 2.5066
            g = G[self.allow[s]]
            t = (gy @ g.transpose(1, 0, 2).reshape(gh, -1)).reshape(len(self.y), len(g), gw)
            T.append(np.clip(np.einsum("pkw,pw->kp", t, gx), 0, 1))
        return T

    def chain(self, th, G):
        """Exact forward pass over character strings. Returns log evidence etc."""
        T, ink, sig = self.templates(th, G), th[9], np.exp(th[10])
        B = np.stack([np.ones_like(self.X), (self.X - self.mid[0]) / 8, (self.Y - self.mid[1]) / 3], 1)
        C = sum(t.mean(0) for t in T)
        for _ in range(3):                    # alternate paint shade <-> characters
            w = np.clip(1 - ink * C, .15, 1)
            R = np.diag([1e-4, 4e-3, 4e-3])
            beta = np.linalg.solve(B.T @ (B * w[:, None] ** 2) + R * len(w),
                                   B.T @ (w * (self.y - self.dark * ink * C)))
            bg = B @ beta
            r = self.y - bg
            D = [t * (ink * (self.dark - bg)) for t in T]
            un = [(d @ r - .5 * (d ** 2).sum(1)) / sig ** 2 - np.log(len(d)) for d in D]
            pw = [-(p @ q.T) / sig ** 2 for p, q in zip(D, D[1:])]
            fw = [un[0]]
            for s in range(1, len(T)):
                fw.append(un[s] + lse(fw[-1][:, None] + pw[s - 1], 0))
            bw = [np.zeros(len(T[-1]))]
            for s in range(len(T) - 1, 0, -1):
                bw.insert(0, lse(pw[s - 1] + un[s] + bw[0], 1))
            marg = [softmax(f + b) for f, b in zip(fw, bw)]
            C = sum(m @ t for m, t in zip(marg, T))
        full = np.zeros((len(T), len(ALPH)))
        for f, m, k in zip(full, marg, self.allow):
            f[k] = m
        logz = lse(fw[-1], 0) - .5 * (r ** 2).sum() / sig ** 2 - len(r) * th[10]
        return logz, full, fw, pw, T, bg

    def logpost(self, th, G):
        z = (th - self.mu) / self.sd
        if np.abs(z).max() > 4 or th[9] > 1.05:
            return -np.inf, None
        out = self.chain(th, G)
        return out[0] - .5 * (z ** 2).sum(), out

    def mcmc(self, G, n, seed):
        rng = np.random.default_rng(seed)
        cands = [self.mu + self.sd * rng.normal(size=len(self.mu)) * .7 for _ in range(40)]
        th = max(cands, key=lambda t: self.logpost(t, G)[0])
        lp, out = self.logpost(th, G)
        step, acc, keep, hist = .25, 0, [], []
        for i in range(n):
            burn = i < n // 2
            if burn or len(hist) < 50 or rng.random() < .3:
                prop = th + self.sd * rng.normal(size=len(th)) * step * (rng.random(len(th)) < .5)
            else:                              # differential-evolution move
                a, b = rng.integers(len(hist), size=2)
                prop = th + .6 * (hist[a] - hist[b]) + self.sd * rng.normal(size=len(th)) * .02
            T0 = max(1., 6 * (1 - i / (n * .35)))      # anneal while burning in
            lq, o2 = self.logpost(prop, G)
            ok = np.log(rng.random()) < (lq - lp) / T0
            if ok:
                th, lp, out = prop, lq, o2
            if burn:
                step = np.clip(step * (1.03 if ok else .99), .01, .6)
            if i > n * .4:
                hist.append(th)
            if not burn and i % 10 == 0:
                keep.append((lp, th, out[1], sample(out[2], out[3], self.allow, rng, 20)))
        return keep


def lse(a, ax):
    m = a.max(ax, keepdims=True)
    return np.log(np.exp(a - m).sum(ax)) + np.squeeze(m, ax)


def softmax(a):
    a = np.exp(a - a.max())
    return a / a.sum()


def sample(fw, pw, allow, rng, n):
    """Draw whole strings from the exact chain posterior."""
    out = []
    for _ in range(n):
        k = [rng.choice(len(fw[-1]), p=softmax(fw[-1]))]
        for s in range(len(fw) - 2, -1, -1):
            k.insert(0, rng.choice(len(fw[s]), p=softmax(fw[s] + pw[s][:, k[0]])))
        out.append("".join(ALPH[a[i]] for a, i in zip(allow, k)))
    return out


def _job(a):
    gray, corners, fmt, groups, font, n, seed = a
    return Reader(gray, corners, fmt, groups).mcmc(glyphs(font), n, seed)


def read(gray, corners, fmt, groups, fonts, n=1800, placements=8, seed=0, pool=None):
    """Average the posterior over fonts and over small errors in the hand-picked
    corners (about a third of a real pixel). A character that only wins for one
    exact corner placement is not evidence, and this averages it away."""
    rng = np.random.default_rng(seed)
    corners = np.asarray(corners, float)
    places = [corners + (i > 0) * (rng.normal(size=(4, 2)) * .35 + rng.normal(size=2) * .25)
              for i in range(placements)]
    jobs = [(gray, c, fmt, groups, f, n, seed + 97 * i + j)
            for i, c in enumerate(places) for j, f in enumerate(fonts)]
    runs = list((pool.map if pool else map)(_job, jobs))
    fit = np.array([np.mean([k[0] for k in r]) for r in runs]).reshape(placements, -1)
    # fits are only comparable within one placement (each uses its own pixels);
    # fonts are weighted softly because none is exactly the real typeface
    w = np.concatenate([softmax(q / 2) / placements for q in fit])
    per_run = np.array([np.mean([k[2] for k in r], 0) for r in runs])
    tally = {}
    for wi, r in zip(w, runs):
        strs = [t for k in r for t in k[3]]
        for t in strs:
            tally[t] = tally.get(t, 0) + wi / len(strs)
    i = int(np.argmax(fit[0]))                    # best font at the corners as given
    return dict(marg=np.tensordot(w, per_run, 1), strings=sorted(tally.items(), key=lambda t: -t[1]),
                best=max(runs[i], key=lambda k: k[0])[1], font=fonts[i])


def render(gray, corners, fmt, groups, font, th, text):
    """What `text` would look like through this photo's camera."""
    R = Reader(gray, corners, fmt, groups)
    H, W = gray.shape
    _, _, _, _, _, bg = R.chain(th, glyphs(font))
    B = np.stack([np.ones_like(R.X), R.X, R.Y], 1)
    beta = np.linalg.lstsq(B, bg, rcond=None)[0]
    X, Y = np.meshgrid(np.arange(W), np.arange(H))
    R.X, R.Y, R.y = X.ravel() * 1., Y.ravel() * 1., gray.ravel()
    R.allow = [np.array([ALPH.index(ch)]) for ch in text]
    C = sum(t[0] for t in R.templates(th, glyphs(font))).clip(0, 1) * th[9]
    b = beta[0] + beta[1] * R.X + beta[2] * R.Y
    return (b * (1 - C) + R.dark * C).reshape(H, W), R


# --------------------------------------------------------------- 3. self-test
def _fake(a):
    gray, corners, fmt, groups, fonts, best, true_font, n, seed = a
    rng = np.random.default_rng(seed)
    R0 = Reader(gray, corners, fmt, groups)
    text = "".join(ALPH[rng.choice(k)] for k in R0.allow)
    th = np.array(best)
    th[:9] += R0.sd[:9] * rng.normal(size=9) * .3
    im, _ = render(gray, corners, fmt, groups, true_font, th, text)
    im = im + rng.normal(size=im.shape) * np.exp(th[10])
    c = np.int32(np.round(np.asarray(corners) * 16))
    m = cv2.fillConvexPoly(np.zeros(gray.shape, np.uint8), c, 1, shift=4) > 0
    fake = np.where(m, np.clip(im, 0, 255), gray)
    r = read(fake, corners, fmt, groups, fonts, n, 1, seed)
    return text, r["marg"], r["strings"][0][0]


def selftest(gray, corners, fmt, groups, fonts, base, true_fonts, count, n, pool, seed=1000):
    """Fake plates with known answers at this photo's size, blur and noise.
    Pass --test-font so they are drawn in a typeface the reader does not know,
    because it does not know the real plate's typeface either."""
    jobs = [(gray, corners, fmt, groups, fonts, base["best"], true_fonts[i % len(true_fonts)], n, seed + i)
            for i in range(count)]
    res = list(pool.map(_fake, jobs))
    rank, claim, whole = [], [], 0
    for text, marg, top in res:
        rank.append([int((m > m[ALPH.index(c)]).sum()) for c, m in zip(text, marg)])
        claim.append(marg.max(1))
        whole += top == text
    rank, claim = np.array(rank), np.array(claim)
    sure = claim > .8
    return dict(plates=count, char_top1=float((rank == 0).mean()), char_top3=float((rank < 3).mean()),
                per_slot_top1=[float(x) for x in (rank == 0).mean(0)],
                per_slot_top3=[float(x) for x in (rank < 3).mean(0)],
                whole_plate=whole / count, claimed_confidence=float(claim.mean()),
                right_when_over_80pct_sure=float((rank == 0)[sure].mean()) if sure.any() else None,
                n_over_80pct_sure=int(sure.sum()),
                examples=[(t, top) for t, _, top in res[:12]])


def sheet(path, u8, dec, gray, cor, fmt, groups, r, zoom):
    """Photo vs. what the best guesses would look like through the same camera."""
    x0, y0 = np.maximum(np.floor(cor.min(0)).astype(int) - 2, 0)
    x1, y1 = np.ceil(cor.max(0)).astype(int) + 3
    top = r["strings"][0][0]
    far = next((t for t, _ in r["strings"] if sum(a != b for a, b in zip(t, top)) >= 3), None)
    big = lambda a, m: cv2.resize(a, None, fx=zoom, fy=zoom, interpolation=m)
    panels = [("real pixels", big(u8[y0:y1, x0:x1], cv2.INTER_NEAREST)),
              ("upscaled (lanczos)", big(u8[y0:y1, x0:x1], cv2.INTER_LANCZOS4)),
              ("upscaled (deconvolved)", dec[y0 * zoom:y1 * zoom, x0 * zoom:x1 * zoom]),
              ("photo, grey", big(np.clip(gray, 0, 255).astype(np.uint8)[y0:y1, x0:x1], cv2.INTER_NEAREST))]
    m = cv2.fillConvexPoly(np.zeros(gray.shape, np.uint8), np.int32(np.round(cor * 16)), 1, shift=4) > 0
    for t in [t for t, _ in r["strings"][:1]] + ([far] if far else []):
        im = np.where(m, render(gray, cor, fmt, groups, r["font"], r["best"], t)[0], gray)
        panels.append((f"simulated: {t}", big(np.clip(im, 0, 255).astype(np.uint8)[y0:y1, x0:x1], cv2.INTER_NEAREST)))
    out = []
    for name, p in panels:
        p = cv2.cvtColor(p, cv2.COLOR_GRAY2BGR) if p.ndim == 2 else p
        p = cv2.copyMakeBorder(p, 34, 6, 6, 6, cv2.BORDER_CONSTANT, value=(255, 255, 255))
        out.append(cv2.putText(p, name, (10, 25), cv2.FONT_HERSHEY_SIMPLEX, .7, (0, 0, 0), 2, cv2.LINE_AA))
    while len(out) % 2:
        out.append(np.full_like(out[0], 255))
    cv2.imwrite(path, np.vstack([np.hstack(out[i:i + 2]) for i in range(0, len(out), 2)]))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("image")
    ap.add_argument("--corners", nargs=4, metavar="X,Y", help="plate corners TL TR BR BL; omit to only upscale")
    ap.add_argument("--format", default="??????", help="L letter, N digit, ? either (default ??????)")
    ap.add_argument("--groups", default="", help="character grouping, e.g. 2,2,2")
    ap.add_argument("--font", action="append", help="font(s) used to render guesses")
    ap.add_argument("--test-font", action="append", help="font(s) used to draw self-test plates")
    ap.add_argument("--iters", type=int, default=1800)
    ap.add_argument("--selftest", type=int, default=0, metavar="N")
    ap.add_argument("--zoom", type=int, default=24)
    ap.add_argument("--out", default="out")
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    img = cv2.imread(a.image, cv2.IMREAD_COLOR)
    if img is None:
        ap.error(f"cannot read {a.image}")
    img = img.astype(float)
    s, ox, oy = find_scale(img)
    nat = native_pixels(img, s, ox, oy)
    print(f"input {img.shape[1]}x{img.shape[0]}; already enlarged {s}x -> real pixels {nat.shape[1]}x{nat.shape[0]}")
    u8 = np.clip(nat, 0, 255).astype(np.uint8)
    z = a.zoom
    cv2.imwrite(f"{a.out}/native.png", cv2.resize(u8, None, fx=z, fy=z, interpolation=cv2.INTER_NEAREST))
    cv2.imwrite(f"{a.out}/lanczos.png", cv2.resize(u8, None, fx=z, fy=z, interpolation=cv2.INTER_LANCZOS4))
    dec = deconvolve(nat, z)
    cv2.imwrite(f"{a.out}/deconvolved.png", dec)
    if not a.corners:
        return
    cor = np.array([[float(v) for v in c.split(",")] for c in a.corners])
    cor = (cor + [ox, oy]) / s
    w, h = np.hypot(*(cor[1] - cor[0])), np.hypot(*(cor[3] - cor[0]))
    print(f"plate is {w:.1f} x {h:.1f} real pixels, {w / len(a.format):.1f} px per character")
    groups = [int(g) for g in a.groups.split(",")] if a.groups else [len(a.format)]
    if sum(groups) != len(a.format):
        ap.error("--groups must add up to the length of --format")
    fonts = a.font or FONTS
    if not fonts:
        ap.error("no known fonts found; pass a bold sans font with --font")
    gray = nat[..., 1:].mean(2)                   # red+green: black ink vs yellow
    with ProcessPoolExecutor() as pool:
        r = read(gray, cor, a.format, groups, fonts, a.iters, 8, 0, pool)
        sheet(f"{a.out}/comparison.png", u8, dec, gray, cor, a.format, groups, r, z)
        print("\nper character (probability):")
        for i, m in enumerate(r["marg"]):
            o = np.argsort(-m)[:6]
            print(f"  {i + 1}: " + "  ".join(f"{ALPH[k]} {m[k]:.0%}" for k in o))
        print("whole plate:")
        for t, p in r["strings"][:10]:
            print(f"  {t}  {p:.1%}")
        res = dict(marginals=[{ALPH[k]: round(float(v), 4) for k, v in enumerate(m)} for m in r["marg"]],
                   strings=r["strings"][:50], fit=dict(zip(Reader.NAMES, map(float, r["best"]))),
                   font=r["font"])
        if a.selftest:
            t = selftest(gray, cor, a.format, groups, fonts, r, a.test_font or fonts, a.selftest,
                         1200, pool)
            res["selftest"] = t
            print(f"\nself-test on {t['plates']} fake plates of the same quality:")
            print(f"  character right first guess: {t['char_top1']:.0%}   in top three: {t['char_top3']:.0%}")
            print(f"  whole plate right: {t['whole_plate']:.0%}   (reader claimed {t['claimed_confidence']:.0%} per character)")
            print("  by position: " + "  ".join(f"{i + 1}:{x:.0%}" for i, x in enumerate(t["per_slot_top1"])))
            if t["n_over_80pct_sure"]:
                print(f"  when it claimed over 80% on a character it was right {t['right_when_over_80pct_sure']:.0%} "
                      f"of the time (n={t['n_over_80pct_sure']})")
            print("  truth -> read: " + ", ".join(f"{x}->{y}" for x, y in t["examples"]))
    json.dump(res, open(f"{a.out}/reading.json", "w"), indent=1)


if __name__ == "__main__":
    main()
