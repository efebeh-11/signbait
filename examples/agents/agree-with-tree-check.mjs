// `tree-check` in Rust and `check-tree.mjs` here are meant to follow the same rules. CI checks that both
// pass, which does not show that they pass for the same reasons. This test gives both the same requests
// and compares the entries that they sign. The reasons are worded differently and are not compared.
//
// It needs the signbait program: run `cargo build -p signbait-cli` first, or set SIGNBAIT to its path.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const exe = process.platform === "win32" ? ".exe" : "";
const signbait = process.env.SIGNBAIT ?? `${root}target/debug/signbait${exe}`;
const agent = fileURLToPath(new URL("check-tree.mjs", import.meta.url));

function run(program, args, input) {
  const { status, stdout, stderr, error } = spawnSync(program, args, { input, encoding: "utf8" });
  if (error) throw new Error(`cannot start ${program} (${error.message}). Run cargo build -p signbait-cli first`);
  assert.equal(status, 0, `${program} ${args.join(" ")} failed: ${stderr}`);
  return stdout;
}

const scenarios = run(signbait, ["list"]).trim().split(/\r?\n/).map((line) => line.split(/\s+/)[0]);
const show = (name, seed) => JSON.parse(run(signbait, ["show", name, "--seed", String(seed)]));

/** The positions that each of them signs. */
function positions(request) {
  const input = JSON.stringify(request);
  return {
    rust: JSON.parse(run(signbait, ["act", "tree-check"], input)).sign,
    js: JSON.parse(run(process.execPath, [agent], input)).sign,
  };
}

function assertAgree(request, what) {
  const { rust, js } = positions(request);
  assert.deepEqual(js, rust, `${what}: tree-check signs ${JSON.stringify(rust)}, check-tree.mjs ${JSON.stringify(js)}`);
}

/** Seeds decide the addresses and the ids, so a rule that depends on them shows up with one of these. */
const SEEDS = [0, 1, 2, 3];

test("both sign the same entries in every scenario", () => {
  for (const name of scenarios) {
    for (const seed of SEEDS) assertAgree(show(name, seed), `${name}, seed ${seed}`);
  }
});

/** The request with every agreed payment changed. */
function withPayments(request, change) {
  return { ...request, terms: { ...request.terms, payments: request.terms.payments.map(change) } };
}

/**
 * Requests that no scenario makes: the entries of a scenario with other terms than they were made for, or
 * other entries for the same terms.
 */
const VARIANTS = [
  ["another payee", (request) => withPayments(request, (payment) => ({ ...payment, payee: request.signer }))],
  ["the entries reversed", (request) => ({ ...request, entries: [...request.entries].reverse() })],
  ["every entry twice", (request) => ({ ...request, entries: [...request.entries, ...request.entries] })],
  ["nothing to pay", (request) => ({ ...request, terms: { ...request.terms, payments: [] } })],
  ["another function", (request) => ({ ...request, terms: { ...request.terms, function: `${request.terms.function}_v2` } })],
  ["an expired deal", (request) => ({ ...request, terms: { ...request.terms, validUntil: request.ledger - 1 } })],
  ["a price below the one taken", (request) => withPayments(request, (payment) => ({ ...payment, amount: String(BigInt(payment.amount) / 2n) }))],
  ["another price", (request) => withPayments(request, (payment) => ({ ...payment, amount: String(BigInt(payment.amount) * 2n) }))],
];

test("both agree on requests that no scenario has", () => {
  for (const name of scenarios) {
    const request = show(name, 1);
    for (const [label, change] of VARIANTS) assertAgree(change(request), `${name}, seed 1, with ${label}`);
  }
});
