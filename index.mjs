import { appendFileSync } from 'node:fs';
import { ActionError, runAction } from './action.mjs';

const names = ['operation', 'api-key', 'from', 'to', 'message', 'encoding', 'timeout-seconds', 'delivery-receipt', 'message-id'];
const inputs = Object.fromEntries(names.map(name => [name, process.env[`INPUT_${name.toUpperCase()}`] ?? '']));
const escape = value => String(value).replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
function output(values) {
  if (!process.env.GITHUB_OUTPUT) throw new Error('GitHub output file is missing');
  for (const [name, value] of Object.entries(values)) {
    if (!/^[a-z-]+$/.test(name) || /[\r\n]/.test(value)) throw new Error('Invalid output');
    appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`, 'utf8');
  }
}
try {
  // Register a mask before any network operation. API credentials, recipient numbers,
  // SMS text and raw delivery receipt are never included in logs or outputs.
  if (inputs['api-key'].trim()) console.log(`::add-mask::${escape(inputs['api-key'].trim())}`);
  const result = await runAction(inputs);
  output(result);
  console.log(`easysendsms operation completed: ${result.status}`);
} catch (err) {
  try { output(err instanceof ActionError ? err.outputs : { status: 'failed' }); } catch { /* The runner may have lost its output file. */ }
  console.error(`::error::${escape(err instanceof ActionError ? err.message : 'Unexpected action error. Check runner configuration; no automatic retry.')}`);
  process.exitCode = 1;
}
