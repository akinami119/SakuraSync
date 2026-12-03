import { expect, it } from "vitest";
import { aiInstall, aiStatus, aiStop, verifyCard, verifyTitle } from "./nimbus/ai";

/**
 * Opt-in end-to-end smoke test for the local AI sidecar: downloads llama.cpp
 * + SmolVLM2-2.2B (≈2.5 GB) and runs one text and one vision verification
 * against the real llama-server process. Run with NIMBUS_AI_SMOKE=1.
 * NIMBUS_AI_CARD points at a JPEG/PNG used for the vision check.
 */
const RUN = process.env.NIMBUS_AI_SMOKE === "1";

it.skipIf(!RUN)("installs the sidecar and verifies text and vision", async () => {
  await aiInstall();
  const deadline = Date.now() + 900_000;
  let status = await aiStatus();
  while (status.state !== "ready" && status.state !== "error" && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    status = await aiStatus();
    if (status.download) console.log(`[ai-smoke] ${status.download.file}: ${Math.round(status.download.done / 1e6)}/${Math.round(status.download.total / 1e6)} MB`);
  }
  console.log(`[ai-smoke] state=${status.state} installed=${Math.round(status.installedBytes / 1e6)} MB ram=${status.ramMB} MB`);
  expect(status.state).toBe("ready");

  const verdict = await verifyTitle("Бродяга | ©");
  console.log("[ai-smoke] text verdict:", JSON.stringify(verdict));
  expect(verdict.action === "ok" || verdict.action === "fix").toBe(true);

  const card = process.env.NIMBUS_AI_CARD;
  if (card) {
    const base64 = Buffer.from(await (await import("node:fs/promises")).readFile(card)).toString("base64");
    const vision = await verifyCard(`data:image/jpeg;base64,${base64}`);
    console.log("[ai-smoke] vision verdict:", JSON.stringify(vision));
    expect(vision.readable).toBe(true);
  }
  await aiStop();
}, 1_200_000);
