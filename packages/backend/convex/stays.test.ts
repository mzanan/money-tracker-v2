import { it, expect } from "vitest";
import { locationOn } from "@money-tracker/shared";
import { api } from "./_generated/api";
import { setup } from "./testing/harness.fixture";
import { hanoi } from "./testing/isolation/stays.fixture";

const bangkok = { city: "Bangkok", countryCode: "TH" };
async function example() {
  const { asBob, t } = await setup();
  const confirm = (day: string, place: typeof hanoi, expectedVersion: number) =>
    asBob.mutation(api.stays.confirm, { day, ...place, expectedVersion });
  const month = (month: string) => asBob.query(api.stays.month, { month });
  const rows = () => t.run((ctx) => ctx.db.query("stays").collect());
  return { confirm, month, rows };
}

it("separates a travel day at a month boundary without storing coordinates or duplicating a stay", async () => {
  const { confirm, month, rows } = await example();
  await confirm("2024-01-30", hanoi, 0);
  await confirm("2024-01-31", { city: "  HÀ   NỘI ", countryCode: "vn" }, 1);
  await confirm("2024-01-31", bangkok, 2);
  const jan = await month("2024-01");
  expect(locationOn("2024-01-29", jan)).toBeNull();
  expect(locationOn("2024-01-30", jan)).toEqual({ kind: "city", ...hanoi });
  expect(locationOn("2024-01-31", jan)).toEqual({ kind: "travel" });
  expect(locationOn("2024-02-01", await month("2024-02"))).toEqual({
    kind: "city",
    ...bangkok,
  });
  expect(await rows()).toHaveLength(2);
});

it("keeps the day separate on return to the origin and rejects stale detections", async () => {
  const { confirm, month, rows } = await example();
  const day = "2024-02-29";
  await Promise.all([confirm(day, hanoi, 0), confirm(day, hanoi, 0)]);
  await confirm(day, bangkok, 1);
  await confirm(day, hanoi, 2);
  await expect(confirm(day, bangkok, 1)).rejects.toThrow("STALE_VERSION");
  await expect(confirm("2024-02-28", bangkok, 3)).rejects.toThrow(
    "OUTDATED_LOCATION",
  );
  expect(locationOn(day, await month("2024-02"))).toEqual({ kind: "travel" });
  expect(locationOn("2024-03-01", await month("2024-03"))).toEqual({
    kind: "city",
    ...hanoi,
  });
  expect(await rows()).toHaveLength(1);
});

it("does not infer travel from two different days or conflate names across countries", async () => {
  const { confirm, month } = await example();
  await confirm("2024-05-01", { city: "Córdoba", countryCode: "AR" }, 0);
  await confirm("2024-05-02", { city: "Córdoba", countryCode: "ES" }, 1);
  const stays = await month("2024-05");
  expect(locationOn("2024-05-01", stays)).toMatchObject({ countryCode: "AR" });
  expect(locationOn("2024-05-02", stays)).toMatchObject({ countryCode: "ES" });
});

it("rejects invalid input and never accepts raw coordinates", async () => {
  const { confirm, month, rows } = await example();
  for (const day of ["2024-02-30", "9999-12-31"])
    await expect(confirm(day, hanoi, 0)).rejects.toThrow();
  for (const place of [
    { ...hanoi, city: "  " },
    { ...hanoi, countryCode: "Vietnam" },
    { ...hanoi, latitude: 1, longitude: 2 },
  ])
    await expect(confirm("2024-01-01", place, 0)).rejects.toThrow();
  await expect(month("2024-13")).rejects.toThrow();
  expect(await rows()).toEqual([]);
});
