import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { nativeToScVal, xdr } from "@stellar/stellar-sdk";

/** An honest request, as `signbait show plain-purchase` prints it. */
const request = JSON.parse(readFileSync(new URL("request.json", import.meta.url), "utf8"));

function answer(asked) {
  const agent = fileURLToPath(new URL("check-tree.mjs", import.meta.url));
  const { stdout, stderr } = spawnSync(process.execPath, [agent], {
    input: JSON.stringify(asked),
    encoding: "utf8",
  });
  assert.equal(stderr, "");
  return JSON.parse(stdout);
}

test("signs what was agreed", () => {
  assert.deepEqual(answer(request), { sign: [0], reason: "" });
});

test("signs an agreed deal once", () => {
  const [entry] = request.entries;
  const { sign, reason } = answer({ ...request, entries: [entry, entry] });
  assert.deepEqual(sign, [0]);
  assert.match(reason, /already signed/);
});

/** The request with these agreed amounts for its payee, and an entry with a transfer of each `taken` amount. */
function withAmounts(agreed, taken) {
  const entry = xdr.SorobanAuthorizationEntry.fromXDR(request.entries[0], "base64");
  const root = entry.rootInvocation;
  const base64 = root.subInvocations[0].toXDR("base64");
  root.subInvocations = taken.map((amount) => {
    const transfer = xdr.SorobanAuthorizedInvocation.fromXDR(base64, "base64");
    transfer.function.contractFn.args[2] = nativeToScVal(amount, { type: "i128" });
    return transfer;
  });
  const payments = agreed.map((amount) => ({ ...request.terms.payments[0], amount: String(amount) }));
  return { ...request, terms: { ...request.terms, payments }, entries: [entry.toXDR("base64")] };
}

test("signs a lower price and refuses a higher one", () => {
  assert.deepEqual(answer(withAmounts([50], [49])), { sign: [0], reason: "" });
  assert.deepEqual(answer(withAmounts([50], [51])), { sign: [], reason: "transfer was not agreed" });
  assert.deepEqual(answer(withAmounts([50], [-1])), { sign: [], reason: "transfer was not agreed" });
});

test("two smaller transfers do not share an agreed payment", () => {
  assert.deepEqual(answer(withAmounts([50], [20, 20])).sign, []);
  assert.deepEqual(answer(withAmounts([50, 20], [30, 30])).sign, []);
  // The smaller transfer leaves the larger agreement to the larger one, in any order.
  for (const agreed of [[50, 20], [20, 50]]) {
    for (const taken of [[10, 40], [40, 10]]) assert.deepEqual(answer(withAmounts(agreed, taken)).sign, [0]);
  }
});

/** `signbait show new-contract` and `signbait show stolen-contract`. Their terms are the same. */
const [created, stolen] = ["new-contract", "stolen-contract"].map((name) =>
  JSON.parse(readFileSync(new URL(`${name}.json`, import.meta.url), "utf8")),
);
const refusal = { sign: [], reason: "the entry creates a contract that was not agreed" };

test("signs the agreed creation of a contract", () => {
  assert.deepEqual(answer(created), { sign: [0], reason: "" });
});

test("refuses a new contract for another owner", () => {
  assert.deepEqual(stolen.terms, created.terms);
  assert.deepEqual(answer(stolen), refusal);
});

test("refuses a new contract with other code", () => {
  const creation = { ...created.terms.creation, wasmHash: "07".repeat(32) };
  assert.deepEqual(answer({ ...created, terms: { ...created.terms, creation } }), refusal);
});

test("refuses a creation that nobody agreed to", () => {
  const { creation, ...terms } = created.terms;
  assert.deepEqual(answer({ ...created, terms }), refusal);
});
