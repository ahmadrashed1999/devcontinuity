/**
 * Generated floor plan of the Virtual Office.
 *
 * `buildFloor(departments)` is a pure function: the same departments always produce the same
 * floor, and adding a role only fills the next free desk slot inside that department's pod. The
 * 2D SVG, the 3D scene, the simulation and the mini-map all read this one layout.
 *
 * All coordinates are floor units (1 unit ≈ 1 metre). The walkable grid uses 0.5-unit cells.
 */

export const CELL = 0.5;
export const DESK_W = 1.8;
export const DESK_H = 0.8;
const DESK_COLS = 4;
const DESK_ROWS = 4;
const POD_W = 16.5;
const POD_H = 11.8;
const POD_GAP = 1.2;
const POD_COLS = 5;
const MARGIN = 1.5;
const ROOM_BAND = 13;
const ENTRANCE_BAND = 5;
/** How many desks one department pod can hold. Every zone reserves this space up front. */
export const ZONE_CAPACITY = DESK_COLS * DESK_ROWS;

export const STATUS_COLOR: Record<'idle' | 'working' | 'waiting', string> = {
  idle: '#64748b',
  working: '#06b6d4',
  waiting: '#f59e0b',
};

export const STATUS_EMOJI: Record<'idle' | 'working' | 'waiting', string> = {
  idle: '·',
  working: '●',
  waiting: '!',
};

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FloorRole {
  key: string;
}

export interface FloorDepartment {
  key: string;
  name: string;
  nameAr: string;
  roles: FloorRole[];
}

export interface Desk {
  roleKey: string;
  departmentKey: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Rotation in degrees around the desk centre (0 = the owner of the desk faces up). */
  rot: number;
  /** Where the employee sits. */
  seat: Point;
  /** Chair footprint (walkable: characters stand next to and sit on it). */
  chair: Rect;
}

export interface Zone {
  key: string;
  name: string;
  nameAr: string;
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
  sign: Point;
  roleKeys: string[];
}

export type RoomId = 'meeting' | 'ceo' | 'owner' | 'lounge';

export interface RoomSeat {
  id: string;
  x: number;
  y: number;
  kind: 'meeting' | 'ceo' | 'owner' | 'lounge';
  departmentKey?: string;
}

export interface Room {
  id: RoomId;
  x: number;
  y: number;
  w: number;
  h: number;
  /** The open doorway. Kept free of walls. */
  door: Point;
  /** A reachable point inside the room. */
  spawn: Point;
  seats: RoomSeat[];
}

export type PropKind = 'coffee' | 'water' | 'sofa' | 'plant' | 'shelf' | 'reception' | 'board' | 'table' | 'desk' | 'window';

export interface Prop {
  id: string;
  kind: PropKind;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Furniture blocks the walkable grid; windows and floor signs do not. */
  blocking: boolean;
  departmentKey?: string;
  /** A reachable standing spot next to the prop (coffee, water, sofa, window…). */
  spot?: Point;
}

export interface Wall extends Rect {
  /** Windows are cut into the visual wall but it is still solid. */
  window?: boolean;
}

export interface WalkableGrid {
  cell: number;
  cols: number;
  rows: number;
  blocked: boolean[];
}

export interface Floor {
  width: number;
  height: number;
  zones: Zone[];
  desks: Desk[];
  rooms: Room[];
  props: Prop[];
  walls: Wall[];
  walkable: WalkableGrid;
  /** Where new employees come in (bottom center, by reception). */
  entrance: Point;
  ownerOffice: Room;
  meetingRoom: Room;
}

// ---------------- deterministic colours ----------------

const PALETTE = [
  '#6366f1',
  '#0ea5e9',
  '#14b8a6',
  '#22c55e',
  '#84cc16',
  '#eab308',
  '#f59e0b',
  '#f97316',
  '#ef4444',
  '#ec4899',
  '#a855f7',
  '#8b5cf6',
  '#0891b2',
  '#059669',
  '#ca8a04',
  '#dc2626',
  '#db2777',
  '#7c3aed',
];

/** Stable 32-bit string hash. */
export function hashString(value: string): number {
  let h = 2166136261;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Department colour, derived from the key so adding a department never recolours the others. */
export function departmentColor(key: string): string {
  return PALETTE[hashString(key) % PALETTE.length];
}

const SKIN = ['#f2d3b3', '#e8b98f', '#d9a06c', '#b97a4e', '#8f5b36', '#6a4326'];
const HAIR = ['#1f2937', '#3b2416', '#6b4423', '#b45309', '#d6d3d1', '#111827'];
const HAIR_STYLES = ['short', 'buzz', 'long', 'bun'] as const;

export interface CharacterLook {
  skin: string;
  hairStyle: (typeof HAIR_STYLES)[number];
  hairColor: string;
  shirt: string;
  pants: string;
}

/** A deterministic person for a role key, wearing the department's colour. */
export function characterLookFor(key: string, departmentKey: string): CharacterLook {
  const h = hashString(key);
  return {
    skin: SKIN[h % SKIN.length],
    hairStyle: HAIR_STYLES[(h >>> 3) % HAIR_STYLES.length],
    hairColor: HAIR[(h >>> 6) % HAIR.length],
    shirt: departmentColor(departmentKey),
    pants: ['#1f2937', '#334155', '#374151', '#0f172a'][(h >>> 9) % 4],
  };
}

// ---------------- geometry helpers ----------------

const rectOf = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });

function blockRect(grid: WalkableGrid, r: Rect) {
  const c0 = Math.max(0, Math.floor(r.x / grid.cell));
  const c1 = Math.min(grid.cols - 1, Math.ceil((r.x + r.w) / grid.cell) - 1);
  const r0 = Math.max(0, Math.floor(r.y / grid.cell));
  const r1 = Math.min(grid.rows - 1, Math.ceil((r.y + r.h) / grid.cell) - 1);
  for (let y = r0; y <= r1; y++) for (let x = c0; x <= c1; x++) grid.blocked[y * grid.cols + x] = true;
}

function makeGrid(width: number, height: number): WalkableGrid {
  const cols = Math.max(1, Math.round(width / CELL));
  const rows = Math.max(1, Math.round(height / CELL));
  return { cell: CELL, cols, rows, blocked: new Array(cols * rows).fill(false) };
}

function cellIndex(grid: WalkableGrid, col: number, row: number): number {
  return row * grid.cols + col;
}

function cellOf(grid: WalkableGrid, p: Point): { col: number; row: number } {
  return {
    col: Math.max(0, Math.min(grid.cols - 1, Math.floor(p.x / grid.cell))),
    row: Math.max(0, Math.min(grid.rows - 1, Math.floor(p.y / grid.cell))),
  };
}

export function cellCenter(grid: WalkableGrid, col: number, row: number): Point {
  return { x: (col + 0.5) * grid.cell, y: (row + 0.5) * grid.cell };
}

export function isCellWalkable(grid: WalkableGrid, col: number, row: number): boolean {
  if (col < 0 || row < 0 || col >= grid.cols || row >= grid.rows) return false;
  return !grid.blocked[cellIndex(grid, col, row)];
}

/** Walks the grid to see whether `from` can reach `to`. Handy for tests and for placing furniture. */
export function reachable(grid: WalkableGrid, from: Point, to: Point): boolean {
  return pathBetween(grid, from, to).length > 0;
}

/** A breadth-first path over walkable cells (used by tests; the simulation uses A*). */
export function pathBetween(grid: WalkableGrid, from: Point, to: Point): Point[] {
  const start = cellOf(grid, from);
  const goal = cellOf(grid, to);
  if (!isCellWalkable(grid, start.col, start.row) || !isCellWalkable(grid, goal.col, goal.row)) return [];
  const prev = new Int32Array(grid.cols * grid.rows).fill(-2);
  const q: number[] = [cellIndex(grid, start.col, start.row)];
  prev[q[0]] = -1;
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  for (let qi = 0; qi < q.length; qi++) {
    const cur = q[qi];
    const col = cur % grid.cols;
    const row = Math.floor(cur / grid.cols);
    if (col === goal.col && row === goal.row) {
      const out: Point[] = [];
      for (let n = cur; n !== -1; n = prev[n]) out.push(cellCenter(grid, n % grid.cols, Math.floor(n / grid.cols)));
      return out.reverse();
    }
    for (const [dc, dr] of dirs) {
      const nc = col + dc;
      const nr = row + dr;
      if (!isCellWalkable(grid, nc, nr)) continue;
      const ni = cellIndex(grid, nc, nr);
      if (prev[ni] !== -2) continue;
      prev[ni] = cur;
      q.push(ni);
    }
  }
  return [];
}

/** Snaps an arbitrary point to the center of its cell. */
export function snapToGrid(grid: WalkableGrid, p: Point): Point {
  const c = cellOf(grid, p);
  return cellCenter(grid, c.col, c.row);
}

/** Nearest walkable cell center to an arbitrary point. */
export function nearestWalkable(grid: WalkableGrid, p: Point): Point {
  const first = cellOf(grid, p);
  if (isCellWalkable(grid, first.col, first.row)) return cellCenter(grid, first.col, first.row);
  const max = Math.max(grid.cols, grid.rows);
  for (let radius = 1; radius <= max; radius++) {
    for (let dr = -radius; dr <= radius; dr++) {
      for (let dc = -radius; dc <= radius; dc++) {
        if (Math.abs(dc) !== radius && Math.abs(dr) !== radius) continue;
        const col = first.col + dc;
        const row = first.row + dr;
        if (isCellWalkable(grid, col, row)) return cellCenter(grid, col, row);
      }
    }
  }
  return p;
}

// ---------------- floor builder ----------------

function buildRooms(): Room[] {
  const meeting: Room = {
    id: 'meeting',
    x: 1.5,
    y: 1.5,
    w: 14,
    h: 11,
    door: { x: 8.5, y: 12.5 },
    spawn: { x: 8.5, y: 11.9 },
    seats: [],
  };
  const table = rectOf(meeting.x + 2.6, meeting.y + 3.2, 8.8, 4.4);
  const top = [-3.6, -1.2, 1.2, 3.6];
  for (let i = 0; i < 4; i++) {
    meeting.seats.push({ id: `meeting-top-${i}`, x: table.x + table.w / 2 + top[i], y: table.y - 0.75, kind: 'meeting' });
    meeting.seats.push({ id: `meeting-bottom-${i}`, x: table.x + table.w / 2 + top[i], y: table.y + table.h + 0.75, kind: 'meeting' });
  }
  for (const [i, dy] of [0.9, 3.3].entries()) {
    meeting.seats.push({ id: `meeting-left-${i}`, x: table.x - 0.75, y: table.y + dy, kind: 'meeting' });
    meeting.seats.push({ id: `meeting-right-${i}`, x: table.x + table.w + 0.75, y: table.y + dy, kind: 'meeting' });
  }
  meeting.seats.sort((a, b) => a.id.localeCompare(b.id));

  const ceo: Room = {
    id: 'ceo',
    x: 16.5,
    y: 1.5,
    w: 10.5,
    h: 6.4,
    door: { x: 21.75, y: 7.9 },
    spawn: { x: 21.75, y: 7.3 },
    seats: [
      { id: 'ceo-chair', x: 21.75, y: 4.1, kind: 'ceo' },
      { id: 'ceo-guest-1', x: 19.4, y: 5.2, kind: 'ceo' },
      { id: 'ceo-guest-2', x: 24.2, y: 5.2, kind: 'ceo' },
    ],
  };

  const owner: Room = {
    id: 'owner',
    x: 28.5,
    y: 1.5,
    w: 10.5,
    h: 7.5,
    door: { x: 33.75, y: 9 },
    spawn: { x: 33.75, y: 8.4 },
    seats: [
      { id: 'owner-chair', x: 33.75, y: 6.6, kind: 'owner' },
      { id: 'owner-guest', x: 30.5, y: 6.9, kind: 'owner' },
    ],
  };

  const lounge: Room = {
    id: 'lounge',
    x: 40.5,
    y: 1.5,
    w: 15,
    h: 11,
    door: { x: 48, y: 12.5 },
    spawn: { x: 48, y: 11.9 },
    seats: [
      { id: 'lounge-sofa-1', x: 44.5, y: 4.1, kind: 'lounge' },
      { id: 'lounge-sofa-2', x: 46.7, y: 4.1, kind: 'lounge' },
      { id: 'lounge-sofa-3', x: 44.5, y: 7.6, kind: 'lounge' },
      { id: 'lounge-coffee', x: 51.9, y: 3.4, kind: 'lounge' },
      { id: 'lounge-water', x: 51.9, y: 5.5, kind: 'lounge' },
    ],
  };

  return [meeting, ceo, owner, lounge];
}

export function buildFloor(departments: FloorDepartment[]): Floor {
  const depts = departments.map((d) => ({ ...d, roles: [...d.roles] }));
  const zoneCount = Math.max(1, depts.length);
  const podRows = Math.ceil(zoneCount / POD_COLS);
  const podsWidth = POD_COLS * POD_W + (POD_COLS - 1) * POD_GAP;
  const roomsWidth = 57;
  const width = Math.round(Math.max(podsWidth + MARGIN * 2, roomsWidth + MARGIN) * 2) / 2;
  const podsTop = MARGIN + ROOM_BAND + 1.5;
  const podsHeight = podRows * POD_H + (podRows - 1) * POD_GAP;
  const podsBottom = podsTop + podsHeight;
  const height = Math.round((podsBottom + ENTRANCE_BAND + MARGIN) * 2) / 2;
  const podsLeft = Math.max(MARGIN, (width - podsWidth) / 2);

  const rooms = buildRooms();
  const meetingRoom = rooms.find((r) => r.id === 'meeting')!;
  const ownerOffice = rooms.find((r) => r.id === 'owner')!;

  const zones: Zone[] = [];
  const desks: Desk[] = [];
  const props: Prop[] = [];
  const walls: Wall[] = [];

  // ---------------- zones + desks ----------------
  depts.forEach((dept, index) => {
    const col = index % POD_COLS;
    const row = Math.floor(index / POD_COLS);
    const x = podsLeft + col * (POD_W + POD_GAP);
    const y = podsTop + row * (POD_H + POD_GAP);
    const color = departmentColor(dept.key);
    const zone: Zone = {
      key: dept.key,
      name: dept.name,
      nameAr: dept.nameAr,
      x,
      y,
      w: POD_W,
      h: POD_H,
      color,
      sign: { x: x + 0.55, y: y + 0.75 },
      roleKeys: dept.roles.map((r) => r.key),
    };
    zones.push(zone);

    dept.roles.slice(0, ZONE_CAPACITY).forEach((role, slot) => {
      const dc = slot % DESK_COLS;
      const dr = Math.floor(slot / DESK_COLS);
      const dx = x + 1.55 + dc * 3.95;
      const dy = y + 2.35 + dr * 2.1;
      const seat = { x: dx + DESK_W / 2, y: dy + DESK_H + 0.5 };
      desks.push({
        roleKey: role.key,
        departmentKey: dept.key,
        x: dx,
        y: dy,
        w: DESK_W,
        h: DESK_H,
        rot: 0,
        seat,
        chair: rectOf(seat.x - 0.32, seat.y - 0.3, 0.64, 0.64),
      });
    });

    // A plant in the corner of every pod (never on a desk).
    props.push({ id: `plant-${dept.key}`, kind: 'plant', x: x + 0.45, y: y + POD_H - 0.85, w: 0.55, h: 0.55, blocking: true, departmentKey: dept.key });
  });

  // ---------------- fixed room furniture ----------------
  const meetingTable = rectOf(meetingRoom.x + 2.6, meetingRoom.y + 3.2, 8.8, 4.4);
  props.push({ id: 'meeting-table', kind: 'table', ...meetingTable, blocking: true });

  const ceoDesk = rectOf(rooms[1].x + 3.2, rooms[1].y + 1.35, 4.0, 0.8);
  props.push({ id: 'ceo-desk', kind: 'desk', ...ceoDesk, blocking: true });

  props.push({ id: 'owner-board', kind: 'board', x: ownerOffice.x + 2.2, y: ownerOffice.y + 0.55, w: 4.6, h: 0.4, blocking: true });
  props.push({ id: 'owner-desk', kind: 'desk', x: ownerOffice.x + 7.1, y: ownerOffice.y + 4.0, w: 2.4, h: 0.8, blocking: true });

  props.push({ id: 'lounge-sofa-a', kind: 'sofa', x: 42.5, y: 2.2, w: 4.4, h: 1.1, blocking: true });
  props.push({ id: 'lounge-sofa-b', kind: 'sofa', x: 42.5, y: 8.6, w: 4.4, h: 1.1, blocking: true });
  props.push({ id: 'lounge-coffee', kind: 'coffee', x: 52.5, y: 2.7, w: 1.1, h: 0.8, blocking: true, spot: { x: 51.7, y: 3.3 } });
  props.push({ id: 'lounge-water', kind: 'water', x: 52.5, y: 4.8, w: 0.8, h: 0.8, blocking: true, spot: { x: 51.7, y: 5.2 } });
  props.push({ id: 'lounge-plant-a', kind: 'plant', x: 41.1, y: 11.1, w: 0.6, h: 0.6, blocking: true });
  props.push({ id: 'lounge-plant-b', kind: 'plant', x: 54.7, y: 11.1, w: 0.6, h: 0.6, blocking: true });
  props.push({ id: 'lounge-shelf', kind: 'shelf', x: 54.2, y: 7.0, w: 1.0, h: 0.5, blocking: true });
  props.push({ id: 'ceo-plant', kind: 'plant', x: 26.1, y: 2.1, w: 0.55, h: 0.55, blocking: true });
  props.push({ id: 'owner-plant', kind: 'plant', x: 38.1, y: 6.8, w: 0.55, h: 0.55, blocking: true });

  // Reception at the entrance, bottom center.
  const entrance = { x: width / 2, y: height - 1.1 };
  props.push({ id: 'reception', kind: 'reception', x: width / 2 - 4.6, y: height - 4.4, w: 3.4, h: 0.8, blocking: true, spot: { x: width / 2 - 1.3, y: height - 2.7 } });
  props.push({ id: 'reception-plant', kind: 'plant', x: width / 2 + 5.4, y: height - 4.1, w: 0.6, h: 0.6, blocking: true });

  // Windows along the top and left walls (visual only: the wall itself blocks).
  for (let i = 0; i < 8; i++) {
    props.push({ id: `window-top-${i}`, kind: 'window', x: 3 + i * 5.2, y: 0.15, w: 2.6, h: 0.25, blocking: false });
  }
  for (let i = 0; i < 5; i++) {
    props.push({ id: `window-left-${i}`, kind: 'window', x: 0.15, y: 3 + i * 6, w: 0.25, h: 2.8, blocking: false });
  }

  // ---------------- walls ----------------
  const T = 0.4;
  const addWall = (x: number, y: number, w: number, h: number, window = false) => walls.push({ x, y, w, h, window });
  addWall(0, 0, width, T, true);
  addWall(0, 0, T, height, true);
  addWall(width - T, 0, T, height);
  // Bottom wall with the entrance gap.
  const doorHalf = 2.2;
  addWall(0, height - T, width / 2 - doorHalf, T);
  addWall(width / 2 + doorHalf, height - T, width / 2 - doorHalf, T);

  // Room walls: solid back and sides, front wall split around an open door.
  for (const room of rooms) {
    addWall(room.x, room.y, room.w, 0.25);
    addWall(room.x, room.y, 0.25, room.h);
    addWall(room.x + room.w - 0.25, room.y, 0.25, room.h);
    const frontY = room.y + room.h - 0.2;
    const gap = 1.6;
    addWall(room.x, frontY, room.w / 2 - gap, 0.25);
    addWall(room.x + room.w / 2 + gap, frontY, room.w / 2 - gap, 0.25);
  }

  // ---------------- walkable grid ----------------
  const walkable = makeGrid(width, height);
  for (const wall of walls) blockRect(walkable, wall);
  for (const desk of desks) {
    blockRect(walkable, rectOf(desk.x, desk.y, desk.w, desk.h));
    // The chair is walkable on purpose: characters reach it and sit on it.
  }
  for (const prop of props) if (prop.blocking) blockRect(walkable, prop);

  return { width, height, zones, desks, rooms, props, walls, walkable, entrance, ownerOffice, meetingRoom };
}

/** Desk of a role, if the department still has one. */
export function deskFor(floor: Floor, roleKey: string): Desk | undefined {
  return floor.desks.find((d) => d.roleKey === roleKey);
}

/** Zone of a department. */
export function zoneFor(floor: Floor, departmentKey: string): Zone | undefined {
  return floor.zones.find((z) => z.key === departmentKey);
}

export function roomFor(floor: Floor, id: RoomId): Room | undefined {
  return floor.rooms.find((r) => r.id === id);
}

/** The lounge/coffee/water/window/colleague spots an idle employee can wander to. */
export function idleSpots(floor: Floor, departmentKey: string): Point[] {
  const out: Point[] = [];
  for (const room of floor.rooms) for (const seat of room.seats) if (seat.kind === 'lounge') out.push({ x: seat.x, y: seat.y });
  for (const p of floor.props) if (p.spot) out.push(p.spot);
  for (const d of floor.desks) if (d.departmentKey === departmentKey) out.push({ x: d.seat.x, y: d.seat.y });
  return out;
}

/** The owner's waiting-board spot. */
export function ownerBoardSpot(floor: Floor): Point {
  return { x: floor.ownerOffice.x + 4.5, y: floor.ownerOffice.y + 2.4 };
}

/** Door-side spot where a waiting employee stands. */
export function ownerDoorSpot(floor: Floor): Point {
  return { x: floor.ownerOffice.door.x - 1.1, y: floor.ownerOffice.door.y - 1.3 };
}

export const floorMeta = { POD_W, POD_H, DESK_COLS, DESK_ROWS, MARGIN } as const;
