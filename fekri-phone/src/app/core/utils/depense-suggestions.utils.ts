import { Depense } from '../models/models';

export interface DepenseSuggestion {
  description: string;
  categorie: string;
  lastMontant: number;
  count: number;
  lastDate: string;
  isPreset?: boolean;
}

const DEFAULT_DESCRIPTIONS: { description: string; categorie: string }[] = [
  { description: 'قهوة / فطور', categorie: 'أخرى' },
  { description: 'كراء المحل', categorie: 'كراء' },
  { description: 'الماء والضوء', categorie: 'فواتير' },
  { description: 'الأنترنت', categorie: 'فواتير' },
  { description: 'نقل / طاكسي', categorie: 'نقل' },
  { description: 'مشتريات المحل', categorie: 'مشتريات' }
];

export class DepenseSuggestionUtils {
  /** Aggregate past expenses by frequency/recency and append starter shop presets. */
  static buildSuggestions(depenses: Partial<Depense>[]): DepenseSuggestion[] {
    const map = new Map<string, DepenseSuggestion>();

    for (const d of depenses || []) {
      const desc = (d.description || '').trim();
      if (!desc) continue;
      const key = desc.toLowerCase();
      const existing = map.get(key);
      if (!existing) {
        map.set(key, {
          description: desc,
          categorie: d.categorie || '',
          lastMontant: Number(d.montant) || 0,
          count: 1,
          lastDate: d.date || ''
        });
      } else {
        existing.count += 1;
        if (!existing.categorie && d.categorie) {
          existing.categorie = d.categorie;
        }
        if ((d.date || '') > existing.lastDate) {
          existing.lastDate = d.date || '';
          existing.lastMontant = Number(d.montant) || existing.lastMontant;
          if (d.categorie) existing.categorie = d.categorie;
        }
      }
    }

    const fromHistory = Array.from(map.values()).sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return b.lastDate.localeCompare(a.lastDate);
    });

    const combined: DepenseSuggestion[] = [...fromHistory];
    for (const preset of DEFAULT_DESCRIPTIONS) {
      const key = preset.description.toLowerCase();
      if (!map.has(key)) {
        combined.push({
          description: preset.description,
          categorie: preset.categorie,
          lastMontant: 0,
          count: 0,
          lastDate: '',
          isPreset: true
        });
      }
    }

    return combined;
  }

  /** Filter ranked expense suggestions by search text. */
  static filterSuggestions(suggestions: DepenseSuggestion[], query: string, limit = 8): DepenseSuggestion[] {
    const q = (query || '').trim().toLowerCase();
    if (!q) {
      return suggestions.slice(0, limit);
    }
    return suggestions
      .filter(s => s.description.toLowerCase().includes(q))
      .slice(0, limit);
  }
}
