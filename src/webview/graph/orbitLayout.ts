import type { GitCommit } from '../../shared/types';

export const LANE_WIDTH = 12;
export const ROW_HEIGHT = 28;
export const GRAPH_PADDING_X = 10;

export const ORBIT_COLORS: readonly string[] = [
  '#38bdf8', // sky
  '#a78bfa', // violet
  '#34d399', // emerald
  '#fb923c', // orange
  '#f472b6', // pink
  '#facc15', // amber
  '#60a5fa', // blue
  '#2dd4bf', // teal
];

export interface OrbitSegment {
  fromLane: number;
  toLane: number;
  half: 'top' | 'bottom' | 'full';
  colorIndex: number;
  dashed?: boolean;
}

export interface OrbitRowLayout {
  sha: string;
  nodeLane: number;
  nodeColorIndex: number;
  isHead: boolean;
  isMerge: boolean;
  isWorkingTree: boolean;
  segments: OrbitSegment[];
}

interface ActiveLane {
  targetSha: string;
  colorIndex: number;
  dashed?: boolean;
}

export function laneToX(lane: number): number {
  return GRAPH_PADDING_X + lane * LANE_WIDTH;
}

export function segmentToSvgPath(seg: OrbitSegment, rowHeight = ROW_HEIGHT): string {
  const x1 = laneToX(seg.fromLane);
  const x2 = laneToX(seg.toLane);
  const midY = rowHeight / 2;

  if (seg.half === 'full') {
    return `M ${x1} 0 L ${x2} ${rowHeight}`;
  }

  if (seg.half === 'top') {
    if (x1 === x2) {
      return `M ${x1} 0 L ${x2} ${midY}`;
    }
    return `M ${x1} 0 C ${x1} ${midY * 0.65}, ${x2} ${midY * 0.35}, ${x2} ${midY}`;
  }

  // bottom half: midY -> rowHeight
  if (x1 === x2) {
    return `M ${x1} ${midY} L ${x2} ${rowHeight}`;
  }
  const span = rowHeight - midY;
  return `M ${x1} ${midY} C ${x1} ${midY + span * 0.65}, ${x2} ${midY + span * 0.35}, ${x2} ${rowHeight}`;
}

function allocateSlot(lanes: Array<ActiveLane | null>): number {
  const emptyIdx = lanes.findIndex((l) => l === null);
  if (emptyIdx !== -1) {
    return emptyIdx;
  }
  lanes.push(null);
  return lanes.length - 1;
}

export function computeOrbitLayout(
  commits: GitCommit[],
  headSha: string | null,
): { rows: OrbitRowLayout[]; maxLanes: number } {
  const activeLanes: Array<ActiveLane | null> = [];
  const rows: OrbitRowLayout[] = [];
  let nextColor = 0;
  let maxLanes = 1;

  for (const commit of commits) {
    const segments: OrbitSegment[] = [];
    const matchingIndices: number[] = [];

    for (let k = 0; k < activeLanes.length; k++) {
      if (activeLanes[k]?.targetSha === commit.sha) {
        matchingIndices.push(k);
      }
    }

    let nodeLane: number;
    let nodeColorIndex: number;

    if (matchingIndices.length > 0) {
      nodeLane = matchingIndices[0];
      nodeColorIndex = activeLanes[nodeLane]!.colorIndex;
    } else {
      nodeLane = allocateSlot(activeLanes);
      nodeColorIndex = commit.isWorkingTree ? 0 : nextColor++ % ORBIT_COLORS.length;
    }

    // 1. Incoming & pass-through segments from activeLanes entering top of this row
    for (let k = 0; k < activeLanes.length; k++) {
      const laneObj = activeLanes[k];
      if (!laneObj) {
        continue;
      }
      if (matchingIndices.includes(k)) {
        segments.push({
          fromLane: k,
          toLane: nodeLane,
          half: 'top',
          colorIndex: laneObj.colorIndex,
          dashed: laneObj.dashed,
        });
        activeLanes[k] = null;
      } else {
        // Continues straight through entire row
        segments.push({
          fromLane: k,
          toLane: k,
          half: 'full',
          colorIndex: laneObj.colorIndex,
          dashed: laneObj.dashed,
        });
      }
    }

    // 2. Outgoing segments to parents in bottom half of this row
    const parents = commit.parents;
    for (let pIdx = 0; pIdx < parents.length; pIdx++) {
      const parentSha = parents[pIdx];
      const existingParentLane = activeLanes.findIndex((l) => l?.targetSha === parentSha);

      if (existingParentLane !== -1) {
        const segColor =
          pIdx === 0 ? nodeColorIndex : activeLanes[existingParentLane]!.colorIndex;
        segments.push({
          fromLane: nodeLane,
          toLane: existingParentLane,
          half: 'bottom',
          colorIndex: segColor,
          dashed: Boolean(commit.isWorkingTree),
        });
      } else if (pIdx === 0 && activeLanes[nodeLane] === null) {
        activeLanes[nodeLane] = {
          targetSha: parentSha,
          colorIndex: nodeColorIndex,
          dashed: Boolean(commit.isWorkingTree),
        };
        segments.push({
          fromLane: nodeLane,
          toLane: nodeLane,
          half: 'bottom',
          colorIndex: nodeColorIndex,
          dashed: Boolean(commit.isWorkingTree),
        });
      } else {
        const newLane = allocateSlot(activeLanes);
        const branchColor =
          pIdx === 0 ? nodeColorIndex : nextColor++ % ORBIT_COLORS.length;
        activeLanes[newLane] = {
          targetSha: parentSha,
          colorIndex: branchColor,
          dashed: Boolean(commit.isWorkingTree),
        };
        segments.push({
          fromLane: nodeLane,
          toLane: newLane,
          half: 'bottom',
          colorIndex: branchColor,
          dashed: Boolean(commit.isWorkingTree),
        });
      }
    }

    while (activeLanes.length > 0 && activeLanes[activeLanes.length - 1] === null) {
      activeLanes.pop();
    }

    const rowUsedLanes = Math.max(
      nodeLane + 1,
      activeLanes.length,
      ...segments.map((s) => Math.max(s.fromLane, s.toLane) + 1),
    );
    if (rowUsedLanes > maxLanes) {
      maxLanes = rowUsedLanes;
    }

    rows.push({
      sha: commit.sha,
      nodeLane,
      nodeColorIndex,
      isHead: Boolean(headSha && commit.sha === headSha),
      isMerge: commit.parents.length > 1,
      isWorkingTree: Boolean(commit.isWorkingTree),
      segments,
    });
  }

  return { rows, maxLanes };
}
