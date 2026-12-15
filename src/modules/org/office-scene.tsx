'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Html, OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import type { Dict } from '@/lib/i18n';
import type { Desk, Floor, Point, Prop } from './office-layout';
import { characterLookFor, isCellWalkable, ownerBoardSpot } from './office-layout';
import { createSimulation, findPath, turnTowards, type SimAgent, type Simulation } from './office-sim';
import { Character, ownerLook, type AvatarConfig, type CharacterPose } from './office-character';

/**
 * 3D office (React Three Fiber + drei). Every model is built from primitives, geometry and
 * materials are shared, and one useFrame loop advances the simulation for all ~50 people.
 * The scene is loaded client-only by the office UI, and stays mounted while the snapshot polls.
 */

export interface SceneEmployee {
  key: string;
  departmentKey: string;
  status: 'idle' | 'working' | 'waiting';
  currentTask: string | null;
  title: string;
  titleAr: string;
  unread: boolean;
  isHead?: boolean;
  isCeo?: boolean;
  human?: boolean;
  presence?: 'online' | 'away' | null;
}

export interface SceneApi {
  walkTo: (x: number, y: number) => void;
  interact: () => void;
}

export interface OfficeSceneProps {
  floor: Floor;
  employees: SceneEmployee[];
  lang: 'en' | 'ar';
  t: Dict;
  lite: boolean;
  reducedMotion: boolean;
  avatar: AvatarConfig;
  cameraMode: 'overview' | 'follow';
  focus: { x: number; y: number; nonce: number } | null;
  meeting: { departmentKey: string | null } | null;
  pending: number;
  onSelectEmployee: (roleKey: string, tab?: 'profile' | 'files' | 'tasks' | 'chat') => void;
  onMeeting: () => void;
  onWaiting: () => void;
  onCoffee: () => void;
  onCameraMode: (mode: 'overview' | 'follow') => void;
  onPositions: (positions: Record<string, Point>) => void;
  onReady: (api: SceneApi) => void;
  onHire: (departmentKey: string) => void;
  /** Roles hired since the last poll walk in from reception. */
  enterKeys?: string[];
  /** Triggers the delegation walk from the selected employee to the CEO office. */
  delegateSignal?: { key: string; nonce: number } | null;
  /** When the owner is on the 2D floor the canvas stays mounted but stops rendering. */
  active?: boolean;
}

const VIEW_DIR = new THREE.Vector3(0, 1.1, 0.85).normalize();
const SPEED = 1.4;
const RUN_SPEED = 2.7;

const nameOf = (lang: 'en' | 'ar', r: { title: string; titleAr: string }) => (lang === 'ar' && r.titleAr ? r.titleAr : r.title);

// Physical key positions (e.code), so WASD works on any keyboard layout, Arabic included.
const MOVE_KEYS: Record<string, string> = { KeyW: 'w', KeyA: 'a', KeyS: 's', KeyD: 'd', ArrowUp: 'arrowup', ArrowDown: 'arrowdown', ArrowLeft: 'arrowleft', ArrowRight: 'arrowright', ShiftLeft: 'shift', ShiftRight: 'shift' };

const toWorld = (floor: Floor, x: number, y: number): [number, number, number] => [x - floor.width / 2, 0, y - floor.height / 2];

const wallMat = new THREE.MeshStandardMaterial({ color: '#e7e5e4', roughness: 0.95 });
const wallTopMat = new THREE.MeshStandardMaterial({ color: '#d6d3d1', roughness: 0.95 });
const windowMat = new THREE.MeshStandardMaterial({ color: '#bae6fd', emissive: '#7dd3fc', emissiveIntensity: 0.35, roughness: 0.2 });
const woodMat = new THREE.MeshStandardMaterial({ color: '#c8a27a', roughness: 0.9 });
const woodDark = new THREE.MeshStandardMaterial({ color: '#8b5e3c', roughness: 0.85 });
const metalMat = new THREE.MeshStandardMaterial({ color: '#475569', roughness: 0.4, metalness: 0.35 });
const darkMat = new THREE.MeshStandardMaterial({ color: '#1f2937', roughness: 0.7 });
const chairMat = new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.8 });
const plantMat = new THREE.MeshStandardMaterial({ color: '#15803d', roughness: 0.9 });
const potMat = new THREE.MeshStandardMaterial({ color: '#b45309', roughness: 0.9 });
const boardMat = new THREE.MeshStandardMaterial({ color: '#0f172a', emissive: '#f59e0b', emissiveIntensity: 0.22, roughness: 0.6 });
const whiteMat = new THREE.MeshStandardMaterial({ color: '#e5e7eb', roughness: 0.7 });
const sofaMat = new THREE.MeshStandardMaterial({ color: '#1d4ed8', roughness: 0.9 });
const sofaBackMat = new THREE.MeshStandardMaterial({ color: '#1e40af', roughness: 0.9 });

const geo = {
  box: new THREE.BoxGeometry(1, 1, 1),
  cylinder: new THREE.CylinderGeometry(0.5, 0.5, 1, 16),
  sphere: new THREE.SphereGeometry(0.5, 16, 12),
  cone: new THREE.ConeGeometry(0.5, 1, 12),
};

function B({ p, s, m, cast = false, onClick }: { p: [number, number, number]; s: [number, number, number]; m: THREE.Material; cast?: boolean; onClick?: () => void }) {
  return (
    <mesh geometry={geo.box} position={p} scale={s} material={m} castShadow={cast} receiveShadow onClick={onClick ? (e) => { e.stopPropagation(); onClick(); } : undefined} />
  );
}

function Sign({ position, text, color = '#0f172a', sub, onClick }: { position: [number, number, number]; text: string; color?: string; sub?: string; onClick?: () => void }) {
  return (
    <Html position={position} center distanceFactor={22} zIndexRange={[15, 0]} style={{ pointerEvents: onClick ? 'auto' : 'none' }}>
      <button
        type="button"
        onClick={onClick ? (e) => { e.stopPropagation(); onClick(); } : undefined}
        className={onClick ? 'cursor-pointer whitespace-nowrap rounded-md px-2 py-1 text-center text-[11px] font-semibold text-white shadow-md hover:brightness-110' : 'whitespace-nowrap rounded-md px-2 py-1 text-center text-[11px] font-semibold text-white shadow-md'}
        style={{ background: color }}
      >
        {text}
        {sub && <div className="text-[9px] font-normal text-white/70">{sub}</div>}
      </button>
    </Html>
  );
}

function Walls({ floor }: { floor: Floor }) {
  return (
    <group>
      {floor.walls.map((w, i) => {
        const [x, , z] = toWorld(floor, w.x + w.w / 2, w.y + w.h / 2);
        return (
          <group key={i} position={[x, 0, z]}>
            <mesh geometry={geo.box} scale={[Math.max(w.w, 0.12), 1.35, Math.max(w.h, 0.12)]} position={[0, 0.675, 0]} material={wallMat} receiveShadow />
            <mesh geometry={geo.box} scale={[Math.max(w.w, 0.12), 0.06, Math.max(w.h, 0.12)]} position={[0, 1.38, 0]} material={wallTopMat} />
            {w.window && (
              <mesh geometry={geo.box} scale={[Math.max(w.w * 0.78, 0.1), 0.5, 0.06]} position={[0, 1.0, 0.06]} material={windowMat} />
            )}
          </group>
        );
      })}
    </group>
  );
}

function DepartmentSigns({ floor, lang, onHire }: { floor: Floor; lang: 'en' | 'ar'; onHire: (key: string) => void }) {
  return (
    <group>
      {floor.zones.map((zone) => {
        const [x, , z] = toWorld(floor, zone.sign.x, zone.sign.y);
        return <Sign key={zone.key} position={[x, 2.4, z]} text={lang === 'ar' && zone.nameAr ? zone.nameAr : zone.name} color={zone.color} sub={`${zone.roleKeys.length}`} onClick={() => onHire(zone.key)} />;
      })}
    </group>
  );
}

function ZoneCarpets({ floor }: { floor: Floor }) {
  return (
    <group>
      {floor.zones.map((zone) => {
        const [x, , z] = toWorld(floor, zone.x + zone.w / 2, zone.y + zone.h / 2);
        return (
          <mesh key={zone.key} rotation={[-Math.PI / 2, 0, 0]} position={[x, 0.012, z]} receiveShadow>
            <planeGeometry args={[zone.w - 0.5, zone.h - 0.5]} />
            <meshStandardMaterial color={zone.color} transparent opacity={0.16} roughness={1} />
          </mesh>
        );
      })}
    </group>
  );
}

function RoomSigns({ floor, lang, t, pending, onWaiting, onMeeting }: { floor: Floor; lang: 'en' | 'ar'; t: Dict; pending: number; onWaiting: () => void; onMeeting: () => void }) {
  const meeting = floor.meetingRoom;
  const ceo = floor.rooms.find((r) => r.id === 'ceo')!;
  const lounge = floor.rooms.find((r) => r.id === 'lounge')!;
  const owner = floor.ownerOffice;
  return (
    <group>
      <group onClick={(e) => { e.stopPropagation(); onMeeting(); }}>
        <Sign position={[...toWorld(floor, meeting.door.x, meeting.door.y + 0.6)].map((v, i) => (i === 1 ? 2.2 : v)) as [number, number, number]} text={t.officeMeetingRoom as string} color="#4338ca" />
      </group>
      <Sign position={[...toWorld(floor, ceo.door.x, ceo.door.y + 0.6)].map((v, i) => (i === 1 ? 2.1 : v)) as [number, number, number]} text={t.officeCeoOffice as string} color="#0f766e" />
      <group onClick={(e) => { e.stopPropagation(); onWaiting(); }}>
        <Sign position={[...toWorld(floor, owner.door.x, owner.door.y + 0.6)].map((v, i) => (i === 1 ? 2.1 : v)) as [number, number, number]} text={pending ? `${t.officeWaiting as string} · ${pending}` : (t.officeWaiting as string)} color="#b45309" />
      </group>
      <Sign position={[...toWorld(floor, lounge.door.x, lounge.door.y + 0.6)].map((v, i) => (i === 1 ? 2.1 : v)) as [number, number, number]} text={lang === 'ar' ? 'الاستراحة' : 'Lounge'} color="#15803d" />
    </group>
  );
}

function RoomFurniture({ floor }: { floor: Floor }) {
  return (
    <group>
      {floor.rooms.map((room) => {
        const [cx, , cz] = toWorld(floor, room.x + room.w / 2, room.y + room.h / 2);
        return (
          <mesh key={room.id} rotation={[-Math.PI / 2, 0, 0]} position={[cx, 0.006, cz]} receiveShadow>
            <planeGeometry args={[room.w - 0.6, room.h - 0.6]} />
            <meshStandardMaterial color={room.id === 'meeting' ? '#312e81' : room.id === 'lounge' ? '#14532d' : '#1e293b'} transparent opacity={0.28} roughness={1} />
          </mesh>
        );
      })}
      {floor.rooms.flatMap((room) =>
        room.seats
          .filter((s) => s.kind === 'meeting')
          .map((s) => {
            const [x, , z] = toWorld(floor, s.x, s.y);
            return (
              <group key={s.id} position={[x, 0, z]}>
                <mesh geometry={geo.cylinder} scale={[0.56, 0.09, 0.56]} position={[0, 0.46, 0]} material={chairMat} />
                <mesh geometry={geo.cylinder} scale={[0.1, 0.46, 0.1]} position={[0, 0.23, 0]} material={metalMat} />
              </group>
            );
          }),
      )}
    </group>
  );
}

function PropMesh({ floor, p, t, pending, onWaiting, onCoffee }: { floor: Floor; p: Prop; t: Dict; pending: number; onWaiting: () => void; onCoffee: () => void }) {
  const [x, , z] = toWorld(floor, p.x + p.w / 2, p.y + p.h / 2);
  const click = p.kind === 'board' ? onWaiting : p.kind === 'coffee' ? onCoffee : undefined;
  const group = (children: ReactNode) => (
    <group
      position={[x, 0, z]}
      onClick={click ? (e) => { e.stopPropagation(); click(); } : undefined}
      onPointerOver={click ? (e) => { e.stopPropagation(); document.body.style.cursor = 'pointer'; } : undefined}
      onPointerOut={click ? () => { document.body.style.cursor = 'auto'; } : undefined}
    >
      {children}
    </group>
  );
  if (p.kind === 'table') {
    return group(
      <>
        <B p={[0, 0.78, 0]} s={[p.w, 0.12, p.h]} m={woodDark} cast />
        <B p={[0, 0.38, 0]} s={[0.3, 0.76, 0.3]} m={metalMat} />
      </>,
    );
  }
  if (p.kind === 'desk') {
    return group(
      <>
        <B p={[0, 0.75, 0]} s={[p.w, 0.09, p.h]} m={woodDark} cast />
        {[-1, 1].flatMap((sx) => [-1, 1].map((sz) => <B key={`${sx}-${sz}`} p={[sx * (p.w / 2 - 0.15), 0.37, sz * (p.h / 2 - 0.12)]} s={[0.08, 0.74, 0.08]} m={metalMat} />))}
        <B p={[0, 1.15, -p.h / 2 + 0.15]} s={[0.85, 0.5, 0.06]} m={windowMat} />
      </>,
    );
  }
  if (p.kind === 'sofa') {
    return group(
      <>
        <B p={[0, 0.32, 0]} s={[p.w, 0.35, p.h]} m={sofaMat} cast />
        <B p={[0, 0.68, -p.h / 2 + 0.1]} s={[p.w, 0.55, 0.18]} m={sofaBackMat} />
      </>,
    );
  }
  if (p.kind === 'coffee') {
    return group(
      <>
        <B p={[0, 0.55, 0]} s={[0.75, 1.1, 0.55]} m={darkMat} cast />
        <B p={[0, 0.9, 0.3]} s={[0.5, 0.35, 0.05]} m={whiteMat} />
        <B p={[0, 0.45, 0.32]} s={[0.32, 0.08, 0.18]} m={metalMat} />
      </>,
    );
  }
  if (p.kind === 'water') {
    return group(
      <>
        <mesh geometry={geo.cylinder} scale={[0.24, 0.9, 0.24]} position={[0, 0.9, 0]} material={windowMat} />
        <B p={[0, 0.35, 0]} s={[0.5, 0.7, 0.4]} m={whiteMat} />
      </>,
    );
  }
  if (p.kind === 'plant') {
    return group(
      <>
        <mesh geometry={geo.cylinder} scale={[0.42, 0.42, 0.42]} position={[0, 0.21, 0]} material={potMat} castShadow />
        <mesh geometry={geo.sphere} scale={[0.7, 0.9, 0.7]} position={[0, 0.9, 0]} material={plantMat} castShadow />
      </>,
    );
  }
  if (p.kind === 'shelf') {
    return group(
      <>
        <B p={[0, 0.8, 0]} s={[p.w, 1.6, p.h]} m={woodDark} cast />
        {[0.4, 0.85, 1.3].map((y) => <B key={y} p={[0, y, 0.01]} s={[p.w * 0.9, 0.04, p.h + 0.02]} m={whiteMat} />)}
      </>,
    );
  }
  if (p.kind === 'reception') {
    return group(
      <>
        <B p={[0, 0.62, 0]} s={[p.w, 1.2, p.h]} m={woodDark} cast />
        <B p={[0, 1.3, 0]} s={[p.w + 0.2, 0.08, p.h + 0.15]} m={whiteMat} />
        <Sign position={[0, 1.9, 0]} text={t.officeReception as string} color="#0f766e" />
      </>,
    );
  }
  if (p.kind === 'board') {
    return group(
      <>
        <B p={[0, 0.9, 0]} s={[p.w, 0.9, 0.08]} m={boardMat} cast />
        <Sign position={[0, 1.85, 0]} text={pending ? `${t.officeWaiting as string} · ${pending}` : (t.officeWaiting as string)} color="#b45309" />
      </>,
    );
  }
  if (p.kind === 'window') {
    return group(<B p={[0, 0.95, 0]} s={[p.w, 0.55, Math.max(p.h, 0.06)]} m={windowMat} />);
  }
  return group(<B p={[0, 0.45, 0]} s={[p.w, 0.9, p.h]} m={woodDark} cast />);
}

function EmployeeDesk({ floor, desk, employee, onClick }: { floor: Floor; desk: Desk; employee: SceneEmployee; onClick: () => void }) {
  const [x, , z] = toWorld(floor, desk.x + desk.w / 2, desk.y + desk.h / 2);
  const working = employee.status === 'working';
  const color = employee.status === 'waiting' ? '#f59e0b' : working ? '#06b6d4' : '#64748b';
  return (
    <group
      position={[x, 0, z]}
      rotation={[0, (-desk.rot * Math.PI) / 180, 0]}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      onPointerOver={(e) => {
        e.stopPropagation();
        document.body.style.cursor = 'pointer';
      }}
      onPointerOut={() => {
        document.body.style.cursor = 'auto';
      }}
    >
      <B p={[0, 0.74, 0]} s={[desk.w, 0.09, desk.h]} m={woodMat} cast />
      {[-1, 1].flatMap((sx) => [-1, 1].map((sz) => <B key={`${sx}-${sz}`} p={[sx * (desk.w / 2 - 0.15), 0.36, sz * (desk.h / 2 - 0.12)]} s={[0.07, 0.72, 0.07]} m={metalMat} />))}
      {/* monitor + keyboard */}
      <B p={[0, 1.12, -desk.h / 2 + 0.16]} s={[0.82, 0.48, 0.05]} m={working ? windowMat : darkMat} />
      <B p={[0, 0.82, -desk.h / 2 + 0.2]} s={[0.28, 0.05, 0.18]} m={metalMat} />
      <B p={[0, 0.79, 0.12]} s={[0.6, 0.04, 0.2]} m={darkMat} />
      {/* chair at the seat */}
      <mesh geometry={geo.cylinder} scale={[0.6, 0.09, 0.6]} position={[0, 0.47, desk.seat.y - (desk.y + desk.h / 2)]} material={chairMat} />
      <B p={[0, 0.78, desk.seat.y - (desk.y + desk.h / 2) + 0.28]} s={[0.55, 0.52, 0.07]} m={chairMat} />
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.014, desk.seat.y - (desk.y + desk.h / 2)]}>
        <ringGeometry args={[0.28, 0.38, 24]} />
        <meshBasicMaterial color={color} transparent opacity={0.6} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.018, desk.seat.y - (desk.y + desk.h / 2)]}>
        <circleGeometry args={[0.2, 20]} />
        <meshBasicMaterial color={color} transparent opacity={0.35} />
      </mesh>
    </group>
  );
}

// ---------------- simulation runner ----------------

function FitCamera({ floor, enabled }: { floor: Floor; enabled: boolean }) {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const { width, height } = useThree((s) => s.size);
  useEffect(() => {
    if (!enabled) return;
    const vfov = (camera.fov * Math.PI) / 180;
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * (width / Math.max(height, 1)));
    const halfW = floor.width / 2 + 2;
    const halfD = floor.height / 2 + 2;
    const dist = Math.max(halfD / Math.tan(vfov / 2), halfW / Math.tan(hfov / 2)) * 1.05;
    camera.position.copy(VIEW_DIR.clone().multiplyScalar(dist));
    camera.lookAt(0, 0, 0.5);
    camera.updateProjectionMatrix();
  }, [camera, width, height, floor.width, floor.height, enabled]);
  return null;
}

function FocusCamera({ floor, focus }: { floor: Floor; focus: { x: number; y: number; nonce: number } | null }) {
  const camera = useThree((s) => s.camera);
  useEffect(() => {
    if (!focus) return;
    const [x, , z] = toWorld(floor, focus.x, focus.y);
    camera.position.set(x + 7, 10, z + 9);
    camera.lookAt(x, 0, z);
    camera.updateProjectionMatrix();
  }, [camera, floor, focus?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

function SimulationRunner({ sim, floor, employees, floorMeta, cameraMode, hovered, ownerRef, keysRef, onSelect, onPositions, onTick, onHoverEmployee, t }: {
  sim: Simulation;
  floor: Floor;
  employees: SceneEmployee[];
  floorMeta: { avatar: AvatarConfig; lang: 'en' | 'ar' };
  cameraMode: 'overview' | 'follow';
  t: Dict;
  hovered: string | null;
  ownerRef: RefObject<{ x: number; y: number; facing: number; path: Point[]; pathIndex: number; moving: boolean; drinkUntil: number }>;
  keysRef: RefObject<Set<string>>;
  onSelect: (key: string) => void;
  onPositions: (p: Record<string, Point>) => void;
  onTick: () => void;
  onHoverEmployee: (key: string | null) => void;
}) {
  const refs = useRef(new Map<string, THREE.Group>());
  const ownerGroup = useRef<THREE.Group>(null);
  const { camera } = useThree();
  const acc = useRef(0);
  const sendAcc = useRef(0);
  const nearRef = useRef('');
  const vel = useRef({ x: 0, y: 0 });
  const camYaw = useRef(0);
  const wasFollow = useRef(false);
  const [near, setNear] = useState<Set<string>>(new Set());

  const canStand = useCallback((x: number, y: number) => isCellWalkable(floor.walkable, Math.floor(x / floor.walkable.cell), Math.floor(y / floor.walkable.cell)), [floor]);

  useFrame((_state, delta) => {
    const dt = Math.min(delta, 0.1);
    sim.advance(dt);
    const o = ownerRef.current!;
    const keys = keysRef.current!;

    // Owner movement (WASD / arrows). Collision is checked against the walkable grid.
    let dx = 0;
    let dy = 0;
    if (keys.has('w') || keys.has('arrowup')) dy -= 1;
    if (keys.has('s') || keys.has('arrowdown')) dy += 1;
    if (keys.has('a') || keys.has('arrowleft')) dx -= 1;
    if (keys.has('d') || keys.has('arrowright')) dx += 1;
    const follow = cameraMode === 'follow';
    if (follow && !wasFollow.current) camYaw.current = o.facing;
    wasFollow.current = follow;
    // In follow view, keys are relative to the camera (W = away from camera), not to the map.
    let mx = dx;
    let my = dy;
    if (follow && (dx || dy)) {
      const y = camYaw.current;
      mx = -dy * Math.sin(y) - dx * Math.cos(y);
      my = -dy * Math.cos(y) + dx * Math.sin(y);
    }
    const len = Math.hypot(mx, my);
    const speed = keys.has('shift') ? RUN_SPEED : SPEED;
    const v = vel.current;
    // Ease velocity toward the target so starts and stops are smooth instead of instant.
    const accel = 1 - Math.exp(-dt * 12);
    v.x += ((len ? (mx / len) * speed : 0) - v.x) * accel;
    v.y += ((len ? (my / len) * speed : 0) - v.y) * accel;
    if (len || Math.hypot(v.x, v.y) > 0.05) {
      o.path = [];
      o.pathIndex = 0;
      const nx = o.x + v.x * dt;
      const ny = o.y + v.y * dt;
      if (canStand(nx, o.y)) o.x = nx;
      else v.x = 0;
      if (canStand(o.x, ny)) o.y = ny;
      else v.y = 0;
      if (len) o.facing = turnTowards(o.facing, Math.atan2(mx, my), 1 - Math.exp(-dt * 14));
      // Camera swings behind only while walking forward, so S and A/D never spin the view.
      if (follow && dy < 0) camYaw.current = turnTowards(camYaw.current, o.facing, 1 - Math.exp(-dt * 2));
      o.moving = true;
    } else if (o.path.length && o.pathIndex < o.path.length) {
      const target = o.path[o.pathIndex];
      const ddx = target.x - o.x;
      const ddy = target.y - o.y;
      const dist = Math.hypot(ddx, ddy);
      const speed = keys.has('shift') ? RUN_SPEED : SPEED;
      if (dist < 0.1) {
        o.x = target.x;
        o.y = target.y;
        o.pathIndex++;
      } else {
        const step = Math.min(dist, speed * dt);
        o.x += (ddx / dist) * step;
        o.y += (ddy / dist) * step;
        o.facing = turnTowards(o.facing, Math.atan2(ddx, ddy), 1 - Math.exp(-dt * 14));
        if (follow) camYaw.current = turnTowards(camYaw.current, o.facing, 1 - Math.exp(-dt * 2));
      }
      o.moving = true;
      if (o.pathIndex >= o.path.length) o.moving = false;
    } else {
      o.moving = false;
    }

    for (const [key, group] of refs.current) {
      const a = sim.agents[key];
      if (!a) continue;
      const [wx, , wz] = toWorld(floor, a.x, a.y);
      group.position.set(wx, 0, wz);
      group.rotation.y = a.facing;
    }
    if (ownerGroup.current) {
      const [wx, , wz] = toWorld(floor, o.x, o.y);
      ownerGroup.current.position.set(wx, 0, wz);
      ownerGroup.current.rotation.y = o.facing;
    }

    if (cameraMode === 'follow') {
      const [wx, , wz] = toWorld(floor, o.x, o.y);
      const back = 4.2;
      const desired = new THREE.Vector3(wx - Math.sin(camYaw.current) * back, 2.8, wz - Math.cos(camYaw.current) * back);
      camera.position.lerp(desired, 1 - Math.exp(-dt * 5));
      camera.lookAt(wx, 1.1, wz);
    }

    acc.current += dt;
    if (acc.current > 0.4) {
      acc.current = 0;
      const nearKeys: string[] = [];
      for (const [key, group] of refs.current) if (camera.position.distanceTo(group.position) < 13) nearKeys.push(key);
      const signature = nearKeys.join('|');
      if (signature !== nearRef.current) {
        nearRef.current = signature;
        setNear(new Set(nearKeys));
      }
      onTick();
    }
    sendAcc.current += dt;
    if (sendAcc.current > 0.75) {
      sendAcc.current = 0;
      const pos: Record<string, Point> = { __owner: { x: o.x, y: o.y } };
      for (const [key, a] of Object.entries(sim.agents)) pos[key] = { x: a.x, y: a.y };
      onPositions(pos);
    }
  });

  return (
    <>
      {employees.map((emp) => {
        const look = characterLookFor(emp.human ? `${emp.key}:human` : emp.key, emp.departmentKey);
        const agent = sim.agents[emp.key];
        if (!agent) return null;
        const live = {
          get pose(): CharacterPose {
            return agent.pose;
          },
          get moving() {
            return agent.pose === 'walk';
          },
          get typing() {
            return agent.typing;
          },
        };
        return (
          <group
            key={emp.key}
            ref={(g) => {
              if (g) refs.current.set(emp.key, g);
              else refs.current.delete(emp.key);
            }}
          >
            <Character
              look={look}
              pose={agent.pose}
              live={live}
              label={`${nameOf(floorMeta.lang, emp)}${emp.human ? ` · ${t.officeHumanLabel} · ${emp.presence === 'online' ? t.officePresenceOnline : t.officePresenceAway}` : ''}`}
              showLabel={hovered === emp.key || near.has(emp.key)}
              bubble={agent.bubble}
              unread={emp.unread}
              castShadow={false}
              phaseOffset={agent.rounded / 3}
              onClick={() => onSelect(emp.key)}
              onHover={(h) => onHoverEmployee(h ? emp.key : null)}
            />
          </group>
        );
      })}
      <group ref={ownerGroup}>
        <OwnerCharacter avatar={floorMeta.avatar} ownerRef={ownerRef} lang={floorMeta.lang} />
      </group>
    </>
  );
}

function OwnerCharacter({ avatar, ownerRef, lang }: { avatar: AvatarConfig; ownerRef: RefObject<{ moving: boolean; drinkUntil: number }>; lang: 'en' | 'ar' }) {
  const simTime = useRef(0);
  const look = useMemo(() => ownerLook(avatar), [avatar]);
  const live = {
    get pose(): CharacterPose {
      const o = ownerRef.current!;
      if (o.drinkUntil > simTime.current) return 'drink';
      return o.moving ? 'walk' : 'idle';
    },
    get moving() {
      return ownerRef.current!.moving;
    },
    get typing() {
      return false;
    },
  };
  useFrame((_s, d) => {
    simTime.current += Math.min(d, 0.1);
  });
  return <Character look={look} pose="idle" live={live} label={avatar.name || (lang === 'ar' ? 'أنت' : 'You')} showLabel isOwner castShadow={false} />;
}

// ---------------- root ----------------

export default function OfficeScene(props: OfficeSceneProps) {
  const { floor, employees, lite, reducedMotion, meeting, avatar, cameraMode, focus, onPositions, onReady, onCameraMode, onSelectEmployee, onCoffee, onMeeting, onWaiting, onHire, active = true } = props;
  const enterSignature = (props.enterKeys ?? []).join('|');
  const sim = useMemo(() => {
    const agents = employees.map((e) => ({ key: e.key, departmentKey: e.departmentKey, status: e.status, currentTask: e.currentTask, isHead: e.isHead, isCeo: e.isCeo }));
    return createSimulation({ floor, agents, seed: 20261130, lite, reducedMotion, enterFromEntrance: props.enterKeys });
  }, [floor, enterSignature]); // eslint-disable-line react-hooks/exhaustive-deps
  const [hovered, setHovered] = useState<string | null>(null);
  const [, setTick] = useState(0);
  const keysRef = useRef<Set<string>>(new Set());
  const ownerRef = useRef({ x: floor.ownerOffice.spawn.x, y: floor.ownerOffice.spawn.y, facing: Math.PI, path: [] as Point[], pathIndex: 0, moving: false, drinkUntil: 0 });
  const meetKey = meeting?.departmentKey ?? null;

  useEffect(() => {
    sim.setLite(lite);
    sim.setReducedMotion(reducedMotion);
  }, [sim, lite, reducedMotion]);

  useEffect(() => {
    sim.setAgents(employees.map((e) => ({ key: e.key, departmentKey: e.departmentKey, status: e.status, currentTask: e.currentTask, isHead: e.isHead, isCeo: e.isCeo })));
  }, [sim, employees]);

  const employeeSignature = employees.map((e) => `${e.key}:${e.departmentKey}:${e.isHead ? 1 : 0}:${e.isCeo ? 1 : 0}`).join(',');
  useEffect(() => {
    if (!meeting) sim.setMeeting(null);
    else if (meetKey) sim.setMeeting([meetKey]);
    else sim.setMeeting([...new Set(employees.map((e) => e.departmentKey))]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sim, meeting, meetKey, employeeSignature]);

  useEffect(() => {
    if (props.delegateSignal) sim.delegate(props.delegateSignal.key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sim, props.delegateSignal?.nonce]);

  const walkTo = useCallback((x: number, y: number) => {
    const o = ownerRef.current;
    o.path = findPath(floor.walkable, o, { x, y });
    o.pathIndex = 0;
    o.moving = true;
  }, [floor]);

  const interact = useCallback(() => {
    const o = ownerRef.current;
    let nearest: SimAgent | null = null;
    let best = 1.6;
    for (const a of Object.values(sim.agents)) {
      const d = Math.hypot(a.x - o.x, a.y - o.y);
      if (d < best) {
        best = d;
        nearest = a;
      }
    }
    if (nearest) {
      sim.talkWith(nearest.key, o);
      onSelectEmployee(nearest.key, 'chat');
      return;
    }
    if (Math.hypot(floor.meetingRoom.door.x - o.x, floor.meetingRoom.door.y - o.y) < 1.8) {
      onMeeting();
      return;
    }
    const board = ownerBoardSpot(floor);
    if (Math.hypot(board.x - o.x, board.y - o.y) < 2.6) {
      onWaiting();
      return;
    }
    const coffee = floor.props.find((p) => p.kind === 'coffee');
    if (coffee?.spot && Math.hypot(coffee.spot.x - o.x, coffee.spot.y - o.y) < 1.8) {
      ownerRef.current.drinkUntil = sim.time + 2;
      onCoffee();
    }
  }, [sim, floor, onSelectEmployee, onCoffee, onMeeting, onWaiting]);

  const modeRef = useRef(cameraMode);
  useEffect(() => {
    modeRef.current = cameraMode;
  }, [cameraMode]);
  useEffect(() => onReady({ walkTo, interact }), [onReady, walkTo, interact]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (!active) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest('input,textarea,select,[contenteditable="true"],[data-office-chat]')) return;
      const k = MOVE_KEYS[e.code];
      if (k) {
        keysRef.current.add(k);
        e.preventDefault();
      }
      if (e.code === 'KeyC' && !e.repeat) onCameraMode(modeRef.current === 'overview' ? 'follow' : 'overview');
      if (e.code === 'KeyE' && !e.repeat) interact();
    };
    const up = (e: KeyboardEvent) => {
      const k = MOVE_KEYS[e.code];
      if (k) keysRef.current.delete(k);
    };
    const blur = () => keysRef.current.clear();
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, [interact, onCameraMode, active]);

  const target: [number, number, number] = focus ? (() => { const [x, , z] = toWorld(floor, focus.x, focus.y); return [x, 0, z]; })() : [0, 0, 0.4];

  return (
    <Canvas
      shadows={!lite}
      frameloop={active ? 'always' : 'never'}
      dpr={[1, lite ? 1 : 1.5]}
      camera={{ position: [0, 27, 30], fov: 48, near: 0.1, far: 300 }}
      gl={{ antialias: true, powerPreference: 'high-performance' }}
      style={{ width: '100%', height: '100%' }}
      onPointerMissed={() => setHovered(null)}
    >
      <color attach="background" args={['#bae6fd']} />
      <fog attach="fog" args={['#bae6fd', 70, 140]} />
      <hemisphereLight args={['#e0f2fe', '#57534e', 1.0]} />
      <ambientLight intensity={0.32} />
      <directionalLight position={[18, 30, 12]} intensity={1.15} castShadow={!lite} shadow-mapSize-width={1024} shadow-mapSize-height={1024} shadow-camera-left={-45} shadow-camera-right={45} shadow-camera-top={45} shadow-camera-bottom={-45} />
      <FitCamera floor={floor} enabled={cameraMode === 'overview'} />
      {cameraMode === 'overview' && <FocusCamera floor={floor} focus={focus} />}

      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, 0, 0]}
        receiveShadow
        onPointerDown={(e) => {
          const p = e.point;
          walkTo(p.x + floor.width / 2, p.z + floor.height / 2);
        }}
      >
        <planeGeometry args={[floor.width, floor.height]} />
        <meshStandardMaterial color="#d6b98c" roughness={0.95} />
      </mesh>
      <ZoneCarpets floor={floor} />
      <Walls floor={floor} />
      <RoomFurniture floor={floor} />
      <DepartmentSigns floor={floor} lang={props.lang} onHire={onHire} />
      <RoomSigns floor={floor} lang={props.lang} t={props.t} pending={props.pending} onWaiting={props.onWaiting} onMeeting={props.onMeeting} />
      {floor.props.map((p) => <PropMesh key={p.id} floor={floor} p={p} t={props.t} pending={props.pending} onWaiting={props.onWaiting} onCoffee={onCoffee} />)}
      {floor.desks.map((desk) => {
        const emp = employees.find((e) => e.key === desk.roleKey);
        if (!emp) return null;
        return <EmployeeDesk key={desk.roleKey} floor={floor} desk={desk} employee={emp} onClick={() => onSelectEmployee(emp.key)} />;
      })}

      <SimulationRunner
        sim={sim}
        floor={floor}
        employees={employees}
        floorMeta={{ avatar, lang: props.lang }}
        t={props.t}
        cameraMode={cameraMode}
        hovered={hovered}
        ownerRef={ownerRef}
        keysRef={keysRef}
        onSelect={(k) => onSelectEmployee(k)}
        onPositions={onPositions}
        onTick={() => setTick((n) => n + 1)}
        onHoverEmployee={setHovered}
      />
      {cameraMode === 'overview' && (
        <OrbitControls
          enablePan={false}
          minDistance={8}
          maxDistance={Math.max(floor.width, floor.height) * 1.5}
          minPolarAngle={0.25}
          maxPolarAngle={Math.PI / 2.05}
          target={target}
        />
      )}
    </Canvas>
  );
}
