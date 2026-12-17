/**
 * Asks each real panel with made-up keys, to see that the address and the form of the request are right.
 * Nothing can be sent: the keys are not real, and the number 09000000000 belongs to no operator.
 * Run by hand: npm run probe-panels. The answers go to docs/panels.md.
 */
import { createPanels, panelIds, type PanelId } from "../src/panels/index.ts";

const MADE_UP: Partial<Record<PanelId, Record<string, string>>> = {
  melipayamak: { username: "probe-user", password: "probe-password" },
  smsir: { apiKey: "ProbeKey1234567890" },
  kavenegar: { apiKey: "50726F62654B6579" },
  ippanel: { apiKey: "probe-api-key-123456", sender: "+983000505" },
  ghasedak: { apiKey: "probe-api-key-123456" },
  maxsms: { apiKey: "probe-api-key-123456", sender: "10001" },
};

let last = "";
const recording: typeof fetch = async (url, init) => {
  const response = await fetch(url, init);
  const text = await response.clone().text();
  last = `HTTP ${response.status}: ${text.replace(/\s+/g, " ").slice(0, 220)}`;
  return response;
};
const panels = createPanels(recording);

for (const id of panelIds.filter((id) => id !== "fake")) {
  const codes = MADE_UP[id]!;
  last = "(no answer)";
  const check = await panels[id].check(codes);
  console.log(`## ${id}\n- check → ${JSON.stringify(check)}\n  - raw: ${last}`);
  last = "(no answer)";
  const sent = await panels[id].send(codes, { to: "09000000000", pattern: "100000", values: { code: "12345" }, order: ["code"] });
  console.log(`- send → ${JSON.stringify(sent)}\n  - raw: ${last}\n`);
}
