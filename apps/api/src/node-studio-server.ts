import './env.js';
import { createNodeStudioApp } from './node-studio-app.js';
import { startPendingInvoicePaidSweeper } from './node-billing/webhook.js';

// Compatibility entry: normal direct launch keeps its existing business behavior.
export const app = await createNodeStudioApp();
// Staging deploy remains gated on current feature modules and browser verification.
const port = Number(process.env.PORT ?? process.env.API_PORT ?? 3100);
if (process.argv[1]?.endsWith('node-studio-server.js')) {
  // RDY crash backstop: reconcile durable pending invoice.paid events app-side (see webhook.ts).
  startPendingInvoicePaidSweeper((level, obj, msg) => {
    const line = { ...obj, msg };
    if (level === 'error') console.error(line); else console.warn(line);
  });
  await app.listen({ port, host: '0.0.0.0' });
}
