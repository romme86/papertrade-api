import { signFunding } from "./ffff-owner.js";

// Both arguments contain public plan data. Stdout is piped privately to the FFFF signature inbox.
try {
  const [grant, request] = process.argv.slice(2);
  if (!grant || !request) throw Error("Approved plan and public step required");
  process.stdout.write(JSON.stringify(await signFunding(grant,request)));
} catch {
  process.stderr.write("Owner signing stopped. Check the grant, request freshness, and previous reservation.\n");
  process.exitCode = 1;
}
