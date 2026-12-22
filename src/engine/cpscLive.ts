import type { CpscRecallRecord } from '../types';
import { CPSC_RECALLS } from './claimSpec';

export interface LiveCpscResult {
  source: 'live_cpsc_api' | 'offline_verified_cache';
  query: string;
  count: number;
  items: {
    recall_number: string;
    recall_date: string;
    title: string;
    hazard: string;
    remedy: string;
    url: string;
  }[];
  error?: string;
}

/**
 * Live CORS-verified browser client for the U.S. CPSC SaferProducts Recall REST API
 * (https://www.saferproducts.gov/RestWebServices/Recall?format=json), with automatic
 * fallback to our verified real CPSC cache when offline or rate-limited.
 */
export async function queryLiveCpscApi(brand: string, productName: string): Promise<LiveCpscResult> {
  const b = brand.trim();
  const p = productName.trim();
  const params = new URLSearchParams({ format: 'json' });
  if (b) params.set('Manufacturer', b);
  if (p) params.set('ProductName', p);
  const url = `https://www.saferproducts.gov/RestWebServices/Recall?${params.toString()}`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6500);
    const resp = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const raw = (await resp.json()) as Array<Record<string, unknown>>;
    const items = (Array.isArray(raw) ? raw : []).slice(0, 8).map((r) => {
      const hazards = Array.isArray(r.Hazards) ? (r.Hazards as Array<{ Name?: string }>) : [];
      const remedies = Array.isArray(r.Remedies) ? (r.Remedies as Array<{ Name?: string }>) : [];
      return {
        recall_number: String(r.RecallNumber || r.RecallID || ''),
        recall_date: String(r.RecallDate || '').slice(0, 10),
        title: String(r.Title || 'Untitled CPSC Recall'),
        hazard: hazards[0]?.Name || String(r.Description || '').slice(0, 180),
        remedy: remedies[0]?.Name || 'See official CPSC notice for OEM remedy.',
        url: String(r.URL || 'https://www.saferproducts.gov/'),
      };
    });
    return {
      source: 'live_cpsc_api',
      query: `${b || 'Any brand'} / ${p || 'Any appliance'}`,
      count: Array.isArray(raw) ? raw.length : 0,
      items,
    };
  } catch (err) {
    const qLower = `${b} ${p}`.toLowerCase();
    const cached: CpscRecallRecord[] = CPSC_RECALLS.filter((r) => {
      if (!qLower.trim()) return true;
      return (
        r.brand.toLowerCase().includes(b.toLowerCase()) ||
        r.title.toLowerCase().includes(p.toLowerCase()) ||
        r.models.some((m) => m.toLowerCase().includes(p.toLowerCase()))
      );
    });
    return {
      source: 'offline_verified_cache',
      query: `${b || 'Any brand'} / ${p || 'Any appliance'}`,
      count: cached.length,
      items: cached.map((r) => ({
        recall_number: r.recall_number,
        recall_date: r.recall_date,
        title: r.title,
        hazard: r.hazard,
        remedy: r.remedy,
        url: r.url,
      })),
      error: err instanceof Error ? err.message : 'Network fallback',
    };
  }
}
