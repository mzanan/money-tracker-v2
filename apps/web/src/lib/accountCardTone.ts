const ACCOUNT_CARD_TONES = [
  "account-card-graphite",
  "account-card-forest",
  "account-card-sand",
  "account-card-ocean",
  "account-card-bronze",
  "account-card-plum",
] as const;

export function accountCardTone(index: number): string {
  return ACCOUNT_CARD_TONES[index % ACCOUNT_CARD_TONES.length];
}
