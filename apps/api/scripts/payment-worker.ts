import { materializePlatformSecrets } from '@shortvideo/runtime/platform-secrets';
import { validateRuntime } from '@shortvideo/runtime';
import { closeRuntime, connectRuntime } from '@shortvideo/runtime';
import { pool } from '@shortvideo/database';
import { runtimeGateways } from '../src/adapters/runtime-payments';
import { maintainPayments } from '../src/services/payment-maintenance';
import { processStatements } from '../src/services/reconciliation';
materializePlatformSecrets('payments');
const gateways = runtimeGateways();
let statementsRunning = false;
async function statements() {
  if (statementsRunning || stopping) return;
  statementsRunning = true;
  try {
    await processStatements(gateways);
  } catch {
    console.error('Statement maintenance paused; will retry.');
  } finally {
    statementsRunning = false;
  }
}
let running = false,
  stopping = false;
async function tick() {
  if (running || stopping) return;
  running = true;
  try {
    await maintainPayments(gateways);
  } catch {
    console.error('Payment maintenance paused; will retry.');
  } finally {
    running = false;
  }
}
validateRuntime('payments');
await connectRuntime();
// Fail startup if either maintenance path cannot access its dependencies.
// Readiness must mean a successful cycle, not merely a live Node process.
await maintainPayments(gateways);
await processStatements(gateways);
const statementTimer = setInterval(() => void statements(), 30000);
const timer = setInterval(() => void tick(), 30000);
console.log('Payment reconciliation worker ready.');
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    stopping = true;
    clearInterval(timer);
    clearInterval(statementTimer);
    void (async () => {
      while (running || statementsRunning)
        await new Promise((r) => setTimeout(r, 100));
      await closeRuntime();
      await pool.end();
      process.exit(0);
    })();
  });
