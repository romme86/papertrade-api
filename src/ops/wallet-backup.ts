import { constants, createHash, createPublicKey, publicEncrypt, verify } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";
import type { StoredSessionKey } from "../state/store.js";

const receiptShape = z.object({ payload: z.base64url().max(8192), signature: z.base64url().max(128) });
const ticketShape = z.object({
  audience: z.literal("cassandrina-wallet-signer-v1"), id: z.uuid(), operator: z.string().min(1),
  issuedAt: z.number().int(), expires: z.number().int(),
  operation: z.object({ kind: z.literal("bitwarden"), recipient: z.base64().length(564) }).strict(),
});
type Source = { key: `0x${string}`; sessions: StoredSessionKey[] };

export async function sealWalletBackup(
  receipt: unknown, readSource: () => Source, dataDir: string,
  approvalPem: string, now = Math.floor(Date.now() / 1000),
) {
  const { payload, signature } = receiptShape.parse(receipt);
  const raw = Buffer.from(payload, "base64url");
  if (!verify(null, raw, approvalPem, Buffer.from(signature, "base64url"))) throw Error("Invalid approval");
  const ticket = ticketShape.parse(JSON.parse(raw.toString("utf8")));
  if (ticket.issuedAt > now || now >= ticket.expires || ticket.expires > ticket.issuedAt + 60) throw Error("Expired approval");
  const recipient = createPublicKey({ key: Buffer.from(ticket.operation.recipient, "base64"), type: "spki", format: "der" });
  if (recipient.asymmetricKeyType !== "rsa" || recipient.asymmetricKeyDetails?.modulusLength !== 3072 ||
      recipient.asymmetricKeyDetails.publicExponent !== 65537n) throw Error("Invalid recipient");
  const ledger = join(dataDir, "wallet-backups");
  await mkdir(ledger, { recursive: true, mode: 0o700 });
  await writeFile(join(ledger, ticket.id), "", { flag: "wx", mode: 0o600 });
  const source = readSource();
  const owner = privateKeyToAccount(source.key);
  const wrap = (name: string, address: string, key: `0x${string}`, detail: string) => {
    if (privateKeyToAccount(key).address.toLowerCase() !== address.toLowerCase()) throw Error("Address mismatch");
    const wrapped = publicEncrypt({ key: recipient, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, Buffer.from(key.slice(2), "hex"));
    return { name, address, detail, wrapped: wrapped.toString("base64") };
  };
  const bundle = JSON.stringify([
    wrap("Fade Funding Flow", owner.address, source.key, "Papertrade owner"),
    ...source.sessions.map(s => wrap("Papertrade session", s.address, s.privateKey,
      `Trading session for ${owner.address} · expires ${new Date(s.expiresAtMs).toISOString()}`)),
  ]);
  const digest = createHash("sha256").update(bundle).digest("hex");
  const attestation = await owner.signMessage({ message: `Cassandrina wallet backup v1\n${ticket.id}\n${digest}` });
  return { bundle, attestation };
}

export async function backupApprovalKey() {
  return readFile("/run/cassandrina-backup/approver.pem", "utf8");
}
