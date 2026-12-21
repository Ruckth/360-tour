#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { ConvexHttpClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';
import { requireLocalBackend } from './local-integration-config.mjs';

/**
 * Adds sample customers to this checkout's local dev backend (the one `bun run dev` starts), for trying
 * the Customers pages by hand. Local only: the URL must be 127.0.0.1 or localhost, and the function
 * refuses any other deployment itself. Run once, with `bun run dev` running:  bun run demo:customers
 */
const root = await fs.realpath(process.cwd());
const work = path.join(root, '.local-dev');
try {
  const ports = JSON.parse(await fs.readFile(path.join(work, 'ports.json'), 'utf8'));
  const backend = JSON.parse(await fs.readFile(path.join(work, 'backend/.convex/local/default/config.json'), 'utf8'));
  const url = requireLocalBackend(`http://127.0.0.1:${ports.cloud}`);
  const client = new ConvexHttpClient(url, { logger: false });
  client.setAdminAuth(backend.adminKey);
  const result = await client.mutation(makeFunctionReference('maintenance/demoCustomers:addDemoCustomers'), { confirm: 'DEMO-CUSTOMERS' });
  console.log(`Added ${result.customers} demo customers and ${result.stays} stays. Tiers and To chase fill in a few seconds.`);
} catch (error) {
  console.error(`Demo customers were not added: ${error instanceof Error ? error.message : error}`);
  console.error('Start the local backend first with `bun run dev` (it must have run once so .local-dev exists).');
  process.exitCode = 1;
}
