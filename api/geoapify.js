/* Infinity Prospect — proxy seguro para a Geoapify.
 * A chave fica só na Vercel (GEOAPIFY_API_KEY) e nunca vai para o navegador.
 * Só usuários logados podem usar o proxy.
 */

const GEOAPIFY_GEOCODE_ENDPOINT = 'https://api.geoapify.com/v1/geocode/search';
const GEOAPIFY_PLACES_ENDPOINT = 'https://api.geoapify.com/v2/places';
const SUPABASE_URL = String(process.env.SUPABASE_URL || '').replace(/\/$/, '');
const SUPABASE_PUBLISHABLE_KEY = String(process.env.SUPABASE_PUBLISHABLE_KEY || '');

function clean(value, max = 200) {
  return String(value ?? '').replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

async function userIsLoggedIn(token) {
  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY || !token) return false;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    return r.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, message: 'Método não permitido.' });

  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!(await userIsLoggedIn(token))) {
    return res.status(401).json({ ok: false, message: 'Sessão inválida ou expirada.' });
  }

  const key = String(process.env.GEOAPIFY_API_KEY || '');
  if (!key) return res.status(503).json({ ok: false, message: 'Geoapify não configurada no servidor.' });

  const body = req.body || {};
  let url;
  if (body.kind === 'geocode') {
    const text = clean(body.text, 120);
    if (!text) return res.status(400).json({ ok: false, message: 'Informe a cidade.' });
    url = `${GEOAPIFY_GEOCODE_ENDPOINT}?text=${encodeURIComponent(text)}&format=json&apiKey=${encodeURIComponent(key)}`;
  } else if (body.kind === 'places') {
    const categories = clean(body.categories, 200);
    const lon = Number(body.lon);
    const lat = Number(body.lat);
    if (!categories || !Number.isFinite(lon) || !Number.isFinite(lat)) {
      return res.status(400).json({ ok: false, message: 'Parâmetros de busca inválidos.' });
    }
    const limit = Math.min(Math.max(Number(body.limit) || 50, 1), 100);
    url = `${GEOAPIFY_PLACES_ENDPOINT}?categories=${encodeURIComponent(categories)}&filter=circle:${lon},${lat},6000&limit=${limit}&apiKey=${encodeURIComponent(key)}`;
  } else {
    return res.status(400).json({ ok: false, message: 'Tipo de consulta inválido.' });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const r = await fetch(url, { signal: controller.signal });
    const data = await r.json().catch(() => null);
    return res.status(r.ok ? 200 : r.status).json(data || { ok: false, message: 'Resposta inválida da Geoapify.' });
  } catch {
    return res.status(502).json({ ok: false, message: 'Não foi possível consultar a Geoapify agora.' });
  } finally {
    clearTimeout(timeout);
  }
}
