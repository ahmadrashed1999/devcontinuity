'use client';

import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { AlertTriangle, ArrowUpRight, Briefcase, Building2, Camera, Check, Clock, Loader2, Map as MapIcon, MessageSquare, Pencil, RotateCw, Search, Send, Sparkles, Trash2, Users, X } from 'lucide-react';
import { createPortal } from 'react-dom';
import { api } from '@/lib/api';
import { Md } from '@/components/dc/common';
import type { Dict } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { DecisionCard, type Decision } from './ui';
import { STATUS_COLOR, buildFloor, departmentColor, type Floor, type Point } from './office-layout';
import { createSimulation } from './office-sim';
import { DEFAULT_AVATAR, HAIR_COLORS, HAIR_STYLE_IDS, SHIRT_COLORS, SKIN_TONES, type AvatarConfig } from './office-character';

/**
 * Virtual Office: a living floor of the owner's whole company, plus the employee panel,
 * hiring, orders, activity and the owner's avatar. The 3D scene is client-only and lazily
 * loaded; the 2D SVG floor is the fallback and draws from the same generated layout.
 */

const OfficeScene = dynamic(() => import('./office-scene'), { ssr: false, loading: () => <div className="h-[640px] w-full animate-pulse rounded-xl border border-border bg-card" /> });

function detectWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    return !!(canvas.getContext('webgl2') || canvas.getContext('webgl'));
  } catch {
    return false;
  }
}

export interface OfficeRole {
  id: string;
  key: string;
  title: string;
  titleAr: string;
  level: string;
  kind?: 'agent' | 'human';
  userId?: string | null;
  user?: { id: string; name: string; email: string } | null;
  presence?: 'online' | 'away' | null;
  reportsToKey: string | null;
  executor: string;
  modelRoute: string;
  autonomy: string;
  enabled: boolean;
  instructions: string;
  departmentKey: string;
  departmentName: string;
  departmentNameAr: string;
  status: 'idle' | 'working' | 'waiting';
  open: number;
  waiting: number;
  files: number;
  currentTask: string | null;
  lastReplyAt: string | null;
}

export interface OfficeDepartment {
  id: string;
  key: string;
  name: string;
  nameAr: string;
  enabled: boolean;
  roles: OfficeRole[];
}

export interface OfficeSnapshotData {
  seeded: boolean;
  pending: number;
  departments: OfficeDepartment[];
  roles: OfficeRole[];
  formerRoles?: OfficeRole[];
  killSwitch: boolean;
}

export interface OfficeFile {
  name: string;
  content: string;
  bytes: number;
  truncated: boolean;
}

interface OfficeTask {
  id: string;
  title: string;
  description: string | null;
  type: string;
  status: string;
  result: string | null;
  orderId: string | null;
  updatedAt: string;
}

interface ChatMessage {
  id: string;
  role: string;
  content: string;
  model: string | null;
  at: string;
  authorUserId?: string | null;
  authorName?: string | null;
  authorEmail?: string | null;
}

interface DirectoryUser { id: string; name: string; email: string }
interface RoleDetail {
  role: { id: string; key: string; title: string; titleAr: string; level: string; kind?: 'agent' | 'human'; userId?: string | null; user?: DirectoryUser | null; presence?: 'online' | 'away' | null; instructions: string; autonomy: string; executor: string; modelRoute: string; reportsToKey: string | null; enabled: boolean; departmentKey: string; departmentName: string };
  files: OfficeFile[];
  tasks: OfficeTask[];
  chat: { threadId: string | null; messages: ChatMessage[] };
}

interface Plan {
  summary?: string;
  initiatives?: { title: string; goal: string; tasks: { title: string; roleKey: string; type: string }[] }[];
}

interface OrderItem {
  id: string;
  parentId: string | null;
  kind: string;
  type: string;
  title: string;
  status: string;
  roleKey: string | null;
  executor: string | null;
  branch: string | null;
  costUsd: number;
  result: string | null;
  updatedAt: string;
}

interface OrderDetail {
  order: { id: string; title: string; status: string; plan: Plan | null; costUsd: number; error: string | null; departmentKey?: string | null };
  items: OrderItem[];
  decisions: Decision[];
}

interface OrderRow {
  id: string;
  title: string;
  status: string;
  departmentKey: string | null;
  costUsd: number;
  createdAt: string;
  _count: { workItems: number };
}

interface ActivityRun {
  id: string;
  status: string;
  startedAt: string;
  role?: { title: string; key?: string } | null;
  workItem?: { id: string; title: string; orderId?: string | null } | null;
}

interface ActivityData {
  running: ActivityRun[];
  recent: ActivityRun[];
  killSwitch: boolean;
}

type Tab = 'floor' | 'org' | 'rules' | 'library' | 'team' | 'waiting';
type RoleTab = 'profile' | 'files' | 'tasks' | 'chat';

const WORK_KEY: Record<string, keyof Dict> = {
  planned: 'officeStatusPlanned',
  queued: 'officeStatusQueued',
  running: 'officeStatusRunning',
  changes_requested: 'officeStatusChanges',
  head_review: 'officeStatusHeadReview',
  qa: 'officeStatusQa',
  security_review: 'officeStatusSecurity',
  owner_review: 'officeStatusOwnerReview',
  waiting_human: 'officeStatusWaitingHuman',
  done: 'officeStatusDone',
  rejected: 'officeStatusRejected',
  failed: 'officeStatusFailed',
  blocked: 'officeStatusBlocked',
  cancelled: 'officeStatusCancelled',
};

const STATUS_KEY: Record<string, keyof Dict> = { idle: 'officeIdle', working: 'officeWorking', waiting: 'officeWaitingOwner' };

function workLabel(t: Dict, status: string): string {
  const k = WORK_KEY[status];
  return k ? t[k] : status.replace(/_/g, ' ');
}

function roleName(t: Dict, lang: 'en' | 'ar', role: { title: string; titleAr: string }): string {
  return lang === 'ar' && role.titleAr ? role.titleAr : role.title;
}

function deptName(lang: 'en' | 'ar', d: { name: string; nameAr: string }): string {
  return lang === 'ar' && d.nameAr ? d.nameAr : d.name;
}

function errorText(t: Dict, e: unknown): string {
  return (t.officeError as string).replace('{message}', (e as Error).message);
}

function fill(template: string, values: Record<string, string | number>): string {
  return Object.entries(values).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, String(v)), template);
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private mode: the value still works for this session */
  }
}

function slugKey(title: string, departmentKey: string): string {
  const base = title.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24) || 'employee';
  return `${base}_${departmentKey.slice(0, 6)}_${Date.now().toString(36).slice(-4)}`.slice(0, 40);
}

// ---------------- sheet ----------------
function Sheet({ title, subtitle, onClose, t, children, wide }: { title: string; subtitle?: string; onClose: () => void; t: Dict; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-[1px]" onClick={onClose} aria-hidden="true" />
      <aside
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={cn('absolute inset-y-0 end-0 flex w-full flex-col border-s border-border bg-card shadow-2xl outline-none', wide ? 'max-w-2xl' : 'max-w-xl')}
      >
        <header className="flex items-start gap-2 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <h2 className="truncate font-semibold text-white">{title}</h2>
            {subtitle && <p className="truncate text-xs text-muted-foreground">{subtitle}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label={t.officeClose} className="ms-auto rounded-md p-1 text-slate-400 hover:bg-secondary hover:text-white">
            <X className="size-4" />
          </button>
        </header>
        <div className="flex-1 overflow-auto p-4">{children}</div>
      </aside>
    </div>
  );
}

// ---------------- 2D floor ----------------
function Floor2D({
  floor,
  roles,
  positions,
  t,
  lang,
  onSelect,
  onWaiting,
  onMeeting,
  onCoffee,
  onHire,
}: {
  floor: Floor;
  roles: OfficeRole[];
  positions: Record<string, Point>;
  t: Dict;
  lang: 'en' | 'ar';
  onSelect: (key: string) => void;
  onWaiting: () => void;
  onMeeting: () => void;
  onCoffee: () => void;
  onHire: (departmentKey: string) => void;
}) {
  const byKey = useMemo(() => new Map(roles.map((r) => [r.key, r])), [roles]);
  const board = floor.props.find((p) => p.kind === 'board');
  const signWidth = (zone: Floor['zones'][number]) => Math.max(4.5, (lang === 'ar' && zone.nameAr ? zone.nameAr : zone.name).length * 0.5);
  const coffee = floor.props.find((p) => p.kind === 'coffee');
  const click = (fn: () => void) => ({
    role: 'button',
    tabIndex: 0,
    onClick: fn,
    onKeyDown: (e: ReactKeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        fn();
      }
    },
    className: 'cursor-pointer focus:outline-none focus-visible:opacity-80',
  });
  return (
    <svg viewBox={`0 0 ${floor.width} ${floor.height}`} role="group" aria-label={t.officeFloor} className="h-full w-full rounded-xl bg-[#d6b98c]">
      <rect width={floor.width} height={floor.height} fill="#d6b98c" />
      <defs>
        <pattern id="office-wood" width="3" height="0.5" patternUnits="userSpaceOnUse">
          <path d="M0 0 H3" stroke="#c8a27a" strokeWidth="0.03" />
        </pattern>
      </defs>
      <rect width={floor.width} height={floor.height} fill="url(#office-wood)" />
      {floor.zones.map((zone) => (
        <g key={zone.key}>
          <rect x={zone.x} y={zone.y} width={zone.w} height={zone.h} rx={0.6} fill={zone.color} opacity={0.16} />
          <g {...click(() => onHire(zone.key))}>
            <rect x={zone.sign.x - 0.2} y={zone.sign.y - 0.55} width={signWidth(zone)} height={1.4} rx={0.25} fill={zone.color} />
            {/* centred so the name stays inside the sign in both LTR and RTL */}
            <text x={zone.sign.x - 0.2 + signWidth(zone) / 2} y={zone.sign.y + 0.4} textAnchor="middle" fontSize={0.9} fill="#fff" fontWeight={700}>
              {lang === 'ar' && zone.nameAr ? zone.nameAr : zone.name}
            </text>
          </g>
        </g>
      ))}
      {floor.walls.map((w, i) => (
        <rect key={i} x={w.x} y={w.y} width={w.w} height={w.h} fill={w.window ? '#7dd3fc' : '#e7e5e4'} stroke="#a8a29e" strokeWidth={0.05} />
      ))}
      {floor.rooms.map((room) => (
        <g key={room.id}>
          <rect x={room.x} y={room.y} width={room.w} height={room.h} fill={room.id === 'meeting' ? '#312e81' : room.id === 'lounge' ? '#14532d' : '#1e293b'} opacity={0.16} />
          {room.seats.map((s) => (
            <circle key={s.id} cx={s.x} cy={s.y} r={0.32} fill="#1e293b" stroke="#475569" strokeWidth={0.08} />
          ))}
        </g>
      ))}
      {floor.props.map((p) => {
        const common = { x: p.x, y: p.y, width: p.w, height: p.h };
        if (p.kind === 'plant') {
          return (
            <g key={p.id}>
              <rect x={p.x} y={p.y + p.h * 0.55} width={p.w} height={p.h * 0.45} rx={0.1} fill="#b45309" />
              <circle cx={p.x + p.w / 2} cy={p.y + p.h * 0.4} r={p.w * 0.6} fill="#15803d" />
            </g>
          );
        }
        if (p.kind === 'coffee') return <rect key={p.id} {...common} rx={0.12} fill="#334155" stroke="#0ea5e9" strokeWidth={0.06} onClick={onCoffee} className="cursor-pointer" />;
        if (p.kind === 'water') return <rect key={p.id} {...common} rx={0.12} fill="#bae6fd" />;
        if (p.kind === 'sofa') return <rect key={p.id} {...common} rx={0.25} fill="#1d4ed8" />;
        if (p.kind === 'board') return <rect key={p.id} {...common} rx={0.12} fill="#b45309" onClick={onWaiting} className="cursor-pointer" />;
        if (p.kind === 'window') return <rect key={p.id} {...common} fill="#7dd3fc" opacity={0.9} />;
        if (p.kind === 'shelf') return <rect key={p.id} {...common} rx={0.12} fill="#475569" />;
        return <rect key={p.id} {...common} rx={0.12} fill="#8b5e3c" stroke="#5b3a20" strokeWidth={0.04} />;
      })}
      {floor.desks.map((desk) => {
        const role = byKey.get(desk.roleKey);
        if (!role) return null;
        const color = STATUS_COLOR[role.status];
        const human = role.kind === 'human';
        const label = `${fill(t.officeDesk as string, { name: roleName(t, lang, role), role: role.key, status: t[STATUS_KEY[role.status]] as string })} · ${human ? t.officeHumanLabel : t.officeAgentLabel}${human ? ` (${role.presence === 'online' ? t.officePresenceOnline : t.officePresenceAway})` : ''}`;
        return (
          <g key={desk.roleKey} {...click(() => onSelect(role.key))} aria-label={label}>
            <title>{label}</title>
            <circle cx={desk.seat.x} cy={desk.seat.y} r={0.28} fill="#111827" stroke={human ? '#38bdf8' : '#334155'} strokeWidth={human ? 0.1 : 0.05} />
            <rect x={desk.x} y={desk.y} width={desk.w} height={desk.h} rx={0.14} fill={human ? '#dbeafe' : '#f5f0e6'} stroke={human ? '#0284c7' : '#a8a29e'} strokeWidth={human ? 0.08 : 0.05} />
            <rect x={desk.x + 0.12} y={desk.y + 0.1} width={0.5} height={0.35} rx={0.05} fill="#0f172a" />
            <rect x={desk.x + 0.18} y={desk.y + 0.15} width={0.38} height={0.24} rx={0.03} fill={human ? '#0ea5e9' : color} opacity={0.6} />
            <circle cx={desk.x + desk.w - 0.2} cy={desk.y + 0.2} r={0.12} fill={human ? (role.presence === 'online' ? '#22c55e' : '#64748b') : color} />
            {human && (
              <text x={desk.x + desk.w - 1.15} y={desk.y + 0.42} fontSize={0.42} fill="#0369a1" fontWeight={700}>H</text>
            )}
          </g>
        );
      })}
      <rect x={floor.meetingRoom.x} y={floor.meetingRoom.y} width={floor.meetingRoom.w} height={floor.meetingRoom.h} fill="transparent" onClick={onMeeting} className="cursor-pointer" />
      <text x={floor.meetingRoom.x + 0.6} y={floor.meetingRoom.y + 1} fontSize={0.55} fill="#c7d2fe" fontWeight={700}>{t.officeMeetingRoom}</text>
      <text x={floor.ownerOffice.x + 0.6} y={floor.ownerOffice.y + 1} fontSize={0.55} fill="#fbbf24" fontWeight={700}>{t.officeYourOffice}</text>
      <text x={floor.rooms.find((r) => r.id === 'lounge')!.x + 0.6} y={floor.rooms.find((r) => r.id === 'lounge')!.y + 1} fontSize={0.55} fill="#86efac" fontWeight={700}>{t.officeLounge}</text>
      {Object.entries(positions).map(([key, p]) => {
        if (key === '__owner') return <circle key={key} cx={p.x} cy={p.y} r={0.55} fill="#fbbf24" stroke="#78350f" strokeWidth={0.08} />;
        const role = byKey.get(key);
        if (!role) return null;
        const human = role.kind === 'human';
        return (
          <g key={key}>
            <circle cx={p.x} cy={p.y} r={0.48} fill={STATUS_COLOR[role.status]} stroke={human ? '#f8fafc' : '#0f172a'} strokeWidth={human ? 0.12 : 0.07} />
            {human && <circle cx={p.x + 0.32} cy={p.y - 0.32} r={0.13} fill={role.presence === 'online' ? '#22c55e' : '#64748b'} stroke="#fff" strokeWidth={0.04} />}
          </g>
        );
      })}
      {board && <text x={board.x + 0.2} y={board.y + 1} fontSize={0.34} fill="#fcd34d">{t.officeWaiting}</text>}
      {coffee && <text x={coffee.x - 1.2} y={coffee.y + 1.2} fontSize={0.3} fill="#7dd3fc">{t.officeLounge}</text>}
    </svg>
  );
}

// ---------------- mini map ----------------
function MiniMap({ floor, roles, positions, t, onFocus }: { floor: Floor; roles: OfficeRole[]; positions: Record<string, Point>; t: Dict; onFocus: (x: number, y: number) => void }) {
  const byKey = useMemo(() => new Map(roles.map((r) => [r.key, r])), [roles]);
  return (
    <div className="absolute bottom-3 start-3 z-10 w-44 rounded-lg border border-border/80 bg-slate-950/85 p-1.5 shadow-xl backdrop-blur">
      <div className="mb-1 flex items-center gap-1 text-[10px] text-slate-300"><MapIcon className="size-3" /> {t.officeMiniMap}</div>
      <svg
        viewBox={`0 0 ${floor.width} ${floor.height}`}
        className="h-28 w-full cursor-crosshair rounded bg-slate-900/70"
        role="button"
        tabIndex={0}
        aria-label={t.officeMiniMapHint}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          onFocus(((e.clientX - r.left) / r.width) * floor.width, ((e.clientY - r.top) / r.height) * floor.height);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onFocus(floor.width / 2, floor.height / 2);
          }
        }}
      >
        {floor.zones.map((z) => <rect key={z.key} x={z.x} y={z.y} width={z.w} height={z.h} fill={z.color} opacity={0.28} />)}
        {floor.rooms.map((r) => <rect key={r.id} x={r.x} y={r.y} width={r.w} height={r.h} fill="#64748b" opacity={0.3} />)}
        {floor.desks.map((d) => <rect key={d.roleKey} x={d.x} y={d.y} width={d.w} height={d.h} fill="#e2e8f0" opacity={0.35} />)}
        {Object.entries(positions).map(([key, p]) => {
          if (key === '__owner') return <circle key={key} cx={p.x} cy={p.y} r={0.7} fill="#fbbf24" />;
          const role = byKey.get(key);
          return <circle key={key} cx={p.x} cy={p.y} r={0.55} fill={role ? STATUS_COLOR[role.status] : '#94a3b8'} />;
        })}
      </svg>
      <div className="mt-1 text-[9px] text-slate-400">{t.officeMiniMapHint}</div>
    </div>
  );
}

// ---------------- avatar preview ----------------
function AvatarBust({ config, size = 88 }: { config: AvatarConfig; size?: number }) {
  const hair = config.hairColor;
  return (
    <div className="relative shrink-0 overflow-hidden rounded-full border border-border bg-slate-800" style={{ width: size, height: size }}>
      <div className="absolute left-1/2 top-[42%] h-[46%] w-[58%] -translate-x-1/2 rounded-t-[45%]" style={{ background: config.shirt }} />
      <div className="absolute left-1/2 top-[20%] size-[36%] -translate-x-1/2 rounded-full" style={{ background: config.skin }} />
      <div className="absolute left-[34%] top-[32%] size-[4%] rounded-full bg-slate-900" />
      <div className="absolute left-[60%] top-[32%] size-[4%] rounded-full bg-slate-900" />
      {config.hairStyle === 'long' && <div className="absolute left-1/2 top-[27%] h-[32%] w-[45%] -translate-x-1/2 rounded-b-lg" style={{ background: hair }} />}
      {config.hairStyle !== 'buzz' && <div className="absolute left-1/2 top-[14%] h-[15%] w-[38%] -translate-x-1/2 rounded-t-full" style={{ background: hair }} />}
      {config.hairStyle === 'buzz' && <div className="absolute left-1/2 top-[17%] h-[8%] w-[35%] -translate-x-1/2 rounded-full" style={{ background: hair }} />}
      {config.hairStyle === 'bun' && <div className="absolute left-1/2 top-[7%] size-[16%] -translate-x-1/2 rounded-full" style={{ background: hair }} />}
    </div>
  );
}

function AvatarPanel({ avatar, t, onSave, onClose }: { avatar: AvatarConfig; t: Dict; onSave: (a: AvatarConfig) => void; onClose: () => void }) {
  const [draft, setDraft] = useState(avatar);
  const swatch = (active: boolean) => cn('size-7 rounded-full border-2', active ? 'border-white' : 'border-transparent');
  return (
    <Sheet title={t.officeCustomiseAvatar} subtitle={t.officeAvatarPreview} onClose={onClose} t={t}>
      <div className="space-y-4">
        <div className="flex items-center gap-4">
          <AvatarBust config={draft} size={110} />
          <div className="text-sm">
            <div className="text-lg font-semibold text-white">{draft.name || t.officeYou}</div>
            <div className="text-xs text-muted-foreground">{t.officeAvatar}</div>
          </div>
        </div>
        <label className="block text-sm">
          <span className="mb-1 block text-xs text-muted-foreground">{t.officeAvatarName}</span>
          <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} maxLength={30} className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm" />
        </label>
        <div>
          <div className="mb-1 text-xs text-muted-foreground">{t.officeSkinTone}</div>
          <div className="flex flex-wrap gap-1.5">
            {SKIN_TONES.map((c) => <button key={c} type="button" aria-label={`${t.officeSkinTone} ${c}`} onClick={() => setDraft({ ...draft, skin: c })} className={swatch(draft.skin === c)} style={{ background: c }} />)}
          </div>
        </div>
        <div>
          <div className="mb-1 text-xs text-muted-foreground">{t.officeHairStyle}</div>
          <div className="flex flex-wrap gap-1.5">
            {HAIR_STYLE_IDS.map((s) => (
              <button key={s} type="button" onClick={() => setDraft({ ...draft, hairStyle: s })} className={cn('rounded-md border px-2 py-1 text-xs', draft.hairStyle === s ? 'border-primary bg-primary/15 text-white' : 'border-border text-slate-300')}>
                {t[`officeHair${s[0].toUpperCase()}${s.slice(1)}` as keyof Dict] as string}
              </button>
            ))}
          </div>
        </div>
        <div>
          <div className="mb-1 text-xs text-muted-foreground">{t.officeHairColour}</div>
          <div className="flex flex-wrap gap-1.5">
            {HAIR_COLORS.map((c) => <button key={c} type="button" aria-label={`${t.officeHairColour} ${c}`} onClick={() => setDraft({ ...draft, hairColor: c })} className={swatch(draft.hairColor === c)} style={{ background: c }} />)}
          </div>
        </div>
        <div>
          <div className="mb-1 text-xs text-muted-foreground">{t.officeShirtColour}</div>
          <div className="flex flex-wrap gap-1.5">
            {SHIRT_COLORS.map((c) => <button key={c} type="button" aria-label={`${t.officeShirtColour} ${c}`} onClick={() => setDraft({ ...draft, shirt: c })} className={swatch(draft.shirt === c)} style={{ background: c }} />)}
          </div>
        </div>
        <button type="button" onClick={() => onSave(draft)} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-4 text-sm font-semibold text-white">
          <Check className="size-4" /> {t.officeSaveAvatar}
        </button>
      </div>
    </Sheet>
  );
}

// ---------------- hire ----------------
// ---------------- agents (executors) ----------------
type CustomAgent = { key: string; name: string; command: string; args: string[]; input: 'stdin' | 'file' };
type AgentsInfo = { builtin: string[]; custom: CustomAgent[]; presets: CustomAgent[] };
const BUILTIN_AGENT_NAMES: Record<string, string> = { api: 'API model', 'claude-code': 'Claude Code', codex: 'Codex', opencode: 'OpenCode' };
const inputCls = 'h-9 w-full rounded-lg border border-border bg-background px-2 text-sm';

/** Which agent does an employee's work: an API model, a built-in CLI agent, or any custom CLI agent. */
function AgentSelect({ t, value, onChange }: { t: Dict; value: string; onChange: (v: string) => void }) {
  const [info, setInfo] = useState<AgentsInfo | null>(null);
  const [manage, setManage] = useState(false);
  const reload = useCallback(async () => {
    try {
      setInfo(await api<AgentsInfo>('executors'));
    } catch {
      setInfo({ builtin: Object.keys(BUILTIN_AGENT_NAMES), custom: [], presets: [] });
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  const builtin = info?.builtin ?? Object.keys(BUILTIN_AGENT_NAMES);
  const custom = info?.custom ?? [];
  const known = builtin.includes(value) || custom.some((c) => `custom:${c.key}` === value);
  return (
    <div className="flex gap-1">
      <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={t.officeExecutor as string} className={cn(inputCls, 'min-w-0 flex-1')}>
        {builtin.map((k) => <option key={k} value={k}>{k === 'api' ? t.officeAgentApi : (BUILTIN_AGENT_NAMES[k] ?? k)}</option>)}
        {custom.map((c) => <option key={c.key} value={`custom:${c.key}`}>{c.name}</option>)}
        {!known && <option value={value}>{value}</option>}
      </select>
      <button type="button" onClick={() => setManage(true)} disabled={!info} title={t.officeManageAgents as string} className="h-9 shrink-0 rounded-lg border border-border px-2 text-xs text-slate-300 hover:bg-secondary disabled:opacity-50">{t.officeAgentsShort}</button>
      {/* Portal: the sheet must not live inside the surrounding form's <label>. */}
      {manage && info && createPortal(<AgentsSheet t={t} info={info} onClose={() => setManage(false)} onSaved={reload} />, document.body)}
    </div>
  );
}

function AgentsSheet({ t, info, onClose, onSaved }: { t: Dict; info: AgentsInfo; onClose: () => void; onSaved: () => Promise<void> }) {
  type Row = CustomAgent & { argsText: string };
  const toRow = (a: CustomAgent): Row => ({ ...a, argsText: a.args.join('\n') });
  const [rows, setRows] = useState<Row[]>(info.custom.map(toRow));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const set = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const save = async () => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await api('executors', { method: 'PUT', json: { agents: rows.map(({ argsText, ...a }) => ({ ...a, args: argsText.split('\n').map((s) => s.trim()).filter(Boolean) })) } });
      await onSaved();
      setMsg(t.officeSaved as string);
    } catch (e) {
      setErr(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };
  const unused = info.presets.filter((p) => !rows.some((r) => r.key === p.key));
  return (
    <Sheet title={t.officeManageAgents as string} subtitle={t.officeAgentsHint as string} onClose={onClose} t={t} wide>
      <div className="space-y-3">
        {unused.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            {t.officeAgentsPresets}
            {unused.map((p) => <button key={p.key} type="button" onClick={() => setRows((rs) => [...rs, toRow(p)])} className="rounded-md border border-border px-2 py-1 text-slate-300 hover:bg-secondary">+ {p.name}</button>)}
          </div>
        )}
        <p className="text-[11px] text-muted-foreground">{t.officeAgentsPresetNote}</p>
        {!rows.length && <p className="text-sm text-muted-foreground">{t.officeAgentsNone}</p>}
        {rows.map((r, i) => (
          <div key={i} className="space-y-2 rounded-lg border border-border p-3">
            <div className="grid gap-2 sm:grid-cols-3">
              <label className="block text-sm"><span className="mb-1 block text-xs text-muted-foreground">{t.officeAgentName}</span><input value={r.name} onChange={(e) => set(i, { name: e.target.value })} className={inputCls} /></label>
              <label className="block text-sm"><span className="mb-1 block text-xs text-muted-foreground">{t.officeAgentKey}</span><input value={r.key} onChange={(e) => set(i, { key: e.target.value.toLowerCase() })} dir="ltr" className={cn(inputCls, 'font-mono text-xs')} /></label>
              <label className="block text-sm"><span className="mb-1 block text-xs text-muted-foreground">{t.officeAgentInput}</span>
                <select value={r.input} onChange={(e) => set(i, { input: e.target.value === 'file' ? 'file' : 'stdin' })} className={inputCls}>
                  <option value="stdin">{t.officeAgentStdin}</option>
                  <option value="file">{t.officeAgentFile}</option>
                </select>
              </label>
            </div>
            <label className="block text-sm"><span className="mb-1 block text-xs text-muted-foreground">{t.officeAgentCommand}</span><input value={r.command} onChange={(e) => set(i, { command: e.target.value })} dir="ltr" className={cn(inputCls, 'font-mono text-xs')} /></label>
            <label className="block text-sm"><span className="mb-1 block text-xs text-muted-foreground">{t.officeAgentArgs}</span><textarea value={r.argsText} onChange={(e) => set(i, { argsText: e.target.value })} rows={3} dir="ltr" className="w-full rounded-lg border border-border bg-background p-2 font-mono text-xs" /></label>
            <button type="button" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))} className="inline-flex items-center gap-1 text-xs text-danger hover:underline"><Trash2 className="size-3.5" /> {t.officeDelete}</button>
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setRows((rs) => [...rs, { key: '', name: '', command: '', args: [], argsText: '', input: 'stdin' }])} className="h-9 rounded-lg border border-border px-3 text-sm text-slate-300 hover:bg-secondary">+ {t.officeAgentAdd}</button>
          <button type="button" onClick={save} disabled={busy} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-4 text-sm font-semibold text-white disabled:opacity-50">{busy ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />} {t.officeAgentsSave}</button>
        </div>
        {err && <p className="text-sm text-danger">{err}</p>}
        {msg && <p className="text-sm text-success">{msg}</p>}
      </div>
    </Sheet>
  );
}

/** Model route suggestions: a job route (e.g. "worker") or a specific "providerId:model". */
function RouteInput({ value, onChange, disabled, title }: { value: string; onChange: (v: string) => void; disabled?: boolean; title?: string }) {
  const [opts, setOpts] = useState<{ value: string; label: string }[]>([]);
  useEffect(() => {
    api<{ providers: { id: string; name: string; models: string[]; enabled: boolean }[]; jobs: string[] }>('providers')
      .then((d) => setOpts([...d.jobs.map((j) => ({ value: j, label: j })), ...d.providers.filter((p) => p.enabled).flatMap((p) => p.models.map((m) => ({ value: `${p.id}:${m}`, label: `${p.name} · ${m}` })))]))
      .catch(() => setOpts([]));
  }, []);
  return (
    <>
      <input value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} title={title} list="dc-model-routes" dir="ltr" className={cn(inputCls, 'font-mono text-xs disabled:opacity-50')} />
      <datalist id="dc-model-routes">{opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</datalist>
    </>
  );
}

function HirePanel({ departments, t, lang, defaultDepartment, onClose, onChanged }: { departments: OfficeDepartment[]; t: Dict; lang: 'en' | 'ar'; defaultDepartment: string | null; onClose: () => void; onChanged: () => Promise<void> | void }) {
  const [departmentKey, setDepartmentKey] = useState(defaultDepartment ?? departments[0]?.key ?? '');
  const [seatKind, setSeatKind] = useState<'agent' | 'human'>('agent');
  const [userId, setUserId] = useState('');
  const [users, setUsers] = useState<DirectoryUser[]>([]);
  const [title, setTitle] = useState('');
  const [titleAr, setTitleAr] = useState('');
  const [instructions, setInstructions] = useState(t.officeHireDefaultInstructions as string);
  const [level, setLevel] = useState<'worker' | 'head'>('worker');
  const [reportsTo, setReportsTo] = useState('');
  const [executor, setExecutor] = useState('api');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    api<{ users: DirectoryUser[] }>('people/directory').then((r) => setUsers(r.users)).catch(() => setUsers([]));
  }, []);
  const dept = departments.find((d) => d.key === departmentKey);
  const reportsOptions = useMemo(() => {
    const list = (dept?.roles ?? []).map((r) => ({ key: r.key, title: roleName(t, lang, r) }));
    return list.some((r) => r.key === 'ceo') ? list : [{ key: 'ceo', title: t.officeCeo as string }, ...list];
  }, [dept, lang, t]);

  const create = async () => {
    if (!title.trim() || !departmentKey) {
      setErr(t.officeHireRequired as string);
      return;
    }
    if (seatKind === 'human' && !userId) {
      setErr(users.length === 0 ? (t.officeNoUsers as string) : (t.officeLinkedUserRequired as string));
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const key = slugKey(title, departmentKey);
      await api('roles', {
        method: 'POST',
        json: {
          key,
          departmentId: dept?.id,
          title: title.trim(),
          titleAr: titleAr.trim() || title.trim(),
          instructions,
          level,
          reportsToKey: reportsTo || null,
          modelRoute: 'worker',
          autonomy: 'L1',
          executor: seatKind === 'human' ? 'api' : executor,
          kind: seatKind,
          ...(seatKind === 'human' ? { userId } : {}),
        },
      });
      setMsg(fill(t.officeHireDone as string, { name: title }));
      await onChanged();
      setTimeout(onClose, 600);
    } catch (e) {
      setErr(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet title={t.officeHire} subtitle={t.officeHireHint} onClose={onClose} t={t}>
      <div className="space-y-3">
        <label className="block text-sm">
          <span className="mb-1 block text-xs text-muted-foreground">{t.officeDepartmentLabel}</span>
          <select value={departmentKey} onChange={(e) => setDepartmentKey(e.target.value)} className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm">
            {departments.map((d) => <option key={d.key} value={d.key}>{deptName(lang, d)}</option>)}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="block text-sm">
            <span className="mb-1 block text-xs text-muted-foreground">{t.officeSeatKind}</span>
            <select value={seatKind} onChange={(e) => { setSeatKind(e.target.value === 'human' ? 'human' : 'agent'); setUserId(''); }} className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm">
              <option value="agent">{t.officeSeatAgent}</option>
              <option value="human">{t.officeSeatHuman}</option>
            </select>
          </label>
          {seatKind === 'human' ? (
            <label className="block text-sm">
              <span className="mb-1 block text-xs text-muted-foreground">{t.officeLinkedUser}</span>
              <select value={userId} onChange={(e) => setUserId(e.target.value)} className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm">
                <option value="">—</option>
                {users.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.email})</option>)}
              </select>
            </label>
          ) : <div />}
        </div>
        {seatKind === 'human' && users.length === 0 && <p className="text-xs text-muted-foreground">{t.officeNoUsers}</p>}
        <label className="block text-sm">
          <span className="mb-1 block text-xs text-muted-foreground">{t.officeHireTitleEn}</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm" />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-xs text-muted-foreground">{t.officeHireTitleAr}</span>
          <input value={titleAr} onChange={(e) => setTitleAr(e.target.value)} dir="rtl" className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm" />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="block text-sm">
            <span className="mb-1 block text-xs text-muted-foreground">{t.officeHireLevel}</span>
            <select value={level} onChange={(e) => setLevel(e.target.value === 'head' ? 'head' : 'worker')} className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm">
              <option value="worker">{t.officeHireWorker}</option>
              <option value="head">{t.officeHireHead}</option>
            </select>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-xs text-muted-foreground">{t.officeReportsTo}</span>
            <select value={reportsTo} onChange={(e) => setReportsTo(e.target.value)} className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm">
              <option value="">{t.officeCeo}</option>
              {reportsOptions.filter((r) => r.key !== 'ceo').map((r) => <option key={r.key} value={r.key}>{r.title}</option>)}
            </select>
          </label>
        </div>
        {seatKind === 'agent' && (
          <>
            <div className="block text-sm">
              <span className="mb-1 block text-xs text-muted-foreground">{t.officeExecutor}</span>
              <AgentSelect t={t} value={executor} onChange={setExecutor} />
            </div>
            <label className="block text-sm">
              <span className="mb-1 block text-xs text-muted-foreground">{t.officeInstructions}</span>
              <textarea value={instructions} onChange={(e) => setInstructions(e.target.value)} rows={7} dir="auto" className="w-full rounded-lg border border-border bg-background p-2 font-mono text-xs" />
            </label>
          </>
        )}
        {err && <p className="text-sm text-danger">{err}</p>}
        {msg && <p className="text-sm text-success">{msg}</p>}
        <button type="button" onClick={create} disabled={busy || !title.trim()} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-4 text-sm font-semibold text-white disabled:opacity-50">
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Briefcase className="size-4" />} {t.officeHire}
        </button>
      </div>
    </Sheet>
  );
}

// ---------------- meeting ----------------
function MeetingPanel({ t, lang, roles, departments, onClose, onChanged, onMeetingActive }: { t: Dict; lang: 'en' | 'ar'; roles: OfficeRole[]; departments: OfficeDepartment[]; onClose: () => void; onChanged: () => void; onMeetingActive: (departmentKey: string | null, active: boolean) => void }) {
  const [idea, setIdea] = useState('');
  const [ideaLang, setIdeaLang] = useState<'en' | 'ar'>(lang);
  const [departmentKey, setDepartmentKey] = useState('');
  const [orderId, setOrderId] = useState<string | null>(null);
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const terminal = ['done', 'rejected', 'cancelled', 'failed'];

  useEffect(() => {
    if (!orderId) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const d = await api<OrderDetail>(`orders/${orderId}`);
        if (stop) return;
        setOrder(d);
        if (d.order.status !== 'planning') onMeetingActive(null, false);
        if (!terminal.includes(d.order.status)) timer = setTimeout(load, 3000);
        else onChanged();
      } catch (e) {
        if (!stop) setErr(errorText(t, e));
      }
    };
    void load();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId]);

  const submit = async () => {
    if (idea.trim().length < 5) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ orderId: string }>('office/meeting', { method: 'POST', json: { idea, lang: ideaLang, departmentKey: departmentKey || undefined } });
      setOrderId(r.orderId);
      onMeetingActive(departmentKey || null, true);
      onChanged();
    } catch (e) {
      setErr(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };

  const tasks = (order?.items ?? []).filter((i) => i.kind === 'task');
  const grouped = new Map<string, OrderItem[]>();
  for (const x of tasks) grouped.set(x.roleKey ?? '—', [...(grouped.get(x.roleKey ?? '—') ?? []), x]);
  const pendingPlan = order?.decisions.find((d) => d.status === 'pending' && d.kind === 'plan_approval');

  return (
    <Sheet title={t.officeMeetingRoom} subtitle={t.officeMeetingHint} onClose={onClose} t={t}>
      <div className="space-y-4">
        <div>
          <label htmlFor="meeting-idea" className="mb-1 block text-xs text-muted-foreground">{t.officeIdea}</label>
          <textarea id="meeting-idea" value={idea} onChange={(e) => setIdea(e.target.value)} rows={4} dir="auto" placeholder={t.officeIdeaPlaceholder} className="w-full rounded-lg border border-border bg-background p-2 text-sm" />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <select value={departmentKey} onChange={(e) => setDepartmentKey(e.target.value)} aria-label={t.officeMeetingDepartment} className="h-8 rounded-md border border-border bg-background px-2 text-sm">
              <option value="">{t.officeWholeCompany}</option>
              {departments.map((d) => <option key={d.key} value={d.key}>{deptName(lang, d)}</option>)}
            </select>
            <select value={ideaLang} onChange={(e) => setIdeaLang(e.target.value === 'ar' ? 'ar' : 'en')} aria-label={t.officeLang} className="h-8 rounded-md border border-border bg-background px-2 text-sm">
              <option value="en">English</option>
              <option value="ar">العربية</option>
            </select>
            <button type="button" onClick={submit} disabled={busy || idea.trim().length < 5} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-medium text-white disabled:opacity-50">
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Users className="size-4" />} {t.officeSendIdea}
            </button>
          </div>
          <p className="mt-1 text-[11px] text-muted-foreground">{departmentKey ? t.officeMeetingDeptHint : t.officeMeetingHint}</p>
          {err && <p className="mt-2 text-sm text-danger">{err}</p>}
        </div>
        {orderId && (
          <div className="rounded-xl border border-border bg-background/50 p-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">{t.officeOrderStatus}:</span>
              <span className="rounded-md bg-secondary px-1.5 py-0.5 text-xs text-slate-200">{order ? workLabel(t, order.order.status) : t.officePolling}</span>
              {order && !terminal.includes(order.order.status) && <Loader2 className="size-3.5 animate-spin text-cyan" />}
              <Link href={`/owner/orders?order=${orderId}`} className="ms-auto inline-flex items-center gap-1 text-xs text-primary">{t.officeOpenTask} <ArrowUpRight className="size-3" /></Link>
            </div>
            {order?.order.error && <p className="mt-1 text-xs text-danger">{order.order.error}</p>}
            {order?.order.plan?.summary && (
              <div className="mt-2">
                <div className="text-xs font-semibold text-slate-300">{t.officePlan}</div>
                <Md text={order.order.plan.summary} />
              </div>
            )}
            {pendingPlan && <div className="mt-2"><DecisionCard d={pendingPlan} /></div>}
            {tasks.length > 0 && (
              <div className="mt-3 space-y-3">
                <div className="text-xs font-semibold text-slate-300">{t.officeSubTasks}</div>
                {[...grouped.entries()].map(([roleKey, list]) => {
                  const r = roles.find((x) => x.key === roleKey);
                  return (
                    <div key={roleKey} className="rounded-lg border border-border bg-card p-2">
                      <div className="mb-1 flex items-center gap-2 text-sm text-slate-200">
                        <Clock className="size-3.5 text-slate-500" />
                        {r ? roleName(t, lang, r) : roleKey}
                        <span className="font-mono text-[10px] text-slate-500">{roleKey}</span>
                      </div>
                      {list.map((task) => (
                        <div key={task.id} className="border-t border-border/50 py-1.5 first:border-0">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className={cn('rounded px-1.5 py-0.5', task.status === 'done' ? 'bg-success/15 text-success' : task.status === 'owner_review' ? 'bg-warning/15 text-warning' : task.status === 'failed' ? 'bg-danger/15 text-danger' : 'bg-secondary text-slate-300')}>{workLabel(t, task.status)}</span>
                            <span className="text-slate-200">{task.title}</span>
                          </div>
                          {task.result && (
                            <details className="mt-1">
                              <summary className="cursor-pointer text-[11px] text-primary">{t.officeOutput}</summary>
                              <div className="mt-1 max-h-72 overflow-auto rounded-md border border-border bg-background/60 p-2"><Md text={task.result} /></div>
                            </details>
                          )}
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            )}
            {order && !terminal.includes(order.order.status) && <p className="mt-2 text-[11px] text-muted-foreground">{t.officePolling}</p>}
          </div>
        )}
        {orderId && !order && <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> {t.officeMeetingSent}</div>}
      </div>
    </Sheet>
  );
}

// ---------------- employee panel ----------------
function RolePanel({ roleKey, initialTab, t, lang, roles, departments, onClose, onChanged, onRead, onDelegated }: { roleKey: string; initialTab: RoleTab; t: Dict; lang: 'en' | 'ar'; roles: OfficeRole[]; departments: OfficeDepartment[]; onClose: () => void; onChanged: () => void; onRead: (roleKey: string) => void; onDelegated: (roleKey: string) => void }) {
  const [detail, setDetail] = useState<RoleDetail | null>(null);
  const [tab, setTab] = useState<RoleTab>(initialTab);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [chat, setChat] = useState('');
  const [delegate, setDelegate] = useState('');
  const [name, setName] = useState('');
  const [content, setContent] = useState('');
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [users, setUsers] = useState<DirectoryUser[]>([]);
  const [form, setForm] = useState({ title: '', titleAr: '', instructions: '', autonomy: 'L1', executor: 'api', modelRoute: 'worker', kind: 'agent' as 'agent' | 'human', userId: '' });
  const endRef = useRef<HTMLDivElement>(null);
  const role = roles.find((r) => r.key === roleKey);

  useEffect(() => {
    api<{ users: DirectoryUser[] }>('people/directory').then((r) => setUsers(r.users)).catch(() => setUsers([]));
  }, []);

  const load = useCallback(async () => {
    try {
      const d = await api<RoleDetail>(`office/${roleKey}`);
      setDetail(d);
      setForm({
        title: d.role.title,
        titleAr: d.role.titleAr,
        instructions: d.role.instructions,
        autonomy: d.role.autonomy,
        executor: d.role.executor,
        modelRoute: d.role.modelRoute,
        kind: d.role.kind === 'human' ? 'human' : 'agent',
        userId: d.role.userId ?? '',
      });
      setErr(null);
    } catch (e) {
      setErr(errorText(t, e));
    }
  }, [roleKey, t]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load the employee when the panel opens
    void load();
  }, [load]);
  useEffect(() => {
    if (tab === 'chat') onRead(roleKey);
  }, [tab, roleKey, onRead]);
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [detail?.chat.messages.length]);

  const sendChat = async () => {
    const message = chat.trim();
    if (!message) return;
    setChat('');
    setBusy(true);
    setErr(null);
    try {
      await api(`office/${roleKey}/chat`, { method: 'POST', json: { message } });
      await load();
      onRead(roleKey);
      onChanged();
    } catch (e) {
      setErr(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };
  const sendDelegate = async () => {
    const idea = (delegate || chat).trim();
    if (idea.length < 5) return;
    setBusy(true);
    setErr(null);
    try {
      await api(`office/${roleKey}/delegate`, { method: 'POST', json: { idea, lang } });
      setDelegate('');
      setChat('');
      setMsg(t.officeDelegated);
      onDelegated(roleKey);
      await load();
      onChanged();
    } catch (e) {
      setErr(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };
  const saveProfile = async () => {
    if (!role) return;
    if (form.kind === 'human' && !form.userId) {
      setErr(users.length === 0 ? (t.officeNoUsers as string) : (t.officeLinkedUserRequired as string));
      return;
    }
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await api(`roles/${role.id}`, { method: 'PATCH', json: { ...form, userId: form.kind === 'human' ? form.userId : undefined } });
      setMsg(t.officeSaved);
      await load();
      onChanged();
    } catch (e) {
      setErr(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };
  const letGo = async () => {
    if (!role) return;
    if (!window.confirm(fill(t.officeLetGoConfirm as string, { name: roleName(t, lang, role) }))) return;
    setBusy(true);
    try {
      await api(`roles/${role.id}`, { method: 'PATCH', json: { enabled: false } });
      onChanged();
      onClose();
    } catch (e) {
      setErr(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };
  const retry = async (id: string) => {
    setBusy(true);
    setErr(null);
    try {
      await api(`workitems/${id}/retry`, { method: 'POST' });
      setMsg(t.officeTaskRetried);
      await load();
      onChanged();
    } catch (e) {
      setErr(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };
  const upload = async () => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await api(`office/${roleKey}/files`, { method: 'POST', json: { name, content } });
      setName('');
      setContent('');
      await load();
      onChanged();
    } catch (e) {
      setErr(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (file: string) => {
    if (!window.confirm(`${t.officeDelete}: ${file}?`)) return;
    try {
      await api(`office/${roleKey}/files/${encodeURIComponent(file)}`, { method: 'DELETE' });
      await load();
      onChanged();
    } catch (e) {
      setErr(errorText(t, e));
    }
  };

  const tabs: { id: RoleTab; label: string }[] = [
    { id: 'profile', label: t.officeProfileTab },
    { id: 'files', label: t.officeFilesTab },
    { id: 'tasks', label: t.officeTasksTab },
    { id: 'chat', label: t.officeChatTab },
  ];
  const department = departments.find((d) => d.key === role?.departmentKey);

  return (
    <Sheet title={role ? roleName(t, lang, role) : roleKey} subtitle={`${roleKey}${department ? ` · ${deptName(lang, department)}` : ''}${role ? ` · ${t[STATUS_KEY[role.status]]}` : ''}`} onClose={onClose} t={t} wide>
      <div className="mb-3 flex flex-wrap gap-1" role="tablist" aria-label={t.officeRoleTab}>
        {tabs.map((x) => (
          <button key={x.id} type="button" role="tab" aria-selected={tab === x.id} onClick={() => setTab(x.id)} className={cn('rounded-md border px-2.5 py-1 text-xs', tab === x.id ? 'border-primary bg-primary/15 text-white' : 'border-border text-slate-400 hover:bg-secondary')}>
            {x.label}
            {x.id === 'files' && detail ? ` (${detail.files.length})` : ''}
            {x.id === 'tasks' && detail ? ` (${detail.tasks.length})` : ''}
          </button>
        ))}
      </div>
      {err && <div className="mb-2 flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/10 px-2 py-1.5 text-sm text-red-200"><AlertTriangle className="mt-0.5 size-4 shrink-0" /> {err}</div>}
      {msg && <div className="mb-2 rounded-lg border border-success/30 bg-success/10 px-2 py-1.5 text-sm text-green-200">{msg}</div>}
      {!detail && !err && <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> …</div>}

      {detail && tab === 'profile' && (
        <div className="space-y-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block text-sm">
              <span className="mb-1 block text-xs text-muted-foreground">{t.officeHireTitleEn}</span>
              <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm" />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block text-xs text-muted-foreground">{t.officeHireTitleAr}</span>
              <input value={form.titleAr} onChange={(e) => setForm({ ...form, titleAr: e.target.value })} dir="rtl" className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm" />
            </label>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block text-sm">
              <span className="mb-1 block text-xs text-muted-foreground">{t.officeSeatKind}</span>
              <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value === 'human' ? 'human' : 'agent' })} className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm">
                <option value="agent">{t.officeSeatAgent}</option>
                <option value="human">{t.officeSeatHuman}</option>
              </select>
            </label>
            {form.kind === 'human' && (
              <label className="block text-sm">
                <span className="mb-1 block text-xs text-muted-foreground">{t.officeLinkedUser}</span>
                <select value={form.userId} onChange={(e) => setForm({ ...form, userId: e.target.value })} className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm">
                  <option value="">—</option>
                  {users.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.email})</option>)}
                </select>
              </label>
            )}
          </div>
          {form.kind === 'agent' && (
            <>
              <div className="grid gap-2 sm:grid-cols-3">
                <label className="block text-sm">
                  <span className="mb-1 block text-xs text-muted-foreground">{t.officeAutonomy}</span>
                  <select value={form.autonomy} onChange={(e) => setForm({ ...form, autonomy: e.target.value })} className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm">
                    {['L0', 'L1', 'L2', 'L3'].map((v) => <option key={v} value={v}>{v}</option>)}
                  </select>
                </label>
                <div className="block text-sm">
                  <span className="mb-1 block text-xs text-muted-foreground">{t.officeExecutor}</span>
                  <AgentSelect t={t} value={form.executor} onChange={(v) => setForm({ ...form, executor: v })} />
                </div>
                <label className="block text-sm">
                  <span className="mb-1 block text-xs text-muted-foreground">{t.officeModel}</span>
                  <RouteInput value={form.modelRoute} onChange={(v) => setForm({ ...form, modelRoute: v })} disabled={form.executor !== 'api'} title={form.executor !== 'api' ? (t.officeModelOnlyApi as string) : undefined} />
                </label>
              </div>
              <label className="block text-sm">
                <span className="mb-1 block text-xs text-muted-foreground">{t.officeInstructions}</span>
                <textarea value={form.instructions} onChange={(e) => setForm({ ...form, instructions: e.target.value })} rows={12} dir="auto" className="w-full rounded-lg border border-border bg-background p-2 font-mono text-xs leading-relaxed" />
              </label>
            </>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={saveProfile} disabled={busy} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-medium text-white disabled:opacity-50">
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />} {t.officeSaveRules}
            </button>
            <button type="button" onClick={letGo} disabled={busy} className="ms-auto inline-flex h-8 items-center gap-1.5 rounded-lg border border-danger/40 px-3 text-sm text-red-300 hover:bg-danger/10 disabled:opacity-50">
              <X className="size-4" /> {t.officeLetGo}
            </button>
          </div>
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <dt>{t.officeReportsTo}</dt>
            <dd className="font-mono">{detail.role.reportsToKey ?? '—'}</dd>
            <dt>{t.officeDepartmentLabel}</dt>
            <dd>{department ? deptName(lang, department) : detail.role.departmentName}</dd>
          </dl>
        </div>
      )}

      {detail && tab === 'files' && (
        <div className="space-y-3">
          {detail.files.length === 0 && <p className="text-sm text-muted-foreground">{t.officeFilesEmpty}</p>}
          {detail.files.map((f) => (
            <div key={f.name} className="rounded-lg border border-border bg-background/40 p-2">
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => setOpenFile(openFile === f.name ? null : f.name)} className="flex-1 text-start font-mono text-xs text-slate-200 hover:text-primary">
                  {f.name} <span className="text-slate-500">({f.bytes} B)</span>
                </button>
                <button type="button" onClick={() => remove(f.name)} aria-label={`${t.officeDelete} ${f.name}`} className="rounded p-1 text-red-300 hover:bg-danger/10"><Trash2 className="size-3.5" /></button>
              </div>
              {openFile === f.name && <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-black/30 p-2 text-xs text-slate-300" dir="auto">{f.content || '—'}</pre>}
            </div>
          ))}
          <div className="rounded-lg border border-dashed border-border p-3">
            <div className="mb-2 text-xs text-muted-foreground">{t.officeFileLimit}</div>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t.officeFileName} aria-label={t.officeFileName} className="mb-2 h-8 w-full rounded-md border border-border bg-background px-2 text-sm" />
            <textarea value={content} onChange={(e) => setContent(e.target.value)} rows={4} placeholder={t.officeFileContent} aria-label={t.officeFileContent} className="mb-2 w-full rounded-md border border-border bg-background p-2 text-sm" dir="auto" />
            <button type="button" onClick={upload} disabled={busy || !name.trim()} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-medium text-white disabled:opacity-50">
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Pencil className="size-4" />} {t.officeUpload}
            </button>
          </div>
        </div>
      )}

      {detail && tab === 'tasks' && (
        <div className="space-y-2">
          {detail.tasks.length === 0 && <p className="text-sm text-muted-foreground">{t.officeTasksEmpty}</p>}
          {detail.tasks.map((x) => (
            <div key={x.id} className="rounded-lg border border-border bg-background/40 p-2">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className={cn('rounded px-1.5 py-0.5 text-[11px]', x.status === 'done' ? 'bg-success/15 text-success' : x.status === 'owner_review' ? 'bg-warning/15 text-warning' : x.status === 'failed' ? 'bg-danger/15 text-danger' : 'bg-secondary text-slate-300')}>{workLabel(t, x.status)}</span>
                <span className="text-slate-200">{x.title}</span>
                <button type="button" onClick={() => retry(x.id)} disabled={busy} className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[11px] text-slate-300 hover:bg-secondary disabled:opacity-50">
                  <RotateCw className="size-3" /> {t.officeTaskRetry}
                </button>
                {x.orderId && <Link href={`/owner/orders?order=${x.orderId}`} className="ms-auto text-[11px] text-primary">{t.officeOpenTask}</Link>}
              </div>
              {x.result && (
                <details className="mt-1">
                  <summary className="cursor-pointer text-[11px] text-primary">{t.officeOutput}</summary>
                  <div className="mt-1 max-h-72 overflow-auto rounded-md border border-border bg-background/60 p-2"><Md text={x.result} /></div>
                </details>
              )}
            </div>
          ))}
        </div>
      )}

      {detail && tab === 'chat' && (
        <div className="flex h-[calc(100vh-320px)] min-h-[420px] flex-col" data-office-chat>
          <div className="flex-1 space-y-2 overflow-auto">
            {detail.chat.messages.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">{t.officeChatEmpty}</p>}
            {detail.chat.messages.map((m) => (
              <div key={m.id} className={cn('max-w-[90%]', m.role === 'user' ? 'ms-auto' : '')}>
                {m.authorName && <div className={cn('mb-0.5 text-[10px] text-muted-foreground', m.role === 'user' ? 'text-end' : '')}>{m.authorName}</div>}
                <div className={cn('rounded-lg px-2.5 py-1.5 text-sm', m.role === 'user' ? 'bg-primary/20 text-slate-100' : 'border border-border bg-background/60')} dir="auto"><Md text={m.content} /></div>
                {m.model && <div className="text-[10px] text-slate-500">{m.model === 'human' ? (m.authorName ?? t.officeHumanLabel) : m.model}</div>}
              </div>
            ))}
            {busy && <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> {t.officeThinking}</div>}
            <div ref={endRef} />
          </div>
          <div className="mt-2 space-y-2 border-t border-border pt-2">
            <div className="flex items-end gap-2">
              <textarea value={chat} onChange={(e) => setChat(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void sendChat(); } }} rows={2} dir="auto" aria-label={t.officeChatTab} placeholder={t.officeChatPlaceholder} className="min-h-9 flex-1 rounded-lg border border-border bg-background px-2 py-1.5 text-sm" />
              <button type="button" onClick={sendChat} disabled={busy || !chat.trim()} aria-label={t.officeSend} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-medium text-white disabled:opacity-50"><Send className="size-4" /> {t.officeSend}</button>
            </div>
            <details className="rounded-lg border border-dashed border-border p-2">
              <summary className="cursor-pointer text-xs text-cyan">{t.officeSendToTeam}</summary>
              <textarea value={delegate} onChange={(e) => setDelegate(e.target.value)} rows={2} dir="auto" placeholder={t.officeTeamPlaceholder} aria-label={t.officeSendToTeam} className="mt-2 w-full rounded-md border border-border bg-background p-2 text-sm" />
              <button type="button" onClick={sendDelegate} disabled={busy || (!delegate.trim() && !chat.trim())} className="mt-1 inline-flex h-8 items-center gap-1.5 rounded-lg border border-cyan/40 px-3 text-sm text-cyan disabled:opacity-50">
                {busy ? <Loader2 className="size-4 animate-spin" /> : <Users className="size-4" />} {t.officeSendToTeam}
              </button>
              <p className="mt-1 text-[10px] text-muted-foreground">{t.officeDelegateDeptHint}</p>
            </details>
          </div>
        </div>
      )}
    </Sheet>
  );
}

// ---------------- orders ----------------
function OrdersSheet({ t, orders, onClose, onCancel, onRefresh }: { t: Dict; orders: OrderRow[]; onClose: () => void; onCancel: (id: string) => void; onRefresh: () => void }) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [detail, setDetail] = useState<OrderDetail | null>(null);
  useEffect(() => {
    if (!expanded) return;
    let stop = false;
    api<OrderDetail>(`orders/${expanded}`).then((d) => !stop && setDetail(d)).catch(() => !stop && setDetail(null));
    return () => {
      stop = true;
    };
  }, [expanded]);
  const stage = (status: string) => ({ planning: 8, awaiting_approval: 18, approved: 30, in_progress: 55, review: 78, done: 100, cancelled: 0, failed: 0, rejected: 0 }[status] ?? 20);
  return (
    <Sheet title={t.officeOrders} subtitle={t.officeOrdersHint} onClose={onClose} t={t} wide>
      <div className="space-y-2">
        <button type="button" onClick={onRefresh} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border px-3 text-xs text-slate-300 hover:bg-secondary"><RotateCw className="size-3.5" /> {t.officeRefresh}</button>
        {orders.length === 0 && <p className="text-sm text-muted-foreground">{t.officeOrdersEmpty}</p>}
        {orders.map((o) => {
          const tasks = detail?.order.id === o.id ? detail.items.filter((i) => i.kind === 'task') : [];
          const done = tasks.filter((i) => i.status === 'done').length;
          const progress = stage(o.status);
          return (
            <div key={o.id} className="rounded-lg border border-border bg-background/40 p-2">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className={cn('rounded px-1.5 py-0.5 text-[11px]', o.status === 'done' ? 'bg-success/15 text-success' : o.status === 'failed' || o.status === 'cancelled' ? 'bg-danger/15 text-danger' : 'bg-secondary text-slate-300')}>{workLabel(t, o.status)}</span>
                <button type="button" onClick={() => setExpanded(expanded === o.id ? null : o.id)} className="min-w-0 flex-1 truncate text-start text-slate-200 hover:text-primary">{o.title}</button>
                <span className="text-[11px] text-muted-foreground">{o._count.workItems} {t.officeTasksTab.toLowerCase()}</span>
                {!['done', 'cancelled', 'failed', 'rejected'].includes(o.status) && (
                  <button type="button" onClick={() => onCancel(o.id)} className="rounded border border-danger/40 px-1.5 py-0.5 text-[11px] text-red-300 hover:bg-danger/10">{t.officeCancelOrder}</button>
                )}
              </div>
              <div className="mt-1 flex items-center gap-2">
                <div className="h-1.5 flex-1 overflow-hidden rounded bg-secondary"><div className="h-full bg-primary" style={{ width: `${progress}%` }} /></div>
                <span className="text-[10px] text-muted-foreground">{expanded === o.id && tasks.length ? fill(t.officeOrderProgress as string, { done, total: tasks.length }) : `${progress}%`}</span>
              </div>
              {expanded === o.id && detail && (
                <div className="mt-2 space-y-1 border-t border-border/60 pt-2">
                  {detail.order.error && <p className="text-xs text-danger">{detail.order.error}</p>}
                  {tasks.map((x) => (
                    <div key={x.id} className="flex items-center gap-2 text-xs text-slate-300">
                      <span className={cn('rounded px-1 py-0.5 text-[10px]', x.status === 'done' ? 'bg-success/15 text-success' : x.status === 'failed' ? 'bg-danger/15 text-danger' : 'bg-secondary')}>{workLabel(t, x.status)}</span>
                      <span className="truncate">{x.title}</span>
                      <span className="ms-auto font-mono text-[10px] text-slate-500">{x.roleKey}</span>
                    </div>
                  ))}
                  <Link href={`/owner/orders?order=${o.id}`} className="inline-flex items-center gap-1 text-xs text-primary">{t.officeOpenOrder} <ArrowUpRight className="size-3" /></Link>
                </div>
              )}
              {expanded === o.id && !detail && <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="size-3 animate-spin" /> …</div>}
            </div>
          );
        })}
      </div>
    </Sheet>
  );
}

// ---------------- activity ----------------
function ActivityTicker({ items, roles, t, onOpen }: { items: ActivityRun[]; roles: OfficeRole[]; t: Dict; onOpen: (key: string) => void }) {
  const text = (run: ActivityRun) => {
    const name = run.role?.title ?? '';
    const title = run.workItem?.title ?? '';
    if (run.status === 'running') return fill(t.officeActivityStarted as string, { name, task: title });
    if (run.status === 'failed') return fill(t.officeActivityFailed as string, { name, task: title });
    return fill(t.officeActivityFinished as string, { name, task: title });
  };
  return (
    <div className="mt-4 flex items-center gap-2 overflow-hidden rounded-xl border border-border bg-card px-3 py-2" aria-live="polite">
      <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold text-cyan"><Sparkles className="size-3.5" /> {t.officeActivity}</span>
      <div className="flex min-w-0 gap-2 overflow-x-auto text-[11px]">
        {items.length === 0 && <span className="text-muted-foreground">{t.officeActivityEmpty}</span>}
        {items.map((run) => {
          const role = roles.find((r) => r.key === run.role?.key || r.title === run.role?.title);
          return (
            <button key={run.id} type="button" disabled={!role} onClick={() => role && onOpen(role.key)} className={cn('shrink-0 rounded-md border border-border/60 px-2 py-1 text-start', role ? 'text-slate-300 hover:border-primary/50 hover:text-white' : 'text-muted-foreground')}>
              {text(run)}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ---------------- 2D simulation ----------------
function useFloorSimulation(floor: Floor, roles: OfficeRole[], lite: boolean, reducedMotion: boolean, enabled: boolean, enterKeys: string[]) {
  const [positions, setPositions] = useState<Record<string, Point>>({});
  const enterSignature = enterKeys.join('|');
  const sim = useMemo(
    () =>
      createSimulation({
        floor,
        agents: roles.map((r) => ({ key: r.key, departmentKey: r.departmentKey, status: r.status, currentTask: r.currentTask, isHead: r.level === 'head', isCeo: r.level === 'ceo' })),
        seed: 424242,
        lite,
        reducedMotion,
        enterFromEntrance: enterKeys,
      }),
    [floor, enterSignature], // eslint-disable-line react-hooks/exhaustive-deps
  );
  useEffect(() => {
    sim.setLite(lite);
    sim.setReducedMotion(reducedMotion);
  }, [sim, lite, reducedMotion]);
  useEffect(() => {
    sim.setAgents(roles.map((r) => ({ key: r.key, departmentKey: r.departmentKey, status: r.status, currentTask: r.currentTask, isHead: r.level === 'head', isCeo: r.level === 'ceo' })));
  }, [sim, roles]);
  useEffect(() => {
    if (!enabled) return;
    let raf = 0;
    let last = performance.now();
    let acc = 0;
    const loop = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;
      sim.advance(dt);
      acc += dt;
      if (acc > 0.12) {
        acc = 0;
        const pos: Record<string, Point> = { __owner: floor.ownerOffice.spawn };
        for (const [key, a] of Object.entries(sim.agents)) pos[key] = { x: a.x, y: a.y };
        setPositions(pos);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [sim, enabled, floor]);
  return positions;
}

// ---------------- other tabs ----------------
function OrgTree({ roles, t, lang, onSelect }: { roles: OfficeRole[]; t: Dict; lang: 'en' | 'ar'; onSelect: (k: string) => void }) {
  const children = useMemo(() => {
    const m = new Map<string, OfficeRole[]>();
    for (const r of roles) {
      const p = r.reportsToKey && roles.some((x) => x.key === r.reportsToKey) ? r.reportsToKey : 'ceo';
      m.set(p, [...(m.get(p) ?? []), r]);
    }
    return m;
  }, [roles]);
  const seen = new Set<string>();
  const node = (r: OfficeRole, depth: number) => {
    if (seen.has(r.key)) return null;
    seen.add(r.key);
    const kids = children.get(r.key) ?? [];
    return (
      <div key={r.key} className="relative" style={{ paddingInlineStart: depth ? 22 : 0 }}>
        {depth > 0 && <span className="absolute start-2 top-4 h-px w-3 bg-border" aria-hidden="true" />}
        <button type="button" onClick={() => onSelect(r.key)} className="mb-1 flex w-full items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-start hover:border-primary/50">
          <span className="size-2 rounded-full" style={{ background: STATUS_COLOR[r.status] }} />
          <span className="text-sm font-medium text-slate-100">{roleName(t, lang, r)}</span>
          <span className="font-mono text-[10px] text-slate-500">{r.key}</span>
          <span className="rounded bg-secondary px-1.5 text-[10px] text-slate-400">{r.departmentName}</span>
          <span className="ms-auto text-[11px] text-muted-foreground">{t[STATUS_KEY[r.status]]}{r.open ? ` · ${r.open} ${t.officeTasksTab.toLowerCase()}` : ''}</span>
        </button>
        {kids.length > 0 && <div className="border-s border-border ps-2">{kids.map((k) => node(k, depth + 1))}</div>}
      </div>
    );
  };
  const roots = children.get('ceo') ?? [];
  return (
    <div className="rounded-xl border border-border bg-background/40 p-4">
      <div className="mb-3 inline-flex items-center gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-1.5 text-sm text-amber-100"><Building2 className="size-4" /> {t.officeCeo}</div>
      {roots.map((r) => node(r, 0))}
      {roots.length === 0 && <p className="text-sm text-muted-foreground">{t.officeNoRoles}</p>}
    </div>
  );
}

function RulesTab({ roles, t, lang, onSaved }: { roles: OfficeRole[]; t: Dict; lang: 'en' | 'ar'; onSaved: () => Promise<void> | void }) {
  const [selected, setSelected] = useState(roles[0]?.key ?? '');
  const role = roles.find((r) => r.key === selected);
  const [text, setText] = useState(role?.instructions ?? '');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  if (!roles.length) return <p className="text-sm text-muted-foreground">{t.officeNoRoles}</p>;
  return (
    <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
      <div className="max-h-[70vh] space-y-1 overflow-auto">
        {roles.map((r) => (
          <button key={r.key} type="button" onClick={() => { setSelected(r.key); setText(r.instructions); setMsg(null); }} className={cn('block w-full rounded-lg px-3 py-2 text-start text-sm', selected === r.key ? 'bg-primary/15 text-white' : 'text-slate-300 hover:bg-secondary')}>
            {roleName(t, lang, r)}
            <span className="ms-2 font-mono text-[10px] text-slate-500">{r.key}</span>
            <span className="ms-1 text-[10px] text-slate-500">{r.departmentName}</span>
          </button>
        ))}
      </div>
      <div>
        <p className="mb-2 text-sm text-muted-foreground">{t.officeRulesHint}</p>
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={16} dir="auto" aria-label={t.officeInstructions} className="w-full rounded-lg border border-border bg-background p-3 font-mono text-xs leading-relaxed" />
        <div className="mt-2 flex items-center gap-3">
          <button
            type="button"
            disabled={busy || !role || text === role.instructions}
            onClick={async () => {
              if (!role) return;
              setBusy(true);
              setMsg(null);
              try {
                await api(`roles/${role.id}`, { method: 'PATCH', json: { instructions: text } });
                setMsg(t.officeSaved);
                await onSaved();
              } catch (e) {
                setMsg(errorText(t, e));
              } finally {
                setBusy(false);
              }
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-medium text-white disabled:opacity-50"
          >
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />} {t.officeSaveRules}
          </button>
          {msg && <span className={cn('text-sm', msg === t.officeSaved ? 'text-success' : 'text-danger')}>{msg}</span>}
        </div>
      </div>
    </div>
  );
}

function LibraryTab({ roles, t, lang }: { roles: OfficeRole[]; t: Dict; lang: 'en' | 'ar' }) {
  const [data, setData] = useState<Record<string, RoleDetail>>({});
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [openFile, setOpenFile] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    Promise.all(roles.map(async (r) => [r.key, await api<RoleDetail>(`office/${r.key}`)] as const))
      .then((pairs) => !stop && setData(Object.fromEntries(pairs)))
      .catch((e) => !stop && setErr(errorText(t, e)))
      .finally(() => !stop && setLoading(false));
    return () => {
      stop = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roles.map((r) => r.key).join(',')]);
  if (loading) return <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> {t.officeLibrary}</div>;
  if (err) return <p className="text-sm text-danger">{err}</p>;
  const any = roles.some((r) => (data[r.key]?.files.length ?? 0) > 0 || (data[r.key]?.tasks ?? []).some((x) => x.status === 'done' && x.result));
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t.officeLibraryHint}</p>
      {!any && <p className="text-sm text-muted-foreground">{t.officeNoFiles}</p>}
      {roles.map((r) => {
        const d = data[r.key];
        if (!d) return null;
        const done = d.tasks.filter((x) => x.status === 'done' && x.result);
        if (!d.files.length && !done.length) return null;
        return (
          <section key={r.key} className="rounded-xl border border-border bg-card p-3">
            <h3 className="mb-2 font-semibold text-white">{roleName(t, lang, r)} <span className="font-mono text-[10px] text-slate-500">{r.key}</span></h3>
            {d.files.map((f) => (
              <div key={f.name} className="border-t border-border/50 py-1.5 first:border-0">
                <button type="button" onClick={() => setOpenFile(openFile === `${r.key}/${f.name}` ? null : `${r.key}/${f.name}`)} className="flex w-full items-center gap-2 text-start text-sm text-slate-200 hover:text-primary">
                  <span className="font-mono text-xs">{f.name}</span>
                  <span className="ms-auto text-[10px] text-slate-500">{f.bytes} B</span>
                </button>
                {openFile === `${r.key}/${f.name}` && <div className="mt-1 max-h-80 overflow-auto rounded-lg border border-border bg-background/60 p-2"><Md text={f.content || '—'} />{f.truncated && <p className="mt-1 text-[10px] text-warning">{t.officeFileLimit}</p>}</div>}
              </div>
            ))}
            {done.map((task) => (
              <details key={task.id} className="border-t border-border/50 py-1.5">
                <summary className="cursor-pointer text-sm text-slate-200">{task.title} <span className="text-[10px] text-slate-500">{t.officeOutput}</span></summary>
                <div className="mt-1 max-h-96 overflow-auto rounded-lg border border-border bg-background/60 p-2"><Md text={task.result ?? ''} /></div>
              </details>
            ))}
          </section>
        );
      })}
    </div>
  );
}

function TeamChatTab({ t }: { t: Dict }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    api<{ messages: ChatMessage[] }>('office/team-chat').then((r) => setMessages(r.messages)).catch((e) => setErr(errorText(t, e)));
  }, [t]);
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);
  const send = async () => {
    const message = input.trim();
    if (!message) return;
    setInput('');
    setErr(null);
    setBusy(true);
    setMessages((m) => [...m, { id: `local-${Date.now()}`, role: 'user', content: message, model: null, at: new Date().toISOString() }]);
    try {
      const r = await api<{ reply: string; model: string }>('office/team-chat', { method: 'POST', json: { message } });
      setMessages((m) => [...m, { id: `reply-${Date.now()}`, role: 'assistant', content: r.reply, model: r.model, at: new Date().toISOString() }]);
    } catch (e) {
      setErr(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex h-[calc(100vh-260px)] min-h-[420px] flex-col rounded-xl border border-border bg-card">
      <div className="border-b border-border px-4 py-2 text-xs text-muted-foreground">{t.officeTeamHint}</div>
      <div className="flex-1 space-y-3 overflow-auto p-4">
        {messages.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">{t.officeChatEmpty}</p>}
        {messages.map((m) => (
          <div key={m.id} className={cn('max-w-[85%]', m.role === 'user' ? 'ms-auto' : '')}>
            {m.role === 'user' && m.authorName && <div className="mb-0.5 text-end text-[10px] text-muted-foreground">{m.authorName}</div>}
            <div className={cn('rounded-xl px-3 py-2 text-sm', m.role === 'user' ? 'bg-primary/20 text-slate-100' : 'border border-border bg-background/60')} dir="auto"><Md text={m.content} /></div>
            {m.model && <div className="mt-0.5 text-[10px] text-slate-500">{m.model}</div>}
          </div>
        ))}
        {busy && <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> {t.officeTeamSending}</div>}
        {err && <p className="text-sm text-danger">{err}</p>}
        <div ref={endRef} />
      </div>
      <div className="flex items-end gap-2 border-t border-border p-3">
        <textarea value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }} rows={2} dir="auto" aria-label={t.officeTeamChat} placeholder={t.officeTeamPlaceholder} className="min-h-9 flex-1 rounded-lg border border-border bg-background px-2 py-1.5 text-sm" />
        <button type="button" onClick={send} disabled={busy || !input.trim()} aria-label={t.officeSend} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-medium text-white disabled:opacity-50">{busy ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />} {t.officeSend}</button>
      </div>
    </div>
  );
}

function WaitingTab({ decisions, t }: { decisions: Decision[]; t: Dict }) {
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{t.officeWaitingHint}</p>
      {decisions.length === 0 && <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">{t.officeNoWaiting}</p>}
      {decisions.map((d) => <DecisionCard key={d.id} d={d} />)}
    </div>
  );
}

// ---------------- root ----------------
export function OfficeClient({ t, lang, initial, twoDThreshold = 30 }: { t: Dict; lang: 'en' | 'ar'; initial: { seeded: boolean; roles: OfficeRole[]; departments: OfficeDepartment[]; formerRoles?: OfficeRole[]; pending: number; decisions: Decision[]; killSwitch?: boolean }; twoDThreshold?: number }) {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>('floor');
  const [floorDept, setFloorDept] = useState(() => initial.departments.find((d) => d.key === 'office')?.key ?? initial.departments[0]?.key ?? '');
  const [searchQuery, setSearchQuery] = useState('');
  const [roles, setRoles] = useState<OfficeRole[]>(initial.roles);
  const [departments, setDepartments] = useState<OfficeDepartment[]>(initial.departments);
  const [formerRoles, setFormerRoles] = useState<OfficeRole[]>(initial.formerRoles ?? []);
  const [decisions, setDecisions] = useState<Decision[]>(initial.decisions);
  const [selected, setSelected] = useState<string | null>(null);
  const [panelTab, setPanelTab] = useState<RoleTab>('profile');
  const [meetingOpen, setMeetingOpen] = useState(false);
  const [meeting, setMeeting] = useState<{ departmentKey: string | null } | null>(null);
  const [hireOpen, setHireOpen] = useState(false);
  const [hireDepartment, setHireDepartment] = useState<string | null>(null);
  const [ordersOpen, setOrdersOpen] = useState(false);
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [avatarOpen, setAvatarOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatQuery, setChatQuery] = useState('');
  const [seeding, setSeeding] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [view, setView] = useState<'2d' | '3d'>('2d');
  const [sceneMounted, setSceneMounted] = useState(false);
  const [webgl, setWebgl] = useState<boolean | null>(null);
  const [lite, setLite] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [avatar, setAvatar] = useState<AvatarConfig>(DEFAULT_AVATAR);
  const [helpOpen, setHelpOpen] = useState(true);
  const [cameraMode, setCameraMode] = useState<'overview' | 'follow'>('overview');
  const [focus, setFocus] = useState<{ x: number; y: number; nonce: number } | null>(null);
  const [positions, setPositions] = useState<Record<string, Point>>({});
  const [activity, setActivity] = useState<ActivityRun[]>([]);
  const [killSwitch, setKillSwitch] = useState(!!initial.killSwitch);
  const [read, setRead] = useState<Record<string, string>>({});
  const [enterKeys, setEnterKeys] = useState<string[]>([]);
  const [delegateSignal, setDelegateSignal] = useState<{ key: string; nonce: number } | null>(null);
  const prevKeys = useRef<Set<string>>(new Set(initial.roles.map((r) => r.key)));
  const sceneApi = useRef<{ walkTo: (x: number, y: number) => void; interact: () => void } | null>(null);

  // The 5 s poll returns a new departments array each time; rebuilding the floor on it recreated the simulation and reset everyone to their desks, so key it on the layout only.
  const activeFloorDept = departments.some((d) => d.key === floorDept) ? floorDept : (departments.find((d) => d.key === 'office')?.key ?? departments[0]?.key ?? '');
  const floorSource = useMemo(() => {
    const one = departments.filter((d) => d.key === activeFloorDept);
    return one.length ? one : departments;
  }, [departments, activeFloorDept]);
  const floorRoles = useMemo(() => (floorSource.length === 1 && floorSource[0]?.key === activeFloorDept ? roles.filter((r) => r.departmentKey === activeFloorDept) : roles), [roles, floorSource, activeFloorDept]);
  const floorKey = floorSource.map((d) => `${d.key}:${d.name}:${d.nameAr}:${d.roles.map((r) => r.key).join(',')}`).join('|');
  const floor = useMemo(() => buildFloor(floorSource.map((d) => ({ key: d.key, name: d.name, nameAr: d.nameAr, roles: d.roles.map((r) => ({ key: r.key })) }))), [floorKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const twoD = useFloorSimulation(floor, floorRoles, lite, reducedMotion, view === '2d' || webgl === false, enterKeys);
  const shownPositions = view === '2d' || webgl === false ? twoD : positions;
  const unread = (r: OfficeRole) => !!r.lastReplyAt && (!read[r.key] || new Date(r.lastReplyAt).getTime() > new Date(read[r.key]).getTime());

  useEffect(() => {
    let saved: string | null = null;
    try {
      saved = window.localStorage.getItem('dc-office-view');
    } catch {
      saved = null;
    }
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const savedLite = readJson<boolean>('dc.office.lite', false);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time localStorage / WebGL detection
    setWebgl(detectWebGL());
    setReducedMotion(reduce);
    setLite(savedLite || reduce);
    // Above the configured seat count, the 2D floor is the default (the user can still switch to 3D).
    if (saved === '3d' && initial.roles.length <= twoDThreshold) setView('3d');
    setAvatar(readJson<AvatarConfig>('dc.office.avatar', DEFAULT_AVATAR));
    setRead(readJson<Record<string, string>>('dc.office.read', {}));
    setHelpOpen(readJson<string>('dc.office.help', 'shown') !== 'hidden');
    if (saved === '3d' && initial.roles.length <= twoDThreshold) setSceneMounted(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectView = (v: '2d' | '3d') => {
    setView(v);
    if (v === '3d') setSceneMounted(true);
    try {
      window.localStorage.setItem('dc-office-view', v);
    } catch {
      /* storage can be unavailable */
    }
  };
  const toggleLite = () => {
    const next = !lite;
    setLite(next);
    saveJson('dc.office.lite', next);
  };
  const dismissHelp = () => {
    setHelpOpen(false);
    saveJson('dc.office.help', 'hidden');
  };
  const saveAvatar = (a: AvatarConfig) => {
    setAvatar(a);
    saveJson('dc.office.avatar', a);
    setAvatarOpen(false);
  };
  const markRead = useCallback((roleKey: string) => {
    setRead((prev) => {
      const next = { ...prev, [roleKey]: new Date().toISOString() };
      saveJson('dc.office.read', next);
      return next;
    });
  }, []);

  const refresh = useCallback(async () => {
    try {
      const s = await api<OfficeSnapshotData>('office');
      const added = s.roles.map((r) => r.key).filter((k) => !prevKeys.current.has(k));
      prevKeys.current = new Set(s.roles.map((r) => r.key));
      if (added.length) setEnterKeys(added);
      setRoles(s.roles);
      setDepartments(s.departments);
      setFormerRoles(s.formerRoles ?? []);
      setKillSwitch(!!s.killSwitch);
    } catch (e) {
      setErr(errorText(t, e));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const loadDecisions = async () => {
      try {
        setDecisions(await api<Decision[]>('decisions?status=pending'));
      } catch (e) {
        setErr(errorText(t, e));
      }
    };
    void loadDecisions();
    const id = setInterval(() => void loadDecisions(), 8000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  useEffect(() => {
    const loadActivity = async () => {
      try {
        const a = await api<ActivityData>('activity');
        const all = [...a.running, ...a.recent]
          .filter((r) => !!r.workItem?.title)
          .sort((x, y) => new Date(y.startedAt).getTime() - new Date(x.startedAt).getTime())
          .slice(0, 20);
        setActivity(all);
      } catch {
        /* the ticker is non-critical */
      }
    };
    void loadActivity();
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') void loadActivity();
    }, 10_000);
    const vis = () => {
      if (document.visibilityState === 'visible') void loadActivity();
    };
    document.addEventListener('visibilitychange', vis);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', vis);
    };
  }, []);

  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, 5000);
    const vis = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', vis);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', vis);
    };
  }, [refresh]);

  const seed = async () => {
    setSeeding(true);
    setErr(null);
    try {
      await api('org/seed', { method: 'POST' });
      await refresh();
      router.refresh();
    } catch (e) {
      setErr(errorText(t, e));
    } finally {
      setSeeding(false);
    }
  };

  const openRole = (key: string, initialTab: RoleTab = 'profile') => {
    setSelected(key);
    setPanelTab(initialTab);
    if (initialTab === 'chat') markRead(key);
  };
  const openHire = (departmentKey: string | null = null) => {
    setHireDepartment(departmentKey);
    setHireOpen(true);
  };
  const loadOrders = async () => {
    try {
      setOrders(await api<OrderRow[]>('orders'));
    } catch (e) {
      setErr(errorText(t, e));
    }
  };
  const cancelOrder = async (id: string) => {
    const order = orders.find((o) => o.id === id);
    if (!window.confirm(fill(t.officeOrderCancelConfirm as string, { title: order?.title ?? id }))) return;
    try {
      await api(`orders/${id}/cancel`, { method: 'POST' });
      setOrders(await api<OrderRow[]>('orders'));
    } catch (e) {
      setErr(errorText(t, e));
    }
  };
  const toggleKill = async () => {
    const next = !killSwitch;
    if (!window.confirm(fill(t.officeKillSwitchConfirm as string, { state: next ? (t.officeKillSwitchOn as string) : (t.officeKillSwitchOff as string) }))) return;
    try {
      const r = await api<{ on: boolean }>('killswitch', { method: 'PUT', json: { on: next } });
      setKillSwitch(r.on);
    } catch (e) {
      setErr(errorText(t, e));
    }
  };
  const focusAt = (x: number, y: number) => {
    setCameraMode('overview');
    setFocus((f) => ({ x, y, nonce: (f?.nonce ?? 0) + 1 }));
  };
  const jumpToRole = (r: OfficeRole) => {
    setFloorDept(r.departmentKey);
    const dept = departments.find((d) => d.key === r.departmentKey);
    if (dept) {
      const f = buildFloor([{ key: dept.key, name: dept.name, nameAr: dept.nameAr, roles: dept.roles.map((x) => ({ key: x.key })) }]);
      const desk = f.desks.find((d) => d.roleKey === r.key);
      if (desk) focusAt(desk.seat.x, desk.seat.y);
    }
    openRole(r.key);
    setSearchQuery('');
  };
  const searchMatches = searchQuery.trim()
    ? roles.filter((r) => {
        const q = searchQuery.trim().toLowerCase();
        return [r.title, r.titleAr, r.key, r.departmentName, r.departmentNameAr, r.user?.name ?? '', r.user?.email ?? ''].some((v) => v.toLowerCase().includes(q));
      }).slice(0, 8)
    : [];

  const tabs: { id: Tab; label: string; badge?: number }[] = [
    { id: 'floor', label: t.officeFloor },
    { id: 'org', label: t.officeOrgChart },
    { id: 'rules', label: t.officeRules },
    { id: 'library', label: t.officeLibrary },
    { id: 'team', label: t.officeTeamChat },
    { id: 'waiting', label: t.officeWaiting, badge: decisions.length },
  ];

  const scenes = useMemo(
    () =>
      floorRoles.map((r) => ({
        key: r.key,
        departmentKey: r.departmentKey,
        status: r.status,
        currentTask: r.currentTask,
        title: r.title,
        titleAr: r.titleAr,
        unread: !!r.lastReplyAt && (!read[r.key] || new Date(r.lastReplyAt).getTime() > new Date(read[r.key]).getTime()),
        isHead: r.level === 'head',
        isCeo: r.level === 'ceo',
        human: r.kind === 'human',
        presence: r.presence ?? null,
      })),
    [floorRoles, read],
  );

  if (!initial.seeded && roles.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-border p-8 text-center">
        <Building2 className="mx-auto mb-3 size-8 text-slate-500" />
        <p className="mx-auto mb-4 max-w-xl text-sm text-muted-foreground">{t.officeSeedHint}</p>
        <button type="button" onClick={seed} disabled={seeding} className="inline-flex h-9 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-white disabled:opacity-50">
          {seeding ? <Loader2 className="size-4 animate-spin" /> : <Building2 className="size-4" />} {t.officeSeed}
        </button>
        {err && <p className="mt-3 text-sm text-danger">{err}</p>}
      </div>
    );
  }

  const filteredEmployees = roles.filter((r) => {
    const q = chatQuery.trim().toLowerCase();
    if (!q) return true;
    return [r.title, r.titleAr, r.key, r.departmentName, r.departmentNameAr].some((v) => v.toLowerCase().includes(q));
  });

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-1 border-b border-border" role="tablist" aria-label={t.office}>
        {tabs.map((x) => (
          <button key={x.id} type="button" role="tab" aria-selected={tab === x.id} onClick={() => setTab(x.id)} className={cn('-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm transition-colors', tab === x.id ? 'border-primary text-white' : 'border-transparent text-muted-foreground hover:text-slate-200')}>
            {x.label}
            {x.badge ? <span className="rounded bg-warning/20 px-1.5 text-[10px] font-semibold text-warning">{x.badge}</span> : null}
          </button>
        ))}
      </div>
      {err && <div className="mb-3 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-red-200">{err}</div>}
      {notice && (
        <div className="mb-3 flex items-center gap-2 rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-sm text-green-200">
          {notice}
          <button type="button" onClick={() => setNotice(null)} aria-label={t.officeClose} className="ms-auto text-green-300/70 hover:text-white"><X className="size-3.5" /></button>
        </div>
      )}

      {tab === 'floor' && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-2 py-1.5">
            <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <span>{t.officeChooseFloor}</span>
              <select value={activeFloorDept} onChange={(e) => setFloorDept(e.target.value)} className="h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground" aria-label={t.officeChooseFloor}>
                {departments.map((d) => <option key={d.key} value={d.key}>{deptName(lang, d)}</option>)}
              </select>
            </label>
            <div className="relative min-w-48 flex-1">
              <div className="flex items-center gap-1 rounded-md border border-border bg-background px-2">
                <Search className="size-3.5 text-muted-foreground" />
                <input value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} placeholder={t.officeFindSomeone} aria-label={t.officeFindSomeone} className="h-8 min-w-0 flex-1 bg-transparent text-xs outline-none" />
              </div>
              {searchQuery.trim() && (
                <div className="absolute start-0 top-9 z-40 w-72 rounded-lg border border-border bg-card p-1 shadow-2xl">
                  {searchMatches.length === 0 && <p className="px-2 py-1.5 text-xs text-muted-foreground">{t.officeNoMatch}</p>}
                  {searchMatches.map((r) => (
                    <button key={r.key} type="button" onClick={() => jumpToRole(r)} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start text-xs text-slate-300 hover:bg-secondary">
                      <span className="truncate">{roleName(t, lang, r)}</span>
                      <span className="truncate text-[10px] text-muted-foreground">{r.departmentName}</span>
                      {r.kind === 'human' && <span className="ms-auto rounded border border-cyan/40 px-1 text-[10px] text-cyan">{t.officeHumanLabel}</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-2 py-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-md bg-secondary px-2 py-1 text-xs font-medium text-slate-200"><AvatarBust config={avatar} size={22} /> {avatar.name || t.officeYou}</span>
            <div className="relative">
              <button type="button" onClick={() => { setChatOpen((v) => !v); setChatQuery(''); }} aria-expanded={chatOpen} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-slate-300 hover:bg-secondary">
                <MessageSquare className="size-3.5" /> {t.officeChatSwitcher}
                {roles.some(unread) && <span className="size-1.5 rounded-full bg-danger" />}
              </button>
              {chatOpen && (
                <div className="absolute start-0 top-9 z-40 w-72 rounded-lg border border-border bg-card p-2 shadow-2xl">
                  <div className="mb-1 flex items-center gap-1">
                    <Search className="size-3.5 text-slate-500" />
                    <input autoFocus value={chatQuery} onChange={(e) => setChatQuery(e.target.value)} placeholder={t.officeSearchEmployees} className="h-7 flex-1 rounded border border-border bg-background px-1.5 text-xs" />
                  </div>
                  <p className="mb-1 px-1 text-[10px] text-muted-foreground">{t.officeChatSwitcherHint}</p>
                  <div className="max-h-64 overflow-auto">
                    {filteredEmployees.length === 0 && <p className="px-1 py-2 text-xs text-muted-foreground">{t.officeNoMatch}</p>}
                    {filteredEmployees.map((r) => (
                      <button key={r.key} type="button" onClick={() => { openRole(r.key, 'chat'); setChatOpen(false); }} className="flex w-full items-center gap-2 rounded px-1.5 py-1 text-start text-xs text-slate-300 hover:bg-secondary">
                        <span className="size-1.5 rounded-full" style={{ background: STATUS_COLOR[r.status] }} />
                        <span className="truncate">{roleName(t, lang, r)}</span>
                        <span className="truncate text-[10px] text-slate-500">{r.departmentName}</span>
                        {unread(r) && <span className="ms-auto size-1.5 rounded-full bg-danger" title={t.officeUnread} />}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <button type="button" onClick={() => { setOrdersOpen(true); void loadOrders(); }} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-slate-300 hover:bg-secondary"><Clock className="size-3.5" /> {t.officeOrders}</button>
            <button type="button" onClick={() => openHire()} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-slate-300 hover:bg-secondary"><Briefcase className="size-3.5" /> {t.officeHire}</button>
            <button type="button" onClick={() => setAvatarOpen(true)} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-slate-300 hover:bg-secondary"><Sparkles className="size-3.5" /> {t.officeCustomiseAvatar}</button>
            <button type="button" onClick={toggleKill} className={cn('inline-flex h-8 items-center gap-1.5 rounded-md border px-2 text-xs', killSwitch ? 'border-danger/60 bg-danger/15 text-red-200' : 'border-border text-slate-300 hover:bg-secondary')}>
              <span className={cn('size-2 rounded-full', killSwitch ? 'bg-danger' : 'bg-success')} /> {t.officeKillSwitch}: {killSwitch ? t.officeKillSwitchOn : t.officeKillSwitchOff}
            </button>
            <div className="ms-auto flex flex-wrap items-center gap-1">
              <button type="button" onClick={() => setCameraMode(cameraMode === 'overview' ? 'follow' : 'overview')} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-slate-300 hover:bg-secondary" title={t.officeToggleCamera}><Camera className="size-3.5" /> {cameraMode === 'overview' ? t.officeViewOverview : t.officeViewFollow}</button>
              <button type="button" onClick={toggleLite} aria-pressed={lite} className={cn('inline-flex h-8 items-center rounded-md border px-2 text-xs', lite ? 'border-primary bg-primary/15 text-white' : 'border-border text-slate-300 hover:bg-secondary')}>{t.officeLite}</button>
              <button type="button" onClick={() => setHelpOpen(true)} className="inline-flex h-8 items-center rounded-md border border-border px-2 text-xs text-slate-300 hover:bg-secondary">{t.officeHelpShow}</button>
              <div className="inline-flex overflow-hidden rounded-md border border-border" role="group" aria-label={t.officeFloor}>
                <button type="button" onClick={() => selectView('2d')} aria-pressed={view === '2d'} className={cn('h-8 px-2.5 text-xs font-medium', view === '2d' ? 'bg-primary text-white' : 'text-slate-300 hover:bg-secondary')}>{t.officeView2d}</button>
                <button type="button" onClick={() => selectView('3d')} aria-pressed={view === '3d'} className={cn('h-8 px-2.5 text-xs font-medium', view === '3d' ? 'bg-primary text-white' : 'text-slate-300 hover:bg-secondary')}>{t.officeView3d}</button>
              </div>
            </div>
          </div>
          {view === '3d' && webgl === false && (
            <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-amber-100"><AlertTriangle className="mt-0.5 size-4 shrink-0" /> {t.officeWebglFallback}</div>
          )}
          {reducedMotion && <p className="text-[11px] text-warning">{t.officeReducedMotion}</p>}
          <div className="grid gap-3 xl:grid-cols-[1fr_260px]">
            <div className="relative h-[640px] overflow-hidden rounded-xl border border-border">
              {sceneMounted && webgl ? (
                <div className="absolute inset-0" style={{ visibility: view === '3d' ? 'visible' : 'hidden' }} aria-hidden={view !== '3d'}>
                  <OfficeScene
                    floor={floor}
                    employees={scenes}
                    lang={lang}
                    t={t}
                    lite={lite}
                    reducedMotion={reducedMotion}
                    avatar={avatar}
                    cameraMode={cameraMode}
                    focus={focus}
                    meeting={meeting}
                    pending={decisions.length}
                    active={view === '3d'}
                    onSelectEmployee={openRole}
                    onMeeting={() => setMeetingOpen(true)}
                    onWaiting={() => setTab('waiting')}
                    onCoffee={() => setNotice(t.officeCoffeeDrink as string)}
                    onCameraMode={setCameraMode}
                    onPositions={setPositions}
                    onReady={(apiScene) => { sceneApi.current = apiScene; }}
                    onHire={(departmentKey) => openHire(departmentKey)}
                    enterKeys={enterKeys}
                    delegateSignal={delegateSignal}
                  />
                </div>
              ) : null}
              {view === '2d' || webgl === false ? (
                <div className="absolute inset-0">
                  <Floor2D floor={floor} roles={floorRoles} positions={shownPositions} t={t} lang={lang} onSelect={openRole} onWaiting={() => setTab('waiting')} onMeeting={() => setMeetingOpen(true)} onCoffee={() => setNotice(t.officeCoffeeDrink as string)} onHire={openHire} />
                </div>
              ) : null}
              {view === '3d' && webgl !== false && <MiniMap floor={floor} roles={floorRoles} positions={shownPositions} t={t} onFocus={focusAt} />}
              {helpOpen && view === '3d' && webgl !== false && (
                <div className="absolute bottom-3 end-3 z-10 w-64 rounded-lg border border-border bg-slate-950/90 p-3 text-xs text-slate-300 shadow-xl backdrop-blur">
                  <div className="mb-1 flex items-center justify-between gap-2 font-semibold text-white">
                    {t.officeHelpTitle}
                    <button type="button" onClick={dismissHelp} className="text-slate-400 hover:text-white" aria-label={t.officeHelpDismiss}><X className="size-3.5" /></button>
                  </div>
                  <ul className="space-y-1">
                    <li>{t.officeHelpMove}</li>
                    <li>{t.officeHelpClick}</li>
                    <li>{t.officeHelpCamera}</li>
                    <li>{t.officeHelpInteract}</li>
                  </ul>
                  <button type="button" onClick={dismissHelp} className="mt-2 rounded border border-border px-2 py-1 text-[11px] hover:bg-secondary">{t.officeHelpDismiss}</button>
                </div>
              )}
              {view === '3d' && webgl && (
                <div className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2">
                  <button type="button" onClick={() => sceneApi.current?.interact()} className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-slate-950/85 px-3 text-xs text-slate-200 shadow-lg backdrop-blur hover:bg-slate-900">
                    <Users className="size-3.5" /> {t.officeInteract}
                  </button>
                </div>
              )}
            </div>
            <aside className="max-h-[640px] space-y-2 overflow-auto">
              {departments.map((d) => (
                <div key={d.key} className="rounded-lg border border-border bg-card p-2">
                  <div className="mb-1 flex items-center gap-1.5">
                    <span className="size-2 rounded-full" style={{ background: departmentColor(d.key) }} />
                    <span className="text-xs font-semibold text-slate-200">{deptName(lang, d)}</span>
                    <button type="button" onClick={() => openHire(d.key)} className="ms-auto text-[10px] text-primary hover:underline">{t.officeHire}</button>
                  </div>
                  {d.roles.map((r) => (
                    <button key={r.key} type="button" onClick={() => openRole(r.key)} className="flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-start text-[11px] text-slate-300 hover:bg-secondary">
                      <span className="size-1.5 rounded-full" style={{ background: STATUS_COLOR[r.status] }} />
                      <span className="truncate">{roleName(t, lang, r)}</span>
                      {r.kind === 'human' ? (
                        <span className="inline-flex items-center gap-1 rounded border border-cyan/40 px-1 text-[9px] text-cyan" title={r.presence === 'online' ? t.officePresenceOnline : t.officePresenceAway}>
                          <span className={cn('size-1 rounded-full', r.presence === 'online' ? 'bg-success' : 'bg-muted-foreground')} />
                          {t.officeHumanLabel}
                        </span>
                      ) : null}
                      {unread(r) && <span className="size-1.5 rounded-full bg-danger" />}
                      <span className="ms-auto text-[9px] text-muted-foreground">{r.open ? r.open : ''}</span>
                    </button>
                  ))}
                  {d.roles.length === 0 && <p className="px-1 text-[10px] text-muted-foreground">{t.officeNoRoles}</p>}
                </div>
              ))}
              {formerRoles.length > 0 && (
                <div className="rounded-lg border border-dashed border-border p-2">
                  <div className="mb-1 text-xs font-semibold text-slate-300">{t.officeEnableEmployee}</div>
                  {formerRoles.map((r) => (
                    <button key={r.key} type="button" onClick={async () => { await api(`roles/${r.id}`, { method: 'PATCH', json: { enabled: true } }); await refresh(); }} className="flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-start text-[11px] text-slate-400 hover:bg-secondary">
                      <span className="size-1.5 rounded-full bg-slate-500" />
                      <span className="truncate">{roleName(t, lang, r)}</span>
                      <span className="ms-auto text-[9px] text-primary">{t.officeEnableEmployee}</span>
                    </button>
                  ))}
                </div>
              )}
            </aside>
          </div>
        </div>
      )}

      {tab === 'org' && <OrgTree roles={roles} t={t} lang={lang} onSelect={(k) => openRole(k)} />}
      {tab === 'rules' && <RulesTab roles={roles} t={t} lang={lang} onSaved={refresh} />}
      {tab === 'library' && <LibraryTab roles={roles} t={t} lang={lang} />}
      {tab === 'team' && <TeamChatTab t={t} />}
      {tab === 'waiting' && <WaitingTab decisions={decisions} t={t} />}

      {selected && <RolePanel key={`${selected}-${panelTab}`} roleKey={selected} initialTab={panelTab} t={t} lang={lang} roles={roles} departments={departments} onClose={() => setSelected(null)} onChanged={() => void refresh()} onRead={markRead} onDelegated={(key) => setDelegateSignal({ key, nonce: Date.now() })} />}
      {meetingOpen && <MeetingPanel t={t} lang={lang} roles={roles} departments={departments} onClose={() => setMeetingOpen(false)} onChanged={() => void refresh()} onMeetingActive={(key, active) => setMeeting(active ? { departmentKey: key } : null)} />}
      {hireOpen && <HirePanel departments={departments} t={t} lang={lang} defaultDepartment={hireDepartment} onClose={() => setHireOpen(false)} onChanged={refresh} />}
      {ordersOpen && <OrdersSheet t={t} orders={orders} onClose={() => setOrdersOpen(false)} onCancel={cancelOrder} onRefresh={loadOrders} />}
      {avatarOpen && <AvatarPanel avatar={avatar} t={t} onSave={saveAvatar} onClose={() => setAvatarOpen(false)} />}

      <ActivityTicker items={activity} roles={roles} t={t} onOpen={(k) => openRole(k)} />
    </div>
  );
}
