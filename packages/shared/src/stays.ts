import { validDay } from "./ledger/posting";

export type City = { city: string; countryCode: string };
export type Stay = City & { startDay: string; travelDay: boolean };

export function normalizeCity(input: City): City {
  const city = input.city.normalize("NFC").trim().replace(/\s+/gu, " ");
  const countryCode = input.countryCode.trim().toUpperCase();
  if (
    !city ||
    city.length > 120 ||
    !/\p{L}/u.test(city) ||
    !/^[A-Z]{2}$/.test(countryCode)
  )
    throw new Error("Invalid city or country");
  return { city, countryCode };
}

export function sameCity(a: City, b: City) {
  return (
    a.countryCode === b.countryCode &&
    a.city.toLowerCase() === b.city.toLowerCase()
  );
}

export function locationOn(day: string, stays: readonly Stay[]) {
  if (!validDay(day)) throw new Error("Invalid date");
  let current: Stay | undefined;
  for (const stay of stays) {
    if (stay.startDay <= day && (!current || current.startDay < stay.startDay))
      current = stay;
  }
  if (!current) return null;
  if (current.travelDay && day === current.startDay)
    return { kind: "travel" as const };
  return {
    kind: "city" as const,
    city: current.city,
    countryCode: current.countryCode,
  };
}
