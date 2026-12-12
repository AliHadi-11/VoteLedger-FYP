import romanUrdu from './roman-urdu.json';

export type Language = 'en' | 'ur' | 'roman';
const roman: Record<string, string> = romanUrdu;

export function savedLanguage(value: string | null): Language {
  return value === 'ur' || value === 'roman' ? value : 'en';
}

export function translate(language: Language, english: string, urdu: string): string {
  if (language === 'ur') return urdu;
  if (language === 'roman') return roman[english] ?? english;
  return english;
}
