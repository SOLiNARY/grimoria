import type { ReactNode } from "react";
import { cx } from "./classes.ts";

export interface CardRole {
  name: string;
  teamLabel: string;
  ability: string;
}

export interface RoleCardProps {
  role: CardRole;
  image: string;
  mode?: "revealed" | "compact";
  orientation?: "stack" | "row";
  reminders?: string[];
  footer?: ReactNode;
  /** A control the row layout shows under the ability, such as the tips button. */
  action?: ReactNode;
  className?: string;
}

export function RoleCard({
  role,
  image,
  mode = "revealed",
  orientation = "stack",
  reminders = [],
  footer,
  action,
  className,
}: RoleCardProps) {
  const compact = mode === "compact";
  if (compact && orientation === "row") {
    return (
      <article
        className={cx(
          "grid grid-cols-[56px_minmax(0,1fr)] items-start gap-3 border border-edge bg-crypt p-3",
          className,
        )}
        data-role-card={mode}
      >
        <img className="size-14 rounded-full bg-label object-contain p-1.5" src={image} alt="" />
        <div className="min-w-0">
          <span className="text-[10px] uppercase tracking-[.08em] text-brass">
            {role.teamLabel}
          </span>
          <div className="flex items-start justify-between gap-2">
            <h3 className="m-0 font-role text-base leading-tight text-player-role-text">
              {role.name}
            </h3>
            {action}
          </div>
          <p className="mt-1 text-[14px] leading-relaxed text-text">{role.ability}</p>
        </div>
      </article>
    );
  }
  return (
    <article
      className={cx(
        "overflow-hidden rounded-md border border-edge-2 bg-crypt-2",
        compact ? "" : "shadow-deep",
        className,
      )}
      data-role-card={mode}
    >
      <div
        className={cx(
          "grid place-items-center border-b border-edge bg-crypt-3",
          compact ? "p-3" : "p-6",
        )}
      >
        <img
          className={compact ? "size-16 object-contain" : "size-40 object-contain"}
          src={image}
          alt=""
        />
      </div>
      <div className={cx("grid gap-2", compact ? "p-3" : "p-4")}>
        <span className="text-[10px] uppercase tracking-[.08em] text-brass">{role.teamLabel}</span>
        <h3
          className={cx(
            "m-0 font-role leading-tight text-player-role-text",
            compact ? "text-[18px]" : "text-[28px]",
          )}
        >
          {role.name}
        </h3>
        <p
          className={cx(
            "m-0 text-text",
            compact ? "text-xs leading-relaxed" : "text-[12px] leading-relaxed",
          )}
        >
          {role.ability}
        </p>
        {reminders.length ? (
          <div className="mt-1 rounded-sm border border-amber-dim bg-amber-dim/40 px-2 py-1.5 text-[10px] leading-relaxed text-accent-text">
            {reminders.map((reminder) => (
              <p key={reminder} className="m-0">
                {reminder}
              </p>
            ))}
          </div>
        ) : null}
      </div>
      {footer}
    </article>
  );
}
