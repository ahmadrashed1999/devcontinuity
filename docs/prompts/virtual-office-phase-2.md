# OpenCode — Virtual Office, phase 2: a living tech company

Paste everything below the line into OpenCode. Build it phase by phase, run the checks at the end of each
phase, and stop for review after each phase.

---

The Virtual Office (`/office`, `src/modules/org/office-*.ts(x)`, `src/lib/i18n-office.ts`) works, but it
only shows the 8 office employees, sitting still. Turn it into a **living office of the owner's whole tech
company**: every department and employee has a desk, the characters are proper 3D people who walk around,
the owner has their own avatar they can walk with, and the owner can manage and chat with anyone from
inside the office.

## Ground rules

- This is Next.js 16 with breaking changes. Read the relevant guide in `node_modules/next/dist/docs/`
  before writing route or page code.
- **No new dependencies.** Use the installed `three`, `@react-three/fiber`, `@react-three/drei`.
  **No downloaded models, textures or fonts**: all characters and furniture are built from primitives in
  code, so it works offline.
- **Reuse what exists.** The org module already has role and order endpoints in `src/modules/org/api.ts`:
  `POST roles`, `PATCH roles/:id`, `GET orders`, `POST orders/:id/cancel`, `POST workitems/:id/retry`,
  `GET activity`, `GET/POST decisions`. Call them from the office UI; do not write copies.
- Keep the 2D view as a fallback (no WebGL, or the owner picks it). It uses the same layout data.
- Every new string in English **and** Arabic in `src/lib/i18n-office.ts`, and RTL must still work.
- Respect `prefers-reduced-motion` (characters stay at their desks and do not wander).
- Keep the 4 fixes from round 1 working: employee files reach the model, orders are planned only by the
  orchestrator, office orders use `departmentKey`, and the camera fits the floor.
- Do not commit. Do not touch unrelated files.

## Phase 1 — The whole company in the office

The seed (`src/modules/org/server/seed.ts`) already has the owner's tech company: executive (CEO), product,
eng_mobile, eng_backend, eng_web, eng_games, design, qa, devops, security, data, docs, marketing,
client_success, finance, ai_ops, research, plus the `office` department.

1. **Snapshot.** `officeSnapshot()` returns every **enabled department** with its roles:
   `departments: { key, name, nameAr, roles: [...] }[]`. Keep the flat `roles` list too so existing code
   keeps working. Add `currentTask: string | null` per role (the title of its oldest running work item).
2. **Any employee.** Rename `assertOfficeRoleKey` to `assertEmployeeKey` and accept an enabled role from
   **any** department. Files, chat and delegate then work for every employee. Files stay in
   `dataPath('office', roleKey)`.
3. **Who plans what.**
   - Delegate from an employee: `departmentKey` = that employee's department.
   - Meeting room: add a department picker. The default is "Whole company", which sends no `departmentKey`
     (the CEO can use every role). A chosen department sends its key.
4. **Generated floor plan.** Replace the fixed `DESKS` list with a pure function in `office-layout.ts`:
   `buildFloor(departments) → { width, height, zones, desks, rooms, props, walls, walkable }`.
   - One **zone** per department, each a "pod" of desks in rows, with a floor sign showing the department
     name.
   - Fixed **rooms**: the meeting room (12 chairs), the CEO's corner office, the owner's office with the
     "Waiting for you" board, and a lounge (coffee machine, water cooler, sofas, plants).
   - A **walkable grid** (for example 0.5 units per cell) that marks desks, walls and furniture as
     blocked. Keep doors open.
   - The layout must be deterministic: the same departments always give the same floor, and adding a role
     adds a desk without moving the others in other zones.
5. **Both views** (2D SVG and 3D) draw from `buildFloor`. The camera fit from round 1 uses the new floor
   size.

**Tests:** every enabled role gets exactly one desk; no two desks or furniture overlap; every desk chair,
room seat and lounge spot can be reached from the owner's office on the walkable grid; any department's
employee can be read, chatted with and delegated to through the office API; delegate stores the employee's
department; meeting with "Whole company" stores `departmentKey = null`.

## Phase 2 — Real 3D people who walk

1. **`Character` component** in a new `office-character.tsx`, built from primitives: head, hair (a few
   styles), eyes, torso, arms and legs with shoulder and hip pivots, hands, shoes. The skin tone, hair style
   and colour come from a hash of the role key (deterministic). The shirt colour comes from the
   department. Poses:
   - `walk`: legs and arms swing, the body bobs slightly. The speed matches the movement speed.
   - `sit`: sitting on the desk chair; `type` adds small hand movements when working.
   - `idle`: slight breathing and the head turns now and then.
   - `talk`: hand gestures (in the meeting room or when the owner talks to them).
2. **Behaviour** in a new pure module `office-sim.ts` (no React, no three), driven by a seeded random
   number generator so it can be tested:
   - `working` → goes to its desk, sits and types. The monitor glows, and a small bubble shows
     `currentTask`.
   - `idle` → every 10–25 s picks a spot (coffee machine, water cooler, sofa, window, a colleague's desk in
     the same department), walks there, waits 5–15 s, and comes back.
   - `waiting` (needs the owner) → walks to the owner's office door and stands with a "!" bubble.
   - **Meeting:** while a meeting-room order is planning, the CEO and the department heads involved walk to
     meeting chairs and use the `talk` pose.
   - **Delegation:** when the owner delegates from an employee, that employee walks to the CEO's office and
     back.
   - Paths use A* on `walkable`, smoothed into straight segments. Walking speed is about 1.4 units/s, and
     characters face the direction they walk. Keep it simple: no physics, no crowd avoidance beyond not
     choosing the same spot as someone else.
3. **One `useFrame` loop** advances the simulation for everyone. It must stay smooth with about 50
   characters: share geometries and materials, cap the DPR at 1.5, and use shadows only from one
   directional light.
4. **Lite mode toggle** (saved in `localStorage`): no shadows, no wandering. It is on automatically when
   `prefers-reduced-motion` is set.

**Tests** (`tests/office-sim.test.ts`): A* returns a path made only of walkable cells; a working agent ends
up seated at its own desk; an idle agent leaves its desk within 30 simulated seconds and comes back; a
waiting agent goes to the owner's door; the same seed gives the same positions.

## Phase 3 — The owner's avatar ("You")

1. The owner is a `Character` too, labelled "You" (or a name they choose), starting in the owner's office.
2. **Customise** button: name, skin tone, hair style/colour, shirt colour. Save it in `localStorage`
   (`dc.office.avatar`) with a live preview.
3. **Controls:**
   - WASD / arrow keys walk, and Shift runs.
   - Clicking the floor walks there along an A* path.
   - The avatar collides with desks, walls and furniture (use the walkable grid).
   - Keys are ignored while focus is in an input, textarea or the chat.
4. **Camera modes:** "Overview" (the current orbit view) and "Follow" (third person behind the avatar,
   smooth). Switch with the C key or a toolbar button.
5. **Interact (E key or a floating button)** when within about 1.6 units:
   - An employee: they turn to face you and use the `talk` pose, and their panel opens on the Chat tab.
   - The meeting-room door: opens the meeting panel.
   - The "Waiting for you" board: opens approvals.
   - The coffee machine: just for fun, your avatar drinks a coffee.
6. A small on-screen help card lists the controls (it can be dismissed and remembers that).

## Phase 4 — Manage everything from the office

Use the existing org endpoints from the office UI.

1. **Employee panel** gets these tabs:
   - **Profile & rules:** edit the title (EN/AR), instructions, autonomy, model route and executor, and
     enable or disable the employee, through `PATCH roles/:id`. Disabling ("Let go") asks for
     confirmation; nobody is deleted.
   - **Tasks:** that employee's work items with status, plus Retry (`POST workitems/:id/retry`) and opening
     the order.
   - **Files** and **Chat**: as now, for every employee.
2. **Hire:** a "Hire employee" button (top bar and each department sign) opens a form (department, title
   EN/AR, instructions, level, reports to) and calls `POST roles`. The new desk appears in that department's
   zone, and the new character walks in from the entrance.
3. **Chat with anyone:**
   - A top-bar "Chat" switcher searches every employee by name or department and opens their chat.
   - Team chat stays as it is.
   - Unread replies show a dot over the character's head and in the switcher.
4. **Orders:** a top-bar "Orders" sheet lists orders (`GET orders`) with status and progress, and lets the
   owner cancel one (`POST orders/:id/cancel`) with confirmation.
5. **Live activity ticker** at the bottom of the page from `GET activity` (latest 20 events), for example
   "Backend Developer finished 'Add login API'". Clicking an event opens that employee.
6. **Live updates:** poll the snapshot every 5 s while the tab is visible, pause polling while it is
   hidden, and update characters without remounting the scene.
7. **Kill switch:** show its state in the top bar, and let the owner toggle it (`PUT killswitch`) with
   confirmation.

## Phase 5 — Look and feel, then checks

1. **Better office:**
   - Walls with windows and a soft sky colour outside.
   - A light wood floor with subtle zone carpets in each department's colour.
   - Desks with monitors, keyboards and chairs, plus plants, shelves, the coffee bar and a reception
     entrance.
   - Hemisphere light plus one soft directional light.
2. **Labels:** names show on hover and when the camera is close, so the floor is not covered in text.
   Department signs always show.
3. **Mini-map** in the corner (from the same layout) with dots for everyone. Clicking it moves the camera
   there.
4. **2D view:** shows zones, desks, and character dots moving with the simulation.
5. **Arabic and RTL** for every new string and panel.
6. **Run and report** the full output of `npm run typecheck`, `npx eslint src tests`, `npm test` and
   `npm run build`. List the changed and new files. Do not commit.
