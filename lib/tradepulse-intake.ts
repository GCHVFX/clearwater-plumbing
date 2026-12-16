// TradePulse intake for the quote form (Simple Mode slice 1b part 2).
//
// Preview only. The site sends a quote request to TradePulse's scoped intake
// endpoint only when VERCEL_ENV is "preview" AND both server-side variables
// TRADEPULSE_INTAKE_URL and TRADEPULSE_INTAKE_KEY are set. Everywhere else,
// production included, the quote form keeps its email-only flow unchanged.
//
// This module has no imports on purpose: the client form reads its limits, and
// tests/tradepulse-intake.test.mjs loads it directly with node --test.
//
// The field limits below mirror TradePulse's intake contract
// (tradepulse-estimates app/api/intake/quote-request/route.ts). Change them
// together.

export const INTAKE_TIMEOUT_MS = 8000;
/** A person cannot finish the six-step form faster than this. */
export const MIN_FILL_MS = 3000;
/** Requests per homeowner IP per hour on the intake path: per instance, best effort. */
export const IP_REQUEST_LIMIT = 5;
export const IP_WINDOW_MS = 60 * 60 * 1000;

export const INTAKE_NAME_MAX = 100;
export const INTAKE_EMAIL_MAX = 254;
export const INTAKE_ADDRESS_MAX = 200;
export const INTAKE_SOURCE_SITE_MAX = 255;
/**
 * TradePulse stores the details lines plus the description in one 2000
 * character field. The longest details this form can send take 92 characters,
 * so 1900 always fits.
 */
export const INTAKE_DESCRIPTION_MAX = 1900;

export const MSG_CHECK_DETAILS = 'Please check your details and try again.';
export const MSG_TRY_AGAIN = 'We couldn\'t send your request. Please try again or call us directly.';
export const MSG_TOO_MANY = 'Too many requests, please try again shortly.';
export const MSG_REJECTED = 'We couldn\'t accept your request. Please call us directly.';
export const MSG_REFRESH = 'Please refresh the page and try again.';
export const MSG_OUTDATED_FORM =
  'This page is out of date. Please refresh the page and send your request again, or call us directly.';
export const MSG_UNCONFIRMED =
  'We couldn\'t confirm your request was received. Please try again in a minute, or call us directly.';
export const MSG_NO_PHOTOS =
  'Photo uploads aren\'t available on this form right now. Please remove the photos and send your request again.';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Same patterns TradePulse checks, so the site never sends a request it will refuse.
const EMAIL_PATTERN = /^[^\s@,;<>"()]+@[^\s@,;<>"()]+\.[^\s@,;<>"()]+$/;
const LINE_BREAK = /[\r\n\u000b\u000c\u0085\u2028\u2029]/;

export interface IntakeConfig {
  url: string;
  key: string;
}

/**
 * The one gate. Returns null (email-only) unless this is a Vercel preview
 * deployment with both variables set and an https URL.
 */
export function intakeConfig(env: Readonly<Record<string, string | undefined>>): IntakeConfig | null {
  if (env.VERCEL_ENV !== 'preview') return null;
  const rawUrl = env.TRADEPULSE_INTAKE_URL?.trim();
  const key = env.TRADEPULSE_INTAKE_KEY?.trim();
  if (!rawUrl || !key) return null;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  return { url: url.toString(), key };
}

export function isIntakeEnabled(env: Readonly<Record<string, string | undefined>>): boolean {
  return intakeConfig(env) !== null;
}

export function isSubmissionId(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

/** Missing, unreadable or too fast counts as a bot: the route fakes success. */
export function isFilledTooFast(fillMs: string | null): boolean {
  if (fillMs === null || fillMs.trim() === '') return true;
  const elapsed = Number(fillMs);
  return !Number.isFinite(elapsed) || elapsed < MIN_FILL_MS;
}

/** Photos are not part of the intake contract yet. Never drop them silently. */
export function intakePhotoError(photoCount: number): string | null {
  return photoCount > 0 ? MSG_NO_PHOTOS : null;
}

/** TradePulse accepts Canadian and US numbers only. */
export function isIntakePhone(digits: string): boolean {
  const national = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  return /^[2-9][0-9]{9}$/.test(national);
}

export interface IntakeFields {
  name: string;
  phoneDigits: string;
  email: string;
  address: string;
  description: string;
}

/** Limits TradePulse would refuse with a bare 400, checked here with a useful message. */
export function intakeFieldError(f: IntakeFields): string | null {
  if (f.name.trim().length > INTAKE_NAME_MAX) {
    return `Please shorten your name to ${INTAKE_NAME_MAX} characters or fewer.`;
  }
  if (f.phoneDigits && !isIntakePhone(f.phoneDigits)) {
    return 'Please enter a valid Canadian or US phone number.';
  }
  if (f.email.trim().length > INTAKE_EMAIL_MAX) {
    return `Please use an email address of ${INTAKE_EMAIL_MAX} characters or fewer.`;
  }
  if (f.email.trim() && !EMAIL_PATTERN.test(f.email.trim())) {
    return 'Please enter a valid email address.';
  }
  if (f.address.trim().length > INTAKE_ADDRESS_MAX) {
    return `Please shorten the address to ${INTAKE_ADDRESS_MAX} characters or fewer.`;
  }
  if (f.description.trim().length > INTAKE_DESCRIPTION_MAX) {
    return `Please shorten the description to ${INTAKE_DESCRIPTION_MAX} characters or fewer.`;
  }
  return null;
}

export interface IntakeDetail {
  label: string;
  value: string;
}

/** One detail from a known option list. An unknown or missing choice adds nothing. */
export function intakeDetail(
  label: string,
  options: ReadonlyArray<{ id: string; label: string }>,
  id: string | null
): IntakeDetail[] {
  const option = id ? options.find((o) => o.id === id) : undefined;
  if (!option || LINE_BREAK.test(option.label)) return [];
  return [{ label, value: option.label }];
}

/**
 * The homeowner's IP as Vercel reports it. Vercel overwrites these headers,
 * so a client cannot set them. Returns null when absent or not a valid IP:
 * TradePulse refuses the whole request for a malformed homeowner_ip.
 */
export function homeownerIpFrom(
  headers: { get(name: string): string | null },
  isValidIp: (value: string) => boolean
): string | null {
  for (const name of ['x-vercel-forwarded-for', 'x-forwarded-for', 'x-real-ip']) {
    const first = headers.get(name)?.split(',')[0]?.trim();
    if (first) return first.length <= 45 && isValidIp(first) ? first : null;
  }
  return null;
}

export interface IntakePayloadInput {
  submissionId: string;
  name: string;
  phoneDigits: string;
  email: string;
  address: string;
  description: string;
  sourceSite: string;
  homeownerIp: string | null;
  details: IntakeDetail[];
}

export function buildIntakePayload(input: IntakePayloadInput): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    submission_id: input.submissionId,
    customer_name: input.name.trim(),
    job_description: input.description.trim(),
  };
  if (input.phoneDigits) payload.customer_phone = input.phoneDigits;
  if (input.email.trim()) payload.customer_email = input.email.trim();
  if (input.address.trim()) payload.job_location = input.address.trim();
  const site = input.sourceSite.trim().slice(0, INTAKE_SOURCE_SITE_MAX);
  if (site) payload.source_site = site;
  if (input.homeownerIp) payload.homeowner_ip = input.homeownerIp;
  if (input.details.length > 0) payload.details = input.details;
  return payload;
}

export type IntakeAttempt =
  | { kind: 'response'; status: number; body: unknown }
  /** The connection never opened, so TradePulse cannot have the request. */
  | { kind: 'not_sent' }
  /** The request may have reached TradePulse: a timeout, or a failure mid-request. */
  | { kind: 'uncertain'; reason: 'timeout' | 'network_error' };

export type IntakeOutcome =
  | { type: 'stored'; requestId: string; duplicate: boolean }
  /** TradePulse definitely does not have it: the email fallback may send it. */
  | { type: 'fallback'; reason: 'server_error' | 'not_sent' | 'redirect' }
  /** TradePulse may have it: never switch to email, retry TradePulse instead. */
  | { type: 'uncertain'; reason: string }
  | { type: 'rejected'; httpStatus: number; message: string; logReason: string };

// Failures before any byte of the request left this server.
const NOT_SENT_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

function errorCodes(cause: unknown): string[] {
  if (typeof cause !== 'object' || cause === null) return [];
  const c = cause as { code?: unknown; errors?: unknown };
  const codes: string[] = typeof c.code === 'string' ? [c.code] : [];
  if (Array.isArray(c.errors)) {
    for (const e of c.errors) {
      const code = (e as { code?: unknown } | null)?.code;
      if (typeof code === 'string') codes.push(code);
    }
  }
  return codes;
}

/**
 * What a failed fetch to TradePulse means. Only a failure to connect is
 * certain not to have delivered the request; a timeout or any other failure
 * may have come after TradePulse stored it.
 */
export function classifyFetchError(err: unknown): IntakeAttempt {
  if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
    return { kind: 'uncertain', reason: 'timeout' };
  }
  const codes = errorCodes(err instanceof Error ? (err as { cause?: unknown }).cause : undefined);
  if (codes.length > 0 && codes.every((code) => NOT_SENT_CODES.has(code))) {
    return { kind: 'not_sent' };
  }
  return { kind: 'uncertain', reason: 'network_error' };
}

function successBody(body: unknown, duplicate: boolean): string | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (b.ok !== true) return null;
  if (typeof b.requestId !== 'string' || b.requestId.length < 1 || b.requestId.length > 64) return null;
  if (duplicate ? b.duplicate !== true : b.duplicate === true) return null;
  return b.requestId;
}

/**
 * Maps one call to TradePulse to what the site does next.
 *
 * Each submission is delivered through one channel. Only an answer that
 * proves TradePulse does not have the request (a 5xx, a redirect, or a
 * connection that never opened) may fall back to email. A timeout, a failure
 * mid-request, a success status with a body outside the contract, or any
 * other status may mean TradePulse stored it, so the homeowner retries with
 * the same submission_id, which TradePulse deduplicates. Every 4xx is a
 * rejection: TradePulse saw the request and refused it, so emailing it anyway
 * would bypass that decision.
 */
export function mapIntakeOutcome(attempt: IntakeAttempt): IntakeOutcome {
  if (attempt.kind === 'not_sent') return { type: 'fallback', reason: 'not_sent' };
  if (attempt.kind === 'uncertain') return { type: 'uncertain', reason: attempt.reason };

  const { status, body } = attempt;
  if (status === 201 || status === 200) {
    const requestId = successBody(body, status === 200);
    if (requestId) return { type: 'stored', requestId, duplicate: status === 200 };
    return { type: 'uncertain', reason: 'invalid_success_body' };
  }
  if (status === 400) {
    return { type: 'rejected', httpStatus: 400, message: MSG_CHECK_DETAILS, logReason: 'invalid' };
  }
  if (status === 401) {
    return { type: 'rejected', httpStatus: 502, message: MSG_TRY_AGAIN, logReason: 'unauthorized' };
  }
  if (status === 429) {
    return { type: 'rejected', httpStatus: 429, message: MSG_TOO_MANY, logReason: 'rate_limited' };
  }
  if (status >= 400 && status <= 499) {
    return { type: 'rejected', httpStatus: 502, message: MSG_REJECTED, logReason: `status_${status}` };
  }
  if (status >= 500 && status <= 599) return { type: 'fallback', reason: 'server_error' };
  // redirect: 'manual' stops at a redirect, so the intake handler never ran.
  if (status >= 300 && status <= 399) return { type: 'fallback', reason: 'redirect' };
  return { type: 'uncertain', reason: `status_${status}` };
}

/**
 * Per-IP request limit for the intake preview path: at most `limit` requests
 * per key in a rolling window. Every request counts, retries included, so one
 * IP cannot reach TradePulse or the fallback email more than `limit` times an
 * hour. A refused request is not recorded.
 *
 * Best effort and per instance: the counts live in this server instance's
 * memory, are not shared with other instances and are lost when the instance
 * recycles. This is NOT a reliable distributed production rate limiter.
 * Reassess production-grade rate limiting before Clearwater's live
 * integration is enabled (Greg, 2026-12-14). Memory is bounded by maxKeys.
 */
export function createIpLimiter(limit: number, windowMs: number, maxKeys = 5000) {
  const seen = new Map<string, number[]>();

  const recent = (times: number[], cutoff: number) => times.filter((at) => at > cutoff);

  return function allow(key: string, now: number): boolean {
    const cutoff = now - windowMs;
    const existing = seen.get(key);
    if (existing) {
      const times = recent(existing, cutoff);
      if (times.length >= limit) {
        seen.set(key, times);
        return false;
      }
      times.push(now);
      seen.set(key, times);
      return true;
    }
    if (seen.size >= maxKeys) {
      for (const [k, times] of seen) {
        const kept = recent(times, cutoff);
        if (kept.length === 0) seen.delete(k);
        else seen.set(k, kept);
      }
      // Still full: drop the oldest key rather than grow without bound.
      if (seen.size >= maxKeys) {
        const oldest = seen.keys().next().value;
        if (oldest !== undefined) seen.delete(oldest);
      }
    }
    seen.set(key, [now]);
    return true;
  };
}

// One submission, one channel, one payload.

/** The channel a submission is held to once an attempt may have delivered it. */
export type IntakeChannel = 'tradepulse' | 'email';

export function parseChannel(value: unknown): IntakeChannel | null {
  return value === 'tradepulse' || value === 'email' ? value : null;
}

export interface SubmissionFields {
  name: string;
  phoneDigits: string;
  email: string;
  address: string;
  serviceType: string;
  location: string;
  urgency: string;
  description: string;
}

export interface PendingSubmission {
  id: string;
  fingerprint: string;
  channel: IntakeChannel | null;
}

/** The fields exactly as the server will send them, so equal fingerprints mean equal deliveries. */
export function submissionFingerprint(f: SubmissionFields): string {
  return JSON.stringify([
    f.name.trim(),
    f.phoneDigits,
    f.email.trim(),
    f.address.trim(),
    f.serviceType,
    f.location,
    f.urgency,
    f.description.trim(),
  ]);
}

/**
 * The submission to send. A retry of the same details keeps its id and
 * channel, so neither TradePulse nor the email can deliver it twice. Changed
 * details are a new submission with a new id: reusing the old id would make
 * TradePulse return the original and silently drop the correction.
 */
export function submissionFor(
  pending: PendingSubmission | null,
  fingerprint: string,
  newId: () => string
): PendingSubmission {
  if (pending && pending.fingerprint === fingerprint) return pending;
  return { id: newId(), fingerprint, channel: null };
}

/** A version 4 UUID, without needing crypto.randomUUID. */
export function newSubmissionId(): string {
  const c = globalThis.crypto;
  if (typeof c.randomUUID === 'function') return c.randomUUID();
  const b = new Uint8Array(16);
  c.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** sessionStorage key for an unconfirmed submission, kept so a reload does not lose it. */
export const STORED_SUBMISSION_KEY = 'clearwater-quote-pending';

export interface StoredSubmission {
  id: string;
  channel: IntakeChannel | null;
  fields: SubmissionFields;
}

const STORED_FIELD_MAX = 5000;

/** Reads a stored submission back, or null for anything malformed. */
export function parseStoredSubmission(raw: string | null): StoredSubmission | null {
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const v = value as { id?: unknown; channel?: unknown; fields?: unknown };
  if (!isSubmissionId(v.id)) return null;
  if (v.channel !== null && parseChannel(v.channel) === null) return null;
  if (typeof v.fields !== 'object' || v.fields === null) return null;
  const f = v.fields as Record<string, unknown>;
  const keys = ['name', 'phoneDigits', 'email', 'address', 'serviceType', 'location', 'urgency', 'description'];
  for (const key of keys) {
    if (typeof f[key] !== 'string' || (f[key] as string).length > STORED_FIELD_MAX) return null;
  }
  return {
    id: v.id.toLowerCase(),
    channel: parseChannel(v.channel),
    fields: Object.fromEntries(keys.map((k) => [k, f[k]])) as unknown as SubmissionFields,
  };
}
