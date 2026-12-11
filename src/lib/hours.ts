import opening_hours from "opening_hours";

export type Status = "open" | "closing" | "closed" | "unknown";

const parsed = new Map<string, opening_hours | null>();
const CLOSING_SOON_MS = 60 * 60 * 1000;
const LOOK_AHEAD_MS = 8 * 24 * 60 * 60 * 1000;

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

// Opening hours are written in the cafe's local time, so they're checked against the clock where the cafe is,
// not where the viewer is. The province picks the zone; a cafe with none on file goes by longitude.
const PROVINCE_ZONES: Record<string, string> = {
  BC: "America/Vancouver",
  AB: "America/Edmonton",
  SK: "America/Regina",
  MB: "America/Winnipeg",
  ON: "America/Toronto",
  QC: "America/Toronto",
  NB: "America/Halifax",
  NS: "America/Halifax",
  PE: "America/Halifax",
  NL: "America/St_Johns",
  YT: "America/Whitehorse",
  NT: "America/Yellowknife",
  NU: "America/Iqaluit",
};
export function cafeTimeZone(province: string | null, lng: number) {
  if (province && PROVINCE_ZONES[province]) return PROVINCE_ZONES[province];
  if (lng < -120) return "America/Vancouver";
  if (lng < -102) return "America/Edmonton";
  if (lng < -90) return "America/Winnipeg";
  if (lng < -64) return "America/Toronto";
  return "America/Halifax";
}

// The wall-clock time in a zone, as a Date read in the device's zone (which is how opening_hours reads dates).
// Building a formatter is slow and the map checks thousands of cafes at once, so there's one formatter per zone
// and one answer per zone per moment.
const formatters = new Map<string, Intl.DateTimeFormat>();
const wallClocks = new Map<string, Date>();
function wallClock(now: Date, timeZone: string) {
  const key = `${timeZone}@${now.getTime()}`;
  const cached = wallClocks.get(key);
  if (cached) return cached;
  let fmt = formatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timeZone, fmt);
  }
  const parts = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]));
  const local = new Date(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  if (wallClocks.size > 200) wallClocks.clear();
  wallClocks.set(key, local);
  return local;
}

const time = (d: Date) => d.toLocaleTimeString("en-CA", { hour: "numeric", minute: "2-digit" });

// Working out a status takes a fraction of a millisecond, but the map checks tens of thousands of cafes every
// minute. A status only changes when the cafe opens, closes or nears closing, so each answer is kept until then
// and most checks are a lookup.
const statuses = new Map<string, { from: number; until: number; result: { status: Status; label: string } }>();

export function cafeStatus(
  value: string | null,
  now = new Date(),
  timeZone = "America/Toronto",
): { status: Status; label: string } {
  if (!value) return { status: "unknown", label: "Hours unknown" };
  const key = `${timeZone}|${value}`;
  const t = now.getTime();
  const kept = statuses.get(key);
  if (kept && t >= kept.from && t < kept.until) return kept.result;
  const { result, validMs } = workOutStatus(value, now, timeZone);
  statuses.set(key, { from: t, until: t + validMs, result });
  return result;
}

function workOutStatus(value: string, now: Date, timeZone: string): { result: { status: Status; label: string }; validMs: number } {
  const oh = parse(value);
  if (!oh) return { result: { status: "unknown", label: "Hours unknown" }, validMs: Infinity };
  try {
    const local = wallClock(now, timeZone);
    const open = oh.getState(local);
    // Some hours never change state ("PH off" on its own), and the search for the next change would run forever,
    // so it stops a week out.
    const next = oh.getNextChange(local, new Date(local.getTime() + LOOK_AHEAD_MS));
    const untilNext = next ? next.getTime() - local.getTime() : null;
    if (open) {
      if (untilNext != null && untilNext <= CLOSING_SOON_MS) {
        const mins = Math.max(1, Math.round(untilNext / 60000));
        // The countdown changes every minute.
        return { result: { status: "closing", label: `Closes in ${mins} min` }, validMs: 30_000 };
      }
      return {
        result: { status: "open", label: next ? `Open · closes ${time(next)}` : "Open 24/7" },
        validMs: untilNext != null ? untilNext - CLOSING_SOON_MS : 60 * 60 * 1000,
      };
    }
    return {
      result: { status: "closed", label: next ? `Closed · opens ${time(next)}` : "Closed" },
      validMs: untilNext ?? 60 * 60 * 1000,
    };
  } catch {
    return { result: { status: "unknown", label: "Hours unknown" }, validMs: Infinity };
  }
}

export const STATUS_COLORS: Record<Status, string> = {
  open: "#1F8A4C",
  closing: "#C98A00",
  closed: "#A3A29B",
  unknown: "#CFCEC7",
};
