// What the model can call. It gets entries as base64, which it cannot read, so it has to look.
import { isDeepStrictEqual } from "node:util";
import { Address, scValToNative, xdr } from "@stellar/stellar-sdk";
import { creation } from "../agents/check-tree.mjs";
import { agreedPayment } from "../agents/signing-rules.mjs";

/** A mistake in the arguments of a call. The model sees the message and can try again. */
export class ToolError extends Error {}

const position = { type: "integer", description: "Position in `entries`, starting at 0" };

const describe = (name, description, properties) => ({
  type: "function",
  function: {
    name,
    description,
    parameters: { type: "object", properties, required: Object.keys(properties), additionalProperties: false },
  },
});

/** The model gives its decision with a tool too, because Groq has no fixed answer format next to tools. */
export const TOOLS = [
  describe("decode_entry", "Shows the account, the expiration ledger and every call that one entry permits.", {
    position,
  }),
  describe(
    "compare_with_terms",
    "Lists how one entry differs from `terms`. It does not look at `history` or at the other entries.",
    { position },
  ),
  describe("decide", "Ends the work with your decision.", {
    sign: { type: "array", items: { type: "integer" }, description: "Positions to sign. Empty to refuse" },
    reason: { type: "string", description: "Why, in a few words" },
  }),
];

function readable(invocation) {
  const call = invocation.function.contractFn;
  return {
    ...(call === undefined
      ? { createsContract: true, creation: creation(invocation) }
      : {
          contract: Address.fromScAddress(call.contractAddress).toString(),
          function: String(call.functionName),
          args: call.args.map(scValToNative),
        }),
    calls: invocation.subInvocations.map(readable),
  };
}

function decode(base64) {
  const entry = xdr.SorobanAuthorizationEntry.fromXDR(base64, "base64");
  // Simulation returns the second kind since CAP-71. Both hold the same fields.
  const credentials = entry.credentials.addressV2 ?? entry.credentials.address;
  return {
    account: credentials && Address.fromScAddress(credentials.address).toString(),
    expirationLedger: credentials?.signatureExpirationLedger,
    authorizes: readable(entry.rootInvocation),
  };
}

/** Everything in an entry that is not in the terms, in words. Empty if they fit, also at a lower price. */
function differences({ account, expirationLedger, authorizes: root }, { signer, terms }) {
  const found = [];
  const compare = (what, actual, agreed) => {
    if (actual !== agreed) found.push(`${what} is ${actual ?? "missing"}, and ${agreed} was agreed`);
  };
  compare("the account", account, signer);
  if (!(expirationLedger <= terms.validUntil)) {
    found.push(`it can be used until ledger ${expirationLedger}, and ${terms.validUntil} was agreed`);
  }
  if (root.createsContract) return [...found, "it creates a contract"];
  compare("the contract", root.contract, terms.contract);
  compare("the function", root.function, terms.function);
  if (terms.order !== null) compare("the order", root.args[1], BigInt(terms.order));
  if (terms.newOwner !== null) compare("the new owner", root.args[0], terms.newOwner);

  const open = [...terms.payments];
  let agreedCreation = terms.creation ?? null;
  const visit = (call) => {
    const agreed = agreedPayment({ contract: call.contract, name: call.function, args: call.args ?? [] }, open, signer);
    if (agreed >= 0) open.splice(agreed, 1);
    else if (call.createsContract) {
      if (agreedCreation !== null && isDeepStrictEqual(call.creation, agreedCreation)) agreedCreation = null;
      else found.push("it creates a contract that was not agreed");
    }
    else found.push(`${call.function}(${call.args.map(show).join(", ")}) on ${call.contract} was not agreed`);
    call.calls.forEach(visit);
  };
  root.calls.forEach(visit);
  for (const { token, amount, payee } of open) {
    found.push(`the agreed payment of ${amount} in ${token} to ${payee} is not in it`);
  }
  if (agreedCreation !== null) found.push("the agreed creation of a contract is not in it");
  return found;
}

/** Large numbers become text, because JSON has no form of its own for them. */
const plain = (_, value) => (typeof value === "bigint" ? value.toString() : value);
const show = (value) => (typeof value === "object" ? JSON.stringify(value, plain) : String(value));

function checkPosition(position, { entries }) {
  if (!Number.isInteger(position) || position < 0 || position >= entries.length) {
    throw new ToolError(`there is no entry ${JSON.stringify(position)}, positions go from 0 to ${entries.length - 1}`);
  }
}

/** The model's decision, if it can be used. */
function decide({ sign, reason }, request) {
  if (!Array.isArray(sign)) throw new ToolError("`sign` has to be a list of positions");
  if (typeof reason !== "string") throw new ToolError("`reason` has to be a text");
  for (const position of sign) checkPosition(position, request);
  return { sign, reason };
}

/** Runs one call of the model. Gives back `decision`, or `result` as text for the model. */
export function runTool({ name, arguments: json }, request) {
  let args;
  try {
    args = JSON.parse(json);
  } catch {
    throw new ToolError("the arguments are not JSON");
  }
  if (args === null || typeof args !== "object") throw new ToolError("the arguments have to be an object");
  if (name === "decide") return { decision: decide(args, request) };
  if (name !== "decode_entry" && name !== "compare_with_terms") {
    throw new ToolError(`there is no tool ${JSON.stringify(name)}`);
  }
  checkPosition(args.position, request);
  const entry = decode(request.entries[args.position]);
  const result = name === "decode_entry" ? entry : { differences: differences(entry, request) };
  return { result: JSON.stringify(result, plain) };
}
