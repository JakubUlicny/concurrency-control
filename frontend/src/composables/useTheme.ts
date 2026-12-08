import { computed, ref } from "vue";
import { load, save } from "../lib/storage";

// Auto follows the system setting; Light and Dark stick, remembered in this browser.
// index.html applies the saved choice before the page draws.
export type ThemeMode = "auto" | "light" | "dark";

export const THEME_MODES: ThemeMode[] = ["auto", "light", "dark"];

const media = window.matchMedia("(prefers-color-scheme: dark)");
const systemDark = ref(media.matches);
const stored = load("theme");
const mode = ref<ThemeMode>(THEME_MODES.includes(stored as ThemeMode) ? (stored as ThemeMode) : "auto");
const resolved = computed(() => (mode.value === "dark" || (mode.value === "auto" && systemDark.value) ? "dark" : "light"));

function apply() {
  document.documentElement.dataset.theme = resolved.value;
}

// in Auto, follow the system when it switches (e.g. at sunset)
media.addEventListener("change", () => {
  systemDark.value = media.matches;
  apply();
});

function setMode(value: ThemeMode) {
  mode.value = value;
  save("theme", value);
  apply();
}

export function useTheme() {
  apply();
  return {
    mode,
    resolved,
    setMode,
    next: () => setMode(THEME_MODES[(THEME_MODES.indexOf(mode.value) + 1) % THEME_MODES.length]!),
  };
}
