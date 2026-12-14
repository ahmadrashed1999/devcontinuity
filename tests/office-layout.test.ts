import { describe, expect, it } from 'vitest';
import { DEFAULT_ORG } from '@/modules/org/server/seed';
import {
  CELL,
  STATUS_COLOR,
  buildFloor,
  type Floor,
  type FloorDepartment,
  type Rect,
  isCellWalkable,
  reachable,
  type Point,
} from '@/modules/org/office-layout';

/** One generated layout feeds both views, the simulation and the mini-map. */

function departments(extraFor?: { key: string; roleKey: string }): FloorDepartment[] {
  return DEFAULT_ORG.map((d) => ({
    key: d.key,
    name: d.name,
    nameAr: d.nameAr,
    roles: [...d.roles.map((r) => ({ key: r.key })), ...(extraFor && extraFor.key === d.key ? [{ key: extraFor.roleKey }] : [])],
  }));
}

const floor = buildFloor(departments());
const allRoles = DEFAULT_ORG.flatMap((d) => d.roles.map((r) => ({ ...r, departmentKey: d.key })));

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

const cellWalkable = (f: Floor, p: Point) => isCellWalkable(f.walkable, Math.floor(p.x / CELL), Math.floor(p.y / CELL));

describe('generated office floor', () => {
  it('gives every enabled role exactly one desk', () => {
    const keys = floor.desks.map((d) => d.roleKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.sort()).toEqual(allRoles.map((r) => r.key).sort());
    expect(floor.zones).toHaveLength(DEFAULT_ORG.length);
    for (const zone of floor.zones) {
      expect(zone.w).toBeGreaterThan(0);
      expect(zone.h).toBeGreaterThan(0);
      expect(zone.color).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it('keeps every desk inside its department zone', () => {
    for (const desk of floor.desks) {
      const zone = floor.zones.find((z) => z.key === desk.departmentKey)!;
      expect(desk.x).toBeGreaterThanOrEqual(zone.x);
      expect(desk.y).toBeGreaterThanOrEqual(zone.y);
      expect(desk.x + desk.w).toBeLessThanOrEqual(zone.x + zone.w);
      expect(desk.y + desk.h).toBeLessThanOrEqual(zone.y + zone.h);
      expect(desk.seat.x).toBeGreaterThanOrEqual(zone.x);
      expect(desk.seat.y).toBeLessThanOrEqual(zone.y + zone.h);
    }
  });

  it('never overlaps two desks or two pieces of furniture', () => {
    const desks = floor.desks.map((d) => ({ id: d.roleKey, x: d.x, y: d.y, w: d.w, h: d.h }));
    for (let i = 0; i < desks.length; i++) {
      for (let j = i + 1; j < desks.length; j++) {
        expect(overlaps(desks[i], desks[j]), `${desks[i].id} overlaps ${desks[j].id}`).toBe(false);
      }
    }
    const furniture = floor.props.filter((p) => p.blocking);
    for (const p of furniture) {
      for (const d of desks) expect(overlaps(p, d), `${p.id} overlaps desk ${d.id}`).toBe(false);
    }
    for (let i = 0; i < furniture.length; i++) {
      for (let j = i + 1; j < furniture.length; j++) {
        expect(overlaps(furniture[i], furniture[j]), `${furniture[i].id} overlaps ${furniture[j].id}`).toBe(false);
      }
    }
  });

  it('reaches every chair, room seat and lounge spot from the owner office', () => {
    const from = floor.ownerOffice.spawn;
    for (const desk of floor.desks) {
      expect(cellWalkable(floor, desk.seat), `chair of ${desk.roleKey} is blocked`).toBe(true);
      expect(reachable(floor.walkable, from, desk.seat), `cannot reach chair of ${desk.roleKey}`).toBe(true);
    }
    expect(floor.meetingRoom.seats).toHaveLength(12);
    for (const room of floor.rooms) {
      for (const seat of room.seats) {
        expect(cellWalkable(floor, seat), `seat ${seat.id} is blocked`).toBe(true);
        expect(reachable(floor.walkable, from, seat), `cannot reach seat ${seat.id}`).toBe(true);
      }
    }
    for (const prop of floor.props) {
      if (!prop.spot) continue;
      expect(reachable(floor.walkable, from, prop.spot), `cannot reach spot of ${prop.id}`).toBe(true);
    }
    expect(reachable(floor.walkable, from, floor.entrance)).toBe(true);
  });

  it('is deterministic and only adds a desk when a role is hired', () => {
    const again = buildFloor(departments());
    expect(again.width).toBe(floor.width);
    expect(again.desks).toEqual(floor.desks);
    expect(again.zones).toEqual(floor.zones);

    const extra = buildFloor(departments({ key: 'design', roleKey: 'brand_designer' }));
    expect(extra.desks).toHaveLength(floor.desks.length + 1);
    const added = extra.desks.find((d) => d.roleKey === 'brand_designer')!;
    expect(added.departmentKey).toBe('design');
    for (const zone of floor.zones) {
      const zoneAfter = extra.zones.find((z) => z.key === zone.key)!;
      expect({ x: zoneAfter.x, y: zoneAfter.y, w: zoneAfter.w, h: zoneAfter.h, color: zoneAfter.color, sign: zoneAfter.sign }).toEqual({ x: zone.x, y: zone.y, w: zone.w, h: zone.h, color: zone.color, sign: zone.sign });
      for (const desk of floor.desks.filter((d) => d.departmentKey === zone.key)) {
        expect(extra.desks.find((d) => d.roleKey === desk.roleKey)).toEqual(desk);
      }
    }
  });

  it('defines the three status colours', () => {
    expect(Object.keys(STATUS_COLOR).sort()).toEqual(['idle', 'waiting', 'working']);
    for (const c of Object.values(STATUS_COLOR)) expect(c).toMatch(/^#[0-9a-f]{6}$/i);
  });
});
