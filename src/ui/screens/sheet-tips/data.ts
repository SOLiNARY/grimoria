// The shipped advice for one character, read on demand. The file is separate
// from the rule reference so the sheet does not download advice it never opens.
export interface TipItem {
  text: string;
  subs?: string[];
}

export interface RoleTips {
  main: string;
  play: TipItem[];
  bluff: TipItem[];
}

export interface TipsDataset {
  roles: Record<string, RoleTips>;
}

const cache = new Map<string, Promise<TipsDataset>>();

export function loadTips(url: string): Promise<TipsDataset> {
  const cached = cache.get(url);
  if (cached) return cached;
  const request = fetch(url)
    .then((response) => {
      if (!response.ok) throw new Error(`Tips data: ${response.status}`);
      return response.json() as Promise<TipsDataset>;
    })
    .catch((error: unknown) => {
      cache.delete(url);
      throw error;
    });
  cache.set(url, request);
  return request;
}

/** The advice to load for a locale: only Russian is translated. */
export function tipsFile(lang: string): string {
  return lang === "ru" ? "tips.ru.json" : "tips.json";
}
