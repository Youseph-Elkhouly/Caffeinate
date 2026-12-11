import { supabase } from "./supabase";

// The routes that spend money (Google Places, Street View, Serper) take a cafe id and look the cafe up here,
// rather than trusting a name or location from the browser. That way they can only ever be asked about real
// cafes, so nobody can run up the bill by sending made-up searches.
export type CafeRow = {
  id: number;
  name: string;
  lat: number;
  lng: number;
  city: string | null;
  address: string | null;
};

export async function cafesByIds(ids: unknown[], max: number): Promise<CafeRow[]> {
  const clean = [...new Set(ids.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))].slice(0, max);
  if (!clean.length) return [];
  const { data } = await supabase.from("cafes").select("id,name,lat,lng,city,address").in("id", clean);
  return (data ?? []) as CafeRow[];
}

export async function cafeById(id: unknown): Promise<CafeRow | null> {
  return (await cafesByIds([id], 1))[0] ?? null;
}
