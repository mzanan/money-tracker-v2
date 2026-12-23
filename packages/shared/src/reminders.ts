import { validDay } from "./ledger/posting";

export function nextReminderDue(schedule: {
  dueOn: string;
  anchorDay: number;
  frequency: "WEEKLY" | "MONTHLY" | "YEARLY" | "CUSTOM_MONTHS";
  intervalMonths: number | null;
}) {
  const { dueOn, frequency, intervalMonths, anchorDay } = schedule;
  if (
    !validDay(dueOn) ||
    !Number.isInteger(anchorDay) ||
    anchorDay < 1 ||
    anchorDay > 31
  )
    throw new Error("Invalid schedule");
  const date = new Date(dueOn);
  if (frequency === "WEEKLY") {
    date.setUTCDate(date.getUTCDate() + 7);
  } else {
    const months =
      frequency === "YEARLY"
        ? 12
        : frequency === "MONTHLY"
          ? 1
          : intervalMonths;
    if (!months || !Number.isInteger(months) || months < 1 || months > 120)
      throw new Error("Invalid interval");
    date.setUTCMonth(date.getUTCMonth() + months + 1, 0);
    date.setUTCDate(Math.min(anchorDay, date.getUTCDate()));
  }
  const next = date.toISOString().slice(0, 10);
  if (!validDay(next) || next <= dueOn)
    throw new Error("Invalid next due date");
  return next;
}
