"""A compact court network · 13 maps at a quarter of the picture size

Floor, nine kinds of painted line, court x and y in feet, and how sure x and y are
"""

import torch
import torch.nn as nn
import torch.nn.functional as F
import timm

LINES = [
    "baseline",
    "sideline",
    "half",
    "laneside",
    "ft",
    "three",
    "ftcircle",
    "restricted",
    "center",
]
NL = len(LINES)
OUT = 1 + NL + 3  # floor, lines, x, y, log-scale


def cbr(i, o, k=3, d=1):
    return nn.Sequential(
        nn.Conv2d(i, o, k, padding=d * (k // 2), dilation=d, bias=False),
        nn.BatchNorm2d(o),
        nn.ReLU(inplace=True),
    )


class Res(nn.Module):
    def __init__(s, w, d=1):
        super().__init__()
        s.a = cbr(w, w, 3, d)
        s.b = nn.Sequential(nn.Conv2d(w, w, 3, padding=1, bias=False), nn.BatchNorm2d(w))

    def forward(s, x):
        return F.relu(x + s.b(s.a(x)))


class Net(nn.Module):
    def __init__(s, weights=None, w=(48, 72, 96, 128)):
        super().__init__()
        s.enc = timm.create_model(
            "regnetx_004", pretrained=False, features_only=True, out_indices=(1, 2, 3, 4)
        )
        if weights:
            sd = torch.load(weights, map_location="cpu", weights_only=True)
            r = s.enc.load_state_dict(sd, strict=False)
            assert not r.missing_keys, r.missing_keys[:5]
        c = s.enc.feature_info.channels()
        s.l = nn.ModuleList([nn.Conv2d(x, k, 1) for x, k in zip(c, w)])
        s.ctx = nn.Sequential(Res(w[3], 1), Res(w[3], 2), Res(w[3], 1))
        s.pool = nn.Conv2d(w[3], w[3], 1)
        s.red = nn.ModuleList([nn.Conv2d(w[i + 1], w[i], 1) for i in range(3)])
        s.up = nn.ModuleList([Res(w[0]), Res(w[1]), Res(w[2])])
        s.out = nn.Sequential(cbr(w[0], 64), nn.Conv2d(64, OUT, 1))

    def forward(s, x):
        f = [l(a) for l, a in zip(s.l, s.enc(x))]
        y = s.ctx(f[3])
        y = y + s.pool(y.mean((2, 3), keepdim=True))
        for i in (2, 1, 0):
            y = s.up[i](
                F.interpolate(s.red[i](y), scale_factor=2.0, mode="bilinear", align_corners=False)
                + f[i]
            )
        return s.out(y)
