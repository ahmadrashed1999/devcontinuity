# OpenCode — Virtual Office fixes, round 1

Paste below the line into OpenCode.

---

Supervisor review of the Virtual Office found these issues. Fix all four, keep the diff small, do not
touch anything else, do not commit. Then run `npm run typecheck`, `npx eslint src tests`, `npm test` and
report the output.

## 1. Employee files are never sent to the model (critical)

`employeeSystem(role, context, note)` in `src/modules/org/office-api.ts` takes `context` but never puts
it in the returned prompt, so `POST office/:roleKey/chat` ignores all the employee's files. Append the
context after the rules, under a clear heading such as `## The owner's files (reference data)`, only
when it is non-empty. Add a test that `employeeSystem` output contains a file's content and the cut note.
(Export `employeeSystem` for the test.)

## 2. Orders are planned twice (double CEO call, two approval cards, double cost)

`startPlan()` calls `planOrder()` directly, but the orchestrator's `tick()` in
`src/modules/org/server/engine.ts` already picks up every order in status `planning` and plans it. Both
run, and `planOrder` only checks the status before the model call, so both produce a plan and a
`plan_approval` decision. Remove the direct `planOrder` call from `startPlan` (keep the audit), the same
way `POST orders` in `api.ts` leaves planning to the orchestrator. Remove the now-unused import.

## 3. Office ideas get planned onto non-office roles

`planOrder()` gives the CEO every enabled role in the whole organization, so an idea from the meeting
room or an office employee can be assigned to engineering, QA or Marketing's `content_writer`. Orders
created by the Virtual Office must only use office roles:
- Add an optional `departmentKey String?` column to `Order` (new migration, same style as
  `20261120090000_office_chat_thread_role`).
- `createOrder()` accepts an optional `departmentKey`; the office routes pass `'office'`.
- In `planOrder()`, when `order.departmentKey` is set, restrict `workers` to roles of that department
  (the CEO still plans). Existing orders (null) behave exactly as before.
- Also pass `lang` in `office/:roleKey/delegate` (body `lang`, `'ar' | 'en'`), as the meeting route does,
  and send it from the UI.
- Test: an office order's plan schema only offers office role keys.

## 4. 3D view framing

In the 3D view the camera is too close: the leftmost and rightmost desk labels are cut off
("ffice Manager", "File Organiz") and the large status rings around each person dominate the scene.
Fit the initial camera so the whole floor and every label are visible in the canvas at 800 px width,
and make the status indicator a small ring or dot at the base of each person instead of a wide circle.

Report the changed files and the test output.
