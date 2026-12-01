import { highlightCode, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text, truncateToWidth } from "@earendil-works/pi-tui";

const previewRows = 8;

class BashInput extends Text {
  streaming = false;
  expanded = false;
  hint = (hidden: number) => `… ${hidden} more command rows`;

  override render(width: number): readonly string[] {
    const lines = super.render(width);
    if (this.expanded || lines.length <= previewRows) return lines;

    const visible = previewRows - 1;
    const hint = truncateToWidth(this.hint(lines.length - visible), width);
    return this.streaming ? [hint, ...lines.slice(-visible)] : [...lines.slice(0, visible), hint];
  }
}

export default function (pi: ExtensionAPI) {
  pi.registerToolRenderer((name, next) => {
    const renderer = next();
    const renderCall = renderer?.renderCall;
    if (name !== "bash" || !renderCall) return renderer;

    return {
      ...renderer,
      renderCall(args, theme, context) {
        const component = renderCall(args, theme, {
          ...context,
          lastComponent: context.lastComponent ?? new BashInput("", 0, 0),
        });
        if (!(component instanceof BashInput) || typeof args?.command !== "string" || !args.command) return component;

        const streaming = context.isPartial && !context.argsComplete && !context.executionStarted;
        component.streaming = streaming;
        component.expanded = !streaming && context.expanded;
        component.hint = (hidden) => theme.fg("muted", streaming
          ? `$ … ${hidden} earlier command rows · streaming`
          : `… ${hidden} more command rows · ${context.keyText("app.tools.expand")} to expand`);

        const prompt = theme.fg("toolTitle", theme.bold("$ "));
        const command = highlightCode(args.command, "bash").join("\n");
        const timeout = args.timeout ? theme.fg("muted", ` (timeout ${args.timeout}s)`) : "";
        component.setText(prompt + command + timeout);
        return component;
      },
    };
  });
}
