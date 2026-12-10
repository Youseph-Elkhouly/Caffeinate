// Resolves any public TikTok link (including vm.tiktok.com short links) to a video id via TikTok's official oEmbed.
export async function GET(request: Request) {
  const url = new URL(request.url).searchParams.get("url");
  if (!url || !/tiktok\.com/.test(url)) return Response.json({ id: null }, { status: 400 });

  const res = await fetch(`https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`);
  if (!res.ok) return Response.json({ id: null }, { status: 404 });
  const data = await res.json();
  return Response.json({ id: data.embed_product_id ?? null, title: data.title ?? null });
}
