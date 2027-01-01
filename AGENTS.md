# VoidSwitch

## Versioning

When no release is being cut, the version number MUST be updated to the dev
format on every change in:

- ``backend/internal/handlers/version.go`` (``Version``)
- ``frontend/package.json`` (``version``)

(On the ``legacy`` branch, also ``backend/voidswitch/__init__.py`` and
``backend/pyproject.toml``.)

**Dev format**: ``v{base}-{date}.{n}`` where:
- ``{base}`` = the last released version (e.g. ``0.2.2``)
- ``{date}`` = ``YYYY.M.D`` (today's date, e.g. ``2026.8.28``)
- ``{n}`` = consecutive modification number for today (``1``, ``2``, …)

Example: ``v0.2.2-2026.8.28.1``

The commit hash (first 7 chars) is resolved *dynamically*, not stored in these
files: ``backend/internal/handlers/version.go:CommitID()`` reads
``VOIDSWITCH_COMMIT`` (docker build arg) or runs ``git rev-parse --short=7 HEAD``,
and surfaces it separately as the ``commit`` field of ``/api/auth/config`` and
the system-info endpoint. A direct run without git simply omits the hash.

``pyproject.toml`` uses ``+`` instead of ``-`` after the base (PEP 440 local
version): ``0.2.2+2026.8.28.1``. The ``__init__.py`` and ``package.json`` use the
display form with hyphens.

## Lint & Typecheck

```bash
# Backend (Go) — requires Go >= 1.26 (see backend/go.mod)
cd backend && go build ./... && go vet ./... && go test ./... && gofmt -l .

# Frontend
cd frontend && bun run lint
```

Frontend `bun run lint` is `tsc --noEmit`; also run `bun run build` for anything
non-trivial.

The **Python** backend (on the `legacy` branch) uses `ruff check` / `ty check` /
`uv run pytest`; those tooling configs are not present on `main`.

Use `bun` / `bunx` for frontend package and script operations where possible. Do not run commands that regenerate `package-lock.json`; this repo uses `bun.lock`, and mixing npm and Bun lockfiles creates noisy conflicts.

## Docker image builds

`.github/workflows/publish-images.yml` builds and pushes the GHCR images. It has three triggers:

- **Tag push (`v*`)** — the release path: tags images with the version (`ghcr.io/siiway/voidswitch:0.2.3` + `:latest`) and creates the GitHub release.
- **Manual `workflow_dispatch` on main** — a snapshot build without a release: images are tagged `sha-<short-sha>` + `:latest`. No git tag is created.
- **Push to main whose head commit message contains `<docker-build>`** — the same snapshot build, triggerable from a commit. Useful for publishing a dev image without cutting a release or opening the Actions UI.

The release job runs **only** on version-tag pushes; snapshot builds never create tags or releases.

## Database migrations

**goose owns the schema (Go backend).** The gateway runs migrations at startup
(`internal/database/db.go:Migrate`). The single baseline revision
`backend/internal/database/migrations/00001_schema_baseline.sql` was generated
from the Python Alembic tree; it either creates a fresh schema or **adopts** an
existing PostgreSQL database in place (validates tables/columns/unique
constraints, then records the baseline without replaying). It never drops or
truncates.

When you change a model (`internal/database/models.go`), you MUST ship a new
forward-only goose revision:

```bash
# 1. edit the model
# 2. add backend/internal/database/migrations/00002_<desc>.sql with
#    -- +goose Up / -- +goose Down blocks (PostgreSQL SQL)
# 3. run against the disposable dev DB (scripts/dev-services.sh)
# 4. commit the model + migration together
```

Rules:

- **Never edit `00001_schema_baseline.sql`** — it is the frozen baseline. New
  columns/indexes go in a new revision.
- Production runs PostgreSQL. Boolean defaults must be `DEFAULT false` (not `0`).
- **Do not use GORM AutoMigrate** in the production path; goose is the only
  schema writer. The schema-faithful models must match the migration DDL.
- Dev/tests: `scripts/dev-services.sh` starts a disposable PostgreSQL on
  `127.0.0.1:55432` + Redis on `:56379`.

The **Python** backend (preserved on the `legacy` branch) still uses Alembic;
that branch's migrations are independent of the Go tree.

## Documentation
## Documentation

There is a public, bilingual VitePress **usage** site in `docs/`, deployed to
GitHub Pages at `voidswitch.siiway.page` (see `.github/workflows/docs.yml`). When
a change alters user-facing behaviour (a page, a permission, a setting, an
endpoint, a flow), update the relevant `docs/**` page in the same change — keep
it in sync.

**Docs are bilingual**: Simplified Chinese is the root locale (`docs/**`), with
an English mirror under `docs/en/**` (mounted at `/en/`). Chinese is the source
of truth — author/update the `docs/**` page first, then mirror the change into
`docs/en/**` (English internal links carry the `/en` prefix). Chinese remains the
primary language of the platform's users across all regions.

Keep the tone **usage-focused**: how to do things and the caveats that matter to
users/operators. Avoid deep principle/architecture explanations (a short
architecture overview belongs only in `docs/guide/introduction.md`). Don't
document internal implementation detail that a user never touches.

## Permission tiers

Three tiers, enforced on the backend and mirrored in the UI (`useAuth`: `isStaff`, `isOwner`; route `<Protected staff|owner>`; nav `scope`):

- **member** — own resources only.
- **staff** = owner + co-owner + admin (the built-in `moderator` role group). Manages the day-to-day surface (providers, keys, proxies, models, role groups, the user list, logs).
- **owner** = owner + co-owner. Reserved for sensitive actions.

Owner-only (use `require_owner` on the backend and gate the control with `isOwner`): disabling users, global Void-Tokens, deleting providers, provider key-management API, revealing audit secrets, **editing system settings** (`/api/admin/settings` PUT) and **the "clean logs now" action**. Admins may still *view* settings (GET is `require_staff`) — render them read-only for non-owners, hide the Save/action buttons.

## UI conventions

For each new or changed operation, assess Platform API and MCP exposure in the same change. Where appropriate, register both interfaces, add least-privilege scopes to the key picker, enforce the caller's role and resource visibility, and test allowed and denied calls. Keep dashboard-only flows private. Document intentional exclusions and update both language versions of the API and MCP guides.

### Action buttons (icon vs. label)

- **Row-level / secondary actions** are **icon-only**: a `<Button icon={…} appearance="subtle" />` wrapped in a `<Tooltip content={…} relationship="label">`, with a matching `aria-label`. The text shows only on hover. Applies to edit, delete, rotate, debug-toggle, role-group access, members, key-API, enable/disable, view-detail, etc.
- **Primary / page-level CTAs keep their text label**: Add, Save / Save changes, Sync, Apply, Clean now, the modal confirm/cancel buttons.
- Canonical icons: `EditRegular` (edit), `DeleteRegular` (delete), `ArrowSyncRegular` (rotate / reload), `PeopleTeamRegular` (role-group access), `PeopleListRegular` (member list), `BugRegular` (debug), `KeyRegular` (keys), `ProhibitedRegular`/`CheckmarkCircleRegular` (disable/enable), `BroomRegular` (clean), `CloudOffRegular` (proxy off). Reuse these before introducing new ones.
- Every user-facing string is an i18next key present in **both** `locales/en.ts` and `locales/zh.ts` (zh is typed `Translations`, so missing keys fail `tsc`). Dotted keys are cast `as TK` at the call site, matching existing code.
- Strings rendered as Markdown (announcements, `Field` hints via `MarkdownContent`) must wrap URLs in backticks (`https://example.com`) instead of leaving them bare — bare URLs auto-link in GFM and become clickable anchors in form hints. Never rely on raw HTML in these strings; `MarkdownContent` strips it (`skipHtml`), and announcement images are restricted to owner/co-owner authors.

### Shared building blocks (`components/ui/`)

- SiiWay owns reusable controls, toast presentation, form surfaces, filters, column controls and pagination. Keep requests, routes, preference keys, access decisions, `useNotify`, `useConfirm`, `DataTable` and copy actions in VoidSwitch. Import shared controls through `components/ui`.
- Use searchable single/multi selection for user-generated, dynamic or potentially long choices. Short fixed enums may use a plain selector. Filters are optional, removable and clearable, including keyword and date range. Join committed conditions with AND. Group membership defaults to any, capabilities to all; expose the operator. Do not submit incomplete drafts.
- Validate fields and operators server-side. Filter all rows before pinning and sorting within groups, then paginate. Pins never affect routing. Reset page and selection on filter changes. Select this page before offering all matching rows, and show the count before bulk actions. Preserve primary, selection and action columns. Interactive cells, resize handles and their keyboard events must not open details or change sorting.
- `PageHeader` owns the refresh button — pass `onRefresh` (+ `refreshing` to keep the icon spinning); don't roll a bespoke refresh button.
- Reuse `Pager` (offset/limit over `Pagination`); `logs_page_size` is the Logs fallback when a viewer has no preference. Keep filters, sort, page, tab and detail in `lib/queryState.ts`. Store page size, layout, pins, form style and display preferences via `lib/prefs.ts` scoped by site, account, page and table. Retain on logout. Never store drafts or credentials there.
- Every non-confirmation dialog follows `useOverlayMode` via `FormOverlay`, including create, edit, detail, import, selection and result views. Only confirmations always stay centered. In drawer mode fill the available body width and remove dialog-only width caps from inner forms. Verify both modes at narrow and wide widths. Compare drafts against initial values and pass `dirty` to `FormOverlay` for inline discard and keep-editing actions. Preserve the draft and focus when editing continues.
- Use `useAsync`, `useNotify`, `useConfirm`, `DataTable`, `EmptyState`, `Loading`, `ErrorText` rather than re-implementing.
- Density is a theme concern: spacing is tightened once in `theme/ThemeProvider.tsx`. Pages never pass `size="small"` to shrink controls.
- Click-to-copy: `CopyButton` / `CopyIdText` / `CopyField` (detail rows) / `CopyableCode` (bodies) — a user should never hand-select an ID or a JSON blob.
- Page state that a user would want to reload or share (filters, tabs, the open detail) goes in the query string via `useQueryState` / `useUrlFilters` (`lib/queryState.ts`); transient form drafts stay in `useState`. When a session expires, `lib/redirect.ts` remembers the page and sign-in returns to it.

### Settings page

- New operational settings: add to `constants.DEFAULT_SETTINGS` (they're migrated/seeded automatically). They render generically (bool→Switch, number→SpinButton, string→Input); add a label in `Settings.tsx` `labels` and place the key in the right `SECTIONS` group (unlisted keys fall into "Other"). Save button is unchanged.
- Settings that only matter under some condition (e.g. proxy-pool tuning when proxy switching is on) are hidden via `renderField`.

### Role groups & model access

- Staff bypass model group membership checks only. Always intersect the token owner's current access with the token allowlist; malformed restrictions fail closed. Other users need a role group that the model lists in `allowed_role_group_ids`; membership is auto-evaluated from Prism team mappings at login. Discovery does not grant access or enable passthrough.
- Batch OpenCode config edits support **merge** (deep-merge into each model's existing config — `_deep_merge`, nested dicts combined, lists/scalars replaced) and **overwrite**.

### Proxy switching

- `proxy_switching_enabled=false` means an external proxy (e.g. mihomo) handles egress: every request uses `static_proxy_url` (or direct / `HTTP(S)_PROXY` env), no failover, and no proxy is auto-disabled. When off, the Proxies tab is hidden from the nav and a direct URL shows an explicit disabled notice; the proxy-pool tuning settings are hidden too.

## Focus loss in Dialogs

**Root cause**: Fluent UI's `Dialog` uses a `FocusTrapZone` that re-evaluates focus whenever the set of focusable elements inside the dialog changes. Any DOM mutation that adds or removes focusables — conditional React mounting, hidden `visibility`, native `<details>` opening — makes the trap steal focus back from whichever input the user was editing.

**Rules** (also apply to any wrapper that owns focus management: Popover, Drawer, etc.):

- Keep form controls mounted inside a Dialog or Drawer. Toggle controlled sections with `display: none` / `display: block` so the DOM tree stays stable.
- Never use native `<details>` / `<summary>` inside a Dialog. Toggling `open` on `<details>` shows/hides its children, which counts as the same focusable-set change. Use a controlled collapsible: a `Button` + React state + a `<div style={{ display: open ? "block" : "none" }}>` wrapper.

```tsx
{/* bad — FocusTrapZone re-focuses when fetchOpen flips */}
<DialogContent>
  {fetchOpen && <FetchPanel />}
</DialogContent>

{/* bad — native <details> has the same effect when the user expands it */}
<DialogContent>
  <details>
    <summary>Fetch models</summary>
    <FetchPanel />
  </details>
</DialogContent>

{/* good — DOM stays stable, FocusTrapZone never re-focuses */}
<DialogContent>
  <Button
    appearance="subtle"
    icon={fetchOpen ? <ChevronDownRegular /> : <ChevronRightRegular />}
    onClick={() => setFetchOpen((v) => !v)}
  >
    Fetch models
  </Button>
  <div style={{ display: fetchOpen ? "block" : "none" }}>
    <FetchPanel />
  </div>
</DialogContent>
```
