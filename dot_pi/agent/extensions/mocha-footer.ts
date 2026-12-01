import { homedir } from "node:os";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

export default function (pi: ExtensionAPI) {
  let enabled = true;
  let refreshPrompt: (() => void) | undefined;

  pi.on("agent_end", () => refreshPrompt?.());

  function setFooter(ctx: ExtensionContext) {
    if (!ctx.hasUI) return;
    if (!enabled) {
      ctx.ui.setFooter(undefined);
      return;
    }

    ctx.ui.setFooter((tui, theme, data) => {
      let directory = "";
      let git = "";
      let revision = 0;
      const refresh = () => {
        const current = ++revision;
        const cwd = ctx.sessionManager.getCwd();
        const modules = ["directory", "git_branch", "git_status"];
        void Promise.all(modules.map((module) =>
          pi.exec("starship", ["module", module, "--path", cwd], { timeout: 1200 })
            .then((result) => result.code === 0 ? result.stdout.trim() : "", () => ""),
        )).then(([nextDirectory, branch, status]) => {
          if (current !== revision) return;
          directory = nextDirectory;
          git = [branch, status].filter(Boolean).join(" ");
          tui.requestRender();
        });
      };
      refreshPrompt = refresh;
      const unsubscribe = data.onBranchChange(refresh);
      refresh();
      return {
      dispose() {
        revision++;
        if (refreshPrompt === refresh) refreshPrompt = undefined;
        unsubscribe();
      },
      invalidate() {},
      render(width) {
        const cwd = ctx.sessionManager.getCwd();
        const home = homedir();
        const path = cwd === home || cwd.startsWith(`${home}/`) ? `~${cwd.slice(home.length)}` : cwd;
        const model = ctx.model;
        const modelId = model?.id ?? "no model";
        const modelLabel = theme.fg("thinkingMedium", `󰚩 ${modelId}`);
        const level = pi.getThinkingLevel();
        const thinkingColors = {
          off: "thinkingOff", minimal: "thinkingMinimal", low: "thinkingLow", medium: "thinkingMedium",
          high: "thinkingHigh", xhigh: "thinkingXhigh", max: "thinkingMax",
        } as const;
        const thinking = level === "off" ? "" : theme.fg(thinkingColors[level], `󰧑 ${level}`);
        const percent = ctx.getContextUsage()?.percent;
        const context = percent == null ? "" : theme.fg(percent >= 85 ? "error" : percent >= 65 ? "warning" : "success",
          `󰍛 ${Math.round(percent)}%`);
        const branch = data.getGitBranch();
        const branchLabel = git ? `  ${git}` : branch ? theme.fg("muted", `   ${branch}`) : "";
        const fastStatus = data.getExtensionStatuses().get("fast-mode");
        const fast = fastStatus ? theme.fg("warning", fastStatus) : "";
        let right = [fast, modelLabel, thinking, context].filter(Boolean).join("  ");
        if (visibleWidth(right) >= width) right = [fast, modelLabel, context].filter(Boolean).join("  ");
        if (visibleWidth(right) >= width) right = [fast, modelLabel].filter(Boolean).join("  ");
        if (visibleWidth(right) > width) right = fast || theme.fg("thinkingMedium", modelId);
        const leftWidth = width - visibleWidth(right) - 2;
        const folder = theme.fg("bashMode", "󰉋 ") + (directory || theme.fg("bashMode", path));
        const left = leftWidth <= 0 ? "" : visibleWidth(folder + branchLabel) <= leftWidth
          ? folder + branchLabel
          : truncateToWidth(folder, leftWidth);
        const gap = " ".repeat(Math.max(0, width - visibleWidth(left) - visibleWidth(right)));
        return [truncateToWidth(left + gap + right, width)];
      },
      };
    });
  }

  pi.on("session_start", (_event, ctx) => setFooter(ctx));
  pi.registerCommand("mocha-footer", {
    description: "Toggle the Mocha footer",
    handler: async (_args, ctx) => {
      enabled = !enabled;
      setFooter(ctx);
    },
  });
}
