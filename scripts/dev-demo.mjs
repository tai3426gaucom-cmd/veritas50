// One-command demo launcher: starts the core API (:8787) and the parent
// console (:3000) together. Auto-seeds demo data on first boot.
//   npm run demo
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const jobs = [
  // VERITAS_DEV=1 enables dev-token defaults; VERITAS_SEED_DEMO=1 enables
  // demo data seeding — both are explicit opt-ins, never production defaults.
  ["API server (core)", "npm run dev:server", { VERITAS_DEV: "1", VERITAS_SEED_DEMO: "1" }],
  ["Parent console (web)", "npm run dev:web", {}],
];

const procs = jobs.map(([label, cmd, env]) => {
  console.log(`\n=== starting ${label} ===`);
  const p = spawn(cmd, { cwd: root, stdio: "inherit", shell: true, env: { ...process.env, ...env } });
  p.on("exit", (code) => {
    console.log(`${label} exited (code ${code})`);
  });
  return p;
});

const shutdown = () => {
  for (const p of procs) {
    try { p.kill("SIGTERM"); } catch { /* already dead */ }
  }
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
