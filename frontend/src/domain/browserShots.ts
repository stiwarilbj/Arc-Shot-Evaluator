import type { BrowserBallFrame, BrowserPoseOverlay, BrowserRimFrame, ProcessingMode } from "./analysisTypes";
import { browserPoseMotionStart, browserShotMotion } from "./browserPose.ts";
import { watchRim, type RimWatchFrame, type RimWatchResult } from "./browserRimWatch.ts";
import { browserFlightReleases, type BrowserFlightRelease } from "./browserShotFlight.ts";
import { refineRelease, releaseFromArc } from "./browserShooter.ts";

export interface ShotRelease {
  frame: number;
  time: number;
  uncertaintyFrames: number;
  source: "ball_departure" | "ball_flight" | "tracked_shooter_pose";
  shooterTrackId?: string;
  confidence: number;
  arm?: 0 | 1;
  motionStartFrame: number | null;
}

export interface BrowserShot {
  release: ShotRelease;
  /** Ball samples followed away from the hand, used for launch speed and height. */
  flight?: BrowserFlightRelease;
  /** What the ball did at the hoop. Missing when no shot was seen arriving there. */
  rim?: { frames: RimWatchFrame[]; result: RimWatchResult };
}

/** A shot from anywhere near the free-throw line spends about this long in the air. */
const TYPICAL_FLIGHT = 0.95;
const FLIGHT = { shortest: 0.3, longest: 1.8 };

export function rimWatchFrames(frames: BrowserRimFrame[], fps: number): RimWatchFrame[] {
  return frames.map(({ frame, balls, rim }) => ({ time: frame / fps, balls, rim }));
}

/** Thin the ball and hoop samples to the spacing the flight measurements expect. */
export function ballFramesFromRim(frames: BrowserRimFrame[], fps: number): BrowserBallFrame[] {
  const spacing = Math.max(1, Math.round(fps / 15));
  let last = -Infinity;
  return frames.flatMap(({ frame, balls, rim }) => {
    if (frame - last < spacing) return [];
    last = frame;
    return [{
      frame,
      balls: balls.map(([x, y, confidence]): [number, number, number] => [x, y, confidence]),
      rim: rim ? [rim[0], rim[1], rim[2]] as [number, number, number] : null,
      rim_width_px: rim?.[3],
    }];
  });
}

/** Pair every shot seen at the hoop with the player who released it. */
export function findBrowserShots(overlay: BrowserPoseOverlay, mode: ProcessingMode): BrowserShot[] {
  const { fps, frames: poses } = overlay;
  const rows = rimWatchFrames(overlay.rim_frames ?? [], fps);
  const cuts = (overlay.cuts ?? []).map((frame) => frame / fps);
  const flights = browserFlightReleases(overlay, mode);
  const used = new Set<BrowserFlightRelease>();

  function shooterRelease(trackId: string, arm: 0 | 1, frame: number, uncertaintyFrames: number, confidence: number, source: ShotRelease["source"]): ShotRelease {
    const refined = refineRelease(poses, rows, fps, trackId, frame / fps);
    const releaseFrame = refined?.frame ?? frame;
    return {
      frame: releaseFrame, time: releaseFrame / fps, uncertaintyFrames: refined?.uncertaintyFrames ?? uncertaintyFrames,
      source, shooterTrackId: trackId, confidence, arm,
      motionStartFrame: browserPoseMotionStart(overlay, trackId, releaseFrame),
    };
  }
  const departure = (flight: BrowserFlightRelease) => shooterRelease(flight.shooterTrackId, flight.releaseArm,
    flight.releaseFrame, flight.uncertaintyFrames, flight.shooterAssociationConfidence, "ball_departure");

  const shots = watchRim(rows, fps, cuts).map((rim): BrowserShot => {
    const { approach, ballAt } = rim.result;
    const { crossingTime } = approach;
    const cut = Math.max(-Infinity, ...cuts.filter((time) => time <= crossingTime));
    const flight = flights.filter((item) => item.releaseTime >= Math.max(cut, crossingTime - FLIGHT.longest)
      && item.releaseTime <= crossingTime - FLIGHT.shortest)
      .sort((a, b) => Math.abs(a.releaseTime - crossingTime + TYPICAL_FLIGHT) - Math.abs(b.releaseTime - crossingTime + TYPICAL_FLIGHT))[0];
    if (flight) {
      used.add(flight);
      return { rim, flight, release: departure(flight) };
    }
    // When the release itself can't be seen, keep the estimate close to what the flight time allows.
    const plausibleRelease = (frame: number) => Math.round(Math.min((crossingTime - TYPICAL_FLIGHT + 0.08) * fps,
      Math.max((crossingTime - TYPICAL_FLIGHT - 0.08) * fps, frame)));
    const cutInFlight = cut > crossingTime - TYPICAL_FLIGHT - 0.1;
    if (!cutInFlight) {
      const arc = releaseFromArc(poses.filter((pose) => pose.frame / fps >= cut), rows, fps, crossingTime, ballAt);
      if (arc) {
        const frame = arc.clearFrame === undefined ? plausibleRelease(arc.heldFrame) : Math.round((arc.heldFrame + arc.clearFrame) / 2);
        const uncertaintyFrames = arc.clearFrame === undefined ? Math.round(fps * 0.12) : Math.max(1, arc.clearFrame - frame, Math.round(fps * 0.05));
        return { rim, release: shooterRelease(arc.trackId, arc.arm, frame, uncertaintyFrames, arc.confidence, "ball_flight") };
      }
    } else {
      // The camera changed while the ball was in the air. The arc says nothing about
      // the earlier view, so find the player in it who was making a shooting motion.
      const previousCut = Math.max(-Infinity, ...cuts.filter((time) => time < cut));
      const earlier = { ...overlay, frames: poses.filter(({ frame }) => frame / fps >= previousCut && frame / fps < cut) };
      const motion = browserShotMotion(earlier, Math.min(crossingTime - TYPICAL_FLIGHT, cut - 1 / fps));
      if (motion.shooterTrackId && motion.releaseFrame != null) {
        const frame = plausibleRelease(motion.releaseFrame);
        return { rim, release: {
          frame, time: frame / fps,
          uncertaintyFrames: Math.max(motion.uncertaintyFrames ?? 1, Math.round(fps * 0.15)), source: "tracked_shooter_pose",
          shooterTrackId: motion.shooterTrackId, confidence: motion.shooterAssociationConfidence,
          motionStartFrame: motion.motionStartFrame != null && motion.motionStartFrame < frame ? motion.motionStartFrame : null,
        } };
      }
    }
    const frame = Math.max(0, Math.round((crossingTime - TYPICAL_FLIGHT) * fps));
    return { rim, release: {
      frame, time: frame / fps, uncertaintyFrames: Math.round(fps * 0.25), source: "ball_flight", confidence: 0.3, motionStartFrame: null,
    } };
  });

  // A release with nothing seen at the hoop is still worth reviewing for form.
  for (const flight of flights) {
    if (used.has(flight) || shots.some(({ release, rim }) => Math.abs(release.time - flight.releaseTime) < 0.9
      || (rim && flight.releaseTime > rim.result.approach.crossingTime - FLIGHT.longest
        && flight.releaseTime < rim.result.approach.crossingTime + 0.6))) continue;
    shots.push({ flight, release: departure(flight) });
  }
  return shots.sort((a, b) => a.release.frame - b.release.frame);
}
