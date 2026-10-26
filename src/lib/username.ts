import { prisma } from './prisma.js';

export const USERNAME_REGEX = /^[a-zA-Z0-9._]{3,30}$/;

export function normalizeUsername(raw: string) {
  return raw.trim().toLowerCase();
}

export function usernameError(raw: string | undefined | null) {
  if (!raw || !raw.trim()) return 'Username is required.';
  const value = normalizeUsername(raw);
  if (!USERNAME_REGEX.test(value)) {
    return 'Use 3–30 letters, numbers, periods, or underscores.';
  }
  if (value.startsWith('.') || value.endsWith('.') || value.includes('..')) {
    return 'Username cannot start, end, or repeat with a period.';
  }
  return null;
}

export async function isUsernameTaken(username: string, excludeUserId?: string) {
  const existing = await prisma.user.findUnique({
    where: { username: normalizeUsername(username) },
    select: { id: true },
  });
  if (!existing) return false;
  if (excludeUserId && existing.id === excludeUserId) return false;
  return true;
}

export async function suggestUsernames(base: string, excludeUserId?: string) {
  const cleaned = normalizeUsername(base).replace(/[^a-z0-9._]/g, '').slice(0, 18) || 'user';
  const candidates = [
    `${cleaned}${Math.floor(10 + Math.random() * 89)}`,
    `${cleaned}_${Math.floor(10 + Math.random() * 89)}`,
    `${cleaned}.city`,
    `city.${cleaned}`.slice(0, 30),
    `${cleaned}_link`,
    `${cleaned}${Date.now().toString().slice(-4)}`,
  ];
  const unique = [...new Set(candidates)].filter((value) => USERNAME_REGEX.test(value));
  const suggestions: string[] = [];
  for (const candidate of unique) {
    if (!(await isUsernameTaken(candidate, excludeUserId))) {
      suggestions.push(candidate);
    }
    if (suggestions.length >= 3) break;
  }
  return suggestions;
}
