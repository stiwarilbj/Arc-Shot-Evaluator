"""Court plans in feet · x from the middle of the lane, y from the baseline"""

import math

M = 3.280839895
C = {
    "nba": dict(W=50, L=94, lane=16, laneB=16, ft=19, R=23.75, cx=22, by=5.25, ra=4, cr=6),
    "ncaa": dict(W=50, L=94, lane=12, laneB=12, ft=19, R=22.146, cx=21.654, by=5.25, ra=4, cr=6),
    "ncaa08": dict(W=50, L=94, lane=12, laneB=12, ft=19, R=20.75, cx=20.75, by=5.25, ra=3, cr=6),
    "hs": dict(W=50, L=84, lane=12, laneB=12, ft=19, R=19.75, cx=19.75, by=5.25, ra=0, cr=6),
    "fiba": dict(
        W=15 * M,
        L=28 * M,
        lane=4.9 * M,
        laneB=4.9 * M,
        ft=5.8 * M,
        R=6.75 * M,
        cx=6.6 * M,
        by=1.575 * M,
        ra=1.25 * M,
        cr=1.8 * M,
    ),
    "fiba04": dict(
        W=15 * M,
        L=28 * M,
        lane=3.6 * M,
        laneB=6.0 * M,
        ft=5.8 * M,
        R=6.25 * M,
        cx=6.25 * M,
        by=1.575 * M,
        ra=0,
        cr=1.8 * M,
    ),
}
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


def prims(c):
    """list of (class, kind, params): seg=(x0,y0,x1,y1), arc=(cx,cy,r,a0,a1)"""
    w = c["W"] / 2
    h = c["L"] / 2
    out = [("baseline", "seg", (-w, 0, w, 0)), ("half", "seg", (-w, h, w, h))]
    for s in (-1, 1):
        out.append(("sideline", "seg", (s * w, 0, s * w, h)))
        out.append(("laneside", "seg", (s * c["laneB"] / 2, 0, s * c["lane"] / 2, c["ft"])))
        ay = c["by"] + math.sqrt(max(0, c["R"] ** 2 - c["cx"] ** 2))
        out.append(("three", "seg", (s * c["cx"], 0, s * c["cx"], ay)))
    out.append(("ft", "seg", (-c["lane"] / 2, c["ft"], c["lane"] / 2, c["ft"])))
    a = math.acos(min(1, c["cx"] / c["R"]))
    out.append(("three", "arc", (0, c["by"], c["R"], a, math.pi - a)))
    out.append(("ftcircle", "arc", (0, c["ft"], c["cr"], 0, 2 * math.pi)))
    if c["ra"]:
        out.append(("restricted", "arc", (0, c["by"], c["ra"], 0, math.pi)))
    out.append(("center", "arc", (0, h, c["cr"], -math.pi, 0)))
    return out
