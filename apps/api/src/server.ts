import "./env.js";
import { installStudioSignalShutdown } from "./studio-signal-shutdown.js";
// Compatibility entry for npm start/dev and Nitro. The retired chat-product
// server had its own yen catalog, checkout, auto-reload and webhook handlers.
// All entry points now compose the same current subscription-only Studio app.
import { app } from "./node-studio-server.js";
import { startPendingInvoicePaidSweeper } from "./node-billing/webhook.js";
export { app };

if (/\/server\.(js|ts)$/.test(process.argv[1] ?? "")) {
  const invoice = startPendingInvoicePaidSweeper((level, obj, msg) => {
    const line = { ...obj, msg };
    if (level === "error") console.error(line);
    else console.warn(line);
  });
  installStudioSignalShutdown(app, invoice);
  await app.listen({ port: Number(process.env.PORT ?? process.env.API_PORT ?? 3100), host: "0.0.0.0" });
}
