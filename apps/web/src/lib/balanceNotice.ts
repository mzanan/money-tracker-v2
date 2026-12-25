export function balanceNotice(
  connected: boolean,
  confirmedAt: number | null,
  now: number,
) {
  const status = connected ? "Checking for updates." : "Offline.";
  if (confirmedAt === null || now < confirmedAt) return status;
  const minutes = Math.floor((now - confirmedAt) / 60000);
  if (!minutes) return status + " Last updated less than a minute ago.";
  const [value, unit] =
    minutes < 60
      ? [minutes, "minute"]
      : minutes < 1440
        ? [Math.floor(minutes / 60), "hour"]
        : [Math.floor(minutes / 1440), "day"];
  return (
    status + ` Last updated ${value} ${unit}${value === 1 ? "" : "s"} ago.`
  );
}
