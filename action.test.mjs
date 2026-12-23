import test from 'node:test';
import assert from 'node:assert/strict';
import { runAction, encoding, recipients, sender, decodeReceipt, ActionError } from './action.mjs';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const id = '69991a73-a560-429f-9c5a-3251dc1522bb';
const id2 = '8f3d9b7a-5c1e-4b9a-8d2f-1c7e9a0b3d1c';
const input = { 'api-key': 'mock-only-key', from: 'BuildAlert', to: '+12025550123', message: 'Build failed.' };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status });
const ok = (...ids) => ({ status: 'OK', messageIds: ids.map(i => `OK: ${i}`) });
const receipt = (code = 'DELIVRD', smsId = id) => `source=BuildAlert&msisdn=12025550123&sms_id=${smsId}&response=${code}&sent_date=2026-12-23`;

test('send uses the official HTTPS endpoint, apikey header, and exact request fields', async () => {
  let calls = 0;
  const out = await runAction(input, async (url, options) => {
    calls++;
    assert.equal(url, 'https://restapi.easysendsms.app/v1/rest/sms/send');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.apikey, input['api-key']);
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    assert.deepEqual(JSON.parse(options.body), { from: 'BuildAlert', to: '12025550123', text: 'Build failed.', type: '0' });
    return json(ok(id));
  });
  assert.equal(calls, 1); assert.equal(out.status, 'submitted'); assert.equal(out['message-id'], id);
  assert.deepEqual(JSON.parse(out['message-ids']), [id]); assert.equal(out['unknown-count'], '0');
});
test('automatic Unicode, GSM extension accounting, and limits', () => {
  assert.equal(encoding('hello €'), '0'); assert.equal(encoding('你好'), '1');
  assert.equal(encoding('🙂'), '1'); assert.equal(encoding('hello', 'unicode'), '1');
  assert.equal(encoding('a'.repeat(765)), '0'); assert.throws(() => encoding('a'.repeat(766)), /five/);
  assert.equal(encoding('界'.repeat(335)), '1'); assert.throws(() => encoding('界'.repeat(336)), /five/);
  assert.throws(() => encoding('^'.repeat(383)), /five/); assert.throws(() => encoding('界', 'gsm'), /GSM/);
  assert.throws(() => encoding(' '), /non-empty/); assert.throws(() => encoding('\ud800'), /well-formed/);
});
test('recipient validation, normalization and deduplication', () => {
  assert.deepEqual(recipients('+12025550123, 12025550123, 628123456789'), ['12025550123', '628123456789']);
  for (const v of ['', '0012345678', 'abc', '+1202 555', '1234', '12025550123,', '1234567890123456', Array(31).fill('12025550123').join(',')]) assert.throws(() => recipients(v));
});
test('authorized sender syntax', () => {
  assert.equal(sender('BuildAlert'), 'BuildAlert'); assert.equal(sender('+12025550123'), '+12025550123');
  for (const v of ['', 'TooLongSender', 'Bad!Sender', '+1234567890123456']) assert.throws(() => sender(v));
});
test('bulk submission and deduplication', async () => {
  const out = await runAction({...input, to: '12025550123,12025550123,12025550124'}, async (_url, options) => {
    assert.equal(JSON.parse(options.body).to, '12025550123,12025550124'); return json(ok(id, id2));
  }); assert.equal(out['accepted-count'], '2');
});
test('partial bulk errors retain accepted IDs and fail the step', async () => {
  await assert.rejects(runAction({...input, to: '12025550123,12025550124'}, async () => json({ status: 'OK', messageIds: [`OK: ${id}`, 'ERR: 4012'] })), err => {
    assert.equal(err.outputs.status, 'partial'); assert.equal(err.outputs['message-id'], id);
    assert.equal(err.outputs['failed-count'], '1'); assert.equal(err.outputs['error-codes'], '[4012]'); return true;
  });
});
test('all rejected is not submitted', async () => {
  await assert.rejects(runAction(input, async () => json({status: 'OK', messageIds: ['ERR: 4012']})), err => err.outputs.status === 'rejected');
});
for (const [http, code] of [[401,4003],[403,4004],[402,4015],[500,4008],[503,4009],[429,null]]) {
  test(`HTTP ${http} / API ${code}: exactly one request; safe error`, async () => {
    let calls = 0;
    await assert.rejects(runAction(input, async () => { calls++; return json(code === null ? {} : {error: code, description: 'mock-only-key\n::error::private'}, http); }), err => {
      assert.equal(err.outputs.status, 'unknown'); assert.equal(err.outputs['unknown-count'], '1');
      assert.ok(!err.message.includes('mock-only-key')); return true;
    }); assert.equal(calls, 1);
  });
}
test('network and timeout do not retry', async () => {
  let calls = 0;
  await assert.rejects(runAction(input, async () => { calls++; throw new Error('secret'); }), err => err.outputs.status === 'unknown' && !err.message.includes('secret'));
  assert.equal(calls, 1);
});
test('unexpected responses and injection never become successful', async () => {
  for (const data of [null, {}, {status: 'OK', messageIds: []}, {status: 'OK', messageIds: ['OK: fake\nstatus=submitted']}, {error: 4012}, {status: 'OK', messageIds: [`OK: ${id}`, `OK: ${id2}`]}]) {
    await assert.rejects(runAction(input, async () => json(data)), ActionError);
  }
  await assert.rejects(runAction(input, async () => new Response('not json')), /invalid JSON/);
});
test('missing or malformed inputs cause zero network requests', async () => {
  for (const invalid of [{'api-key':''}, {from:'bad!'}, {to:'no'}, {message:''}, {encoding:'bogus'}, {'timeout-seconds':'0'}, {'timeout-seconds':'61'}, {operation:'unknown'}]) {
    await assert.rejects(runAction({...input, ...invalid}, async () => assert.fail('No network expected')), ActionError);
  }
});
test('balance GET has no body, accepts zero, and preserves numeric output', async () => {
  for (const balance of [0,247247]) {
    assert.deepEqual(await runAction({operation:'balance','api-key':'mock-only-key'}, async (url, opts) => {
      assert.equal(url, 'https://restapi.easysendsms.app/v1/rest/sms/balance'); assert.equal(opts.method, 'GET'); assert.equal(opts.body, undefined); return json({balance});
    }), {status:'ok',balance:String(balance)});
  }
  for (const balance of [-1,null,'NaN',1.5]) await assert.rejects(runAction({operation:'balance','api-key':'mock-only-key'}, async () => json({balance})), /Unexpected balance/);
});
test('balance rate limit guidance', async () => {
  await assert.rejects(runAction({operation:'balance','api-key':'mock-only-key'}, async () => json({},429)), /60 seconds/);
});
test('DLR reports only documented outcomes, requires matching ID, never calls API', async () => {
  for (const [code,status] of [['DELIVRD','delivered'],['EXPIRED','expired'],['UNDELIV','undelivered']]) {
    assert.deepEqual(await runAction({operation:'delivery-status','message-id':id,'delivery-receipt':receipt(code)}, async () => assert.fail('No network expected')), {status,'message-id':id,'delivery-code':code});
  }
  for (const raw of [receipt('PENDING'), receipt('DELIVRD',id2), receipt()+'&response=UNDELIV', receipt()+'&sms_id='+id, '', 'sms_id=%Z0&response=DELIVRD']) assert.throws(() => decodeReceipt(raw,id));
});
test('real entrypoint writes runner outputs and no recipient or receipt to log', () => {
  const dir = mkdtempSync(join(tmpdir(),'ess-action-'));
  try {
    const path = join(dir,'output'); writeFileSync(path,'');
    const r = spawnSync(process.execPath,['index.mjs'],{encoding:'utf8',env:{...process.env,GITHUB_OUTPUT:path,INPUT_OPERATION:'delivery-status','INPUT_MESSAGE-ID':id,'INPUT_DELIVERY-RECEIPT':receipt(), 'INPUT_API-KEY':''}});
    assert.equal(r.status,0); assert.match(readFileSync(path,'utf8'), /status=delivered/); assert.ok(!r.stdout.includes('12025550123'));
    const invalid = spawnSync(process.execPath,['index.mjs'],{encoding:'utf8',env:{...process.env,GITHUB_OUTPUT:path,INPUT_OPERATION:'bad'}});
    assert.equal(invalid.status,1); assert.match(invalid.stderr,/::error::/);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
