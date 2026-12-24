export function pluralRu(
  n: number,
  forms: readonly [one: string, few: string, many: string],
): string {
  const abs = Math.abs(Math.trunc(n));
  const mod100 = abs % 100;
  const mod10 = abs % 10;
  if (mod100 >= 11 && mod100 <= 14) return forms[2];
  if (mod10 === 1) return forms[0];
  if (mod10 >= 2 && mod10 <= 4) return forms[1];
  return forms[2];
}

export function formatTypingLabel(
  names: readonly string[],
  isDirect: boolean,
): string {
  if (isDirect) return 'печатает…';
  if (names.length === 0) return 'печатает…';
  if (names.length === 1) return `${names[0]} печатает…`;
  if (names.length === 2) return `${names[0]} и ${names[1]} печатают…`;
  return `${names.length} ${pluralRu(names.length, ['участник', 'участника', 'участников'])} печатают…`;
}
