// Host-only quick reference. Opening this sheet does not touch table drafts,
// routing, or the engine. The role's printed text stays separate from hints.
import { useEffect, useLayoutEffect, useState } from "react";
import type { NightStep, Role } from "../../../core/model/types.ts";
import { Dialog } from "../../components/dialog.tsx";
import { useShellPorts } from "../../ports.ts";
import { loadReference } from "../reference/data.ts";

const TARGET_KEYS: Readonly<Record<string, string>> = {
  none: "referenceNoTarget",
  "one-any": "referenceAnyPlayer",
  "one-other": "referenceOneOther",
  two: "referenceTwoPlayers",
  po: "referenceOneOrNobody",
};

export function TableRuleButton({ role, step }: { role: Role; step?: NightStep }) {
  const ports = useShellPorts();
  const t = ports.strings.t;
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState<{ roleId: string; url: string } | null>(null);

  // The table also listens for Escape. Claim it before document listeners
  // while this layer is open so it cannot close the step or player sheet.
  useLayoutEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    // The source revision is canonical; only the displayed ability is localized.
    loadReference(ports.assets.url("assets/data/reference.json"))
      .then((data) => {
        const entry = data.roles[role.id];
        if (active && entry) setSource({ roleId: role.id, url: entry.url });
      })
      .catch(() => {
        // The printed role text and the full local reference are still usable.
      });
    return () => {
      active = false;
    };
  }, [open, role.id, ports.assets]);

  const when =
    role.firstNight != null && role.otherNight == null
      ? "referenceWakesFirst"
      : role.firstNight == null && role.otherNight != null
        ? "referenceWakesOther"
        : role.firstNight != null && role.otherNight != null
          ? "referenceEachNight"
          : null;
  const target =
    step?.targetMode === "po" && step.minTargets === 3 && step.maxTargets === 3
      ? "referenceThreePlayers"
      : step?.targetMode && Object.hasOwn(TARGET_KEYS, step.targetMode)
        ? TARGET_KEYS[step.targetMode]
        : null;
  const sourceUrl = source?.roleId === role.id ? source.url : null;

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title={role.name}
      description={t("referenceQuick")}
      closeLabel={t("close")}
      mobileSheet
      trigger={
        <button
          className="btn pointer-events-auto min-h-11 shrink-0"
          type="button"
          data-act="table-rule"
        >
          {t("referenceInPlay")}
        </button>
      }
    >
      <div data-table-rule-sheet className="grid gap-3">
        <p className="m-0 text-sm leading-relaxed">{role.ability}</p>
        {when || target ? (
          <dl className="m-0 grid gap-1 text-sm text-muted">
            {when ? (
              <div className="flex flex-wrap gap-x-2">
                <dt>{t("night")}:</dt>
                <dd className="m-0">{t(when)}</dd>
              </div>
            ) : null}
            {target ? (
              <div className="flex flex-wrap gap-x-2">
                <dt>{t("referenceTarget")}:</dt>
                <dd className="m-0">{t(target)}</dd>
              </div>
            ) : null}
          </dl>
        ) : null}
        <div className="flex flex-wrap gap-x-4">
          <a
            className="inline-flex min-h-11 items-center underline"
            href={ports.router.path(`reference/${role.id}`)}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t("referenceNav")}
          </a>
          {sourceUrl ? (
            <a
              className="inline-flex min-h-11 items-center underline"
              href={sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t("referenceSources")}
            </a>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}
