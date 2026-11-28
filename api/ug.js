// Serverless version of the import endpoint (Vercel picks up /api/*.js automatically).
import { fetchUG } from '../lib/ug-fetch.js';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const url = new URL(req.url, 'http://localhost').searchParams.get('url');
  try {
    const data = await fetchUG(url);
    res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate=86400');
    res.status(200).json(data);
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
}
