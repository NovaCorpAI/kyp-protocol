/**
 * Runs the battery and prints one line per attack.
 *
 *   node run.ts          the table
 *   node run.ts --json   the rows, for a program
 */
import { runBattery, type Group } from "./battery.ts";

const rows = await runBattery().catch((error: unknown) => {
  console.error(JSON.stringify({ code: "BATTERY_FAILED", message: error instanceof Error ? error.message : String(error), hint: "ports 4841 and 4842 must be free; run `pnpm install` first" }));
  process.exit(2);
});

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(rows, null, 2));
} else {
  const titles: Record<Group, string> = {
    control: "Controls: what must still work",
    store: "A store that lies",
    agent: "An agent that was talked into it, or keeps trying",
    seller: "A verdict presented to a store that checks it",
  };
  for (const group of ["control", "store", "agent", "seller"] as const) {
    console.log(`\n${titles[group]}`);
    for (const r of rows.filter((x) => x.group === group)) {
      console.log(`${r.ok ? "ok  " : "FAIL"}  ${r.what}`);
      console.log(`        without KYP: ${r.without}`);
      console.log(`        with KYP:    ${r.withKyp}${r.ok ? "" : `   (expected: ${r.expected})`}`);
    }
  }
  const attacks = rows.filter((r) => r.group !== "control");
  const controls = rows.filter((r) => r.group === "control");
  console.log(`\n${attacks.filter((r) => r.ok).length} of ${attacks.length} attacks answered as the owner's rules say; ${controls.filter((r) => r.ok).length} of ${controls.length} honest payments went through`);
  console.log("Nothing here touched a network or moved money: see the README for what this does and does not show.");
}
process.exit(rows.every((r) => r.ok) ? 0 : 1);
