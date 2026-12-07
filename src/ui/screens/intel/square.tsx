import type { Notebook } from "../../../application/intel/model.ts";
import type { analyzeNotebook } from "../../../application/intel/analysis.ts";
import { useShellPorts } from "../../ports.ts";

type SeatStatus = ReturnType<typeof analyzeNotebook>["seats"][number]["status"];
export const seatStyle = {
  good: {
    text: "text-success",
    disc: "border-success bg-crypt-2 text-success",
    icon: "✓",
    key: "intelGood",
  },
  evil: {
    text: "text-danger",
    disc: "border-danger bg-danger-top text-danger",
    icon: "!",
    key: "intelEvil",
  },
  conflict: {
    text: "text-intel-caution",
    disc: "border-intel-caution bg-crypt-2 text-intel-caution",
    icon: "△",
    key: "intelConflict",
  },
  open: {
    text: "text-muted",
    disc: "border-edge-2 bg-crypt-3 text-muted",
    icon: "○",
    key: "intelOpen",
  },
} satisfies Record<SeatStatus, { text: string; disc: string; icon: string; key: string }>;

export function TownSquare({
  book,
  seats,
  selected,
  onSelect,
}: {
  book: Notebook;
  seats: ReturnType<typeof analyzeNotebook>["seats"];
  selected: number;
  onSelect: (id: number) => void;
}) {
  const {
    strings: { t },
    assets,
  } = useShellPorts();
  const dense = seats.length > 10;
  return (
    <div
      role="group"
      aria-label={t("intelClockwise")}
      className={
        "relative mx-auto w-full max-w-[460px] " +
        (dense
          ? "grid grid-cols-3 gap-1 min-[450px]:block min-[450px]:aspect-square"
          : "aspect-square")
      }
    >
      <div
        aria-hidden="true"
        className={"pointer-events-none absolute inset-0 " + (dense ? "max-[449px]:hidden" : "")}
      >
        <div className="absolute inset-[11%] rounded-full border border-edge-2" />
        <div className="absolute inset-[20%] rounded-full border border-dashed border-edge" />
        <div className="absolute inset-[32%] flex flex-col items-center justify-center gap-1 rounded-full border border-edge-2 bg-crypt-2 text-center outline outline-offset-4 outline-edge">
          <img src={assets.url("favicon.svg")} className="size-9" alt="" />
          <span className="font-role text-sm uppercase sm:text-lg">{t("intelSquare")}</span>
          <small className="font-case text-xs text-muted">
            {t("intelSeats", { count: seats.length })}
          </small>
        </div>
      </div>
      {seats.map(({ status }, i) => {
        const angle = (2 * Math.PI * i) / seats.length - Math.PI / 2;
        const tone = seatStyle[status];
        return (
          <button
            type="button"
            key={i}
            data-intel-seat={i}
            data-verdict={status}
            aria-pressed={i === selected}
            aria-label={t("intelSeatVerdict", {
              seat: i + 1,
              name: book.seats[i]!,
              status: t(tone.key),
            })}
            onClick={() => onSelect(i)}
            style={{ left: 50 + 39 * Math.cos(angle) + "%", top: 50 + 39 * Math.sin(angle) + "%" }}
            className={
              "grid min-h-11 w-14 place-items-center gap-0.5 justify-self-center rounded " +
              (dense
                ? "min-[450px]:absolute min-[450px]:-translate-1/2"
                : "absolute -translate-1/2")
            }
          >
            <span
              className={
                "relative grid size-9 place-items-center rounded-full border font-case text-sm shadow-sm " +
                tone.disc +
                (i === selected ? " outline-2 outline-offset-2 outline-parchment" : "")
              }
            >
              {String(i + 1).padStart(2, "0")}
              {status !== "open" && (
                <span
                  aria-hidden="true"
                  className="absolute -top-2 -right-1 rounded bg-crypt px-0.5 text-xs"
                >
                  {tone.icon}
                </span>
              )}
            </span>
            <span className="max-w-full truncate rounded bg-crypt px-1 text-xs">
              {book.seats[i]}
            </span>
          </button>
        );
      })}
    </div>
  );
}
