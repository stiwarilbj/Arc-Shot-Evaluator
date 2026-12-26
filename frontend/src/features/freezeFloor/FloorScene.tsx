import { forwardRef, type PointerEvent, type KeyboardEvent } from "react";
import {
  courtLines,
  regionPolygons,
  project,
  measure,
  measurementPointSupport,
  anchorLabel,
  type Alignment,
} from "./geometry.ts";
import { COURTS } from "./courts.ts";
import { PlayerTags } from "./PlayerTags";
import { teamPaint } from "./teams.ts";
import { TEAM_NAMES } from "./teamList.ts";
import type { FloorProject, Point } from "./types.ts";
export type SceneProps = {
  project: FloorProject;
  alignment: Alignment;
  imageUrl: string;
  view: "photo" | "court";
  check: boolean;
  measurementCoverage?: boolean;
  // Names where each player stands, on the photograph only
  playerLabels?: boolean;
  // How many pixels the photograph is shown at, so that labels stay readable
  shownWidth?: number;
  selected?: string | null;
  hovered?: string | null;
  cursor?: Point | null;
  pending?: Point | null;
  highlightedMeasurement?: string | null;
  editing?: boolean;
  // The paused video itself shows through until the still has decoded
  overVideo?: boolean;
  onPointerDown?: (e: PointerEvent<SVGSVGElement>) => void;
  onPointerMove?: (e: PointerEvent<SVGSVGElement>) => void;
  onPointerUp?: (e: PointerEvent<SVGSVGElement>) => void;
  onPointerCancel?: () => void;
  onPointerLeave?: () => void;
  onKeyDown?: (e: KeyboardEvent<SVGSVGElement>) => void;
};
const colors = {
  orange: "#f27b43",
  line: "#b3bdbe",
  muted: "#b8bec3",
  blue: "#8dcbeb",
  ankle: "#57d7e8",
  ink: "#111719",
};
export const FloorScene = forwardRef<SVGSVGElement, SceneProps>(
  function FloorScene(p, ref) {
    const photo = p.view === "photo",
      w = photo ? p.project.width : 54,
      h = photo ? p.project.height : 51,
      unit = photo ? Math.max(w, h) / 800 : 0.12;
    const mapped = (v: Point): Point | null => {
      if (!photo) return { x: v.x + 2, y: v.y + 2 };
      const q = p.alignment.h ? project(p.alignment.h, v) : null;
      return q ? { x: q.x * w, y: q.y * h } : null;
    };
    const fromImage = (v: Point): Point | null =>
      photo
        ? { x: v.x * w, y: v.y * h }
        : p.alignment.inverse
          ? mapped(project(p.alignment.inverse, v) ?? { x: -999, y: -999 })
          : null;
    const points = (v: Point[], floor = true) =>
      v
        .map((q) => (floor ? mapped(q) : fromImage(q)))
        .filter((q): q is Point => !!q)
        .map((q) => `${q.x.toFixed(3)},${q.y.toFixed(3)}`)
        .join(" ");
    const type = p.project.court ?? "nba",
      hoop = COURTS[type].basket,
      regions = regionPolygons(type),
      r = 3.3 * unit;
    const coverageVertices = p.alignment.hull.map(mapped);
    const coverage =
      p.measurementCoverage &&
      p.alignment.h &&
      p.alignment.inverse &&
      coverageVertices.length >= 3 &&
      coverageVertices.every((v) => v !== null)
        ? coverageVertices
            .map((v) => `${v!.x.toFixed(3)},${v!.y.toFixed(3)}`)
            .join(" ")
        : null;
    return (
      <svg
        ref={ref}
        xmlns="http://www.w3.org/2000/svg"
        viewBox={`0 0 ${w} ${h}`}
        role="img"
        aria-label={
          photo
            ? "Basketball photograph with editable floor contacts and landmarks"
            : `${COURTS[p.project.court ?? "nba"].short} half-court with projected floor contacts`
        }
        tabIndex={p.editing ? 0 : undefined}
        onPointerDown={p.onPointerDown}
        onPointerMove={p.onPointerMove}
        onPointerUp={p.onPointerUp}
        onPointerCancel={p.onPointerCancel}
        onPointerLeave={p.onPointerLeave}
        onKeyDown={p.onKeyDown}
        style={{
          touchAction: p.editing ? "none" : undefined,
          display: "block",
          width: "100%",
          height: "100%",
          overflow: "hidden",
        }}
      >
        <defs>
          <clipPath id={`ff-clip-${p.view}`}>
            <rect width={w} height={h} />
          </clipPath>
        </defs>
        <g clipPath={`url(#ff-clip-${p.view})`}>
          {photo && p.overVideo ? null : (
            <rect width={w} height={h} fill={colors.ink} />
          )}
          {photo && p.imageUrl ? (
            <image
              href={p.imageUrl}
              width={w}
              height={h}
              preserveAspectRatio="none"
            />
          ) : null}
          {coverage ? (
            <g
              data-measurement-coverage
              aria-label="Measurement coverage boundary"
              pointerEvents="none"
              strokeLinejoin="round"
              strokeDasharray={`${5 * unit} ${4 * unit}`}
              fill="none"
            >
              <title>Floor region supported by accepted landmarks</title>
              <polygon
                points={coverage}
                stroke={colors.ink}
                strokeWidth={3.5 * unit}
              />
              <polygon
                points={coverage}
                stroke={colors.blue}
                strokeWidth={1.8 * unit}
              />
            </g>
          ) : null}
          {!photo || p.alignment.h ? (
            <g strokeLinejoin="round">
              {p.project.regions.paint ? (
                <polygon
                  points={points(regions.paint)}
                  fill={colors.orange}
                  fillOpacity=".2"
                />
              ) : null}
              {p.project.regions.corners
                ? regions.corners.map((r, i) => (
                    <polygon
                      key={i}
                      points={points(r)}
                      fill={colors.blue}
                      fillOpacity=".22"
                    />
                  ))
                : null}
              {p.project.regions.restricted && regions.restricted.length ? (
                <polygon
                  points={points(regions.restricted)}
                  fill={colors.orange}
                  fillOpacity=".3"
                />
              ) : null}
              {!photo || p.check
                ? courtLines(type).map((line, i) => (
                    <polyline
                      key={i}
                      points={points(line)}
                      fill="none"
                      stroke={photo ? "#67e9c0" : colors.line}
                      strokeWidth={photo ? 1.1 * unit : 0.1}
                      strokeOpacity={photo ? 0.9 : 0.75}
                    />
                  ))
                : null}
              {!photo ? (
                <>
                  <path d="M24 6H30" stroke={colors.line} strokeWidth=".2" />
                  <circle
                    cx="27"
                    cy={2 + hoop}
                    r=".75"
                    fill="none"
                    stroke={colors.orange}
                    strokeWidth=".15"
                  />
                </>
              ) : null}
            </g>
          ) : null}
          {p.project.measurements.map((m) => {
            const highlighted = m.id === p.highlightedMeasurement;
            const a =
                p.project.contacts.find((c) => c.id === m.a.contactId)?.image ??
                m.a.image,
              b =
                p.project.contacts.find((c) => c.id === m.b.contactId)?.image ??
                m.b.image;
            const x = fromImage(a),
              y = fromImage(b),
              result = measure(p.project, p.alignment, m.a, m.b);
            const endpointSupport = [m.a, m.b].map((v) =>
              measurementPointSupport(p.project, p.alignment, v),
            );
            const outside = endpointSupport.includes("outside"),
              limited = endpointSupport.includes("limited");
            if (!x || !y) return null;
            const label =
              outside
                ? "Outside"
                : limited
                  ? "Limited"
                  : result.value !== undefined
                  ? `≈ ${result.value.toFixed(1)} ${p.project.units}`
                  : "Uncertain";
            return (
              <g
                key={m.id}
                data-measurement={m.id}
                data-highlighted={highlighted}
                pointerEvents="none"
              >
                <title>
                  {outside
                    ? "Outside supported region"
                    : limited
                      ? "Sensitivity perturbations extend beyond the accepted landmark area"
                      : result.reason}
                </title>
                <line
                  x1={x.x}
                  y1={x.y}
                  x2={y.x}
                  y2={y.y}
                  stroke={colors.orange}
                  strokeWidth={(highlighted ? 3 : 1.5) * unit}
                  strokeDasharray={
                    highlighted ? undefined : `${5 * unit} ${4 * unit}`
                  }
                />
                {[x, y].map((q, i) => (
                  <circle
                    key={i}
                    cx={q.x}
                    cy={q.y}
                    r={r}
                    data-outside={endpointSupport[i] === "outside"}
                    data-limited={endpointSupport[i] === "limited"}
                    fill={colors.ink}
                    stroke={
                      endpointSupport[i] === "outside"
                        ? "#ff8b8b"
                        : endpointSupport[i] === "limited"
                          ? "#f7cb67"
                          : colors.orange
                    }
                    strokeWidth={(highlighted ? 2.5 : 1.3) * unit}
                  />
                ))}
                <rect
                  x={(x.x + y.x) / 2 - label.length * 2.9 * unit}
                  y={(x.y + y.y) / 2 - 8 * unit}
                  rx={3 * unit}
                  width={label.length * 5.8 * unit}
                  height={16 * unit}
                  fill={colors.ink}
                />
                <text
                  x={(x.x + y.x) / 2}
                  y={(x.y + y.y) / 2 + 3 * unit}
                  fill={colors.orange}
                  textAnchor="middle"
                  fontFamily="Arial,sans-serif"
                  fontSize={10 * unit}
                >
                  {label}
                </text>
              </g>
            );
          })}
          {p.project.contacts.map((c) => {
            const q = fromImage(c.image);
            if (!q) return null;
            const active = c.id === p.selected || c.id === p.hovered,
              uncertain = c.status !== "grounded",
              // White for the home team, the other side's own color for the away team
              paint = teamPaint(c.team, p.project.teamColors),
              // Hidden feet are hollow · Fading a team color would look like neither team
              hidden = c.status === "hidden",
              dash = uncertain ? `${2 * unit} ${2 * unit}` : undefined,
              reach = r * (active ? 2 : 1.5) * (paint && !photo ? 1.3 : 1),
              ankleEvidence = c.proposalAnkles
                ?.map(fromImage)
                .filter((point): point is Point => point !== null) ?? [];
            return (
              <g
                key={c.id}
                data-contact={c.id}
                data-team={c.team}
                opacity={hidden && !paint ? 0.65 : 1}
              >
                {photo && active && c.box ? (
                  <rect
                    x={c.box[0] * w}
                    y={c.box[1] * h}
                    width={(c.box[2] - c.box[0]) * w}
                    height={(c.box[3] - c.box[1]) * h}
                    fill="none"
                    stroke={colors.orange}
                    strokeWidth={unit}
                    strokeDasharray={`${4 * unit} ${3 * unit}`}
                  />
                ) : null}
                {c.id === p.selected && ankleEvidence.length ? (
                  <g
                    data-ankle-evidence={c.id}
                    aria-label={`Original model ankle points for player ${c.label}`}
                    pointerEvents="none"
                  >
                    {ankleEvidence.length === 2 ? (
                      <line
                        x1={ankleEvidence[0].x}
                        y1={ankleEvidence[0].y}
                        x2={ankleEvidence[1].x}
                        y2={ankleEvidence[1].y}
                        stroke={colors.ankle}
                        strokeWidth={1.2 * unit}
                        strokeDasharray={`${3 * unit} ${2 * unit}`}
                        opacity={0.9}
                      />
                    ) : null}
                    {ankleEvidence.map((ankle, index) => (
                      <g key={index}>
                        <circle
                          cx={ankle.x}
                          cy={ankle.y}
                          r={2.8 * unit}
                          fill={colors.ink}
                          stroke={colors.ankle}
                          strokeWidth={1.2 * unit}
                        />
                        <text
                          x={ankle.x + 3.2 * unit}
                          y={ankle.y - 2.4 * unit}
                          fill={colors.ankle}
                          stroke={colors.ink}
                          strokeWidth={1.1 * unit}
                          paintOrder="stroke"
                          fontSize={5.5 * unit}
                          fontWeight="700"
                          fontFamily="Arial,sans-serif"
                        >
                          {index + 1}
                        </text>
                        <title>{`Original detected ankle point ${index + 1}`}</title>
                      </g>
                    ))}
                  </g>
                ) : null}
                {paint ? (
                  <>
                    <circle
                      cx={q.x}
                      cy={q.y}
                      r={reach + 1.6 * unit}
                      fill={colors.ink}
                      stroke={active ? colors.orange : paint}
                      strokeWidth={(active ? 1.8 : 1.2) * unit}
                      strokeDasharray={dash}
                    />
                    <circle
                      cx={q.x}
                      cy={q.y}
                      r={hidden ? reach - unit : reach}
                      fill={hidden ? colors.ink : paint}
                      stroke={hidden ? paint : undefined}
                      strokeWidth={hidden ? 2 * unit : undefined}
                    />
                  </>
                ) : (
                  <circle
                    cx={q.x}
                    cy={q.y}
                    r={reach}
                    fill={active ? colors.orange : colors.ink}
                    stroke={
                      uncertain || c.team ? colors.muted : colors.orange
                    }
                    strokeWidth={1.4 * unit}
                    strokeDasharray={dash}
                  />
                )}
                <text
                  x={q.x + (paint ? (photo ? 9.5 : 11.5) : 8) * unit}
                  y={q.y + 3 * unit}
                  fontSize={11 * unit}
                  fontWeight="700"
                  fill={
                    active
                      ? "#fff"
                      : (paint ??
                        (uncertain || c.team ? colors.muted : colors.orange))
                  }
                  stroke={colors.ink}
                  strokeWidth={2 * unit}
                  paintOrder="stroke"
                  fontFamily="Arial,sans-serif"
                >
                  {c.label}
                  {uncertain ? " ?" : ""}
                </text>
                <title>{`Player ${c.label}${c.team ? ` · ${TEAM_NAMES[c.team]}` : ""} · ${c.status}`}</title>
              </g>
            );
          })}
          {p.check && photo
            ? p.project.anchors.map((a, i) => {
                const q = fromImage(a.image)!;
                return (
                  <g
                    key={a.id}
                    data-anchor={a.id}
                    opacity={a.enabled ? 1 : 0.45}
                  >
                    <circle
                      cx={q.x}
                      cy={q.y}
                      r={r * (a.id === p.selected ? 2 : 1.4)}
                      stroke={
                        p.alignment.rejected.includes(a.id)
                          ? "#ff8b8b"
                          : "#67e9c0"
                      }
                      strokeWidth={1.3 * unit}
                      fill={colors.ink}
                    />
                    <text
                      x={q.x + 7 * unit}
                      y={q.y - 5 * unit}
                      fill="#b8ffe8"
                      stroke={colors.ink}
                      strokeWidth={2 * unit}
                      paintOrder="stroke"
                      fontSize={10 * unit}
                      fontFamily="Arial,sans-serif"
                    >
                      L{i + 1}
                    </text>
                    <title>
                      {anchorLabel(a, type)}
                    </title>
                  </g>
                );
              })
            : null}
          {photo && p.playerLabels ? (
            <PlayerTags
              project={p.project}
              alignment={p.alignment}
              shownWidth={p.shownWidth}
              active={[p.selected, p.hovered]}
              check={p.check}
              cursor={p.cursor}
            />
          ) : null}
          {p.cursor
            ? (() => {
                const q = fromImage(p.cursor!);
                return q ? (
                  <g pointerEvents="none" stroke="white" strokeWidth={unit}>
                    <path
                      d={`M${q.x - 6 * unit} ${q.y}h${12 * unit}M${q.x} ${q.y - 6 * unit}v${12 * unit}`}
                    />
                    <circle cx={q.x} cy={q.y} r={4 * unit} fill="none" />
                  </g>
                ) : null;
              })()
            : null}
          {p.pending
            ? (() => {
                const q = fromImage(p.pending!);
                return q ? (
                  <circle
                    cx={q.x}
                    cy={q.y}
                    r={7 * unit}
                    fill="none"
                    stroke={(() => {
                      const support = measurementPointSupport(
                        p.project,
                        p.alignment,
                        { image: p.pending! },
                      );
                      return support === "outside"
                        ? "#ff8b8b"
                        : support === "limited"
                          ? "#f7cb67"
                          : colors.orange;
                    })()}
                    strokeWidth={unit}
                  />
                ) : null;
              })()
            : null}
        </g>
      </svg>
    );
  },
);
