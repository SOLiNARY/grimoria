// The role advice card: the main tip, then the rest. A player opens it from a
// role row on the sheet; the sheet itself stays the reading surface.
import { useEffect, useState } from "react";
import { useShellPorts } from "../../ports.ts";
import { Dialog } from "../../components/dialog.tsx";
import type { Role } from "../../../core/model/types.ts";
import { loadTips, tipsFile, type RoleTips, type TipItem } from "./data.ts";

/** The tips shown before the "show all" control appears. */
const PREVIEW = 3;

export interface TipsDialogProps {
  role: Role;
  open: boolean;
  onOpenChange(open: boolean): void;
}

export function TipsDialog({ role, open, onOpenChange }: TipsDialogProps) {
  const ports = useShellPorts();
  const t = ports.strings.t;
  const lang = ports.locale.current();
  const [dataset, setDataset] = useState<Record<string, RoleTips> | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    const url = ports.assets.url("assets/data/" + tipsFile(lang));
    loadTips(url)
      .then((next) => {
        if (alive) setDataset(next.roles);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [open, ports, lang, attempt]);

  const tips = dataset?.[role.id];
  const title = t("sheetTipsTitle", { role: role.name });
  const shown = tips ? tips.play.slice(0, PREVIEW) : [];
  const rest = tips ? tips.play.length - shown.length : 0;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      trigger={<span hidden />}
      title={title}
      closeLabel={t("close")}
    >
      {tips ? (
        <div className="grid gap-4" data-tips-dialog={role.id}>
          <p className="m-0 border-l-2 border-amber pl-3 text-[14px] leading-[1.6] text-text">
            {tips.main}
          </p>
          <div className="max-h-[38dvh] overflow-y-auto overscroll-contain pr-1">
            {shown.length ? (
              <ul className="m-0 grid list-none gap-2.5 p-0">
                {(expanded ? tips.play : shown).map((item, index) => (
                  <Tip key={index} item={item} />
                ))}
              </ul>
            ) : null}
            {rest > 0 ? (
              <button
                type="button"
                className="mt-2 min-h-11 justify-self-start text-[12px] font-medium text-accent-text underline underline-offset-4"
                aria-expanded={expanded}
                onClick={() => setExpanded((value) => !value)}
              >
                {expanded ? t("sheetTipsLess") : t("sheetTipsMore", { count: rest })}
              </button>
            ) : null}
            {tips.bluff.length ? (
              <section className="mt-3 border-t border-edge pt-3">
                <h3 className="m-0 text-[12px] font-semibold uppercase tracking-[.08em] text-muted">
                  {t("sheetTipsBluff", { count: tips.bluff.length })}
                </h3>
                <ul className="m-0 mt-2 grid list-none gap-2.5 p-0">
                  {tips.bluff
                    .slice(0, expanded ? tips.bluff.length : PREVIEW)
                    .map((item, index) => (
                      <Tip key={index} item={item} />
                    ))}
                </ul>
              </section>
            ) : null}
          </div>
          <p className="m-0 text-[11px] leading-[1.5] text-muted">{t("sheetTipsSource")}</p>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 text-sm" role="status">
          {failed ? t("referenceLoadFailed") : t("screenLoading")}
          {failed ? (
            <button
              type="button"
              className="btn"
              onClick={() => {
                setFailed(false);
                setAttempt((value) => value + 1);
              }}
            >
              {t("retry")}
            </button>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}

function Tip({ item }: { item: TipItem }) {
  return (
    <li className="text-[13px] leading-[1.6] text-text">
      <span className="select-none text-muted">· </span>
      {item.text}
      {item.subs?.length ? (
        <ul className="m-0 mt-1 grid list-none gap-1 pl-4 text-[12px] leading-[1.55] text-muted">
          {item.subs.map((sub, index) => (
            <li key={index}>{sub}</li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}
