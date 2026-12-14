'use client';

import { useMemo, useRef } from 'react';
import { Html } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { CharacterLook } from './office-layout';

/**
 * A person built only from primitives (no downloaded models or textures). Geometry and
 * materials are shared between all characters; the colour of the shirt comes from the
 * department, while skin, hair and trousers come from a hash of the role key.
 *
 * The component is "live": the scene mutates the simulation state every frame, and the
 * character only re-renders when its pose, label visibility or bubble changes.
 */

export type CharacterPose = 'walk' | 'sit' | 'idle' | 'talk' | 'drink';

export interface AvatarConfig {
  name: string;
  skin: string;
  hairStyle: 'short' | 'buzz' | 'long' | 'bun';
  hairColor: string;
  shirt: string;
}

export const SKIN_TONES = ['#f2d3b3', '#e8b98f', '#d9a06c', '#b97a4e', '#8f5b36', '#6a4326'];
export const HAIR_COLORS = ['#111827', '#3b2416', '#6b4423', '#b45309', '#d6d3d1', '#9ca3af'];
export const HAIR_STYLE_IDS = ['short', 'buzz', 'long', 'bun'] as const;
export const SHIRT_COLORS = ['#6366f1', '#0ea5e9', '#14b8a6', '#22c55e', '#eab308', '#f97316', '#ef4444', '#ec4899', '#a855f7', '#64748b'];

export const DEFAULT_AVATAR: AvatarConfig = {
  name: 'You',
  skin: SKIN_TONES[1],
  hairStyle: 'short',
  hairColor: HAIR_COLORS[1],
  shirt: SHIRT_COLORS[0],
};

export function ownerLook(config: AvatarConfig): CharacterLook {
  return {
    skin: config.skin,
    hairStyle: config.hairStyle,
    hairColor: config.hairColor,
    shirt: config.shirt,
    pants: '#1f2937',
  };
}

// ---------------- shared geometry ----------------

const G = {
  head: new THREE.SphereGeometry(0.17, 14, 12),
  hairCap: new THREE.SphereGeometry(0.182, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.58),
  hairBun: new THREE.SphereGeometry(0.08, 10, 8),
  hairBack: new THREE.BoxGeometry(0.3, 0.28, 0.1),
  eye: new THREE.SphereGeometry(0.022, 6, 6),
  neck: new THREE.CylinderGeometry(0.07, 0.08, 0.1, 8),
  torso: new THREE.CapsuleGeometry(0.2, 0.38, 4, 10),
  hip: new THREE.BoxGeometry(0.34, 0.16, 0.22),
  upperArm: new THREE.CapsuleGeometry(0.055, 0.22, 3, 8),
  lowerArm: new THREE.CapsuleGeometry(0.05, 0.2, 3, 8),
  hand: new THREE.SphereGeometry(0.055, 8, 6),
  leg: new THREE.CapsuleGeometry(0.075, 0.3, 3, 8),
  shoe: new THREE.BoxGeometry(0.15, 0.08, 0.25),
  nose: new THREE.ConeGeometry(0.025, 0.05, 6),
  coffee: new THREE.CylinderGeometry(0.05, 0.045, 0.09, 10),
};

const materialCache = new Map<string, THREE.MeshStandardMaterial>();

function mat(color: string, roughness = 0.75, metalness = 0.02): THREE.MeshStandardMaterial {
  const key = `${color}|${roughness}|${metalness}`;
  let m = materialCache.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color, roughness, metalness });
    materialCache.set(key, m);
  }
  return m;
}

function M({ color, roughness, metalness }: { color: string; roughness?: number; metalness?: number }) {
  return <primitive object={mat(color, roughness, metalness)} attach="material" />;
}

interface CharacterProps {
  look: CharacterLook;
  pose: CharacterPose;
  /** Live simulation state read every frame (avoids re-rendering 50 characters each tick). */
  live?: { readonly pose: CharacterPose; readonly moving: boolean; readonly typing: boolean };
  moving?: boolean;
  typing?: boolean;
  /** Label shown on hover / when close. */
  label?: string | null;
  showLabel?: boolean;
  bubble?: string | null;
  unread?: boolean;
  scale?: number;
  castShadow?: boolean;
  /** Deterministic animation offset so characters do not breathe in lockstep. */
  phaseOffset?: number;
  onClick?: () => void;
  onHover?: (hovered: boolean) => void;
  /** The avatar gets a subtle golden ring. */
  isOwner?: boolean;
}

export function Character({ look, pose, live, moving = false, typing = false, label, showLabel = false, bubble, unread = false, scale = 1, castShadow = false, phaseOffset = 0, onClick, onHover, isOwner = false }: CharacterProps) {
  const rig = useRef<THREE.Group>(null);
  const body = useRef<THREE.Group>(null);
  const head = useRef<THREE.Group>(null);
  const legL = useRef<THREE.Group>(null);
  const legR = useRef<THREE.Group>(null);
  const armL = useRef<THREE.Group>(null);
  const armR = useRef<THREE.Group>(null);
  const phase = useRef(phaseOffset);

  const lookKey = `${look.skin}-${look.hairStyle}-${look.hairColor}-${look.shirt}-${look.pants}`;
  const memoLook = useMemo(() => look, [lookKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const renderPose = live?.pose ?? pose;

  useFrame((_state, delta) => {
    const dt = Math.min(delta, 0.05);
    phase.current += dt;
    const t = phase.current;
    const activePose = live?.pose ?? pose;
    const isMoving = live?.moving ?? moving;
    const isTyping = live?.typing ?? typing;
    const seated = activePose === 'sit';
    const targetY = seated ? -0.3 : 0;
    if (rig.current) {
      rig.current.position.y = THREE.MathUtils.damp(rig.current.position.y, targetY, 10, dt);
    }
    if (isMoving) {
      const swing = Math.sin(t * 9) * 0.65;
      if (legL.current) legL.current.rotation.x = THREE.MathUtils.damp(legL.current.rotation.x, swing, 14, dt);
      if (legR.current) legR.current.rotation.x = THREE.MathUtils.damp(legR.current.rotation.x, -swing, 14, dt);
      if (armL.current) armL.current.rotation.x = THREE.MathUtils.damp(armL.current.rotation.x, -swing * 0.75, 14, dt);
      if (armR.current) armR.current.rotation.x = THREE.MathUtils.damp(armR.current.rotation.x, swing * 0.75, 14, dt);
      if (body.current) body.current.position.y = Math.abs(Math.sin(t * 9)) * 0.035;
    } else if (seated) {
      if (legL.current) legL.current.rotation.x = THREE.MathUtils.damp(legL.current.rotation.x, -1.45, 12, dt);
      if (legR.current) legR.current.rotation.x = THREE.MathUtils.damp(legR.current.rotation.x, -1.45, 12, dt);
      const type = isTyping ? Math.sin(t * 13) * 0.11 : 0;
      if (armL.current) {
        armL.current.rotation.x = THREE.MathUtils.damp(armL.current.rotation.x, -0.95 + type, 12, dt);
        armL.current.rotation.z = THREE.MathUtils.damp(armL.current.rotation.z, -0.18, 12, dt);
      }
      if (armR.current) {
        armR.current.rotation.x = THREE.MathUtils.damp(armR.current.rotation.x, -0.95 - type, 12, dt);
        armR.current.rotation.z = THREE.MathUtils.damp(armR.current.rotation.z, 0.18, 12, dt);
      }
      if (body.current) body.current.position.y = THREE.MathUtils.damp(body.current.position.y, 0, 10, dt);
    } else if (activePose === 'talk') {
      if (legL.current) legL.current.rotation.x = THREE.MathUtils.damp(legL.current.rotation.x, 0, 10, dt);
      if (legR.current) legR.current.rotation.x = THREE.MathUtils.damp(legR.current.rotation.x, 0, 10, dt);
      if (armL.current) {
        armL.current.rotation.x = THREE.MathUtils.damp(armL.current.rotation.x, -0.75 + Math.sin(t * 3.4) * 0.3, 8, dt);
        armL.current.rotation.z = THREE.MathUtils.damp(armL.current.rotation.z, -0.45, 8, dt);
      }
      if (armR.current) {
        armR.current.rotation.x = THREE.MathUtils.damp(armR.current.rotation.x, -0.55 + Math.cos(t * 3.1) * 0.3, 8, dt);
        armR.current.rotation.z = THREE.MathUtils.damp(armR.current.rotation.z, 0.42, 8, dt);
      }
      if (body.current) body.current.position.y = THREE.MathUtils.damp(body.current.position.y, 0, 10, dt);
    } else if (activePose === 'drink') {
      if (armR.current) {
        armR.current.rotation.x = THREE.MathUtils.damp(armR.current.rotation.x, -1.75, 10, dt);
        armR.current.rotation.z = THREE.MathUtils.damp(armR.current.rotation.z, 0.15, 10, dt);
      }
      if (armL.current) armL.current.rotation.x = THREE.MathUtils.damp(armL.current.rotation.x, 0, 10, dt);
      if (legL.current) legL.current.rotation.x = THREE.MathUtils.damp(legL.current.rotation.x, 0, 10, dt);
      if (legR.current) legR.current.rotation.x = THREE.MathUtils.damp(legR.current.rotation.x, 0, 10, dt);
    } else {
      const breathe = Math.sin(t * 1.7) * 0.012;
      if (legL.current) legL.current.rotation.x = THREE.MathUtils.damp(legL.current.rotation.x, 0, 8, dt);
      if (legR.current) legR.current.rotation.x = THREE.MathUtils.damp(legR.current.rotation.x, 0, 8, dt);
      if (armL.current) {
        armL.current.rotation.x = THREE.MathUtils.damp(armL.current.rotation.x, Math.sin(t * 1.7) * 0.04, 8, dt);
        armL.current.rotation.z = THREE.MathUtils.damp(armL.current.rotation.z, -0.08, 8, dt);
      }
      if (armR.current) {
        armR.current.rotation.x = THREE.MathUtils.damp(armR.current.rotation.x, -Math.sin(t * 1.7) * 0.04, 8, dt);
        armR.current.rotation.z = THREE.MathUtils.damp(armR.current.rotation.z, 0.08, 8, dt);
      }
      if (body.current) body.current.position.y = THREE.MathUtils.damp(body.current.position.y, breathe, 8, dt);
    }
    if (head.current) {
      const turn = activePose === 'idle' ? Math.sin(t * 0.55) * 0.3 + Math.sin(t * 0.21) * 0.15 : 0;
      head.current.rotation.y = THREE.MathUtils.damp(head.current.rotation.y, turn, 3, dt);
      head.current.rotation.x = THREE.MathUtils.damp(head.current.rotation.x, activePose === 'talk' ? Math.sin(t * 3) * 0.05 : 0, 4, dt);
    }
  });

  return (
    <group
      scale={scale}
      onClick={
        onClick
          ? (e) => {
              e.stopPropagation();
              onClick();
            }
          : undefined
      }
      onPointerOver={
        onHover
          ? (e) => {
              e.stopPropagation();
              document.body.style.cursor = 'pointer';
              onHover(true);
            }
          : undefined
      }
      onPointerOut={
        onHover
          ? () => {
              document.body.style.cursor = 'auto';
              onHover(false);
            }
          : undefined
      }
    >
      <group ref={rig}>
        <group ref={body}>
          {/* hips / torso */}
          <mesh geometry={G.hip} position={[0, 0.82, 0]} castShadow={castShadow}>
            <M color={memoLook.pants} />
          </mesh>
          <mesh geometry={G.torso} position={[0, 1.2, 0]} castShadow={castShadow}>
            <M color={memoLook.shirt} roughness={0.8} />
          </mesh>
          {/* legs */}
          <group ref={legL} position={[-0.11, 0.82, 0]}>
            <mesh geometry={G.leg} position={[0, -0.25, 0]} castShadow={castShadow}>
              <M color={memoLook.pants} />
            </mesh>
            <mesh geometry={G.shoe} position={[0, -0.52, 0.06]} castShadow={castShadow}>
              <M color="#111827" roughness={0.6} />
            </mesh>
          </group>
          <group ref={legR} position={[0.11, 0.82, 0]}>
            <mesh geometry={G.leg} position={[0, -0.25, 0]} castShadow={castShadow}>
              <M color={memoLook.pants} />
            </mesh>
            <mesh geometry={G.shoe} position={[0, -0.52, 0.06]} castShadow={castShadow}>
              <M color="#111827" roughness={0.6} />
            </mesh>
          </group>
          {/* arms */}
          <group ref={armL} position={[-0.29, 1.46, 0]}>
            <mesh geometry={G.upperArm} position={[0, -0.16, 0]} castShadow={castShadow}>
              <M color={memoLook.shirt} roughness={0.8} />
            </mesh>
            <mesh geometry={G.lowerArm} position={[0, -0.42, 0]} castShadow={castShadow}>
              <M color={memoLook.skin} />
            </mesh>
            <mesh geometry={G.hand} position={[0, -0.58, 0]} castShadow={castShadow}>
              <M color={memoLook.skin} />
            </mesh>
          </group>
          <group ref={armR} position={[0.29, 1.46, 0]}>
            <mesh geometry={G.upperArm} position={[0, -0.16, 0]} castShadow={castShadow}>
              <M color={memoLook.shirt} roughness={0.8} />
            </mesh>
            <mesh geometry={G.lowerArm} position={[0, -0.42, 0]} castShadow={castShadow}>
              <M color={memoLook.skin} />
            </mesh>
            <mesh geometry={G.hand} position={[0, -0.58, 0]} castShadow={castShadow}>
              <M color={memoLook.skin} />
            </mesh>
            {renderPose === 'drink' && (
              <mesh geometry={G.coffee} position={[0, -0.68, 0.02]}>
                <M color="#f8fafc" roughness={0.4} />
              </mesh>
            )}
          </group>
          {/* neck + head */}
          <mesh geometry={G.neck} position={[0, 1.58, 0]} castShadow={castShadow}>
            <M color={memoLook.skin} />
          </mesh>
          <group ref={head} position={[0, 1.73, 0]}>
            <mesh geometry={G.head} castShadow={castShadow}>
              <M color={memoLook.skin} roughness={0.62} />
            </mesh>
            <mesh geometry={G.eye} position={[-0.06, 0.02, 0.15]}>
              <M color="#0f172a" roughness={0.3} />
            </mesh>
            <mesh geometry={G.eye} position={[0.06, 0.02, 0.15]}>
              <M color="#0f172a" roughness={0.3} />
            </mesh>
            <mesh geometry={G.nose} position={[0, -0.01, 0.18]} rotation={[Math.PI / 2, 0, 0]}>
              <M color={memoLook.skin} />
            </mesh>
            {/* hair styles */}
            {memoLook.hairStyle === 'short' && (
              <mesh geometry={G.hairCap} position={[0, 0.035, 0]} scale={[1.04, 0.95, 1.04]}>
                <M color={memoLook.hairColor} roughness={0.9} />
              </mesh>
            )}
            {memoLook.hairStyle === 'buzz' && (
              <mesh geometry={G.hairCap} position={[0, 0.05, 0]} scale={[0.99, 0.72, 0.99]}>
                <M color={memoLook.hairColor} roughness={0.95} />
              </mesh>
            )}
            {memoLook.hairStyle === 'long' && (
              <>
                <mesh geometry={G.hairCap} position={[0, 0.035, 0]} scale={[1.05, 0.98, 1.05]}>
                  <M color={memoLook.hairColor} roughness={0.9} />
                </mesh>
                <mesh geometry={G.hairBack} position={[0, -0.08, -0.13]}>
                  <M color={memoLook.hairColor} roughness={0.9} />
                </mesh>
              </>
            )}
            {memoLook.hairStyle === 'bun' && (
              <>
                <mesh geometry={G.hairCap} position={[0, 0.035, 0]} scale={[1.03, 0.9, 1.03]}>
                  <M color={memoLook.hairColor} roughness={0.9} />
                </mesh>
                <mesh geometry={G.hairBun} position={[0, 0.22, -0.04]}>
                  <M color={memoLook.hairColor} roughness={0.9} />
                </mesh>
              </>
            )}
          </group>
          {isOwner && (
            <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.012, 0]}>
              <ringGeometry args={[0.36, 0.46, 28]} />
              <meshBasicMaterial color="#fbbf24" transparent opacity={0.7} />
            </mesh>
          )}
        </group>
      </group>
      {unread && (
        <mesh position={[0, 2.08, 0]}>
          <sphereGeometry args={[0.075, 10, 8]} />
          <meshBasicMaterial color="#ef4444" />
        </mesh>
      )}
      {showLabel && label && (
        <Html position={[0, 2.2, 0]} center distanceFactor={14} zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
          <div className="whitespace-nowrap rounded-md border border-slate-600/70 bg-slate-950/90 px-1.5 py-0.5 text-[10px] font-medium text-slate-100 shadow-lg">{label}</div>
        </Html>
      )}
      {bubble && (showLabel || bubble === '!') && (
        <Html position={[0, 2.42, 0]} center distanceFactor={14} zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
          <div className={bubble === '!' ? 'flex size-6 items-center justify-center rounded-full bg-amber-400 text-sm font-bold text-slate-900 shadow-lg' : 'max-w-[150px] truncate rounded-lg border border-cyan-500/50 bg-slate-950/90 px-2 py-0.5 text-[9px] text-cyan-100 shadow-lg'}>{bubble}</div>
        </Html>
      )}
    </group>
  );
}
