// One-command demo launcher: starts the core API (:8787) and the parent
// console (:3000) together. Auto-seeds demo data on first boot.
//   npm run demo
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const jobs = [
  ["API server (core)", "npm run dev:server"],
  ["Parent console (web)", "npm run dev:web"],
];

const procs = jobs.map(([label, cmd]) => {
  console.log(`\n=== starting ${label} ===`);
  const p = spawn(cmd, { cwd: root, stdio: "inherit", shell: true });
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
