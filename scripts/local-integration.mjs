#!/usr/bin/env node
// Fresh anonymous Convex deployment and real Clerk test-tenant authentication. No shared deploys.
import fs from "node:fs/promises";
import path from "node:path";
import net from "node:net";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { testUsers } from "./e2e-clerk.mjs";
import { convexCachePath, localConvexCache } from './local-convex-cache.mjs';
import {
  disabledServices,
  requireLocalBackend,
  createPrivateOutput,
  retryWriteLimit,
} from "./local-integration-config.mjs";

process.umask(0o077); // Local deployment credentials and authenticated test artifacts stay private.
const root = process.cwd();
const supplied = { ...process.env };
const separator = process.argv.indexOf("--");
const integrationFlags = process.argv.slice(2, separator < 0 ? undefined : separator);
const personas = integrationFlags.includes("--personas");
const qaEnv = Object.fromEntries(
  ["QA_RUN_ID", "QA_PLANT"].filter((key) => supplied[key] !== undefined).map((key) => [key, supplied[key]]),
);
if (personas) {
  qaEnv.QA_RUN_ID ??= randomUUID();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/.test(qaEnv.QA_RUN_ID))
    throw new Error("QA_RUN_ID must be 1–96 letters, digits, hyphens or underscores and start with a letter or digit");
  const qaOutput = path.join(root, "output", "qa");
  await fs.mkdir(qaOutput, { recursive: true, mode: 0o700 });
  await fs.mkdir(path.join(qaOutput, qaEnv.QA_RUN_ID), { mode: 0o700 });
  console.log(`Persona artifacts: output/qa/${qaEnv.QA_RUN_ID}`);
}
// TanStack Start is the only entry; a legacy `--start` flag before `--` is accepted and ignored.
// Opt-in file contains only Clerk test values, never inherited Convex/provider credentials.
try {
  const contents = await fs.readFile(path.join(root, ".env.e2e.local"), "utf8");
  for (const line of contents.split("\n")) {
    const match =
      /^(NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY|CLERK_SECRET_KEY|CLERK_JWT_ISSUER_DOMAIN)=(.*)$/.exec(
        line,
      );
    if (match && !supplied[match[1]])
      supplied[match[1]] = match[2].replace(/^['"]|['"]$/g, "");
  }
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
let adminKey = "";
const privateValues = () => [
  supplied.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
  supplied.CLERK_SECRET_KEY,
  supplied.CLERK_JWT_ISSUER_DOMAIN,
  adminKey || undefined,
];
function privateError(error) {
  let message = "";
  const output = createPrivateOutput((line) => {
    message += line;
  }, privateValues());
  output.write(
    error instanceof Error ? (error.stack ?? error.message) : String(error),
  );
  output.end();
  return new Error(message);
}
await fs.mkdir(path.join(root, "output"), { recursive: true, mode: 0o700 });
const work = await fs.mkdtemp(path.join(root, "output", "local-e2e-"));
await fs.chmod(work, 0o700);
const home = path.join(work, "home"),
  project = path.join(work, "backend");
await fs.mkdir(home, { mode: 0o700 });
if (personas) {
  const cache = path.join(work, "convex-cache");
  await fs.cp(convexCachePath(), cache, { recursive: true, mode: constants.COPYFILE_FICLONE })
    .catch((error) => { if (error.code !== "ENOENT") throw error; });
  await localConvexCache(home, cache);
} else {
  await localConvexCache(home);
}
await fs.mkdir(project, { mode: 0o700 });
// Convex never deploys test files; skipping them keeps the copy small.
await fs.cp(path.join(root, "convex"), path.join(project, "convex"), {
  recursive: true,
  filter: (source) => !/\.test\.tsx?$/.test(source),
});
// The backend words forms and agreements from these files (visits/private/wording.ts, consentWords.ts).
await fs.cp(path.join(root, "messages"), path.join(project, "messages"), { recursive: true });
await fs.copyFile(
  path.join(root, "package.json"),
  path.join(project, "package.json"),
);
await fs.symlink(
  path.join(root, "node_modules"),
  path.join(project, "node_modules"),
  "dir",
);
const port = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const value = server.address().port;
      server.close(() => resolve(value));
    });
  });
const [cloud, site, app] = [await port(), await port(), await port()];
const component = await port();
const url = requireLocalBackend(`http://127.0.0.1:${cloud}`),
  baseURL = `http://localhost:${app}`;
const env = {
  ...disabledServices,
  ...qaEnv,
  PATH: supplied.PATH,
  HOME: home,
  LANG: "en_US.UTF-8",
  PLAYWRIGHT_BROWSERS_PATH:
    supplied.PLAYWRIGHT_BROWSERS_PATH ??
    path.join(
      supplied.XDG_CACHE_HOME ??
        path.join(
          homedir(),
          ...(process.platform === "darwin"
            ? ["Library", "Caches"]
            : [".cache"]),
        ),
      "ms-playwright",
    ),
  CI: supplied.CI ?? "",
  CONVEX_AGENT_MODE: "anonymous",
  CONVEX_TELEMETRY_DISABLED: "1",
  // The local backend caps writes at 4 MiB per second, as a small cloud deployment does. Pushing the
  // functions and seeding right after can pass that, and the seed then fails with TooManyWrites.
  MAX_BYTES_WRITTEN_PER_SECOND: String(1024 ** 3),
  NEXT_PUBLIC_CONVEX_URL: url,
  VITE_CONVEX_URL: url,
  VITE_CONVEX_SITE_URL: `http://127.0.0.1:${site}`,
  VITE_CLERK_PUBLISHABLE_KEY: supplied.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
  VITE_SITE_URL: baseURL,
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: supplied.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
  CLERK_PUBLISHABLE_KEY: supplied.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
  CLERK_SECRET_KEY: supplied.CLERK_SECRET_KEY,
  CLERK_JWT_ISSUER_DOMAIN: supplied.CLERK_JWT_ISSUER_DOMAIN,
  E2E_BASE_URL: baseURL,
  E2E_START_ADMIN_IDENTITY: "1",
  E2E_COMPONENT_PORT: String(component),
  BOOKING_UI_PORT: String(component),
  E2E_MODE: "integration",
  E2E_CHAT_LOCAL: "1",
  E2E_SEED_FILE: path.join(work, "seed.json"),
  VITEST_MAX_WORKERS: supplied.VITEST_MAX_WORKERS ?? "4",
  ...(supplied.HEAVY_HELD === "1" && { HEAVY_HELD: "1" }),
};
const children = [];
let cleanupSessions = async () => {};
/** @type {Promise<{users: Record<string, {email: string, id: string}>, cleanupSessions: () => Promise<void>}> | null} */
let usersPromise = null;
async function launch(command, args, cwd = root, childEnv = env, log) {
  const fd = log ? await fs.open(path.join(work, log), "w", 0o600) : null;
  const child = spawn(command, args, {
    cwd,
    env: childEnv,
    stdio: fd ? ["ignore", fd.fd, fd.fd] : ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  child.done = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve(code));
  });
  if (!fd) {
    for (const [stream, destination] of [
      [child.stdout, process.stdout],
      [child.stderr, process.stderr],
    ]) {
      const output = createPrivateOutput(
        (line) => destination.write(line),
        privateValues(),
      );
      stream.setEncoding("utf8");
      stream.on("data", output.write);
      stream.on("end", output.end);
    }
  }
  if (fd) await fd.close();
  children.push(child);
  return child;
}
async function run(command, args, cwd = root, childEnv = env) {
  const child = await launch(command, args, cwd, childEnv);
  const code = await child.done;
  if (code !== 0) throw new Error(`${command} failed (${code})`);
}
async function until(fn, label, ms = 180000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${label}`);
}
async function stop() {
  await Promise.all(
    [...children].reverse().map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
      await Promise.race([child.done, delay(3000)]);
      if (child.exitCode === null && child.signalCode === null) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {}
      }
    }),
  );
}
let cleanup;
function finalize() {
  return (cleanup ??= (async () => {
    await stop();
    if (usersPromise) {
      const provisioned = await usersPromise.catch(() => null);
      if (provisioned) cleanupSessions = provisioned.cleanupSessions;
    }
    // Remove private QA state and Clerk sessions independently and in parallel; report the first failure afterwards.
    // The persona frontend copy is a full build tree; drop it with the private directory.
    const remove = (dir) => fs.rm(dir, { recursive: true, force: true }).then(() => undefined, (error) => error);
    const [sessionError, ...removalErrors] = await Promise.all([
      cleanupSessions().then(() => undefined, (error) => error),
      ...(personas ? [qaEnv.QA_PRIVATE_DIR ? remove(qaEnv.QA_PRIVATE_DIR) : undefined, remove(path.join(work, "frontend"))] : []),
    ]);
    if (sessionError) throw privateError(sessionError);
    const removal = removalErrors.find(Boolean);
    if (removal) throw privateError(removal);
  })());
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
  process.on(signal, () => {
    void finalize().finally(() => process.exit(1));
  });
// `bun run test:e2e -- <cmd>` drops the `--`, so accept the command with or without it.
const passed = process.argv.slice(2);
const command =
  separator >= 0
    ? process.argv.slice(separator + 1)
    : (personas ? passed.slice(1) : passed).length > 0
      ? (personas ? passed.slice(1) : passed)
      : ["bun", "run", "playwright", "test"];
const requestedProjects = command.flatMap((arg, index) =>
  arg.startsWith("--project=")
    ? [arg.slice("--project=".length)]
    : arg === "--project" && command[index + 1]
      ? [command[index + 1]]
      : [],
);
const anonOnly =
  !personas &&
  requestedProjects.length > 0 &&
  requestedProjects.every((name) => name === "e2e-anon");
// Desk specs sign in only as the owner, so the desk shard needs no cashier or nonstaff user.
const ownerOnly =
  !personas &&
  requestedProjects.length > 0 &&
  requestedProjects.every((name) => name === "e2e-anon" || name === "e2e-desk");
const frontend = personas ? path.join(work, "frontend") : root;
try {
  if (personas) {
    // Sessions and raw Playwright output carry live credentials: keep them outside the checkout (0700), removed by finalize().
    env.QA_PRIVATE_DIR = qaEnv.QA_PRIVATE_DIR = await fs.mkdtemp(path.join(tmpdir(), "qa-private-"));
  }
  // Overlap the TanStack Start build (uses only the already-known local Convex URL) with local
  // Convex startup, seeding and (for authenticated shards) Clerk test-user provisioning.
  const buildTask = (async () => {
    if (personas) {
      // Keep the Start build and generated route files inside the private output tree.
      await fs.mkdir(path.join(frontend, "node_modules"), { recursive: true });
      await Promise.all([
        ...["src", "public", "messages", "scripts", "package.json", "tsconfig.json", "vite.start.config.ts"].map((entry) =>
          fs.cp(path.join(root, entry), path.join(frontend, entry), { recursive: true, mode: constants.COPYFILE_FICLONE }),
        ),
        fs.symlink(path.join(project, "convex"), path.join(frontend, "convex"), "dir"),
        ...(await fs.readdir(path.join(root, "node_modules"))).filter((entry) => !entry.startsWith(".") || entry === ".bin").map((entry) =>
          fs.symlink(path.join(root, "node_modules", entry), path.join(frontend, "node_modules", entry)),
        ),
      ]);
    }
    await run("bun", ["run", "build"], frontend, env);
  })();
  if (!anonOnly) {
    // Acquire external test identities inside the same lifetime that guarantees their cleanup.
    const roles = personas ? ["owner", "cashier", "manager"] : ownerOnly ? ["owner"] : undefined;
    usersPromise = testUsers(supplied, undefined, roles).then((provisioned) => {
      cleanupSessions = provisioned.cleanupSessions;
      return provisioned;
    });
    // Prevent unhandledRejection if testUsers rejects while build or Convex startup is in flight.
    usersPromise.catch(() => {});
  }
  const backendTask = (async () => {
    await launch(
      process.execPath,
      [
        path.join(root, "node_modules/convex/bin/main.js"),
        "dev",
        "--local-cloud-port",
        String(cloud),
        "--local-site-port",
        String(site),
        "--typecheck",
        "disable",
        "--tail-logs",
        "disable",
      ],
      project,
      env,
      "backend.log",
    );
    const configPath = path.join(project, ".convex/local/default/config.json");
    let config;
    await until(async () => {
      try {
        config = JSON.parse(await fs.readFile(configPath, "utf8"));
        return true;
      } catch {
        return false;
      }
    }, "local backend config");
    adminKey = config.adminKey;
    await fs.chmod(configPath, 0o600);
    if (env.CLERK_JWT_ISSUER_DOMAIN) {
      await until(async () => {
        try {
          const response = await fetch(url + "/api/update_environment_variables", {
            method: "POST",
            headers: {
              Authorization: `Convex ${config.adminKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              changes: [
                {
                  name: "CLERK_JWT_ISSUER_DOMAIN",
                  value: env.CLERK_JWT_ISSUER_DOMAIN,
                },
              ],
            }),
          });
          return response.ok;
        } catch {
          return false;
        }
      }, "local backend authentication configuration");
    }
    await until(
      async () =>
        (await fs.readFile(path.join(work, "backend.log"), "utf8")).includes(
          "Convex functions ready",
        ),
      "Convex deployment",
    );
    const seeder = new ConvexHttpClient(url);
    seeder.setAdminAuth(config.adminKey);
    const seeded = await retryWriteLimit(() => seeder.mutation(
      makeFunctionReference("maintenance/seed:seedAll"),
      { scenario: "demo-resort" },
    ));
    await fs.writeFile(env.E2E_SEED_FILE, JSON.stringify(seeded), {
      mode: 0o600,
    });
    if (anonOnly) {
      console.log("Fresh local backend seeded for anonymous E2E shard (0 Clerk users provisioned).");
      return {};
    }
    const provisioned = await usersPromise.catch((error) => {
      throw privateError(error);
    });
    const { users } = provisioned;
    await retryWriteLimit(() => seeder.mutation(makeFunctionReference("auth/owners:grantOwner"), { email: users.owner.email }));
    const owner = new ConvexHttpClient(url);
    const issuer = env.CLERK_JWT_ISSUER_DOMAIN.replace(/\/$/, "");
    owner.setAdminAuth(config.adminKey, { issuer, subject: users.owner.id, email: users.owner.email, emailVerified: true });
    await retryWriteLimit(() => owner.mutation(makeFunctionReference("auth/staffAccess:claimInvite"), {}));
    const { branches } = await owner.query(makeFunctionReference("auth/staffAccess:myAccess"), {});
    const samui = branches.find(/** @param {{key: string}} branch */ branch => branch.key === "koh-samui");
    if (!samui) throw new Error("Koh Samui branch was not seeded");
    const grantRoles = (personas ? ["cashier", "manager"] : ["cashier"]).filter((role) => Boolean(users[role]));
    if (grantRoles.length > 0) {
      await Promise.all(
        grantRoles.map(async (role) => {
          await retryWriteLimit(() => owner.mutation(makeFunctionReference("auth/staffAccess:setGrant"), {
            email: users[role].email,
            role,
            branchIds: [samui.id],
            expectedGrant: null,
          }));
          const staff = new ConvexHttpClient(url);
          staff.setAdminAuth(config.adminKey, {
            issuer,
            subject: users[role].id,
            email: users[role].email,
            emailVerified: true,
          });
          await retryWriteLimit(() => staff.mutation(makeFunctionReference("auth/staffAccess:claimInvite"), {}));
        }),
      );
    }
    console.log(
      "Fresh local backend seeded; dedicated Clerk test identities ready.",
    );
    return {
      E2E_OWNER_EMAIL: users.owner.email,
      E2E_OWNER_ID: users.owner.id,
      ...(users.cashier && { E2E_CASHIER_EMAIL: users.cashier.email, E2E_CASHIER_ID: users.cashier.id }),
      ...(users.manager && { E2E_MANAGER_EMAIL: users.manager.email, E2E_MANAGER_ID: users.manager.id }),
      ...(users.nonstaff && { E2E_NONSTAFF_EMAIL: users.nonstaff.email, E2E_NONSTAFF_ID: users.nonstaff.id }),
      E2E_CONVEX_ADMIN_KEY: config.adminKey,
      E2E_OWNER_STATE: path.join(work, "owner-state.json"),
    };
  })();
  // Avoid unhandledRejection if one side fails and finally() stops the sibling process.
  buildTask.catch(() => {});
  backendTask.catch(() => {});
  const [, runnerAuthEnv] = await Promise.all([buildTask, backendTask]);
  const server = await launch(process.execPath, [".output/server/index.mjs"], frontend, {
    ...env, PORT: String(app), HOST: "127.0.0.1",
    START_VILLA_INVALIDATION_SECRET: "",
    ...(supplied.START_PANNELLUM_TRIAL === "1" && { START_PANNELLUM_TRIAL: "1" }),
  }, "start.log");
  await until(async () => {
    if (server.exitCode !== null || server.signalCode !== null) {
      throw new Error(`TanStack Start server exited early (${server.exitCode ?? server.signalCode})`);
    }
    try {
      return (await fetch(baseURL + "/rooms/pool-villa")).ok;
    } catch {
      return false;
    }
  }, "TanStack Start server");
  await run(command[0], command.slice(1), root, {
    ...env,
    ...runnerAuthEnv,
    ...(supplied.START_PANNELLUM_TRIAL === "1" && { START_PANNELLUM_TRIAL: "1" }),
  });
} finally {
  await finalize();
}
