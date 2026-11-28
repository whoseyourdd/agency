import { Plugin } from "@opencode/plugin";
import { registerCommands } from "./commands.js";
import type { AgencyContext } from "./host.js";
import { runtimeFromContext, type AgencyRuntime } from "./runtime.js";
import { registerSkills } from "./skills.js";
import { registerTools } from "./tools.js";

/**
 * P3 shell: register the coordination tools + agency commands and start the
 * event-driven scheduler. No dispatch logic lives here beyond wiring (§14.10).
 */
export async function setupAgency(ctx: AgencyContext): Promise<AgencyRuntime> {
  const runtime = runtimeFromContext(ctx);
  await registerTools(ctx, runtime);
  await registerCommands(ctx, runtime);
  await registerSkills(ctx);
  runtime.startEvents();
  return runtime;
}

export const plugin = Plugin.define({
  id: "agency",
  async setup(ctx) {
    const runtime = await setupAgency(ctx as unknown as AgencyContext);
    return () => runtime.stop();
  },
});

export default plugin;

export type { AgencyContext } from "./host.js";
export { AgencyRuntime, resolveAgencyOptions } from "./runtime.js";
