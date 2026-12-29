import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";
const crons = cronJobs();
crons.hourly(
  "Reconcile changed months",
  { minuteUTC: 0 },
  internal.model.reconcile.incremental,
  {},
);
crons.weekly(
  "Reconcile all months",
  { dayOfWeek: "sunday", hourUTC: 1, minuteUTC: 30 },
  internal.model.reconcile.weekly,
  {},
);
crons.daily(
  "Refresh market quotes",
  { hourUTC: 1, minuteUTC: 0 },
  internal.model.rates.refresh,
  {},
);
export default crons;
