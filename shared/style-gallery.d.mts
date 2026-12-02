export function studioStyleFamily(id: string, name: string, type: string, aliases: string): string | undefined
export function organizeStyleOptions<T extends { styleId: string; name: string }>(options: readonly T[], catalog: ReadonlyMap<string, { family?: string; quick: boolean }>, currentId: string | null): { common: T[]; other: T[]; current: T[] }
