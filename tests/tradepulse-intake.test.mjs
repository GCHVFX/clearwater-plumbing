// Pure-function tests for lib/tradepulse-intake.ts (Simple Mode slice 1b part 2).
// Run: npm test  (node --test; Node 24 strips the TypeScript types itself).
//
// This repo has no test framework or route-level harness, so these cover the
// pure decisions only: the gate, the outcome mapping and delivery channel, the
// submission identity, the limiter and the field rules. The route and form
// wiring were checked by type checking and a local run against a mock.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  INTAKE_DESCRIPTION_MAX,
  MIN_FILL_MS,
  MSG_CHECK_DETAILS,
  MSG_NO_PHOTOS,
  MSG_TOO_MANY,
  MSG_TRY_AGAIN,
  STORED_SUBMISSION_KEY,
  buildIntakePayload,
  classifyFetchError,
  createIpLimiter,
  homeownerIpFrom,
  intakeConfig,
  intakeDetail,
  intakeFieldError,
  intakePhotoError,
  isFilledTooFast,
  isIntakeEnabled,
  isSubmissionId,
  mapIntakeOutcome,
  newSubmissionId,
  parseChannel,
  parseStoredSubmission,
  submissionFingerprint,
  submissionFor,
} from '../lib/tradepulse-intake.ts';
import { formatPhoneInput } from '../lib/phone-input.ts';
import { SERVICE_TYPES, LOCATIONS, URGENCY_LEVELS } from '../types/quote.ts';

const URL_OK = 'https://tradepulse-estimates.com/api/intake/quote-request';
const KEY = 'tpi_00000000_test-only-not-a-real-credential';
const REQUEST_ID = '6f1c2a9e-1b7d-4c1e-9a55-2f0d8b3e4c11';

// The gate: production stays email-only.

test('intake runs only on preview with both variables and an https URL', () => {
  assert.deepEqual(
    intakeConfig({ VERCEL_ENV: 'preview', TRADEPULSE_INTAKE_URL: URL_OK, TRADEPULSE_INTAKE_KEY: KEY }),
    { url: URL_OK, key: KEY }
  );
});

test('production is email-only even with both variables set', () => {
  const env = { VERCEL_ENV: 'production', TRADEPULSE_INTAKE_URL: URL_OK, TRADEPULSE_INTAKE_KEY: KEY };
  assert.equal(intakeConfig(env), null);
  assert.equal(isIntakeEnabled(env), false);
});

test('development, a missing VERCEL_ENV and other values are email-only', () => {
  for (const VERCEL_ENV of ['development', undefined, '', 'Preview', 'preview ']) {
    assert.equal(
      intakeConfig({ VERCEL_ENV, TRADEPULSE_INTAKE_URL: URL_OK, TRADEPULSE_INTAKE_KEY: KEY }),
      null,
      String(VERCEL_ENV)
    );
  }
});

test('preview without both variables, blank values or a non-https URL is email-only', () => {
  const cases = [
    { TRADEPULSE_INTAKE_KEY: KEY },
    { TRADEPULSE_INTAKE_URL: URL_OK },
    { TRADEPULSE_INTAKE_URL: '  ', TRADEPULSE_INTAKE_KEY: KEY },
    { TRADEPULSE_INTAKE_URL: URL_OK, TRADEPULSE_INTAKE_KEY: '  ' },
    { TRADEPULSE_INTAKE_URL: 'http://tradepulse-estimates.com/api/intake/quote-request', TRADEPULSE_INTAKE_KEY: KEY },
    { TRADEPULSE_INTAKE_URL: 'not a url', TRADEPULSE_INTAKE_KEY: KEY },
  ];
  for (const vars of cases) {
    assert.equal(intakeConfig({ VERCEL_ENV: 'preview', ...vars }), null, JSON.stringify(vars));
  }
});

// Outcome mapping: every row of the contract.

test('201 with the contract body is stored', () => {
  assert.deepEqual(
    mapIntakeOutcome({ kind: 'response', status: 201, body: { ok: true, requestId: REQUEST_ID } }),
    { type: 'stored', requestId: REQUEST_ID, duplicate: false }
  );
});

test('200 duplicate with the contract body is stored', () => {
  assert.deepEqual(
    mapIntakeOutcome({ kind: 'response', status: 200, body: { ok: true, requestId: REQUEST_ID, duplicate: true } }),
    { type: 'stored', requestId: REQUEST_ID, duplicate: true }
  );
});

test('a 200 or 201 with a body outside the contract is unconfirmed: retry TradePulse, never fall back', () => {
  const bad = [
    [201, null],
    [201, 'ok'],
    [201, []],
    [201, { ok: false, requestId: REQUEST_ID }],
    [201, { ok: true }],
    [201, { ok: true, requestId: '' }],
    [201, { ok: true, requestId: 42 }],
    [201, { ok: true, requestId: 'x'.repeat(65) }],
    [201, { ok: true, requestId: REQUEST_ID, duplicate: true }],
    [200, { ok: true, requestId: REQUEST_ID }],
    [200, { ok: true, requestId: REQUEST_ID, duplicate: false }],
  ];
  for (const [status, body] of bad) {
    assert.deepEqual(
      mapIntakeOutcome({ kind: 'response', status, body }),
      { type: 'uncertain', reason: 'invalid_success_body' },
      JSON.stringify([status, body])
    );
  }
});

test('400 asks the homeowner to check their details, no fallback', () => {
  assert.deepEqual(mapIntakeOutcome({ kind: 'response', status: 400, body: null }), {
    type: 'rejected', httpStatus: 400, message: MSG_CHECK_DETAILS, logReason: 'invalid',
  });
});

test('401 is a generic error with retry, logged as unauthorized, no fallback', () => {
  assert.deepEqual(mapIntakeOutcome({ kind: 'response', status: 401, body: null }), {
    type: 'rejected', httpStatus: 502, message: MSG_TRY_AGAIN, logReason: 'unauthorized',
  });
});

test('429 says too many requests, no fallback', () => {
  assert.deepEqual(mapIntakeOutcome({ kind: 'response', status: 429, body: null }), {
    type: 'rejected', httpStatus: 429, message: MSG_TOO_MANY, logReason: 'rate_limited',
  });
});

test('no 4xx status ever falls back to email', () => {
  for (let status = 400; status <= 499; status++) {
    const outcome = mapIntakeOutcome({ kind: 'response', status, body: null });
    assert.equal(outcome.type, 'rejected', `status ${status}`);
  }
});

test('only proof that TradePulse does not have it falls back: 5xx, a redirect, no connection', () => {
  for (let status = 500; status <= 599; status++) {
    assert.deepEqual(
      mapIntakeOutcome({ kind: 'response', status, body: null }),
      { type: 'fallback', reason: 'server_error' },
      `status ${status}`
    );
  }
  for (const status of [300, 301, 302, 303, 307, 308, 399]) {
    assert.deepEqual(
      mapIntakeOutcome({ kind: 'response', status, body: null }),
      { type: 'fallback', reason: 'redirect' },
      `status ${status}`
    );
  }
  assert.deepEqual(mapIntakeOutcome({ kind: 'not_sent' }), { type: 'fallback', reason: 'not_sent' });
});

test('a timeout or mid-request failure may have stored it: unconfirmed, never a fallback', () => {
  assert.deepEqual(mapIntakeOutcome({ kind: 'uncertain', reason: 'timeout' }), { type: 'uncertain', reason: 'timeout' });
  assert.deepEqual(
    mapIntakeOutcome({ kind: 'uncertain', reason: 'network_error' }),
    { type: 'uncertain', reason: 'network_error' }
  );
});

test('any other status (other 2xx, 1xx, out of range) is unconfirmed, never a fallback', () => {
  for (const status of [100, 202, 204, 206, 600]) {
    assert.deepEqual(
      mapIntakeOutcome({ kind: 'response', status, body: { ok: true, requestId: REQUEST_ID } }),
      { type: 'uncertain', reason: `status_${status}` },
      `status ${status}`
    );
  }
});

function fetchFailure(cause) {
  return Object.assign(new TypeError('fetch failed'), { cause });
}

test('only a connection that never opened counts as not sent', () => {
  for (const code of ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'CERT_HAS_EXPIRED']) {
    assert.deepEqual(classifyFetchError(fetchFailure({ code })), { kind: 'not_sent' }, code);
  }
  assert.deepEqual(
    classifyFetchError(fetchFailure({ errors: [{ code: 'ECONNREFUSED' }, { code: 'EHOSTUNREACH' }] })),
    { kind: 'not_sent' }
  );
  const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
  assert.deepEqual(classifyFetchError(timeout), { kind: 'uncertain', reason: 'timeout' });
  for (const cause of [{ code: 'ECONNRESET' }, { code: 'UND_ERR_SOCKET' }, {}, undefined, { errors: [{ code: 'ECONNREFUSED' }, { code: 'ECONNRESET' }] }]) {
    assert.deepEqual(
      classifyFetchError(fetchFailure(cause)),
      { kind: 'uncertain', reason: 'network_error' },
      JSON.stringify(cause)
    );
  }
  assert.deepEqual(classifyFetchError('not an error'), { kind: 'uncertain', reason: 'network_error' });
});

// One submission, one channel, one payload.

const SUBMISSION = {
  name: 'Pat Lee', phoneDigits: '6045550123', email: 'pat@example.com', address: '1 Main St',
  serviceType: 'repair', location: 'surrey', urgency: 'today', description: 'Water heater leaking.',
};

test('a retry of the same details keeps its id and channel', () => {
  const fp = submissionFingerprint(SUBMISSION);
  let made = 0;
  const first = submissionFor(null, fp, () => `id-${++made}`);
  assert.deepEqual(first, { id: 'id-1', fingerprint: fp, channel: null });
  const held = { ...first, channel: 'email' };
  assert.equal(submissionFor(held, fp, () => `id-${++made}`), held);
  // Whitespace the server trims away is the same delivery.
  const padded = submissionFingerprint({ ...SUBMISSION, name: '  Pat Lee ', description: 'Water heater leaking.\n' });
  assert.equal(padded, fp);
  assert.equal(made, 1);
});

test('changed details are a new submission with a new id and no channel', () => {
  const fp = submissionFingerprint(SUBMISSION);
  const held = { id: 'old', fingerprint: fp, channel: 'tradepulse' };
  for (const key of Object.keys(SUBMISSION)) {
    const changed = submissionFingerprint({ ...SUBMISSION, [key]: `${SUBMISSION[key]}x` });
    assert.notEqual(changed, fp, key);
    assert.deepEqual(submissionFor(held, changed, () => 'new'), { id: 'new', fingerprint: changed, channel: null }, key);
  }
});

test('channels parse strictly', () => {
  assert.equal(parseChannel('tradepulse'), 'tradepulse');
  assert.equal(parseChannel('email'), 'email');
  for (const v of [null, undefined, '', 'Email', 'sms', 1, {}]) assert.equal(parseChannel(v), null);
});

test('a submission id is a v4 UUID, with or without crypto.randomUUID', () => {
  assert.ok(isSubmissionId(newSubmissionId()));
  const original = globalThis.crypto.randomUUID;
  try {
    globalThis.crypto.randomUUID = undefined;
    const id = newSubmissionId();
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  } finally {
    globalThis.crypto.randomUUID = original;
  }
});

test('a stored submission reads back only when well formed', () => {
  const id = '3f1c2b9a-8d7e-4c6b-9a5f-1e2d3c4b5a69';
  const good = { id, channel: 'tradepulse', fields: SUBMISSION };
  assert.equal(STORED_SUBMISSION_KEY, 'clearwater-quote-pending');
  assert.deepEqual(parseStoredSubmission(JSON.stringify(good)), good);
  assert.deepEqual(parseStoredSubmission(JSON.stringify({ ...good, id: id.toUpperCase(), channel: null })), { ...good, channel: null });
  const bad = [
    null, '', 'not json', '[]', 'null',
    JSON.stringify({ ...good, id: 'abc' }),
    JSON.stringify({ ...good, channel: 'sms' }),
    JSON.stringify({ ...good, fields: null }),
    JSON.stringify({ ...good, fields: { ...SUBMISSION, name: 3 } }),
    JSON.stringify({ ...good, fields: { ...SUBMISSION, description: 'd'.repeat(5001) } }),
    JSON.stringify({ id, channel: null, fields: { name: 'Pat' } }),
  ];
  for (const raw of bad) assert.equal(parseStoredSubmission(raw), null, String(raw).slice(0, 60));
  // Only the known fields come back.
  const extra = parseStoredSubmission(JSON.stringify({ ...good, fields: { ...SUBMISSION, other: 'x' } }));
  assert.deepEqual(Object.keys(extra.fields).sort(), Object.keys(SUBMISSION).sort());
});

test('a pasted or autofilled +1 number keeps all ten digits', () => {
  assert.equal(formatPhoneInput('+1 (604) 555-0123'), '(604) 555-0123');
  assert.equal(formatPhoneInput('1-604-555-0123'), '(604) 555-0123');
  assert.equal(formatPhoneInput('16045550123'), '(604) 555-0123');
  assert.equal(formatPhoneInput('6045550123'), '(604) 555-0123');
  assert.equal(formatPhoneInput('604555012345'), '(604) 555-0123');
  assert.equal(formatPhoneInput('604'), '604');
  assert.equal(formatPhoneInput('60455'), '(604) 55');
  assert.equal(formatPhoneInput(''), '');
});

// Bots, photos and fields.

test('a missing, unreadable or too-fast fill time counts as a bot', () => {
  for (const value of [null, '', '  ', 'abc', 'NaN', 'Infinity', '-1', '0', String(MIN_FILL_MS - 1)]) {
    assert.equal(isFilledTooFast(value), true, String(value));
  }
  assert.equal(isFilledTooFast(String(MIN_FILL_MS)), false);
  assert.equal(isFilledTooFast('45000'), false);
});

test('photos on the intake path are refused with a message, never dropped silently', () => {
  assert.equal(intakePhotoError(0), null);
  assert.equal(intakePhotoError(1), MSG_NO_PHOTOS);
  assert.equal(intakePhotoError(5), MSG_NO_PHOTOS);
});

test('submission ids must be UUIDs', () => {
  assert.equal(isSubmissionId(REQUEST_ID), true);
  assert.equal(isSubmissionId(REQUEST_ID.toUpperCase()), true);
  for (const value of [null, '', 'abc', `${REQUEST_ID}x`, REQUEST_ID.replace(/-/g, '')]) {
    assert.equal(isSubmissionId(value), false, String(value));
  }
});

const FIELDS = { name: 'Pat Lee', phoneDigits: '6045550123', email: '', address: '', description: 'Water heater leaking.' };

test('field rules match what TradePulse accepts', () => {
  assert.equal(intakeFieldError(FIELDS), null);
  assert.equal(intakeFieldError({ ...FIELDS, phoneDigits: '16045550123' }), null);
  assert.equal(intakeFieldError({ ...FIELDS, name: 'n'.repeat(100) }), null);
  assert.equal(intakeFieldError({ ...FIELDS, address: 'a'.repeat(200) }), null);
  assert.equal(intakeFieldError({ ...FIELDS, description: 'd'.repeat(INTAKE_DESCRIPTION_MAX) }), null);
  assert.match(intakeFieldError({ ...FIELDS, name: 'n'.repeat(101) }), /name/);
  assert.match(intakeFieldError({ ...FIELDS, phoneDigits: '1045550123' }), /phone/);
  assert.match(intakeFieldError({ ...FIELDS, phoneDigits: '60455501234' }), /phone/);
  assert.match(intakeFieldError({ ...FIELDS, email: 'pat@example' }), /email/);
  assert.match(intakeFieldError({ ...FIELDS, email: 'pat,lee@example.com' }), /email/);
  const longest = `${'p'.repeat(242)}@example.com`;
  assert.equal(longest.length, 254);
  assert.equal(intakeFieldError({ ...FIELDS, email: longest }), null);
  assert.match(intakeFieldError({ ...FIELDS, email: `p${longest}` }), /254 characters/);
  assert.match(intakeFieldError({ ...FIELDS, address: 'a'.repeat(201) }), /address/);
  assert.match(intakeFieldError({ ...FIELDS, description: 'd'.repeat(INTAKE_DESCRIPTION_MAX + 1) }), /description/);
});

test('the longest details plus the longest description fit TradePulse\'s 2000 characters', () => {
  // The format TradePulse stores (its route contract), with this form's longest labels.
  const longest = (options) => options.reduce((a, b) => (b.label.length > a.label.length ? b : a));
  const details = [
    ...intakeDetail('Service', SERVICE_TYPES, longest(SERVICE_TYPES).id),
    ...intakeDetail('Location', LOCATIONS, longest(LOCATIONS).id),
    ...intakeDetail('Urgency', URGENCY_LEVELS, longest(URGENCY_LEVELS).id),
  ];
  assert.equal(details.length, 3);
  const lines = details.map((d) => `${d.label}: ${d.value}`).join('\n');
  const composed = `${lines}\n\nCustomer description:\n${'d'.repeat(INTAKE_DESCRIPTION_MAX)}`;
  assert.ok(composed.length <= 2000, `composed ${composed.length}`);
});

test('details come only from known options', () => {
  const options = [{ id: 'leak', label: 'Leak' }];
  assert.deepEqual(intakeDetail('Service', options, 'leak'), [{ label: 'Service', value: 'Leak' }]);
  assert.deepEqual(intakeDetail('Service', options, 'unknown\nvalue'), []);
  assert.deepEqual(intakeDetail('Service', options, null), []);
});

test('homeowner IP comes from Vercel\'s headers and is dropped when not a valid IP', () => {
  const headers = (map) => ({ get: (name) => map[name] ?? null });
  const valid = (v) => /^\d+\.\d+\.\d+\.\d+$/.test(v);
  assert.equal(homeownerIpFrom(headers({ 'x-vercel-forwarded-for': '203.0.113.7' }), valid), '203.0.113.7');
  assert.equal(homeownerIpFrom(headers({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1' }), valid), '203.0.113.7');
  assert.equal(homeownerIpFrom(headers({ 'x-real-ip': '203.0.113.7' }), valid), '203.0.113.7');
  assert.equal(homeownerIpFrom(headers({ 'x-forwarded-for': 'garbage' }), valid), null);
  assert.equal(homeownerIpFrom(headers({}), valid), null);
});

test('the payload carries the contract fields only, omitting blanks', () => {
  const payload = buildIntakePayload({
    submissionId: REQUEST_ID,
    name: ' Pat Lee ',
    phoneDigits: '6045550123',
    email: '',
    address: ' 123 Main St ',
    description: ' Water heater leaking. ',
    sourceSite: 'clearwater-preview.vercel.app',
    homeownerIp: '203.0.113.7',
    details: [{ label: 'Service', value: 'Water Heater' }],
  });
  assert.deepEqual(payload, {
    submission_id: REQUEST_ID,
    customer_name: 'Pat Lee',
    customer_phone: '6045550123',
    job_location: '123 Main St',
    job_description: 'Water heater leaking.',
    source_site: 'clearwater-preview.vercel.app',
    homeowner_ip: '203.0.113.7',
    details: [{ label: 'Service', value: 'Water Heater' }],
  });
  assert.equal('customer_email' in payload, false);
});

// The in-memory per-IP limiter (best effort, per instance).

test('the limiter allows 5 requests per IP per hour, retries included', () => {
  const allow = createIpLimiter(5, 60_000);
  for (let i = 1; i <= 5; i++) assert.equal(allow('203.0.113.7', 1000), true, `request ${i}`);
  assert.equal(allow('203.0.113.7', 2000), false, 'sixth request, even a retry of the same submission');
  assert.equal(allow('203.0.113.7', 3000), false, 'a refused request is not recorded but stays refused');
  assert.equal(allow('198.51.100.1', 2000), true, 'another IP has its own count');
  assert.equal(allow('203.0.113.7', 60_999), false, 'still inside the window');
  for (let i = 1; i <= 5; i++) assert.equal(allow('203.0.113.7', 61_000), true, `new window request ${i}`);
  assert.equal(allow('203.0.113.7', 61_000), false, 'new window full');
});

test('the limiter stays bounded in memory', () => {
  const allow = createIpLimiter(5, 60_000, 3);
  for (const ip of ['1', '2', '3', '4', '5']) assert.equal(allow(ip, 1000), true);
  // The oldest key was dropped to make room, so it starts a fresh count.
  for (let i = 0; i < 5; i++) assert.equal(allow('1', 1000), true);
  assert.equal(allow('1', 1000), false);
});
