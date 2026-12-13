# Clearwater Plumbing handoff

Updated: 2026-09-12 01:07 PT

## Project

- Project: Clearwater Plumbing
- Repo path: C:\Work\websites\clearwater-plumbing
- Relationship: standalone demo contractor website (Next.js 16 / App Router,
  Tailwind v4 via inline styles, Vercel-deployed) integrated with the
  TradePulse backend for the guided quote flow.
- Production/site status: live at clearwater-plumbing-one.vercel.app,
  auto-deploys on push to `main` (per CLAUDE.md; not independently verified
  against the live Vercel dashboard this session).

## Current work

- Guided quote form (`GuidedQuoteFlow`, used on `app/contact/page.tsx`) is
  integrated with TradePulse.
- Small UI task completed this session: removed the unused
  `info@clearwaterplumbing.com` email contact section that sat beside the
  quote form sidebar (Phone / Email / Hours / "What happens next" stack).
  The Email block was deleted outright; the surrounding flex column's
  existing `gap` closes the space naturally, so Hours moved up with no
  layout changes needed elsewhere.
  - File: `app/contact/page.tsx`
  - Verified: `npm run build` compiled clean (zero errors, all 12 routes
    generated); grep confirmed no remaining "Email"/`info@clearwaterplumbing`
    references in the file; Phone, Hours, and the "What happens next" card
    confirmed unchanged.
  - Committed and pushed: commit `6102c40` on `main`.

## Important constraints

- Preserve existing behaviour unless explicitly requested otherwise.
- Keep changes tightly scoped — do not touch unrelated files, styling
  conventions (inline styles only; no Tailwind utility classes), or
  Do-Not-Touch files (`next.config.ts`, `postcss.config.mjs`,
  `tsconfig.json`, `tailwind.config.ts`).
- TradePulse is the backend/integration dependency for the quote flow;
  changes here should not assume changes on the TradePulse side.

## Current next action

- No outstanding UI work queued. If further contact-panel changes are
  requested, re-verify layout/build the same way (npm run build + visual
  check of the sidebar stack).

## AICC integration (this session)

- This repo was already a tracked AICC project (`.ai-control-centre/project.json`
  existed) but had no `activity.jsonl` / `current-session.json` (no session
  had ever been recorded) and no `HANDOFF.md`.
- Added this `HANDOFF.md` using the same structure as the working sibling
  projects (`tradepulse-estimates`, `greg-hansen`).
- Recorded a session via the existing AICC CLI (`npm run aicc --` from
  `C:\Work\tools\ai-control-centre`), using only confirmable metadata
  (provider `claude-code`; exact model/effort omitted per CLAUDE.md's
  guidance that Claude Code cannot reliably self-report those to a shelled
  command, unless explicitly supplied).
- No changes were made to the AICC application itself; the existing
  mechanism was fully sufficient.

## Web Chat / browser-chat handoff integration (2026-09-12 01:01 PT)

- Problem: AICC's Web Chat column showed "None recorded" for this project
  despite Claude Code session tracking already working.
- Copied the established working implementation from
  `C:\Work\tools\routebuddy\.claude\hooks\aicc-handoff.mjs` and
  `C:\Work\tools\routebuddy\.claude\settings.json` verbatim (no new
  integration invented). The hook is a Claude Code `UserPromptSubmit` hook
  that detects prompts starting with `[AICC]` and pipes the full raw prompt
  to the AICC CLI's `handoff record --stdin` command; the hook itself
  contains no dedupe logic — the CLI handles that via a stable fingerprint.
- Files added:
  - `.claude/hooks/aicc-handoff.mjs` (copied unchanged)
  - `.claude/settings.json` (new — no prior settings file existed in this
    repo, so no merge was needed; content matches routebuddy's exactly)
- Verified end-to-end using this session's actual `[AICC]` header (Source:
  ChatGPT, Model: GPT-5.6 Sol, Effort: High, Session type: Debugging) via
  `npm run aicc -- handoff record --project "C:\Work\websites\clearwater-plumbing" --prompt-file <this prompt> --json`
  from the AICC repo:
  - First call: `"status": "recorded"`, projectReindexed: true.
  - Identical replay: `"status": "skipped"`, warning "Duplicate of an
    existing recorded handoff — skipped.", same fingerprint, no new event
    and no reindex — confirms no duplicate handoff is created on retry.
- Confirmed directly in `project_derived` (AICC sqlite):
  `browser_chat_provider_key` = `chatgpt`, `browser_chat_model` =
  `GPT-5.6 Sol`, `browser_chat_effort` = `High`, `browser_chat_session_title`
  = "Debugging handoff", `browser_chat_at` populated. All were empty before
  this test.
- No Clearwater application code, UI, Supabase config, dependencies, or
  deployment configuration was touched — only `.claude/` files and
  `HANDOFF.md`.

## Footer email removal (2026-09-12 01:07 PT)

- Removed the unused footer email link (`mailto:${CONTRACTOR.email}`) from
  `components/Footer.tsx`. "Get in Touch", the phone number link, and
  "Available 24/7 for emergencies" are unchanged, as is all other footer
  content/styling.
- Verified: `npm run build` compiled clean (zero errors, TypeScript passed,
  all 12 routes generated); grep confirmed no remaining `mailto`/
  `CONTRACTOR.email` reference in the file.
- Committed and pushed to `main`.


## Audit: quote intake status (2026-12-08 21:15 PT, Claude Opus 5.5, read-only)

**Supersedes** "Guided quote form ... is integrated with TradePulse" under Current work above.

- Quote intake is **disconnected by design**, not broken by accident. TradePulse Stage 0B
  Slice 5 (F5, closed 2026-09-26, Greg's Option C) removed `SUPABASE_URL`, the service-role
  variable, `TP_BUSINESS_ID` and `TP_ADMIN_SECRET` from the Clearwater Vercel project, revoked
  the shared secret, disabled legacy JWT keys and deleted local `.env.local` copies.
  Source: `tradepulse-estimates/HANDOFF.md` Slice 5 section.
- Consequence: `app/api/quote/route.ts` calls `getSupabaseAdmin()`, which throws on the missing
  env vars, so every live submission returns HTTP 500. `/admin/estimates` and `/admin/pricebook`
  are dead for the same reason. The June business id `273169f5-...` no longer exists.
- The old design (website holds a TradePulse service-role key and writes `tpe_estimates`
  directly) must not be restored. It was the F5 security finding.
- TradePulse Stage 0C is a hard prerequisite before any intake path is reconnected: inbound
  quote drafts carry no pricing, and "Create Estimate" must not change status before the first
  pricing save. Per TradePulse HANDOFF: do not demo quote-to-estimate conversion until 0C.
- Front-end only: the guided form on `/contact` still deploys and renders; `/quote` is a 404.
- No production test submission was made (it would only hit the 500). No code, env or data
  changed during this audit. Local working tree has pre-existing uncommitted edits to
  `AGENTS.md` and `CLAUDE.md`, left untouched.

### Next action
- Decide the reconnection design: a scoped public intake endpoint in TradePulse (per-business
  token, server-side validation, no service-role key on contractor sites), plus Stage 0C.
  The same endpoint would serve any HVAC funnel or agency CRM integration.


## Quote intake via Resend email; admin surface removed (2026-12-13 01:40 PT, Claude Opus 5.5)

**Supersedes** the "every live submission returns HTTP 500" state in the audit above.

Source handoffs: Claude Chat (Claude Opus 5.5, Effort Unknown, Session type Other) and ChatGPT
review (GPT-6.2, Effort Unknown, Session type Review). The user lifted the do-not-touch rule on
`app/api/quote/route.ts` for this task only.

### What changed
- `app/api/quote/route.ts` rewritten: each submission is emailed to the business through the
  Resend REST API, with photos attached. Multipart parsing, honeypot, field validation, photo
  type and size checks and the JSON response shape are unchanged, so `GuidedQuoteFlow` needed
  no change. Success is returned only when Resend responds OK with an email id; any Resend error,
  timeout (15 s) or missing env var returns the existing friendly 500. The customer's validated
  email is Reply-To, never From. Logs carry only a request id, photo count, status and error
  name: no customer data, photo contents or credentials.
- `MAX_TOTAL_SIZE` lowered to 4 MB because Vercel rejects request bodies over 4.5 MB (413)
  before the function runs. Resend's own limit (40 MB per email) is not the binding one.
- `lib/compress-image.ts`: client compression now steps quality and size down until each photo
  is 750 KB or less (5 x 750 KB stays under 4 MB). Approved by the user.
- Supabase rate limiting removed. Honeypot kept. No database or rate-limit service added.
- Deleted (no consumers found): `app/admin/`, `app/api/admin/`, `components/admin/`,
  `lib/admin-auth.ts`, `lib/pricebook-import.ts`, `lib/supabase.ts`. Uninstalled
  `@supabase/supabase-js`, `papaparse`, `xlsx`, `@types/papaparse`.
- Historical docs about the former TradePulse integration (`docs/ARCHITECTURE.md`, `README.md`,
  `SETUP.md`, `PROJECT-RELATIONSHIPS.md`) left unchanged on purpose.

### Env vars (Vercel, Production)
- `RESEND_API_KEY`: sending-only Resend key. Should be restricted to the verified domain once
  one exists; the current key is "All domains" for the test sender.
- `QUOTE_NOTIFY_EMAIL`: inbox that receives quotes. With the test sender this must be the
  Resend account owner's email.
- `QUOTE_FROM_EMAIL`: currently `Clearwater Quotes <onboarding@resend.dev>` (Resend test
  sender, delivers only to the account owner). Real contractor use needs a domain verified in
  Resend and a From address on it.
- Claude could not confirm these are set in Vercel (Vercel API returned 403; CLI not
  installed). The user approved the push.

### Verification actually run
- `npm run build`: clean, 7 routes, TypeScript passed (after clearing stale `.next/dev`).
- Grep of app, components, lib, types, public, package files and next.config.ts for
  `SUPABASE|TP_BUSINESS_ID|TP_ADMIN_SECRET|tpe_`: only the route comment stating the site must
  never hold those credentials.
- Local dev with no keys: valid submission returned 500 and logged the missing env names;
  short description returned 400; honeypot returned 200 fake success.
- **Not run:** a local submission with real Resend keys (the dev server exited before a
  submission was made), the new compression in a real browser, and Resend delivery with an
  attachment. The user chose to push without the local test.

### Known risks
- No rate limiting. Only the honeypot stands between bots and the Resend quota. Temporary;
  revisit if spam appears.
- Test sender only reaches the Resend account owner; not usable for a real contractor.
- `components/QuoteForm.tsx` is unused dead code that also posts to `/api/quote`.

### Still future work
- TradePulse reconnection: a scoped public intake endpoint in TradePulse (per-business token,
  no service-role key on contractor sites) plus TradePulse Stage 0C. Unchanged by this task.

### Next action
- Production smoke test on clearwater-plumbing-one.vercel.app/contact with one phone photo;
  confirm the email and attachment arrive. If the form shows the generic error, check the three
  Vercel env vars and redeploy.
- Proposed (not committed) CLAUDE.md wording for the quote route line: "app/api/quote/route.ts:
  edit only with explicit user approval. It emails submissions via Resend and must never hold
  a TradePulse or Supabase credential."
