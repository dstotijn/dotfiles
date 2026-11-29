import { CustomEditor, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
  pi.on("session_start", (_event, ctx) => {
    if (!ctx.hasUI) return;
    ctx.ui.setEditorComponent((tui, theme, keybindings) => {
      class TealEditor extends CustomEditor {
        render(width: number): string[] {
          const original = this.borderColor;
          this.borderColor = (text) => ctx.ui.theme.fg("bashMode", text);
          try {
            const lines = super.render(width);
            if (lines[1]?.startsWith(" ")) {
              lines[1] = this.borderColor("❯") + lines[1].slice(1);
            }
            return lines;
          } finally {
            this.borderColor = original;
          }
        }
      }
      return new TealEditor(tui, theme, keybindings, { embedWorkingStatus: true });
    });
  });
}
