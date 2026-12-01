import { highlightCode, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";

export default function (pi: ExtensionAPI) {
  pi.registerToolRenderer((name, next) => {
    const renderer = next();
    const renderCall = renderer?.renderCall;
    if (name !== "bash" || !renderCall) return renderer;

    return {
      ...renderer,
      renderCall(args, theme, context) {
        const component = renderCall(args, theme, context);
        if (!(component instanceof Text) || typeof args?.command !== "string" || !args.command) return component;

        const prompt = theme.fg("toolTitle", theme.bold("$ "));
        const command = highlightCode(args.command, "bash").join("\n");
        const timeout = args.timeout ? theme.fg("muted", ` (timeout ${args.timeout}s)`) : "";
        component.setText(prompt + command + timeout);
        return component;
      },
    };
  });
}
