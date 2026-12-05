import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { hashTypedData, zeroAddress, type Address, type Hex, type TypedDataDefinition } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";
import { loadConfig } from "../config.js";
import { DEPLOYMENT } from "../protocol/deployment.js";
import { exchangeDomain, INTENT_TYPES } from "../protocol/typedData.js";

// Invoked only by the operator in the owner service. No HTTP or general-purpose signing endpoint.
const address = z.string().regex(/^0x[0-9a-f]{40}$/).transform(a => a as Address);
const fee = z.union([z.literal(0), z.literal(1)]);
const grantSchema = z.object({
  approval: z.uuid(), source: address, fade: address, momentum: address,
  withdrawalFee: fee, fadeFee: fee, momentumFee: fee, gross: z.literal(800),
}).strict();
type Grant = z.infer<typeof grantSchema>;

const requestSchema = z.object({
  approval: z.uuid(), step: z.enum(["withdraw","fade","momentum"]),
  digest: z.string().regex(/^0x[0-9a-f]{64}$/), nonce: z.string().regex(/^[0-9]{1,30}$/),
  deadline: z.string().regex(/^[0-9]{10}$/).optional(),
}).strict();
type Request = z.infer<typeof requestSchema>;
const transferType = [
  {name:"hyperliquidChain",type:"string"}, {name:"destination",type:"string"},
  {name:"sourceDex",type:"string"}, {name:"destinationDex",type:"string"},
  {name:"token",type:"string"}, {name:"amount",type:"string"},
  {name:"fromSubAccount",type:"string"}, {name:"nonce",type:"uint64"},
] as const;

export function approvedData(grant: Grant, req: Request, now: number): TypedDataDefinition {
  if (req.approval !== grant.approval || new Set([grant.source,grant.fade,grant.momentum]).size !== 3)
    throw Error("Funding grant mismatch");
  const nonce = BigInt(req.nonce);
  if (req.step === "withdraw") {
    const deadline = BigInt(req.deadline ?? 0);
    const sec = BigInt(Math.floor(now/1000));
    if (deadline < sec+15n || deadline > sec+310n) throw Error("Withdrawal request expired");
    return {
      domain: exchangeDomain(DEPLOYMENT.chainId,DEPLOYMENT.contracts.exchange),
      types: {WithdrawToCore: INTENT_TYPES.WithdrawToCore}, primaryType:"WithdrawToCore",
      message:{user:grant.source,amount:BigInt(grant.gross-grant.withdrawalFee)*1_000_000n,nonce,deadline},
    };
  }
  if (req.deadline !== undefined || nonce > BigInt(now+2000) || nonce < BigInt(now-240_000))
    throw Error("Transfer request expired");
  const amount = String((grant.gross-grant.withdrawalFee-grant.fadeFee-grant.momentumFee)/2);
  return {
    domain:{name:"HyperliquidSignTransaction",version:"1",chainId:999,verifyingContract:zeroAddress},
    types:{"HyperliquidTransaction:SendAsset":transferType}, primaryType:"HyperliquidTransaction:SendAsset",
    message:{hyperliquidChain:"Mainnet",destination:grant[req.step],sourceDex:"spot",destinationDex:"",
      token:"USDC:0x6d1e7cde53ba9467b783cb7c530ce054",amount,fromSubAccount:"",nonce},
  };
}

async function reserveDigest(dir: string, approval: string, step: string, digest: Hex) {
  await mkdir(dir,{recursive:true,mode:0o700});
  const path = join(dir,approval+"-"+step);
  try { await writeFile(path,digest,{flag:"wx",mode:0o600}); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST" || (await readFile(path,"utf8")) !== digest)
      throw Error("A different request for this funding step has already been reserved");
  }
}

export async function signFunding(grantJson: string, requestJson: string) {
  const grant = grantSchema.parse(JSON.parse(grantJson));
  const req = requestSchema.parse(JSON.parse(requestJson));
  const data = approvedData(grant,req,Date.now());
  const digest = hashTypedData(data);
  if (digest !== req.digest) throw Error("Pending digest differs from the approved transaction");
  const config = loadConfig();
  if (!config.liveTrading) throw Error("Papertrade owner service is in dry-run mode");
  const wallet = privateKeyToAccount(config.walletPrivateKey);
  if (wallet.address.toLowerCase() !== grant.source) throw Error("Configured owner differs from the approved source");
  await reserveDigest(join(config.dataDir,"ffff-funding"), grant.approval, req.step, digest);
  return {digest,signature:await wallet.signTypedData(data)};
}
