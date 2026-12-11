import opening_hours from "opening_hours";

export type Status = "open" | "closing" | "closed" | "unknown";

const parsed = new Map<string, opening_hours | null>();
const CLOSING_SOON_MS = 60 * 60 * 1000;

function parse(value: string) {
  if (!parsed.has(value)) {
    try {
      parsed.set(
        value,
        new opening_hours(value, {
          lat: 43.65,
          lon: -79.38,
          address: { country_code: "ca", state: "Ontario" },
        } as never),
      );
    } catch {
      parsed.set(value, null);
    }
  }
  return parsed.get(value)!;
}

const time = (d: Date) =>
  d.toLocaleTimeString("en-CA", { hour: "numeric", minute: "2-digit", timeZone: "America/Toronto" });

export function cafeStatus(value: string | null, now = new Date()): { status: Status; label: string } {
  const oh = value ? parse(value) : null;
  if (!oh) return { status: "unknown", label: "Hours unknown" };
  try {
    const open = oh.getState(now);
    const next = oh.getNextChange(now);
    if (open) {
      if (next && next.getTime() - now.getTime() <= CLOSING_SOON_MS) {
        const mins = Math.max(1, Math.round((next.getTime() - now.getTime()) / 60000));
        return { status: "closing", label: `Closes in ${mins} min` };
      }
      return { status: "open", label: next ? `Open · closes ${time(next)}` : "Open 24/7" };
    }
    return { status: "closed", label: next ? `Closed · opens ${time(next)}` : "Closed" };
  } catch {
    return { status: "unknown", label: "Hours unknown" };
  }
}

export const STATUS_COLORS: Record<Status, string> = {
  open: "#1F8A4C",
  closing: "#C98A00",
  closed: "#A3A29B",
  unknown: "#CFCEC7",
};
