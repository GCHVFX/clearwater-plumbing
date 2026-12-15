// Pure-function tests for lib/tradepulse-intake.ts (Simple Mode slice 1b part 2).
// Run: npm test  (node --test; Node 24 strips the TypeScript types itself).
//
// This repo has no test framework or route-level harness, so these cover the
// pure decisions only: the gate, the outcome mapping, the limiter and the
// field rules. The route wiring was checked by reading and type checking.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  INTAKE_DESCRIPTION_MAX,
  MIN_FILL_MS,
  MSG_CHECK_DETAILS,
  MSG_NO_PHOTOS,
  MSG_TOO_MANY,
  MSG_TRY_AGAIN,
  buildIntakePayload,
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
} from '../lib/tradepulse-intake.ts';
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

test('a 200 or 201 with a body outside the contract is an error with retry, never a fallback', () => {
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
    const outcome = mapIntakeOutcome({ kind: 'response', status, body });
    assert.equal(outcome.type, 'rejected', JSON.stringify([status, body]));
    assert.equal(outcome.message, MSG_TRY_AGAIN);
    assert.equal(outcome.logReason, 'invalid_success_body');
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

test('5xx, a timeout and a network error fall back to email', () => {
  for (let status = 500; status <= 599; status++) {
    assert.deepEqual(
      mapIntakeOutcome({ kind: 'response', status, body: null }),
      { type: 'fallback', reason: 'server_error' },
      `status ${status}`
    );
  }
  assert.deepEqual(mapIntakeOutcome({ kind: 'timeout' }), { type: 'fallback', reason: 'timeout' });
  assert.deepEqual(mapIntakeOutcome({ kind: 'network_error' }), { type: 'fallback', reason: 'network_error' });
});

test('any other status (other 2xx, 1xx, a refused redirect) is treated as 5xx', () => {
  for (const status of [100, 202, 204, 206, 301, 302, 307, 308, 600]) {
    assert.deepEqual(
      mapIntakeOutcome({ kind: 'response', status, body: { ok: true, requestId: REQUEST_ID } }),
      { type: 'fallback', reason: 'unexpected_status' },
      `status ${status}`
    );
  }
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
