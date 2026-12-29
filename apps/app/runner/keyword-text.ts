export function trimKeyword(text: string): string {
  return text.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
}

export function normalizeKeyword(text: string): string {
  return Array.from(text, letter => letter === 'İ' ? 'i' : letter.toLowerCase()).join('')
    .split(/\p{White_Space}+/u).filter(Boolean).join(' ');
}

export function containsKeyword(text: string, normalizedWords: readonly string[]): boolean {
  const normalized = normalizeKeyword(text);
  return normalizedWords.some(word => word && normalized.includes(word));
}
