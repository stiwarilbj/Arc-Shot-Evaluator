import { useMemo } from "react";
import { measure, type Alignment } from "./geometry.ts";
import {
  placeLabels,
  playerSpot,
  textWidth,
  type Rect,
} from "./playerLabels.ts";
import { teamPaint } from "./teams.ts";
import type { FloorProject, Point } from "./types.ts";
const colors = {
  orange: "#f27b43",
  ink: "#111719",
  text: "#f8f5ee",
  muted: "#b8bec3",
};
// Tags on the photograph that say where every player stands
export function PlayerTags(p: {
  project: FloorProject;
  alignment: Alignment;
  shownWidth?: number;
  active: (string | null | undefined)[];
  // The landmark dots are on show too
  check: boolean;
  cursor?: Point | null;
}) {
  const {
      width: w,
      height: h,
      contacts,
      measurements,
      units,
      teamColors,
    } = p.project,
    anchors = p.check ? p.project.anchors : null;
  const shown = p.shownWidth || (800 * w) / Math.max(w, h),
    // One screen pixel in picture units · Phones get slightly smaller text
    pixel = w / shown,
    size = Math.max(10, Math.min(12, 8.6 + shown / 250)) * pixel;
  const labels = useMemo(() => {
    const spots = contacts.map((c) => {
      const at = playerSpot({ units }, p.alignment, c),
        name = c.label.length > 12 ? `${c.label.slice(0, 11)}…` : c.label,
        text = at.spot ? at.spot + (at.sure ? "" : "?") : "",
        badgeWidth = textWidth(name, size) + size * 0.9,
        textEnd = badgeWidth + (text ? size * 0.5 + textWidth(text, size) : 0),
        distanceEnd = at.distance
          ? textEnd + size * 0.45 + textWidth(at.distance, size)
          : textEnd;
      const marker: Rect = {
        x: c.image.x * w - 6 * pixel,
        y: c.image.y * h - 6 * pixel,
        w: 12 * pixel,
        h: 12 * pixel,
      };
      return {
        id: c.id,
        team: c.team,
        paint: teamPaint(c.team, teamColors),
        at,
        name,
        text,
        badgeWidth,
        textEnd,
        marker,
        body: c.box
          ? {
              x: c.box[0] * w,
              y: c.box[1] * h,
              w: (c.box[2] - c.box[0]) * w,
              h: (c.box[3] - c.box[1]) * h,
            }
          : marker,
        w: text ? distanceEnd + size * 0.5 : badgeWidth,
        h: size * 1.6,
      };
    });
    // Foot markers and written distances stay readable
    const unit = Math.max(w, h) / 800;
    const written = measurements.map((m) => {
      const [a, b] = [m.a, m.b].map(
          (v) => contacts.find((c) => c.id === v.contactId)?.image ?? v.image,
        ),
        result = measure(p.project, p.alignment, m.a, m.b),
        half = (result.value === undefined ? 30 : 26) * unit;
      return {
        x: ((a.x + b.x) / 2) * w - half,
        y: ((a.y + b.y) / 2) * h - 8 * unit,
        w: half * 2,
        h: 16 * unit,
        weight: 100,
      };
    });
    const dots = (anchors ?? []).map((a) => ({
      x: a.image.x * w - 5 * unit,
      y: a.image.y * h - 12 * unit,
      w: 24 * unit,
      h: 17 * unit,
      weight: 5,
    }));
    const placed = placeLabels(spots, { w, h }, 6 * pixel, [
      ...spots.map((s) => ({ ...s.marker, weight: 60 })),
      ...written,
      ...dots,
    ]);
    return spots.map((s) => ({ ...s, rect: placed.get(s.id)! }));
  }, [contacts, measurements, anchors, units, teamColors, p.alignment, w, h, pixel, size]);
  const aim = p.cursor ? { x: p.cursor.x * w, y: p.cursor.y * h } : null;
  const isActive = (id: string) => p.active.includes(id);
  // The chosen player's label comes last, on top of its neighbours
  const drawn = [...labels].sort(
    (a, b) => Number(isActive(a.id)) - Number(isActive(b.id)),
  );
  return (
    <g data-player-labels pointerEvents="none" fontFamily="Arial,sans-serif">
      {/* Every stem runs behind the tags, from a tag to the head, or up to the feet */}
      {drawn.map(({ id, body, rect, paint }) => {
        const middle = body.x + body.w / 2,
          below = rect.y > body.y + body.h / 2,
          x = Math.max(
            rect.x + size * 0.4,
            Math.min(rect.x + rect.w - size * 0.4, middle),
          ),
          y = below ? rect.y : rect.y + rect.h,
          end = below ? body.y + body.h : body.y;
        return Math.hypot(middle - x, end - y) > 3 * pixel ? (
          <line
            key={id}
            x1={x}
            y1={y}
            x2={middle}
            y2={end}
            stroke={isActive(id) ? colors.orange : (paint ?? colors.text)}
            strokeWidth={(isActive(id) ? 1.8 : 1.2) * pixel}
            strokeOpacity={0.85}
          />
        ) : null;
      })}
      {drawn.map((label) => {
        const { id, team, paint, at, name, text, badgeWidth, textEnd, rect } =
            label,
          active = isActive(id),
          baseline = rect.y + rect.h / 2 + size * 0.36,
          under =
            !!aim &&
            aim.x >= rect.x &&
            aim.x <= rect.x + rect.w &&
            aim.y >= rect.y &&
            aim.y <= rect.y + rect.h;
        return (
          <g
            key={id}
            data-player-label={id}
            data-sure={at.sure}
            data-team={team}
            // Pointing at the floor behind a tag makes the tag see-through
            opacity={under ? 0.2 : 1}
          >
            <rect
              x={rect.x}
              y={rect.y}
              width={rect.w}
              height={rect.h}
              rx={rect.h * 0.28}
              fill={colors.ink}
              fillOpacity={0.9}
              stroke={
                active
                  ? colors.orange
                  : text && !at.sure
                    ? (paint ?? colors.muted)
                    : "none"
              }
              strokeWidth={(active ? 1.8 : 1) * pixel}
              strokeDasharray={
                active || at.sure ? undefined : `${3 * pixel} ${2 * pixel}`
              }
            />
            <rect
              x={rect.x}
              y={rect.y}
              width={badgeWidth}
              height={rect.h}
              rx={rect.h * 0.28}
              fill={
                paint ?? (at.sure && !team ? colors.orange : colors.muted)
              }
            />
            <text
              x={rect.x + badgeWidth / 2}
              y={baseline}
              fontSize={size}
              fontWeight="700"
              textAnchor="middle"
              fill={colors.ink}
            >
              {name}
            </text>
            {text ? (
              <text
                x={rect.x + badgeWidth + size * 0.5}
                y={baseline}
                fontSize={size}
                fontWeight="700"
                fill={at.sure ? colors.text : colors.muted}
              >
                {text}
              </text>
            ) : null}
            {at.distance ? (
              <text
                x={rect.x + textEnd + size * 0.45}
                y={baseline}
                fontSize={size}
                fill={colors.muted}
              >
                {at.distance}
              </text>
            ) : null}
          </g>
        );
      })}
    </g>
  );
}
