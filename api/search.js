/* Infinity Prospect — Vercel search endpoint (Tavily)
 * Secrets live only in Vercel Environment Variables.
 * Expected env:
 *   TAVILY_API_KEY
 *   SUPABASE_URL
 *   SUPABASE_PUBLISHABLE_KEY
 */

const MAX_TAVILY_RESULTS = 20;
const MAX_CLIENT_RESULTS = 6;
const MAX_QUERY_CHARS = 390;

const SUPABASE_URL = String(process.env.SUPABASE_URL || '').replace(/\/$/, '');
const SUPABASE_PUBLISHABLE_KEY = String(process.env.SUPABASE_PUBLISHABLE_KEY || '');

function json(res, status, payload) {
  return res.status(status).json(payload);
}

function clean(value, max = 240) {
  return String(value ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function hostOf(rawUrl) {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

function isSocialHost(host) {
  return /(^|\.)instagram\.com$|(^|\.)facebook\.com$|(^|\.)linkedin\.com$|(^|\.)tiktok\.com$|(^|\.)youtube\.com$|(^|\.)x\.com$|(^|\.)twitter\.com$/.test(host);
}

function isDirectoryHost(host) {
  return /(^|\.)google\.[^/]+$|(^|\.)google\.com$|(^|\.)maps\.apple\.com$|(^|\.)yelp\.[^/]+$|(^|\.)tripadvisor\.[^/]+$|(^|\.)foursquare\.com$|(^|\.)instagram\.com$|(^|\.)facebook\.com$|(^|\.)linkedin\.com$|(^|\.)guias\.|(^|\.)telelistas\.|(^|\.)solutudo\.com\.br$|(^|\.)cnpj\.biz$/.test(host);
}

function extractPhone(text) {
  const m = String(text || '').match(/(?:\+?55\s*)?(?:\(?\d{2}\)?\s*)?(?:9\d{4}|\d{4})[-.\s]?\d{4}/);
  return m ? clean(m[0], 40) : '';
}

function extractInstagram(text) {
  const m = String(text || '').match(/https?:\/\/(?:www\.)?instagram\.com\/[A-Za-z0-9_.-]+/i);
  return m ? m[0] : '';
}

function extractAddress(text) {
  const source = String(text || '');
  const m = source.match(/\b(?:Rua|R\.|Avenida|Av\.|Alameda|Travessa|Tv\.|Rodovia|Rod\.|Estrada|Praça|Largo)\s+[^\n.;|]{5,130}/i);
  return m ? clean(m[0], 150) : '';
}

function deriveName(title, url) {
  const t = clean(title, 140)
    .replace(/\s*\|.*$/,'')
    .replace(/\s+[-–—]\s+.*$/,'')
    .replace(/^\d+\s*[-.)]\s*/, '');
  if (t && t.length >= 3) return t;
  const host = hostOf(url);
  return host ? host.split('.')[0].replace(/[-_]+/g, ' ') : 'Empresa encontrada';
}

function tokenize(value) {
  return clean(value, 180)
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g,'')
    .split(/[^a-z0-9]+/)
    .filter(w => w.length >= 3);
}

function imageMatchesCompany(image, companyName) {
  if (!image || !companyName) return false;
  const text = [image.url, image.description, image.title, image.alt].filter(Boolean).join(' ');
  const hay = tokenize(text);
  const wanted = [...new Set(tokenize(companyName))];
  if (!wanted.length) return false;
  const hits = wanted.filter(w => hay.includes(w)).length;
  if (wanted.length <= 2) return hits === wanted.length;
  return hits / wanted.length >= 0.6 || wanted.slice(0,2).every(w => hay.includes(w));
}

function likelyArticle(title, content, url) {
  const text = `${title} ${content}`.toLowerCase();
  const host = hostOf(url);
  if (/^(10|15|20|25|30)\b/.test(clean(title,100))) return true;
  if (/top\s+\d+|melhores|melhor|lista|ranking|not[ií]cias?|blog|artigo|como escolher|o que [eé]|pre[cç]os?/.test(text)) return true;
  return isDirectoryHost(host) && /\/(blog|noticias|article|articles|lista|ranking)\b/i.test(url);
}

function businessScore(result, niche, city) {
  const title = clean(result.title, 180);
  const content = clean(result.content, 360);
  const url = clean(result.url, 500);
  const host = hostOf(url);
  const hay = `${title} ${content} ${url}`.toLowerCase();
  let score = 0;
  if (niche && hay.includes(String(niche).toLowerCase())) score += 3;
  if (city && hay.includes(String(city).toLowerCase())) score += 4;
  if (extractPhone(`${title} ${content}`)) score += 2;
  if (extractAddress(`${title} ${content}`)) score += 2;
  if (/instagram\.com/i.test(content)) score += 1;
  if (!isSocialHost(host) && !isDirectoryHost(host)) score += 2;
  if (likelyArticle(title, content, url)) score -= 5;
  return score;
}

async function validateSupabaseToken(token) {
  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
    return { ok: false, status: 500, message: 'Supabase não configurado no servidor. Adicione SUPABASE_URL e SUPABASE_PUBLISHABLE_KEY na Vercel.' };
  }
  // Timeout curto: uma função serverless presa aqui segura a conexão e atrasa as demais.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: {
        apikey: SUPABASE_PUBLISHABLE_KEY,
        Authorization: `Bearer ${token}`,
      },
      signal: controller.signal,
    });
    if (!r.ok) return { ok: false, status: 401, message: 'Sessão inválida ou expirada.' };
    const user = await r.json();
    return { ok: true, user };
  } catch {
    return { ok: false, status: 502, message: 'Não foi possível validar a sessão agora.' };
  } finally {
    clearTimeout(timeout);
  }
}

async function searchTavily(query, maxResults = MAX_TAVILY_RESULTS, timeoutMs = 25000) {
  const key = String(process.env.TAVILY_API_KEY || '');
  if (!key) return { ok: false, status: 500, message: 'TAVILY_API_KEY não configurada na Vercel.' };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        query,
        search_depth: 'fast',
        topic: 'general',
        max_results: maxResults,
        include_images: true,
        include_image_descriptions: true,
        include_favicon: true,
        include_answer: false,
        include_raw_content: false,
      }),
      signal: controller.signal,
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const message = r.status === 429
        ? 'Limite do Tavily atingido. Tente novamente em alguns instantes.'
        : clean(data?.detail || data?.message || `Tavily respondeu HTTP ${r.status}.`, 220);
      return { ok: false, status: r.status, message };
    }
    return { ok: true, data };
  } catch (e) {
    if (e?.name === 'AbortError') return { ok: false, status: 504, message: 'A busca demorou demais. Tente novamente.' };
    return { ok: false, status: 502, message: 'Não foi possível consultar o Tavily agora.' };
  } finally {
    clearTimeout(timeout);
  }
}

function normalizeResults(payload, niche, city) {
  const raw = Array.isArray(payload?.results) ? payload.results : [];
  const images = Array.isArray(payload?.images) ? payload.images : [];
  const seen = new Set();
  const normalized = [];

  for (const item of raw) {
    const url = clean(item?.url, 600);
    if (!url || !/^https?:\/\//i.test(url)) continue;
    const host = hostOf(url);
    const title = clean(item?.title || '', 160);
    const content = clean(item?.content || item?.snippet || '', 420);
    const name = deriveName(title, url);
    const key = `${name.toLowerCase()}|${host}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const mergedText = `${title}\n${content}`;
    const phone = extractPhone(mergedText);
    const instagram = extractInstagram(mergedText);
    const address = extractAddress(mergedText);
    const social = isSocialHost(host);
    const directory = isDirectoryHost(host);
    if (likelyArticle(title, content, url)) continue;
    const score = businessScore(item, niche, city);
    if (score < 1) continue;

    let site = '';
    let siteType = 'web';
    if (!social && !directory) {
      site = url;
      siteType = 'site';
    } else if (social) {
      siteType = 'social';
    } else {
      siteType = 'directory';
    }

    let matchedImage = null;
    for (const image of images) {
      if (imageMatchesCompany(image, name)) {
        matchedImage = image;
        break;
      }
    }

    const mapsQuery = encodeURIComponent([name, address, city, 'Brasil'].filter(Boolean).join(', '));
    normalized.push({
      name,
      address,
      tel: phone,
      phone,
      instagram,
      site,
      siteType,
      status: 'found',
      nicho: clean(niche, 100),
      cidade: clean(city, 100),
      estado: '',
      maps: mapsQuery ? `https://www.google.com/maps/search/?api=1&query=${mapsQuery}` : '',
      rating: null,
      reviews: null,
      context: content,
      sourceUrl: url,
      sourceTitle: title,
      image: matchedImage?.url || '',
      imageDescription: matchedImage?.description || matchedImage?.title || '',
      favicon: item?.favicon || '',
      relevance: Number(item?.score || 0),
      businessScore: score,
    });
  }

  normalized.sort((a,b) => (b.businessScore + b.relevance) - (a.businessScore + a.relevance));
  return normalized.slice(0, MAX_CLIENT_RESULTS);
}

// Chama uma função do Supabase com o token do próprio usuário (auth.uid() funciona).
async function rpcAsUser(name, args, token) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(args || {}),
      signal: controller.signal,
    });
    const data = await r.json().catch(() => null);
    return { ok: r.ok, data, message: clean(data?.message || '', 200) };
  } catch {
    return { ok: false, data: null, message: 'unavailable' };
  } finally {
    clearTimeout(timeout);
  }
}

const GEOAPIFY_GEOCODE_ENDPOINT = 'https://api.geoapify.com/v1/geocode/search';
const GEOAPIFY_PLACES_ENDPOINT = 'https://api.geoapify.com/v2/places';
const DEFAULT_GEO_CATEGORIES = 'commercial,catering,service,healthcare,leisure,office';

async function fetchJson(url, timeoutMs = 8000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: controller.signal });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

// Geoapify encontra as empresas (lista, endereço, telefone e site quando existirem).
async function findWithGeoapify(cidade, categories) {
  const key = String(process.env.GEOAPIFY_API_KEY || '');
  if (!key) return [];
  const geo = await fetchJson(`${GEOAPIFY_GEOCODE_ENDPOINT}?text=${encodeURIComponent(`${cidade}, Brasil`)}&format=json&apiKey=${encodeURIComponent(key)}`);
  const first = geo?.results?.[0];
  if (!first) return [];
  const cats = clean(categories, 200) || DEFAULT_GEO_CATEGORIES;
  const places = await fetchJson(`${GEOAPIFY_PLACES_ENDPOINT}?categories=${encodeURIComponent(cats)}&filter=circle:${first.lon},${first.lat},6000&limit=30&apiKey=${encodeURIComponent(key)}`);
  const features = Array.isArray(places?.features) ? places.features : [];
  const seen = new Set();
  const companies = [];
  for (const f of features) {
    const p = f.properties || {};
    const name = clean(p.name || '', 140);
    if (!name) continue;
    const raw = p.datasource?.raw || {};
    const phone = clean(p.contact?.phone || raw.phone || raw['contact:phone'] || raw['phone:BR'] || '', 40);
    const website = clean(p.website || raw.website || raw['contact:website'] || '', 300);
    const key2 = `${name.toLowerCase()}|${clean(p.formatted || '', 120).toLowerCase()}`;
    if (seen.has(key2)) continue;
    seen.add(key2);
    companies.push({
      name,
      address: clean(p.formatted || p.address_line2 || '', 200),
      phone,
      website: /^https?:\/\//i.test(website) ? website : '',
      categories: Array.isArray(p.categories) ? p.categories.join(', ') : '',
    });
  }
  return companies;
}

// Tavily complementa cada empresa: imagem e, se faltar, um site.
async function enrichWithTavily(company, cidade) {
  const result = await searchTavily(clean(`${company.name} ${cidade} Brasil`, 200), 3, 12000);
  if (!result.ok) return { image: '', imageDescription: '', site: company.website, sourceUrl: '', sourceTitle: '', favicon: '' };
  const images = Array.isArray(result.data?.images) ? result.data.images : [];
  const matched = images.find((img) => imageMatchesCompany(img, company.name)) || null;
  const hits = Array.isArray(result.data?.results) ? result.data.results : [];
  const best = hits.find((h) => {
    const host = hostOf(h?.url);
    return host && !isSocialHost(host) && !isDirectoryHost(host);
  }) || null;
  return {
    image: matched?.url || '',
    imageDescription: matched?.description || matched?.title || '',
    site: company.website || (best ? clean(best.url, 500) : ''),
    sourceUrl: best ? clean(best.url, 500) : '',
    sourceTitle: best ? clean(best.title, 160) : '',
    favicon: best?.favicon || '',
  };
}

async function buildGeoResults(cidade, nicho, categories) {
  const companies = (await findWithGeoapify(cidade, categories)).slice(0, MAX_CLIENT_RESULTS);
  if (!companies.length) return null;
  const enriched = await Promise.all(companies.map((c) => enrichWithTavily(c, cidade)));
  return companies.map((c, i) => {
    const e = enriched[i];
    const site = e.site;
    const host = hostOf(site);
    const social = isSocialHost(host);
    const siteType = !site ? 'none' : social ? 'social' : isDirectoryHost(host) ? 'directory' : 'site';
    const mapsQuery = encodeURIComponent([c.name, c.address, cidade, 'Brasil'].filter(Boolean).join(', '));
    const phoneDigits = c.phone.replace(/\D/g, '');
    return {
      name: c.name,
      address: c.address,
      tel: c.phone,
      phone: phoneDigits,
      instagram: '',
      site,
      siteType,
      status: 'found',
      nicho: clean(nicho, 100),
      cidade: clean(cidade, 100),
      estado: '',
      maps: `https://www.google.com/maps/search/?api=1&query=${mapsQuery}`,
      rating: null,
      reviews: null,
      context: c.categories,
      sourceUrl: e.sourceUrl,
      sourceTitle: e.sourceTitle,
      image: e.image,
      imageDescription: e.imageDescription,
      favicon: e.favicon,
      relevance: 0,
      businessScore: 0,
      source: 'geoapify',
    };
  });
}


export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method === 'OPTIONS') {
    res.setHeader('Allow', 'POST, OPTIONS');
    return res.status(204).end();
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    return json(res, 405, { ok: false, message: 'Método não permitido.' });
  }

  const auth = String(req.headers.authorization || '');
  const token = auth.match(/^Bearer\s+(.+)$/i)?.[1] || '';
  if (!token) return json(res, 401, { ok: false, message: 'Autenticação necessária.' });

  const authResult = await validateSupabaseToken(token);
  if (!authResult.ok) return json(res, authResult.status, { ok: false, message: authResult.message });

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const nicho = clean(body.nicho, 100);
  const cidade = clean(body.cidade, 100);
  const servico = clean(body.servico, 100);
  const explicitQuery = clean(body.query, MAX_QUERY_CHARS);

  if (!nicho || !cidade) {
    return json(res, 400, { ok: false, message: 'Informe o nicho e a cidade para pesquisar.' });
  }

  // Proteções que antes ficavam só no navegador: limite de ritmo e cota do plano.
  const rate = await rpcAsUser('enforce_api_rate_limit', { p_max_requests: 8, p_window_seconds: 60 }, token);
  if (!rate.ok) return json(res, 503, { ok: false, message: 'Não foi possível validar o uso agora. Tente novamente.' });
  const rateRow = Array.isArray(rate.data) ? rate.data[0] : rate.data;
  if (rateRow && rateRow.allowed === false) {
    res.setHeader('Retry-After', String(rateRow.retry_after_seconds || 60));
    return json(res, 429, { ok: false, message: 'Muitas buscas em pouco tempo. Aguarde um minuto e tente de novo.' });
  }

  const quota = await rpcAsUser('consume_search', {}, token);
  if (!quota.ok) {
    if (String(quota.message).includes('SEARCH_LIMIT')) {
      return json(res, 402, { ok: false, message: 'Você atingiu o limite de buscas do seu plano.' });
    }
    return json(res, 403, { ok: false, message: 'Não foi possível confirmar seu plano para esta busca.' });
  }

  // 1) Geoapify encontra as empresas; 2) Tavily complementa imagem e site.
  // Se a Geoapify não estiver configurada ou não achar nada, usa só a Tavily.
  const categories = clean(body.categories, 200);
  const geoData = await buildGeoResults(cidade, nicho, categories);
  if (geoData && geoData.length) {
    return json(res, 200, { ok: true, data: geoData, meta: { count: geoData.length, source: 'geoapify', authenticatedUser: !!authResult.user?.id } });
  }

  const query = clean(
    explicitQuery || `${nicho} em ${cidade}, Brasil${servico ? ` ${servico}` : ''} empresas endereço telefone site Instagram`,
    MAX_QUERY_CHARS
  );

  const result = await searchTavily(query);
  if (!result.ok) return json(res, result.status, { ok: false, message: result.message });

  const data = normalizeResults(result.data, nicho, cidade);
  return json(res, 200, { ok: true, data, meta: { count: data.length, source: 'tavily', authenticatedUser: !!authResult.user?.id } });
}
