import { describe, expect, it } from 'vitest';
import { DEFAULT_ORG } from '@/modules/org/server/seed';
import { CELL, buildFloor, deskFor, isCellWalkable, ownerDoorSpot, type FloorDepartment } from '@/modules/org/office-layout';
import { astar, createSimulation, findPath, turnTowards, type SimAgentInput } from '@/modules/org/office-sim';

/** The simulation is pure and seeded, so all of this runs without React or three. */

const departments: FloorDepartment[] = DEFAULT_ORG.map((d) => ({ key: d.key, name: d.name, nameAr: d.nameAr, roles: d.roles.map((r) => ({ key: r.key })) }));
const floor = buildFloor(departments);

const employees: SimAgentInput[] = DEFAULT_ORG.flatMap((d) =>
  d.roles.map((r) => ({
    key: r.key,
    departmentKey: d.key,
    status: (r.level === 'ceo' ? 'working' : r.key === 'backend_dev' ? 'waiting' : 'idle') as SimAgentInput['status'],
    currentTask: r.level === 'ceo' ? 'Plan the quarter' : null,
    isCeo: r.level === 'ceo',
    isHead: r.level === 'head',
  })),
);

function advance(sim: ReturnType<typeof createSimulation>, seconds: number, step = 0.25) {
  for (let t = 0; t < seconds; t += step) sim.advance(step);
}

describe('office simulation', () => {
  it('A* returns a path made only of walkable cells', () => {
    const from = floor.ownerOffice.spawn;
    const to = floor.rooms.find((r) => r.id === 'lounge')!.spawn;
    const path = astar(floor.walkable, from, to);
    expect(path.length).toBeGreaterThan(2);
    for (const p of path) {
      expect(isCellWalkable(floor.walkable, Math.floor(p.x / CELL), Math.floor(p.y / CELL)), `blocked cell at ${p.x},${p.y}`).toBe(true);
    }
    expect(path[0].x).toBeCloseTo(Math.floor(from.x / CELL) * CELL + CELL / 2, 5);

    const smooth = findPath(floor.walkable, from, to);
    expect(smooth.length).toBeGreaterThanOrEqual(2);
    for (const p of smooth) expect(isCellWalkable(floor.walkable, Math.floor(p.x / CELL), Math.floor(p.y / CELL))).toBe(true);
  });

  it('a working agent ends up seated at its own desk', () => {
    const sim = createSimulation({ floor, agents: [{ key: 'backend_dev', departmentKey: 'eng_backend', status: 'working', currentTask: 'Add login API' }], seed: 7 });
    advance(sim, 10);
    const agent = sim.agentAt('backend_dev')!;
    const desk = deskFor(floor, 'backend_dev')!;
    expect(agent.pose).toBe('sit');
    expect(Math.hypot(agent.x - desk.seat.x, agent.y - desk.seat.y)).toBeLessThan(0.2);
    expect(agent.bubble).toBe('Add login API');
    expect(agent.typing).toBe(true);
  });

  it('an idle agent leaves its desk within 30 seconds and comes back', () => {
    const sim = createSimulation({ floor, agents: [{ key: 'flutter_dev', departmentKey: 'eng_mobile', status: 'idle' }], seed: 11 });
    const desk = deskFor(floor, 'flutter_dev')!;
    let left = false;
    for (let t = 0; t < 30; t += 0.25) {
      sim.advance(0.25);
      const a = sim.agentAt('flutter_dev')!;
      if (Math.hypot(a.x - desk.seat.x, a.y - desk.seat.y) > 0.6) {
        left = true;
        break;
      }
    }
    expect(left).toBe(true);

    let back = false;
    for (let t = 0; t < 300 && !back; t += 0.25) {
      sim.advance(0.25);
      const a = sim.agentAt('flutter_dev')!;
      if (a.mode === 'atDesk' && Math.hypot(a.x - desk.seat.x, a.y - desk.seat.y) < 0.4) back = true;
    }
    expect(back).toBe(true);
  });

  it('a waiting agent goes to the owner’s office door', () => {
    const sim = createSimulation({ floor, agents: [{ key: 'backend_dev', departmentKey: 'eng_backend', status: 'waiting' }], seed: 3 });
    advance(sim, 90);
    const agent = sim.agentAt('backend_dev')!;
    const door = ownerDoorSpot(floor);
    expect(agent.mode).toBe('atOwnerDoor');
    expect(agent.bubble).toBe('!');
    expect(Math.hypot(agent.x - door.x, agent.y - door.y)).toBeLessThan(1);
  });

  it('the same seed gives the same positions', () => {
    const a = createSimulation({ floor, agents: employees, seed: 99 });
    const b = createSimulation({ floor, agents: employees, seed: 99 });
    advance(a, 120, 0.2);
    advance(b, 120, 0.2);
    for (const key of Object.keys(a.agents)) {
      expect(a.agentAt(key)!.x).toBeCloseTo(b.agentAt(key)!.x, 9);
      expect(a.agentAt(key)!.y).toBeCloseTo(b.agentAt(key)!.y, 9);
      expect(a.agentAt(key)!.pose).toBe(b.agentAt(key)!.pose);
    }
  });

  it('lite mode keeps everyone at their desks', () => {
    const sim = createSimulation({ floor, agents: [{ key: 'flutter_dev', departmentKey: 'eng_mobile', status: 'idle' }], seed: 11, lite: true });
    const desk = deskFor(floor, 'flutter_dev')!;
    advance(sim, 60);
    const agent = sim.agentAt('flutter_dev')!;
    expect(Math.hypot(agent.x - desk.seat.x, agent.y - desk.seat.y)).toBeLessThan(0.2);
  });

  it('delegation walks to the CEO office and back', () => {
    const sim = createSimulation({ floor, agents: [{ key: 'backend_dev', departmentKey: 'eng_backend', status: 'working' }], seed: 4 });
    const desk = deskFor(floor, 'backend_dev')!;
    sim.delegate('backend_dev');
    let reachedCeo = false;
    for (let t = 0; t < 90; t += 0.25) {
      sim.advance(0.25);
      const a = sim.agentAt('backend_dev')!;
      if (a.mode === 'delegateWait') reachedCeo = true;
    }
    const after = sim.agentAt('backend_dev')!;
    expect(reachedCeo).toBe(true);
    expect(Math.hypot(after.x - desk.seat.x, after.y - desk.seat.y)).toBeLessThan(0.5);
  });
});

describe('turnTowards', () => {
  it('turns the short way across the -PI/PI seam', () => {
    // From just under PI to just over -PI is a small step, not a full spin.
    const r = turnTowards(Math.PI - 0.1, -Math.PI + 0.1, 1);
    expect(Math.abs(Math.atan2(Math.sin(r), Math.cos(r)) - (-Math.PI + 0.1))).toBeLessThan(1e-9);
    expect(Math.abs(r - (Math.PI - 0.1))).toBeCloseTo(0.2, 9);
  });
  it('moves part of the way for t < 1', () => {
    expect(turnTowards(0, 1, 0.5)).toBeCloseTo(0.5, 9);
  });
});
