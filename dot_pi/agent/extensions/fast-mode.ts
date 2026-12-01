import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const modelId = "gpt-6.2-sol";
const statusKey = "fast-mode";

function supportsFastMode(model: ExtensionContext["model"]) {
  return model?.provider === "openai-codex" && model.id === modelId;
}

export default function (pi: ExtensionAPI) {
  let enabled = false;

  function setFastMode(ctx: ExtensionContext, next: boolean) {
    enabled = next;
    ctx.ui.setStatus(statusKey, enabled ? "Fast" : undefined);
    ctx.ui.notify(enabled ? "Fast mode on (2× usage)." : "Fast mode off.", "info");
  }

  pi.registerCommand("fast", {
    description: "Toggle Fast mode for GPT-6.2 Sol (2× usage)",
    handler: async (_args, ctx) => {
      if (!supportsFastMode(ctx.model)) {
        ctx.ui.notify("Fast mode is only configured for openai-codex/gpt-6.2-sol.", "warning");
        return;
      }
      setFastMode(ctx, !enabled);
    },
  });

  pi.on("model_select", ({ model }, ctx) => {
    if (enabled && !supportsFastMode(model)) setFastMode(ctx, false);
  });

  pi.on("before_provider_request", ({ payload }, ctx) => {
    if (!enabled || !supportsFastMode(ctx.model)) return;
    if (payload && typeof payload === "object" && "model" in payload && payload.model === modelId) {
      return { ...payload, service_tier: "priority" };
    }
  });
}
