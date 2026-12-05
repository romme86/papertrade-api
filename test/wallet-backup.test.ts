import { constants, generateKeyPairSync, privateDecrypt, randomUUID, sign } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { sealWalletBackup } from "../src/ops/wallet-backup.js";

const approver = generateKeyPairSync("ed25519");
const browser = generateKeyPairSync("rsa", { modulusLength: 3072 });
const recipient = browser.publicKey.export({ type: "spki", format: "der" }).toString("base64");
const pem = approver.publicKey.export({ type: "spki", format: "pem" }).toString();
const dir = await mkdtemp(join(tmpdir(), "papertrade-backup-test-"));
afterAll(() => rm(dir, { recursive: true, force: true }));
const owner = generatePrivateKey(), session = generatePrivateKey();
const source = () => ({ key: owner, sessions: [{ privateKey: session, address: privateKeyToAccount(session).address,
  expiresAtMs: 10000, registeredAtMs: 0, intentId: null }] });

function approval(kind = "bitwarden", time = 100) {
  const payload = Buffer.from(JSON.stringify({ id: randomUUID(), audience: "cassandrina-wallet-signer-v1",
    issuedAt: time, expires: time + 60, operator: "1", operation: { kind, recipient } }));
  return { payload: payload.toString("base64url"), signature: sign(null, payload, approver.privateKey).toString("base64url") };
}

it("seals the owner and each stored session to the approved recipient exactly once", async () => {
  const receipt = approval();
  const result = await sealWalletBackup(receipt, source, dir, pem, 105);
  const rows = JSON.parse(result.bundle) as {wrapped: string}[];
  expect(rows.map(row => privateDecrypt({ key: browser.privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING,
    oaepHash: "sha256" }, Buffer.from(row.wrapped, "base64")).toString("hex"))).toEqual([owner.slice(2), session.slice(2)]);
  await expect(sealWalletBackup(receipt, source, dir, pem, 105)).rejects.toThrow();
});

it("rejects expired, unrelated and forged receipts before touching any private keys", async () => {
  let reads = 0;
  const counted = () => { reads++; return source(); };
  const forged = { ...approval(), signature: approval().signature };
  for (const receipt of [approval("backup"), approval("bitwarden", 30), forged])
    await expect(sealWalletBackup(receipt, counted, dir, pem, 105)).rejects.toThrow();
  expect(reads).toBe(0);
});
