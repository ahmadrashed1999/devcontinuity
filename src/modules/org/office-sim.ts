/**
 * Pure Virtual Office simulation (no React, no three).
 *
 * A seeded random generator drives every decision, so the same seed always produces the same
 * positions. The 3D scene advances one simulation with a single useFrame loop; the 2D floor and
 * the mini-map read the same state.
 */

import {
  CELL,
  cellCenter,
  deskFor,
  hashString,
  isCellWalkable,
  nearestWalkable,
  ownerDoorSpot,
  type Desk,
  type Floor,
  type Point,
  type WalkableGrid,
} from './office-layout';

export type SimPose = 'walk' | 'sit' | 'idle' | 'talk';

export type SimMode =
  | 'toDesk'
  | 'atDesk'
  | 'wander'
  | 'wanderWait'
  | 'toOwnerDoor'
  | 'atOwnerDoor'
  | 'meeting'
  | 'meetingTalk'
  | 'delegateOut'
  | 'delegateWait'
  | 'delegateBack'
  | 'enter';

export interface SimAgentInput {
  key: string;
  departmentKey: string;
  status: 'idle' | 'working' | 'waiting';
  currentTask?: string | null;
  isHead?: boolean;
  isCeo?: boolean;
}

export interface SimAgent extends SimAgentInput {
  x: number;
  y: number;
  /** Angle in the floor plane: 0 = +x, π/2 = +y. */
  facing: number;
  pose: SimPose;
  mode: SimMode;
  path: Point[];
  pathIndex: number;
  target: Point | null;
  targetSpotId: string | null;
  waitUntil: number;
  nextWanderAt: number;
  bubble: string | null;
  typing: boolean;
  deskKey: string | null;
  rounded: number;
  seed: number;
  talkUntil: number;
  hidden: boolean;
}

export interface SimulationOptions {
  floor: Floor;
  agents: SimAgentInput[];
  seed?: number;
  lite?: boolean;
  reducedMotion?: boolean;
  /** Agents that should walk in from reception instead of starting at their desk. */
  enterFromEntrance?: string[];
}

export interface Simulation {
  floor: Floor;
  seed: number;
  lite: boolean;
  reducedMotion: boolean;
  time: number;
  agents: Record<string, SimAgent>;
  advance: (dt: number) => void;
  setAgents: (inputs: SimAgentInput[]) => void;
  setMeeting: (departmentKeys: string[] | null) => void;
  delegate: (roleKey: string) => void;
  talkWith: (roleKey: string, towards: Point) => void;
  setLite: (value: boolean) => void;
  setReducedMotion: (value: boolean) => void;
  /** Owner-independent helper used by tests. */
  agentAt: (roleKey: string) => SimAgent | undefined;
}

export const WALK_SPEED = 1.4;
const RUN_SPEED = 2.7;
const ARRIVE_EPS = 0.08;
const OWNER_DOOR_WAIT = 0;

// ---------------- A* ----------------

interface OpenNode {
  idx: number;
  f: number;
}

class MinHeap {
  private data: OpenNode[] = [];
  push(n: OpenNode) {
    const a = this.data;
    a.push(n);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].f <= a[i].f) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop(): OpenNode | undefined {
    const a = this.data;
    if (!a.length) return undefined;
    const top = a[0];
    const last = a.pop()!;
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l].f < a[m].f) m = l;
        if (r < a.length && a[r].f < a[m].f) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
  get size() {
    return this.data.length;
  }
}

/** A* over 4-connected walkable cells. Returns the cell centers, including start and goal. */
export function astar(grid: WalkableGrid, from: Point, to: Point): Point[] {
  const startCol = Math.max(0, Math.min(grid.cols - 1, Math.floor(from.x / grid.cell)));
  const startRow = Math.max(0, Math.min(grid.rows - 1, Math.floor(from.y / grid.cell)));
  const goal = nearestWalkable(grid, to);
  const goalCol = Math.max(0, Math.min(grid.cols - 1, Math.floor(goal.x / grid.cell)));
  const goalRow = Math.max(0, Math.min(grid.rows - 1, Math.floor(goal.y / grid.cell)));
  if (!isCellWalkable(grid, startCol, startRow) || !isCellWalkable(grid, goalCol, goalRow)) return [];
  const start = startRow * grid.cols + startCol;
  const goalIdx = goalRow * grid.cols + goalCol;
  if (start === goalIdx) return [{ x: (startCol + 0.5) * grid.cell, y: (startRow + 0.5) * grid.cell }];

  const total = grid.cols * grid.rows;
  const g = new Float64Array(total).fill(Infinity);
  const prev = new Int32Array(total).fill(-1);
  const closed = new Uint8Array(total);
  g[start] = 0;
  const heap = new MinHeap();
  const h = (idx: number) => {
    const c = idx % grid.cols;
    const r = (idx - c) / grid.cols;
    return Math.abs(c - goalCol) + Math.abs(r - goalRow);
  };
  heap.push({ idx: start, f: h(start) });
  let guard = 0;
  while (heap.size && guard++ < total * 8) {
    const node = heap.pop()!;
    if (closed[node.idx]) continue;
    closed[node.idx] = 1;
    if (node.idx === goalIdx) break;
    const col = node.idx % grid.cols;
    const row = (node.idx - col) / grid.cols;
    for (const [dc, dr] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const nc = col + dc;
      const nr = row + dr;
      if (!isCellWalkable(grid, nc, nr)) continue;
      const ni = nr * grid.cols + nc;
      if (closed[ni]) continue;
      const tentative = g[node.idx] + 1;
      if (tentative >= g[ni]) continue;
      g[ni] = tentative;
      prev[ni] = node.idx;
      heap.push({ idx: ni, f: tentative + h(ni) });
    }
  }
  if (prev[goalIdx] === -1 && start !== goalIdx) return [];
  const out: Point[] = [];
  for (let n = goalIdx; n !== -1; n = prev[n]) {
    const c = n % grid.cols;
    const r = (n - c) / grid.cols;
    out.push({ x: (c + 0.5) * grid.cell, y: (r + 0.5) * grid.cell });
    if (n === start) break;
  }
  return out.reverse();
}

/** Samples a straight line and checks every cell it touches. */
export function lineWalkable(grid: WalkableGrid, a: Point, b: Point): boolean {
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  const steps = Math.max(1, Math.ceil(dist / (grid.cell * 0.4)));
  for (let i = 0; i <= steps; i++) {
    const x = a.x + ((b.x - a.x) * i) / steps;
    const y = a.y + ((b.y - a.y) * i) / steps;
    const col = Math.floor(x / grid.cell);
    const row = Math.floor(y / grid.cell);
    if (!isCellWalkable(grid, col, row)) return false;
  }
  return true;
}

/** A* path collapsed into straight segments. */
export function findPath(grid: WalkableGrid, from: Point, to: Point): Point[] {
  const cells = astar(grid, from, to);
  if (cells.length <= 2) return cells;
  const out: Point[] = [cells[0]];
  let anchor = 0;
  for (let i = 2; i < cells.length; i++) {
    if (!lineWalkable(grid, cells[anchor], cells[i])) {
      out.push(cells[i - 1]);
      anchor = i - 1;
    }
  }
  out.push(cells[cells.length - 1]);
  return out;
}

// ---------------- deterministic RNG ----------------

function nextRand(a: { seed: number }): number {
  a.seed = (a.seed + 0x6d2b79f5) | 0;
  let t = a.seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

const randBetween = (a: { seed: number }, min: number, max: number) => min + nextRand(a) * (max - min);

// ---------------- agent creation ----------------

function deskPoint(floor: Floor, key: string): Point | null {
  const desk = deskFor(floor, key);
  return desk ? { ...desk.seat } : null;
}

function makeAgent(floor: Floor, input: SimAgentInput, seed: number, atEntrance: boolean): SimAgent {
  const desk = deskFor(floor, input.key);
  const start = atEntrance ? floor.entrance : (desk?.seat ?? floor.entrance);
  const agent: SimAgent = {
    ...input,
    currentTask: input.currentTask ?? null,
    isHead: input.isHead ?? false,
    isCeo: input.isCeo ?? false,
    x: start.x,
    y: start.y,
    facing: Math.PI,
    pose: 'idle',
    mode: 'atDesk',
    path: [],
    pathIndex: 0,
    target: null,
    targetSpotId: null,
    waitUntil: 0,
    nextWanderAt: 0,
    bubble: input.status === 'waiting' ? '!' : null,
    typing: false,
    deskKey: desk ? input.key : null,
    rounded: hashString(`${input.departmentKey}:${input.key}`) % 12,
    seed: (seed ^ hashString(input.key)) | 0,
    talkUntil: 0,
    hidden: false,
  };
  if (desk) {
    if (input.status === 'working') {
      agent.pose = 'sit';
      agent.typing = true;
      agent.facing = Math.PI;
      agent.bubble = input.currentTask ?? null;
    } else if (input.status === 'waiting') {
      agent.pose = 'idle';
      agent.bubble = '!';
      agent.mode = 'toOwnerDoor';
      agent.path = findPath(floor.walkable, start, ownerDoorSpot(floor));
      agent.pathIndex = 0;
    } else {
      agent.pose = 'idle';
      agent.nextWanderAt = randBetween(agent, 10, 25);
    }
  }
  if (atEntrance) {
    agent.mode = 'enter';
    agent.pose = 'walk';
    agent.path = findPath(floor.walkable, floor.entrance, start);
    agent.pathIndex = 0;
  }
  agent.x = atEntrance ? agent.path[0]?.x ?? start.x : start.x;
  agent.y = atEntrance ? agent.path[0]?.y ?? start.y : start.y;
  return agent;
}

// ---------------- movement ----------------

function followPath(agent: SimAgent, path: Point[], mode: SimMode) {
  agent.path = path.length && path[0].x === agent.x && path[0].y === agent.y ? path.slice(1) : path;
  agent.pathIndex = 0;
  agent.mode = mode;
  agent.target = path.length ? path[path.length - 1] : null;
}

function stepTowards(agent: SimAgent, dt: number, speed: number): boolean {
  let remaining = speed * dt;
  let guard = 0;
  while (remaining > 0 && guard++ < 40) {
    if (agent.pathIndex >= agent.path.length) return true;
    const p = agent.path[agent.pathIndex];
    const dx = p.x - agent.x;
    const dy = p.y - agent.y;
    const dist = Math.hypot(dx, dy);
    if (dist <= ARRIVE_EPS) {
      agent.x = p.x;
      agent.y = p.y;
      agent.pathIndex++;
      continue;
    }
    agent.facing = Math.atan2(dx, dy);
    const step = Math.min(dist, remaining);
    agent.x += (dx / dist) * step;
    agent.y += (dy / dist) * step;
    remaining -= step;
    if (step >= dist - 1e-6) agent.pathIndex++;
  }
  return agent.pathIndex >= agent.path.length;
}

// ---------------- simulation ----------------

function ceoSeat(floor: Floor): Point {
  const room = floor.rooms.find((r) => r.id === 'ceo');
  return room?.seats.find((s) => s.id === 'ceo-chair') ?? { x: room?.door.x ?? 0, y: room?.door.y ?? 0 };
}

function meetingSeats(floor: Floor) {
  return floor.meetingRoom.seats;
}

export function createSimulation(options: SimulationOptions): Simulation {
  const floor = options.floor;
  const seed = options.seed ?? 1337;
  let lite = !!options.lite;
  let reducedMotion = !!options.reducedMotion;
  const enter = new Set(options.enterFromEntrance ?? []);
  const agents: Record<string, SimAgent> = {};
  for (const input of options.agents) agents[input.key] = makeAgent(floor, input, seed, enter.has(input.key));

  let meetingAgents = new Set<string>();
  let meetingAssignments = new Map<string, Point>();

  const sim: Simulation = {
    floor,
    seed,
    lite,
    reducedMotion,
    time: 0,
    agents,
    advance,
    setAgents,
    setMeeting,
    delegate,
    talkWith,
    setLite: (value) => {
      lite = value;
    },
    setReducedMotion: (value) => {
      reducedMotion = value;
    },
    agentAt: (key) => agents[key],
  };

  function occupiedSpot(id: string, except: string): boolean {
    for (const [key, a] of Object.entries(agents)) {
      if (key !== except && a.targetSpotId === id) return true;
    }
    return false;
  }

  function pickWanderSpot(agent: SimAgent): { point: Point; id: string } | null {
    const points: { point: Point; id: string }[] = [];
    for (const room of floor.rooms) {
      for (const seat of room.seats) {
        if (seat.kind !== 'lounge') continue;
        const id = `room:${seat.id}`;
        if (!occupiedSpot(id, agent.key)) points.push({ point: { x: seat.x, y: seat.y }, id });
      }
    }
    for (const prop of floor.props) {
      if (!prop.spot) continue;
      const id = `prop:${prop.id}`;
      if (!occupiedSpot(id, agent.key)) points.push({ point: { ...prop.spot }, id });
    }
    const zoneDesks = floor.desks.filter((d) => d.departmentKey === agent.departmentKey && d.roleKey !== agent.key);
    for (const desk of zoneDesks) {
      const id = `desk:${desk.roleKey}`;
      if (!occupiedSpot(id, agent.key)) points.push({ point: { x: desk.seat.x, y: desk.seat.y }, id });
    }
    // Add the department's own windows/plants as nearby spots too.
    for (const prop of floor.props) {
      if (prop.departmentKey === agent.departmentKey && prop.kind === 'plant') {
        const id = `plant:${prop.id}`;
        if (!occupiedSpot(id, agent.key)) points.push({ point: { x: prop.x - 0.6, y: prop.y + 0.7 }, id });
      }
    }
    if (!points.length) return null;
    const index = Math.floor(nextRand(agent) * points.length) % points.length;
    return points[index];
  }

  function goIdle(agent: SimAgent) {
    const desk = deskPoint(floor, agent.key);
    agent.typing = false;
    agent.bubble = null;
    agent.pose = 'idle';
    if (desk) agent.facing = Math.PI;
    agent.nextWanderAt = sim.time + randBetween(agent, 10, 25);
  }

  function goDesk(agent: SimAgent, mode: SimMode = 'toDesk') {
    const desk = deskPoint(floor, agent.key);
    agent.targetSpotId = null;
    if (!desk) {
      agent.mode = 'atDesk';
      return;
    }
    followPath(agent, findPath(floor.walkable, agent, desk), mode);
    agent.pose = 'walk';
  }

  function goOwnerDoor(agent: SimAgent) {
    const spot = ownerDoorSpot(floor);
    followPath(agent, findPath(floor.walkable, agent, spot), 'toOwnerDoor');
    agent.pose = 'walk';
    agent.bubble = '!';
    agent.targetSpotId = 'owner-door';
  }

  function startMeeting(agent: SimAgent, point: Point) {
    agent.path = findPath(floor.walkable, agent, point);
    agent.mode = 'meeting';
    agent.pose = 'walk';
    agent.typing = false;
    agent.bubble = null;
    agent.targetSpotId = `meeting:${point.x}:${point.y}`;
  }

  function setMeeting(departmentKeys: string[] | null) {
    if (!departmentKeys || departmentKeys.length === 0) {
      const previous = meetingAgents;
      meetingAgents = new Set();
      meetingAssignments = new Map();
      for (const key of previous) {
        const agent = agents[key];
        if (agent) {
          goDesk(agent, agent.status === 'waiting' ? 'toOwnerDoor' : 'toDesk');
          if (agent.status === 'waiting') goOwnerDoor(agent);
        }
      }
      return;
    }
    const keys = new Set(departmentKeys);
    const participants = Object.values(agents)
      .filter((a) => a.isCeo || (a.isHead && keys.has(a.departmentKey)))
      .sort((a, b) => (a.isCeo === b.isCeo ? a.key.localeCompare(b.key) : a.isCeo ? -1 : 1));
    const seats = meetingSeats(floor);
    meetingAssignments = new Map();
    participants.forEach((a, i) => {
      const seat = seats[i % seats.length];
      meetingAssignments.set(a.key, { x: seat.x, y: seat.y });
      startMeeting(a, { x: seat.x, y: seat.y });
    });
    meetingAgents = new Set(participants.map((a) => a.key));
  }

  function delegate(roleKey: string) {
    const agent = agents[roleKey];
    if (!agent) return;
    const point = ceoSeat(floor);
    followPath(agent, findPath(floor.walkable, agent, point), 'delegateOut');
    agent.pose = 'walk';
    agent.typing = false;
    agent.bubble = null;
    agent.targetSpotId = 'ceo-seat';
  }

  function talkWith(roleKey: string, towards: Point) {
    const agent = agents[roleKey];
    if (!agent) return;
    agent.talkUntil = sim.time + 5;
    agent.facing = Math.atan2(towards.x - agent.x, towards.y - agent.y);
    agent.pose = 'talk';
    agent.typing = false;
  }

  function setAgents(inputs: SimAgentInput[]) {
    const seen = new Set(inputs.map((i) => i.key));
    for (const key of Object.keys(agents)) {
      if (!seen.has(key)) delete agents[key];
    }
    for (const input of inputs) {
      const existing = agents[input.key];
      if (!existing) {
        agents[input.key] = makeAgent(floor, input, seed, true);
        continue;
      }
      const statusChanged = existing.status !== input.status;
      existing.status = input.status;
      existing.currentTask = input.currentTask ?? null;
      existing.isHead = input.isHead ?? false;
      existing.isCeo = input.isCeo ?? false;
      existing.departmentKey = input.departmentKey;
      if (statusChanged) {
        if (input.status === 'waiting') goOwnerDoor(existing);
        else if (input.status === 'working') {
          if (existing.mode !== 'meeting' && existing.mode !== 'meetingTalk') goDesk(existing);
        } else {
          if (existing.mode === 'atOwnerDoor' || existing.mode === 'toOwnerDoor') goDesk(existing);
          else void goIdle(existing);
        }
      }
      if (input.status === 'working' && existing.mode === 'atDesk') {
        existing.pose = 'sit';
        existing.typing = true;
        existing.bubble = input.currentTask ?? null;
      }
      if (input.status === 'waiting' && existing.mode === 'atOwnerDoor') existing.bubble = '!';
    }
  }

  function advance(dt: number) {
    if (!Number.isFinite(dt) || dt <= 0) return;
    sim.time += Math.min(dt, 0.25);

    for (const agent of Object.values(agents)) {
      if (reducedMotion) {
        const desk = deskFor(floor, agent.key);
        if (desk) {
          agent.x = desk.seat.x;
          agent.y = desk.seat.y;
        }
        agent.path = [];
        agent.pathIndex = 0;
        agent.mode = 'atDesk';
        agent.pose = agent.status === 'working' ? 'sit' : 'idle';
        agent.typing = agent.status === 'working';
        agent.bubble = agent.status === 'waiting' ? '!' : agent.status === 'working' ? agent.currentTask ?? null : null;
        agent.facing = Math.PI;
        continue;
      }
      if (agent.talkUntil > sim.time) {
        agent.pose = 'talk';
        continue;
      }

      if (agent.mode === 'meetingTalk' && meetingAgents.has(agent.key)) {
        agent.pose = 'talk';
        continue;
      }

      // Movement first.
      if (agent.path.length && agent.pathIndex < agent.path.length) {
        agent.pose = 'walk';
        const arrived = stepTowards(agent, Math.min(dt, 0.25), WALK_SPEED);
        if (!arrived) continue;
        agent.path = [];
        agent.pathIndex = 0;
        onArrive(agent);
        continue;
      }

      // No path: run the state.
      if (reducedMotion || lite) {
        agent.pose = agent.status === 'working' ? 'sit' : 'idle';
        agent.typing = agent.status === 'working';
        agent.bubble = agent.status === 'waiting' ? '!' : agent.status === 'working' ? agent.currentTask ?? null : null;
        continue;
      }

      if (agent.status === 'working') {
        if (agent.mode !== 'atDesk') {
          goDesk(agent);
          continue;
        }
        agent.pose = 'sit';
        agent.typing = true;
        agent.bubble = agent.currentTask ?? null;
        continue;
      }

      if (agent.status === 'waiting') {
        agent.pose = 'idle';
        agent.bubble = '!';
        if (agent.mode !== 'atOwnerDoor') goOwnerDoor(agent);
        continue;
      }

      if (agent.mode === 'atDesk' || agent.mode === 'enter') {
        agent.pose = 'idle';
        agent.typing = false;
        agent.bubble = null;
        if (sim.time >= agent.nextWanderAt) {
          const spot = pickWanderSpot(agent);
          if (spot) {
            agent.targetSpotId = spot.id;
            followPath(agent, findPath(floor.walkable, agent, spot.point), 'wander');
            agent.pose = 'walk';
          } else {
            agent.nextWanderAt = sim.time + 5;
          }
        }
      } else if (agent.mode === 'wanderWait') {
        agent.pose = 'idle';
        if (sim.time >= agent.waitUntil) {
          agent.targetSpotId = null;
          goDesk(agent);
        }
      } else if (agent.mode === 'delegateWait') {
        agent.pose = 'talk';
        if (sim.time >= agent.waitUntil) {
          agent.targetSpotId = null;
          goDesk(agent, 'delegateBack');
        }
      } else if (agent.mode === 'atOwnerDoor') {
        agent.pose = 'idle';
        agent.bubble = '!';
      }
    }
  }

  function onArrive(agent: SimAgent) {
    if (agent.mode === 'enter' || agent.mode === 'toDesk' || agent.mode === 'delegateBack') {
      agent.mode = 'atDesk';
      agent.targetSpotId = null;
      if (agent.status === 'working') {
        agent.pose = 'sit';
        agent.typing = true;
        agent.bubble = agent.currentTask ?? null;
      } else {
        goIdle(agent);
      }
      return;
    }
    if (agent.mode === 'wander') {
      agent.mode = 'wanderWait';
      agent.pose = 'idle';
      agent.waitUntil = sim.time + randBetween(agent, 5, 15);
      return;
    }
    if (agent.mode === 'toOwnerDoor') {
      agent.mode = 'atOwnerDoor';
      agent.pose = 'idle';
      agent.bubble = '!';
      agent.waitUntil = sim.time + OWNER_DOOR_WAIT;
      return;
    }
    if (agent.mode === 'meeting') {
      agent.mode = 'meetingTalk';
      agent.pose = 'talk';
      agent.facing = Math.PI;
      return;
    }
    if (agent.mode === 'delegateOut') {
      agent.mode = 'delegateWait';
      agent.pose = 'talk';
      agent.waitUntil = sim.time + 2.5;
      agent.facing = Math.PI;
    }
  }

  return sim;
}

/** Nearest point for the floor geometry (exported for the scene's raycaster). */
export function cellAtFloor(grid: WalkableGrid, x: number, y: number): Point {
  const col = Math.max(0, Math.min(grid.cols - 1, Math.floor(x / grid.cell)));
  const row = Math.max(0, Math.min(grid.rows - 1, Math.floor(y / grid.cell)));
  return cellCenter(grid, col, row);
}

/** Rotate angle `from` toward `to` by fraction t along the shortest way round. */
export const turnTowards = (from: number, to: number, t: number) => from + Math.atan2(Math.sin(to - from), Math.cos(to - from)) * t;

export { CELL, RUN_SPEED };
export type { Desk, Floor, Point };
