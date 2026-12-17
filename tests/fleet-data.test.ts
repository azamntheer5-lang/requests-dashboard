import test from "node:test";
import assert from "node:assert/strict";
import { buildClientIndex, resolveClients, watcherHasRole } from "../src/lib/fleet-data";

function mask(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  return `+${digits.slice(0, 3)}${"•".repeat(digits.length - 5)}${digits.slice(-2)}`;
}

test("dual watcher counts as monitor and autoreply without becoming a joiner", () => {
  const role = "monitor+autoreply";
  assert.equal(watcherHasRole(role, "monitor"), true);
  assert.equal(watcherHasRole(role, "autoreply"), true);
  assert.equal(watcherHasRole(role, "monitor+autoreply"), true);
  assert.equal(watcherHasRole(role, "joiner"), false);
  assert.equal(watcherHasRole("autoreply", "monitor"), false);
  assert.equal(watcherHasRole(undefined, "monitor"), true);
});

test("reads masked phone from fleet_phones values, not HMAC account_id", () => {
  const phones = ["+967777777760", "+967777777761", "+967777777762"];
  const fleet = phones.map((phone, index) => ({
    account_id: `A${"x".repeat(12)}${index}`,
    phone: mask(phone),
    role: "monitor",
    connected: index < 2,
    reads_chats: 111 + index,
  }));
  const index = buildClientIndex(fleet, "polling_status");
  const result = resolveClients(phones, index);

  assert.equal(index.maskedCount, 3);
  assert.equal(index.connectedCount, 2);
  assert.deepEqual(result.userClients[phones[0]], { connected: true, exact: true, readsChats: 111 });
  assert.deepEqual(result.userClients[phones[2]], { connected: false, exact: true, readsChats: 0 });
  assert.equal(result.collisions, 0);
});

test("supports current deploy_check HMAC keys and legacy masked keys", () => {
  const phone = "+967777777760";
  const current = buildClientIndex({
    A577d0501aacc: { phone: mask(phone), connected: true },
  }, "deploy_check");
  const legacy = buildClientIndex({ [mask(phone)]: true }, "deploy_check");

  assert.equal(resolveClients([phone], current).userClients[phone].connected, true);
  assert.equal(resolveClients([phone], legacy).userClients[phone].connected, true);
  assert.equal(resolveClients([phone], current).userClients[phone].readsChats, null);
});

test("marks shared masks inexact and never invents live reads", () => {
  const phones = ["+967777777760", "+967777777860"];
  const index = buildClientIndex([
    { account_id: "A-one", phone: mask(phones[0]), connected: true, reads_chats: 20 },
  ], "polling_status");
  const result = resolveClients(phones, index);

  assert.equal(result.collisions, 2);
  for (const phone of phones) {
    assert.equal(result.userClients[phone].connected, true);
    assert.equal(result.userClients[phone].exact, false);
    assert.equal(result.userClients[phone].readsChats, null);
  }
});

test("conflicting states behind one mask become unknown", () => {
  const phone = "+967777777760";
  const index = buildClientIndex([
    { account_id: "A-one", phone: mask(phone), connected: true, reads_chats: 20 },
    { account_id: "A-two", phone: mask(phone), connected: false, reads_chats: 20 },
  ], "polling_status");
  const result = resolveClients([phone], index);

  assert.equal(result.userClients[phone].connected, null);
  assert.equal(result.userClients[phone].exact, false);
  assert.equal(result.userClients[phone].readsChats, null);
});

test("length and last four digits disambiguate identical legacy masks", () => {
  const phones = ["+967777777760", "+967777777860"];
  const index = buildClientIndex(phones.map((phone, position) => ({
    account_id: `A-${position}`,
    phone: mask(phone),
    phone_digits: phone.replace(/\D/g, "").length,
    phone_tail4: phone.slice(-4),
    connected: position === 0,
    reads_chats: 20 + position,
  })), "polling_status");
  const result = resolveClients(phones, index);

  assert.equal(result.collisions, 0);
  assert.deepEqual(result.userClients[phones[0]], { connected: true, exact: true, readsChats: 20 });
  assert.deepEqual(result.userClients[phones[1]], { connected: false, exact: true, readsChats: 0 });
});

test("full fleet yields 45 ready, 19 not ready, and zero unknown", () => {
  const phones = Array.from({ length: 64 }, (_, index) => `+9677777${String(index).padStart(5, "0")}`);
  const fleet = phones.map((phone, index) => ({
    account_id: `A${index}`,
    phone: mask(phone),
    role: "monitor",
    connected: index < 45,
    reads_chats: index < 45 ? 10 + index : 25 + index,
  }));
  const result = resolveClients(phones, buildClientIndex(fleet, "polling_status"));
  const states = Object.values(result.userClients);

  assert.equal(states.filter((state) => state.connected === true).length, 45);
  assert.equal(states.filter((state) => state.connected === false).length, 19);
  assert.equal(states.filter((state) => state.connected === null).length, 0);
  assert.ok(states.filter((state) => state.connected === false).every((state) => state.readsChats === 0));
});
