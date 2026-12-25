"""Train the court network on drawn courts, then on drawn and real ones together

train.py out=weights/first.pt steps=1500
train.py out=weights/second.pt steps=2800 until=1500 init=weights/first.pt real=.35 lr=1.2e-3

steps sets how the learning rate falls · until ends the run sooner
"""

import sys
import os
import pickle
import cv2
import glob
import time
import math
import random
import numpy as np
import torch
import torch.nn.functional as F
import copy
import threading
import queue

from net import Net, NL

a = dict(x.split("=") for x in sys.argv[1:])
steps = int(a["steps"])
until = int(a.get("until", steps))
bs = int(a.get("bs", 16))
lr = float(a.get("lr", 1.5e-3))
out = a["out"]
init = a.get("init")
realp = float(a.get("real", 0))
th = int(a.get("threads", 4))
torch.set_num_threads(th)
torch.manual_seed(int(a.get("seed", 0)))
random.seed(int(a.get("seed", 0)))
net = Net("weights/regnetx.pt")
if init:
    net.load_state_dict(torch.load(init, weights_only=True))
net = net.to(memory_format=torch.channels_last)
ema = copy.deepcopy(net).eval()
[p.requires_grad_(False) for p in ema.parameters()]
dec = [p for n, p in net.named_parameters() if p.ndim > 1]
nod = [p for n, p in net.named_parameters() if p.ndim <= 1]
opt = torch.optim.AdamW(
    [dict(params=dec, weight_decay=0.02), dict(params=nod, weight_decay=0)], lr=lr
)
sch = (
    lambda i: min(1, (i + 1) / min(200, steps * 0.1))
    * (0.5 + 0.5 * math.cos(math.pi * min(1, i / steps)))
    * 0.98
    + 0.02
)
shards = sorted(
    int(f[5:-4]) for f in glob.glob("syn/j*.pkl") if os.path.exists(f"syn/c{f[5:-4]}.npy")
)

D = {
    k: [pickle.load(open(f"syn/j{k}.pkl", "rb"))] + [np.load(f"syn/{t}{k}.npy") for t in "lc"]
    for k in shards
}
dj = lambda b: cv2.imdecode(b, 1)
land = [k for k in shards if k % 5 != 4]
port = [k for k in shards if k % 5 == 4]
val = (land[-1], slice(-96, None)) if land else None


def syn(n, por):
    ks = port if por and port else land
    X = []
    L = []
    C = []
    for _ in range(n):
        k = random.choice(ks)
        m = len(D[k][0]) - (96 if val and k == val[0] else 0)
        i = random.randrange(m)
        x, l, c = [d[i] for d in D[k]]
        x = dj(x)
        if random.random() < 0.5:
            x = x[:, ::-1]
            l = l[:, :, ::-1]
            c = c[:, :, ::-1] * np.array([-1, 1], np.float16)[:, None, None]
        X.append(np.ascontiguousarray(x))
        L.append(np.ascontiguousarray(l))
        C.append(np.ascontiguousarray(c))
    return np.stack(X), np.stack(L), np.stack(C)


if realp:
    import real

    real.load()


def batch():
    por = random.random() < 0.2
    nr = sum(random.random() < realp for _ in range(bs)) if realp else 0
    parts = []
    if bs - nr:
        parts.append(syn(bs - nr, por))
    if nr:
        parts.append(real.batch(nr, por))
    X, L, C = [np.concatenate(q) for q in zip(*parts)]
    x = torch.from_numpy(X[..., ::-1].copy()).permute(0, 3, 1, 2).float().div_(255)
    l = torch.from_numpy(L).float().div_(255)
    c = torch.from_numpy(C).float()
    if random.random() < 0.6:  # scale / crop / shift
        B, _, H, W = x.shape
        s = torch.empty(B).uniform_(0.62, 1.25)
        tx = torch.empty(B).uniform_(-1, 1) * (1 - s).abs() * 0.9
        ty = torch.empty(B).uniform_(-1, 1) * (1 - s).abs() * 0.9
        T = torch.zeros(B, 2, 3)
        T[:, 0, 0] = s
        T[:, 1, 1] = s
        T[:, 0, 2] = tx
        T[:, 1, 2] = ty
        x = F.grid_sample(
            x,
            F.affine_grid(T, x.shape, align_corners=False),
            align_corners=False,
            padding_mode="zeros",
        )
        g = F.affine_grid(T, l.shape, align_corners=False)
        inb = ((g.abs() <= 1).all(-1)).float()[:, None]
        l = F.grid_sample(l, g, align_corners=False, padding_mode="zeros")
        c = F.grid_sample(c, g, mode="nearest", align_corners=False)
        l[:, -2:] *= inb
    return x.contiguous(memory_format=torch.channels_last), l, c


def loss(y, l, c):
    y = y.float()
    fl = (
        F.binary_cross_entropy_with_logits(y[:, 0], l[:, 0], reduction="none")
        * (2 * l[:, -1] - 1).abs()
    ).mean()
    t = l[:, 1 : 1 + NL]
    w = (1 + 9 * t) * (0.35 + 0.65 * l[:, -1:])
    p = y[:, 1 : 1 + NL].sigmoid()
    foc = (p - t).abs() ** 1.5
    li = (
        (
            F.binary_cross_entropy_with_logits(y[:, 1 : 1 + NL], t, reduction="none")
            * w
            * (foc + 0.05)
        )
        .sum((1, 2, 3))
        .mean()
        / (y.shape[-1] * y.shape[-2])
        * 2
    )
    s = y[:, -1].clamp(-5, 2)
    m = l[:, -2]
    e = (y[:, -3:-1] - c).abs().sum(1)
    co = ((e * torch.exp(-s) + 2 * s) * m).sum() / m.sum().clamp(min=1)
    return (
        fl + 3 * li + 0.35 * co,
        fl.item(),
        li.item(),
        ((e * m).sum() / m.sum().clamp(min=1)).item() * 25,
    )


if val:
    k = val[0]
    vx = (
        torch.from_numpy(np.stack([dj(b) for b in D[k][0][val[1]]])[..., ::-1].copy())
        .permute(0, 3, 1, 2)
        .float()
        / 255
    )
    vl = torch.from_numpy(np.array(D[k][1][val[1]])).float() / 255
    vc = torch.from_numpy(np.array(D[k][2][val[1]])).float()
q = queue.Queue(6)


def feed():
    while True:
        q.put(batch())


threading.Thread(target=feed, daemon=True).start()
t0 = time.time()
R = []
for i in range(until):
    for g in opt.param_groups:
        g["lr"] = lr * sch(i)
    x, l, c = q.get()
    with torch.autocast("cpu", torch.bfloat16):
        y = net(x)
    L, *r = loss(y, l, c)
    opt.zero_grad(set_to_none=True)
    L.backward()
    torch.nn.utils.clip_grad_norm_(net.parameters(), 2.0)
    opt.step()
    R.append([L.item(), *r])
    d = min(0.998, (i + 1) / (i + 20))
    with torch.no_grad():
        for p, e in zip(net.state_dict().values(), ema.state_dict().values()):
            if e.dtype.is_floating_point:
                e.mul_(d).add_(p, alpha=1 - d)
            else:
                e.copy_(p)
    if (i + 1) % 100 == 0 or i + 1 == until:
        print(
            i + 1,
            f"{(time.time()-t0)/(i+1)*steps/60:.0f}min tot",
            np.round(np.mean(R[-100:], 0), 4),
            flush=True,
        )
        if (i + 1) % 500 == 0 or i + 1 == until:
            with torch.no_grad(), torch.autocast("cpu", torch.bfloat16):
                print(
                    "  val",
                    np.round(
                        np.mean(
                            [
                                [
                                    v if isinstance(v, float) else v.item()
                                    for v in loss(
                                        ema(
                                            vx[j : j + 32].contiguous(
                                                memory_format=torch.channels_last
                                            )
                                        ),
                                        vl[j : j + 32],
                                        vc[j : j + 32],
                                    )
                                ]
                                for j in range(0, 96, 32)
                            ],
                            0,
                        ),
                        4,
                    ),
                    flush=True,
                )
            torch.save(ema.state_dict(), out)
