// Serverless version of the import endpoint (Vercel picks up /api/*.js automatically).
import { fetchUG, searchUG } from '../lib/ug-fetch.js';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const params = new URL(req.url, 'http://localhost').searchParams;
  try {
    // ?q=song name searches Ultimate Guitar; ?url= fetches one tab
    const data = params.has('q') ? await searchUG(params.get('q'), params.get('page')) : await fetchUG(params.get('url'));
    res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate=86400');
    res.status(200).json(data);
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
}
