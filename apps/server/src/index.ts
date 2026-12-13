import { openDb } from "./db.js";
import { createApp } from "./app.js";
import { seedDemoIfEmpty } from "./seed-demo.js";

const db = openDb();
// Demo seeding is opt-in only — never auto-inject demo data by default.
if (process.env.VERITAS_SEED_DEMO === "1") seedDemoIfEmpty(db);

const app = createApp(db);
const port = Number(process.env.PORT ?? 8787);

// SLA sweeper: run expiry check every 5s
const engine = (app as any).engine as { sweepExpired: () => number };
setInterval(() => engine.sweepExpired(), 5000).unref();

app.listen(port, () => {
  console.log(`veritas50 core API listening on http://localhost:${port}`);
  console.log(`parent dashboard token: ${process.env.VERITAS_PARENT_TOKEN ? "set via env" : "unset (set VERITAS_PARENT_TOKEN)"}`);
});
