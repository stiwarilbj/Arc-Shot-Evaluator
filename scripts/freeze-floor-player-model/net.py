"""One person's picture in, how much they look like a player and sixteen numbers about their uniform out."""

import timm
import torch
import torch.nn as nn
import torch.nn.functional as F

WIDTH, HEIGHT, KIT = 96, 160, 16
# Backbone, the two middle layers that show uniforms, and their channels
SIZES = {
    "large": ("mobilenetv3_large_100", (2, 4), (40, 112)),
    "small": ("mobilenetv3_small_100", (1, 3), (24, 48)),
}


class Look(nn.Module):
    def __init__(self, size, weights=None):
        super().__init__()
        name, self.layers, (fine, coarse) = SIZES[size]
        self.body = timm.create_model(name, num_classes=1000)
        if weights:
            self.body.load_state_dict(torch.load(weights, weights_only=True))
        self.body.reset_classifier(1)
        # Uniforms are told apart from the picture itself and two middle layers
        self.where = nn.Conv2d(fine + coarse, 1, 1)
        nn.init.zeros_(self.where.weight)
        nn.init.zeros_(self.where.bias)
        self.norm = nn.BatchNorm1d(3 + fine + coarse)
        self.kit = nn.Sequential(nn.Linear(3 + fine + coarse, 64), nn.Hardswish(), nn.Linear(64, KIT))
        self.register_buffer("mean", torch.tensor([0.485, 0.456, 0.406])[None, :, None, None])
        self.register_buffer("std", torch.tensor([0.229, 0.224, 0.225])[None, :, None, None])

    def forward(self, x):
        x = (x - self.mean) / self.std
        z = self.body.bn1(self.body.conv_stem(x))
        layers = []
        for block in self.body.blocks:
            z = block(z)
            layers.append(z)
        player = self.body.forward_head(z)
        fine, coarse = (layers[k] for k in self.layers)
        middle = torch.cat([fine, F.interpolate(coarse, size=fine.shape[2:], mode="nearest")], 1)
        share = self.where(middle).flatten(1).softmax(1)[:, None]
        seen = (torch.cat([F.avg_pool2d(x, 8), middle], 1).flatten(2) * share).sum(2)
        return torch.cat([player, self.kit(self.norm(seen))], 1)


class Both(nn.Module):
    """The large network is better at finding players, the small one at comparing uniforms"""

    def __init__(self):
        super().__init__()
        self.large, self.small = Look("large"), Look("small")

    def forward(self, x):
        large, small = self.large(x), self.small(x)
        return torch.cat([(2 * large[:, :1] + small[:, :1]) / 3, small[:, 1:]], 1)
