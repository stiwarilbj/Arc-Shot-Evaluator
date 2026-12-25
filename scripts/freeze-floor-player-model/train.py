"""Train on the cut-out people. train.py crops.bin small|large start.pt out.pt [epochs] [part]

A part from 0 to 4 keeps a fifth of the photographs aside and reports on them"""

import copy
import hashlib
import json
import math
import os
import sys

import numpy as np
import torch
import torch.nn.functional as F

from net import HEIGHT, WIDTH, Look

crops, size, start, out = sys.argv[1:5]
epochs = int(sys.argv[5]) if len(sys.argv) > 5 else 12
part = int(sys.argv[6]) if len(sys.argv) > 6 else -1
torch.manual_seed(0)
np.random.seed(0)
rng = np.random.default_rng(0)
here = os.path.dirname(os.path.abspath(__file__))
pictures = json.load(open(os.path.join(here, "people.json")))
people = [(name, k, p[0]) for k, (name, group) in enumerate(pictures.items()) for p in group]
X = np.fromfile(crops, np.uint8).reshape(len(people), 3, HEIGHT, WIDTH)
photo = np.array([k for _, k, _ in people])
# h and a wear the two uniforms of a photograph · p plays in an unclear uniform · o is anyone else
team = np.array([{"h": 1, "a": 2}.get(label, 0) for *_, label in people])
player = np.array([label != "o" for *_, label in people], np.float32)
fifth = np.array([int(hashlib.sha1(name.encode()).hexdigest(), 16) % 5 for name, *_ in people])
train, aside = np.where(fifth != part)[0], np.where(fifth == part)[0]
squads = {}
for i in train:
    if team[i]:
        squads.setdefault(photo[i], []).append(i)
squads = [v for v in squads.values() if len(v) > 2]
others = [i for i in train if not (player[i] and team[i]) for _ in range(2)]


def bend(x):
    """Turn, scale, mirror, shift, blur, and hide parts of each picture"""
    n = len(x)
    between = lambda a, b: torch.empty(n).uniform_(a, b)
    scale, angle, side = between(0.85, 1.15), between(-0.12, 0.12), (torch.rand(n) < 0.5).float() * 2 - 1
    grid = torch.zeros(n, 2, 3)
    grid[:, 0, 0] = scale * side * torch.cos(angle)
    grid[:, 0, 1] = -scale * torch.sin(angle) * HEIGHT / WIDTH
    grid[:, 1, 0] = scale * side * torch.sin(angle) * WIDTH / HEIGHT
    grid[:, 1, 1] = scale * torch.cos(angle)
    grid[:, 0, 2], grid[:, 1, 2] = between(-0.12, 0.12), between(-0.1, 0.1)
    x = F.grid_sample(
        x, F.affine_grid(grid, x.shape, align_corners=False), align_corners=False, padding_mode="border"
    )
    soft = torch.rand(n) < 0.3
    if soft.any():
        small = F.interpolate(x[soft], scale_factor=float(np.random.uniform(0.25, 0.6)), mode="area")
        x[soft] = F.interpolate(small, size=(HEIGHT, WIDTH), mode="bilinear", align_corners=False)
    for i in torch.where(torch.rand(n) < 0.3)[0]:
        h, w = int(HEIGHT * np.random.uniform(0.12, 0.35)), int(WIDTH * np.random.uniform(0.2, 0.5))
        top, left = np.random.randint(0, HEIGHT - h + 1), np.random.randint(0, WIDTH - w + 1)
        x[i, :, top : top + h, left : left + w] = torch.rand(3, 1, 1)
    return x


def light(x, group):
    """One change of light and color for a whole photograph, and a little for each person"""
    n, groups = len(x), int(group.max()) + 1

    def between(a, b):
        return (torch.empty(groups).uniform_(a, b)[group] * torch.empty(n).uniform_(0.93, 1.07))[:, None, None, None]

    x = x * between(0.65, 1.35)
    middle = x.mean((1, 2, 3), keepdim=True)
    x = (x - middle) * between(0.75, 1.25) + middle
    gray = x.mean(1, keepdim=True)
    x = (x - gray) * between(0.6, 1.4) + gray
    x = x * (1 + torch.empty(groups, 3, 1, 1).uniform_(-0.12, 0.12)[group])
    for g in range(groups):
        # Swapped channels give uniforms new colors, so none stands for one team
        if torch.rand(1) < 0.45:
            chosen = torch.where(group == g)[0]
            x[chosen] = x[chosen][:, torch.randperm(3)]
    return x.clamp(0, 1)


def batch():
    chosen, group = [], []
    for g in range(6):
        squad = rng.permutation(squads[rng.integers(len(squads))])[:6]
        chosen += list(squad)
        group += [g] * len(squad)
    rest = rng.choice(others, 24)
    return np.array(chosen + list(rest)), torch.tensor(group + list(range(6, 30)))


def rank(score, truth):
    order = np.argsort(score)
    place = np.empty(len(score))
    place[order] = np.arange(1, len(score) + 1)
    n = truth.sum()
    return (place[truth].sum() - n * (n + 1) / 2) / (n * (len(truth) - n))


def report(net):
    with torch.no_grad():
        z = torch.cat([net(torch.from_numpy(X[aside[i : i + 64]]).float() / 255) for i in range(0, len(aside), 64)]).numpy()
    truth = player[aside] == 1
    same, far = [], []
    for a in range(len(aside)):
        for b in range(a + 1, len(aside)):
            i, j = aside[a], aside[b]
            if photo[i] == photo[j] and team[i] and team[j]:
                same.append(team[i] == team[j])
                far.append(((z[a, 1:] - z[b, 1:]) ** 2).sum())
    print(
        f"player rank {rank(z[:, 0], truth):.4f}, players kept {(z[truth, 0] > 0).mean():.3f}, "
        f"others left out {(z[~truth, 0] < 0).mean():.3f}, same uniform rank {rank(-np.array(far), np.array(same)):.4f}"
    )


net = Look(size, start)
steady = copy.deepcopy(net).eval()
line = torch.nn.Parameter(torch.tensor(2.0))
steps = epochs * len(train) // 56
fresh = [p for k, p in net.named_parameters() if not k.startswith("body.") or "classifier" in k] + [line]
known = [p for k, p in net.named_parameters() if k.startswith("body.") and "classifier" not in k]
rates = (5e-4, 3e-3)
optimizer = torch.optim.AdamW([{"params": known}, {"params": fresh}], lr=1e-3, weight_decay=0.03)
for step in range(steps):
    warm = min(1, (step + 1) / 60) * (0.5 + 0.5 * math.cos(math.pi * step / steps))
    for group, rate in zip(optimizer.param_groups, rates):
        group["lr"] = rate * warm
    chosen, group = batch()
    net.train()
    z = net(light(bend(torch.from_numpy(X[chosen]).float() / 255), group))
    loss = F.binary_cross_entropy_with_logits(z[:, 0], torch.from_numpy(player[chosen]) * 0.94 + 0.03)
    # Two people of one photograph should be close in the same uniform and far apart in different ones
    far = ((z[:, None, 1:] - z[None, :, 1:]) ** 2).sum(-1)
    t = torch.from_numpy(team[chosen])
    pair = (group[:, None] == group[None]) & (t[:, None] > 0) & (t[None] > 0) & ~torch.eye(len(t), dtype=torch.bool)
    same = (t[:, None] == t[None])[pair].float()
    share = same.mean().clamp(0.05, 0.95)
    weight = torch.where(same == 1, 0.5 / share, 0.5 / (1 - share))
    loss = loss + 0.5 * (
        F.binary_cross_entropy_with_logits((line - far)[pair], same * 0.94 + 0.03, reduction="none") * weight
    ).mean()
    optimizer.zero_grad()
    loss.backward()
    torch.nn.utils.clip_grad_norm_(net.parameters(), 3)
    optimizer.step()
    keep = min(0.99, (step + 1) / (step + 20))
    with torch.no_grad():
        for a, b in zip(steady.state_dict().values(), net.state_dict().values()):
            a.copy_(a * keep + b * (1 - keep) if a.dtype.is_floating_point else b)
    if (step + 1) % max(1, steps // 4) == 0:
        print(f"{step + 1} of {steps}, loss {loss.item():.3f}", flush=True)
        if len(aside):
            report(steady)
torch.save(steady.state_dict(), out)
