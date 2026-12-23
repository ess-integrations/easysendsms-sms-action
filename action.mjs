// Dependency-free implementation. The provider endpoint is deliberately fixed.
const BASE = 'https://restapi.easysendsms.app/v1/rest/sms';
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GSM = new Set(Array.from('@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà'));
const EXT = new Set(Array.from('\f^{}\\[~]|€'));
const ERRORS = new Map([
  [4001, 'Missing required parameter'], [4002, 'Missing API key'], [4003, 'Invalid API key'],
  [4004, 'IP address not authorized'], [4005, 'Inactive API key'], [4006, 'Inactive account'],
  [4007, 'Demo account expired'], [4008, 'Internal API error; do not resubmit'],
  [4009, 'Service unavailable; do not resubmit'], [4010, 'Invalid SMS type'],
  [4011, 'Invalid message'], [4012, 'Invalid recipient number'], [4013, 'Too many recipients'],
  [4014, 'Invalid sender ID'], [4015, 'Insufficient SMS credits'], [4016, 'Destination unavailable'],
  [4017, 'Invalid scheduled time'], [405, 'Method not allowed'], [415, 'Unsupported media type']
]);
const DLR = new Map([['DELIVRD', 'delivered'], ['EXPIRED', 'expired'], ['UNDELIV', 'undelivered']]);
const SAFE_CODES = /^\d{3,4}$/;
export class ActionError extends Error {
  constructor(message, outputs = { status: 'failed' }) { super(message); this.outputs = outputs; }
}
const fail = (message, outputs) => { throw new ActionError(message, outputs); };
const field = (inputs, name) => String(inputs[name] ?? '').trim();

export function recipients(value) {
  const raw = value.split(',');
  if (raw.length > 30) fail('At most 30 recipients are allowed.');
  const normalized = raw.map(v => v.trim().replace(/^\+/, ''));
  if (normalized.some(v => !/^[1-9]\d{4,14}$/.test(v))) fail('Recipients must be international numbers without spaces or leading 00.');
  return [...new Set(normalized)];
}
export function sender(value) {
  if (!/^(?:\+?\d{1,15}|[A-Za-z0-9]{1,11})$/.test(value)) fail('Sender ID must be up to 11 alphanumeric characters or up to 15 digits (optional +).');
  return value;
}
export function encoding(message, requested = 'auto') {
  if (!['auto', 'gsm', 'unicode'].includes(requested)) fail('encoding must be auto, gsm, or unicode.');
  if (!message.trim() || !message.isWellFormed()) fail('A non-empty, well-formed SMS message is required.');
  const chars = Array.from(message);
  const gsm = chars.every(c => GSM.has(c) || EXT.has(c));
  if (requested === 'gsm' && !gsm) fail('Message contains characters outside GSM 3.38. Use auto or unicode.');
  const type = requested === 'unicode' || !gsm ? '1' : '0';
  const weights = chars.map(c => type === '0' ? (EXT.has(c) ? 2 : 1) : c.length);
  const total = weights.reduce((a, b) => a + b, 0);
  const single = type === '0' ? 160 : 70;
  const capacity = type === '0' ? 153 : 67;
  if (total > single) {
    let parts = 1, used = 0;
    for (const w of weights) {
      if (used + w > capacity) { parts++; used = 0; }
      used += w;
    }
    if (parts > 5) fail('SMS exceeds the API limit of five message parts.');
  }
  return type;
}
export function decodeReceipt(raw, expected) {
  if (!ID.test(expected)) fail('A valid expected message-id is required for delivery-status.');
  if (!raw || raw.length > 8192 || /%(?![0-9a-f]{2})/i.test(raw)) fail('A valid URL-encoded delivery receipt is required.');
  const p = new URLSearchParams(raw);
  for (const key of ['sms_id', 'response']) {
    if (p.getAll(key).length !== 1) fail('Delivery receipt must contain one sms_id and one response.');
  }
  const id = p.get('sms_id'), code = p.get('response');
  if (!ID.test(id) || id.toLowerCase() !== expected.toLowerCase()) fail('Delivery receipt SMS ID does not match the expected message ID.');
  if (!DLR.has(code)) fail('Unsupported delivery receipt status.');
  return { status: DLR.get(code), 'message-id': id, 'delivery-code': code };
}
const sendOutputs = (count, ids = [], codes = [], status = 'unknown') => ({
  status, 'message-ids': JSON.stringify(ids), 'message-id': ids[0] ?? '',
  'accepted-count': String(ids.length), 'failed-count': String(codes.length),
  'unknown-count': String(Math.max(0, count - ids.length - codes.length)), 'error-codes': JSON.stringify(codes)
});
const safeCode = value => typeof value === 'number' || typeof value === 'string' ? (SAFE_CODES.test(String(value)) ? Number(value) : null) : null;
function apiError(code, http, op, count) {
  const label = ERRORS.get(code) ?? (http === 429 ? 'Rate limit exceeded' : 'API request failed');
  const codeText = code === null ? '' : `, API ${code}`;
  const suffix = op === 'send' ? ' Check dashboard before resubmitting; no automatic retry.' : (http === 429 ? ' Wait at least 60 seconds before another balance request.' : ' No automatic retry.');
  // Even a non-2xx SMS request may have processed some recipients before aborting.
  const out = op === 'send' ? sendOutputs(count) : { status: 'failed' };
  if (code !== null) out['error-codes'] = JSON.stringify([code]);
  fail(`${label} (HTTP ${http}${codeText}).${suffix}`, out);
}
export async function runAction(inputs, fetcher = globalThis.fetch) {
  const op = field(inputs, 'operation') || 'send';
  if (op === 'delivery-status') return decodeReceipt(field(inputs, 'delivery-receipt'), field(inputs, 'message-id'));
  if (!['send', 'balance'].includes(op)) fail('operation must be send, balance, or delivery-status.');
  const key = field(inputs, 'api-key');
  if (!key || /[\r\n\x00-\x1f\x7f]/.test(key)) fail('A valid REST API key is required.');
  const timeout = field(inputs, 'timeout-seconds') || '20';
  if (!/^\d+$/.test(timeout) || Number(timeout) < 1 || Number(timeout) > 60) fail('timeout-seconds must be an integer from 1 to 60.');
  let count = 0, body;
  if (op === 'send') {
    const to = recipients(field(inputs, 'to'));
    count = to.length;
    const message = String(inputs.message ?? '');
    body = JSON.stringify({ from: sender(field(inputs, 'from')), to: to.join(','), text: message, type: encoding(message, field(inputs, 'encoding') || 'auto') });
  }
  const uncertain = op === 'send' ? sendOutputs(count) : { status: 'failed' };
  let response, data;
  try {
    response = await fetcher(`${BASE}/${op}`, {
      method: op === 'send' ? 'POST' : 'GET', headers: { apikey: key, 'Content-Type': 'application/json', Accept: 'application/json' },
      ...(body === undefined ? {} : { body }), redirect: 'error', signal: AbortSignal.timeout(Number(timeout) * 1000)
    });
  } catch { fail('Network failure, redirect, or request timeout. No automatic retry; verify SMS submission in the dashboard before resubmitting.', uncertain); }
  try { data = await response.json(); }
  catch {
    if (!response.ok) apiError(null, response.status, op, count);
    fail('API returned invalid JSON; outcome is not confirmed. No automatic retry.', uncertain);
  }
  const code = safeCode(data?.error);
  if (!response.ok || data?.error !== undefined) apiError(code, response.status, op, count);
  if (op === 'balance') {
    if (typeof data?.balance !== 'number' || !Number.isSafeInteger(data.balance) || data.balance < 0) fail('Unexpected balance response.', uncertain);
    return { status: 'ok', balance: String(data.balance) };
  }
  if (data?.status !== 'OK' || !Array.isArray(data.messageIds)) fail('Unrecognized SMS response; verify the dashboard before resubmitting.', uncertain);
  const ids = [], codes = [];
  let unexpected = data.messageIds.length !== count;
  for (const result of data.messageIds.slice(0, count)) {
    const accepted = typeof result === 'string' ? /^OK: ([\w-]+)$/.exec(result) : null;
    const rejected = typeof result === 'string' ? /^ERR: (\d{3,4})$/.exec(result) : null;
    if (accepted && ID.test(accepted[1]) && !ids.some(id => id.toLowerCase() === accepted[1].toLowerCase())) ids.push(accepted[1]);
    else if (rejected) codes.push(Number(rejected[1]));
    else unexpected = true;
  }
  if (unexpected) fail('SMS response is incomplete or unexpected. Verify the dashboard before resubmitting.', sendOutputs(count, ids, codes, 'unknown'));
  if (codes.length) fail('One or more SMS recipients were rejected; do not resend accepted messages.', sendOutputs(count, ids, codes, ids.length ? 'partial' : 'rejected'));
  return sendOutputs(count, ids, codes, 'submitted');
}
