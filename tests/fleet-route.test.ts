import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.SUPABASE_URL = "https://supabase.invalid";
process.env.SUPABASE_SERVICE_KEY = "local-test-only";
process.env.E3FY2_SERVICE_URL = "https://bot.invalid/wabot";

const routePromise = import("../src/app/api/fleet-data/route");

function mask(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  return `+${digits.slice(0, 3)}${"•".repeat(digits.length - 5)}${digits.slice(-2)}`;
}

const phones = Array.from({ length: 64 }, (_, index) => `+9677777${String(index).padStart(5, "0")}`);
const fleet = phones.map((phone, index) => ({
  account_id: `A${index}${"x".repeat(12)}`,
  phone: mask(phone),
  phone_digits: phone.replace(/\D/g, "").length,
  phone_tail4: phone.slice(-4),
  role: "monitor",
  connected: index < 45,
  reads_chats: index < 45 ? 10 + index : 25 + index,
}));
const watchers = phones.map((phone, index) => ({
  phone,
  role: "monitor",
  is_active: true,
  display_name: `حساب ${index + 1}`,
  health_score: 90,
}));
const chats = Array.from({ length: 4366 }, (_, index) => ({
  chat_id: -1000000000000 - index,
  chat_title: `مجموعة ${index + 1}`,
  monitored_by: phones[index % phones.length],
  reader_phones: JSON.stringify([phones[index % phones.length]]),
  first_seen: "",
  last_seen: "",
}));
const deployClients = Object.fromEntries(fleet.slice(0, 48).map((entry, index) => [
  entry.account_id,
  { phone: entry.phone, connected: index < 45 },
]));
let pollingAvailable = true;
const originalFetch = globalThis.fetch;

globalThis.fetch = async (input) => {
  const url = String(input);
  const json = (body: unknown, headers?: HeadersInit) => new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json", ...headers },
  });
  if (url.includes("/rest/v1/watchers")) return json(watchers);
  if (url.includes("/rest/v1/links")) {
    return url.includes("order=created_at.desc")
      ? json([])
      : json([], { "Content-Range": "0-0/0" });
  }
  if (url.endsWith("/api/monitored_chats")) return json({ chats });
  if (url.endsWith("/api/stats")) {
    return json({ connected_accounts: 45, active_watchers: 64, total_links: 0, bot_connected: true });
  }
  if (url.endsWith("/api/filter_stats")) {
    return json({ db_stats: { total: 500, accepts: 259, rejects: 241 } });
  }
  if (url.endsWith("/api/deploy_check")) {
    return json({ python_version: "3.12", telegram: { user_clients: deployClients } });
  }
  if (url.endsWith("/api/polling_status")) {
    return pollingAvailable
      ? json({ fleet_phones: fleet, blind_chats_count: 753 })
      : new Response("unavailable", { status: 503 });
  }
  if (url.endsWith("/ready")) return json({ git_commit: "e6ba4c965e2f" });
  throw new Error(`Unexpected mock URL: ${url}`);
};

beforeEach(() => {
  pollingAvailable = true;
  (globalThis as { __fleetCache?: unknown }).__fleetCache = undefined;
});

after(() => {
  globalThis.fetch = originalFetch;
});

type Payload = {
  watchers: { phone: string }[];
  monitored: { total: number; covered: number; uncovered: number; perPhone: Record<string, { reader: number }> };
  userClients: Record<string, { connected: boolean | null; exact: boolean; readsChats: number | null }>;
  clientsInfo: { total: number; connected: number; collisions: number };
  clientsSource: string;
  gitCommitSource: string;
};

test("fleet-data returns complete live readiness and coverage", async () => {
  const { GET } = await routePromise;
  const response = await GET();
  const payload = await response.json() as Payload;
  const states = Object.values(payload.userClients);

  assert.equal(response.status, 200);
  assert.equal(payload.clientsSource, "polling_status");
  assert.deepEqual(payload.clientsInfo, { total: 64, connected: 45, collisions: 0 });
  assert.equal(states.filter((state) => state.connected === true).length, 45);
  assert.equal(states.filter((state) => state.connected === false).length, 19);
  assert.equal(states.filter((state) => state.connected === null).length, 0);
  assert.equal(payload.monitored.total, 4366);
  assert.equal(payload.monitored.covered, 3613);
  assert.equal(payload.monitored.uncovered, 753);
  assert.equal(payload.gitCommitSource, "ready_environment");

  const offlinePhone = phones[63];
  assert.ok(payload.monitored.perPhone[offlinePhone].reader > 0);
  assert.deepEqual(payload.userClients[offlinePhone], { connected: false, exact: true, readsChats: 0 });
});

test("deploy_check remains a bounded fallback with unknowns visible", async () => {
  const { GET } = await routePromise;
  pollingAvailable = false;
  const response = await GET();
  const payload = await response.json() as Payload;
  const states = Object.values(payload.userClients);

  assert.equal(payload.clientsSource, "deploy_check");
  assert.deepEqual(payload.clientsInfo, { total: 48, connected: 45, collisions: 0 });
  assert.equal(states.filter((state) => state.connected === true).length, 45);
  assert.equal(states.filter((state) => state.connected === false).length, 3);
  assert.equal(states.filter((state) => state.connected === null).length, 16);
  assert.equal(payload.userClients[phones[0]].readsChats, null);
  assert.equal(payload.userClients[phones[47]].readsChats, 0);
});
