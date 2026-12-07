import { t } from "../ui/i18n/strings.ts";
import { roleById } from "../infrastructure/catalog/role-catalog.ts";
import type { NightStep } from "../core/model/types.ts";

export interface Guide {
  host: string | undefined;
  player: string;
  grimoire: string;
  publicLine: string;
  check: string;
  roleCheck: boolean;
}

// Missing keys fall back to `t()`'s own default, so a role without a dedicated
// guide still shows the generic instruction set instead of a raw key.
function key(id: string | null | undefined, part: string, fallback: string): string {
  const found = t("guide." + id + "." + part);
  return found.startsWith("guide.") ? t(fallback) : found;
}

// A check is role-specific only when the role declares its own
// `guide.<id>.check`; the shared fallback is generic guidance.
function lookup(
  id: string | null | undefined,
  part: string,
  fallback: string,
): { text: string; specific: boolean } {
  const found = t("guide." + id + "." + part);
  return found.startsWith("guide.")
    ? { text: t(fallback), specific: false }
    : { text: found, specific: true };
}

export function guideFor(step: NightStep): Guide {
  if (step.bmr || step.sv) {
    const fallback = step.sv ? "guide.sv" : "guide.bmr";
    const role = step.roleId ? roleById(step.roleId) : null;
    if (step.kind === "system") {
      const id = step.system || "";
      return {
        host: key(id, "host", fallback + ".host"),
        player: t("guide.player"),
        grimoire: key(id, "grimoire", fallback + ".grimoire"),
        publicLine: t("guide.public"),
        check: key(id, "check", fallback + ".check"),
        roleCheck: false,
      };
    }
    if (step.roleId === "lunatic") {
      // The first night only shows the Minions and the bluffs; later nights
      // run the Demon's attack and report the Lunatic's choice.
      const first = step.noteKey === "note.bmr.lunaticFirst";
      return {
        host: t(first ? "guide.lunaticFirst.host" : "guide.lunatic.host"),
        player: t("guide.player"),
        grimoire: t("guide.lunatic.grimoire"),
        publicLine: t("guide.public"),
        check: t(first ? "guide.lunaticFirst.check" : "guide.lunatic.check"),
        roleCheck: true,
      };
    }
    return {
      host: role ? role.ability : t(fallback + ".host"),
      player: t("guide.player"),
      grimoire: t(fallback + ".grimoire"),
      publicLine: t("guide.public"),
      check: t(fallback + ".check"),
      roleCheck: false,
    };
  }
  const id = step.kind === "system" ? step.system : step.roleId;
  const check =
    step.kind === "system"
      ? { text: t("guide.confirm"), specific: false }
      : lookup(id, "check", "guide.generic.check");
  return {
    host: key(id, "host", "guide.generic.host"),
    player: t("guide.player"),
    grimoire: key(id, "grimoire", "guide.generic.grimoire"),
    publicLine: t("guide.public"),
    check: check.text,
    roleCheck: check.specific,
  };
}
