import { bold, escapeText } from "./botMarkup.js";
import type { MenuEntry } from "./menuText.types.js";

const MENU_TITLE = "OI parser · reports";
const MENU_ENTRY_LIST: MenuEntry[] = [
  { icon: "📋", name: "Status", description: "— overall state on one screen" },
  { icon: "🕳", name: "Gaps", description: "— coins with missing minutes, last hour" },
  { icon: "⏱", name: "Lag", description: "— coins that have not updated the longest" },
  { icon: "⚠️", name: "Problems", description: "— active problems and recent events" },
];

function buildMenuEntryLine(entry: MenuEntry): string {
  return `${entry.icon} ${bold(entry.name)} ${escapeText(entry.description)}`;
}

function buildMenuText(): string {
  return [bold(MENU_TITLE), "", ...MENU_ENTRY_LIST.map(buildMenuEntryLine)].join("\n");
}

export { buildMenuText };
