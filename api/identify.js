// Identifica un control remoto a partir de una foto usando Gemini (gratis) comparando con las fotos de nuestro catálogo.
export const config = { api: { bodyParser: { sizeLimit: '4mb' } }, maxDuration: 60 };

const ALLOWED = /^https:\/\/(controles-torres[\w-]*\.vercel\.app|controles\.torreselectronica\.com\.ar)$/;
const FBASE = 'https://csinqzuxvefixwmbpqru.supabase.co/storage/v1/object/public/articulos-fotos/809f7b39-8f43-4f15-b6d7-349df69b6390/';
const cache = new Map();
import sharp from 'sharp';

async function foto(name, host) {
  if (cache.has(name)) return cache.get(name);
  const url = name.startsWith('/ecr/') ? 'https://' + host + name : FBASE + name;
  const r = await fetch(url);
  if (!r.ok) return null;
  const buf = Buffer.from(await r.arrayBuffer());
  const ext = name.split('.').pop().toLowerCase();
  const v = { data: buf.toString('base64'), mime: ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg' };
  cache.set(name, v);
  return v;
}

async function gemini(key, parts, low, think) {
  const models = (process.env.GEMINI_MODEL || 'gemini-2.5-flash,gemini-flash-lite-latest,gemini-flash-latest').split(',');
  let last = '';
  for (const model of models) {
    try {
      const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 25000);
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model.trim() + ':generateContent', {
        method: 'POST', signal: ctl.signal,
        headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts }], generationConfig: Object.assign({ responseMimeType: 'application/json', temperature: 0.1 }, model.includes('2.5') ? { thinkingConfig: { thinkingBudget: think || 0 } } : {}, low ? { mediaResolution: 'MEDIA_RESOLUTION_LOW' } : {}) })
      });
      clearTimeout(tm);
      const j = await r.json();
      if (!r.ok) { last += model + ':' + (j?.error?.status || r.status) + ' | '; continue; }
      const text = (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
      const m = text.match(/\{[\s\S]*\}/);
      if (m) return JSON.parse(m[0]);
    } catch (e) { last += model + ':timeout | '; }
  }
  throw new Error(last || 'sin respuesta');
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  const origin = req.headers.origin || '';
  if (origin && !ALLOWED.test(origin)) return res.status(403).json({ error: 'origin' });
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(503).json({ error: 'sin_clave' });

  const { image, catalog, fotos } = req.body || {};
  if (typeof image !== 'string' || image.length > 3_500_000) return res.status(400).json({ error: 'imagen' });
  const data = image.replace(/^data:image\/\w+;base64,/, '');
  const cat = typeof catalog === 'string' ? catalog.slice(0, 40000) : '';
  const fmap = (fotos && typeof fotos === 'object') ? fotos : {};
  const cliente = { inline_data: { mime_type: 'image/jpeg', data } };

  const T = [Date.now()];
  try {
    // Paso 1: qué es y qué dice
    const p1 = await gemini(key, [cliente, { text:
`Mirá la foto de este control remoto. Respondé SOLO JSON:
{"tipo":"aire|tv|porton|otro","marca":"marca impresa o reconocible (vacío si no se ve)","modelo":"código/modelo impreso (vacío si no se ve)","forma":"descripción detallada: color del cuerpo, forma, pantalla LCD sí/no, orden de los bloques de botones de arriba hacia abajo, botones de apps (Netflix, YouTube, Prime, Google Play, etc.), color de botones especiales","box":[ymin,xmin,ymax,xmax]}\nbox = recuadro del control remoto en la foto, en escala 0-1000.
tipo: aire = aire acondicionado (suelen ser blancos con pantalla LCD); tv = televisor o decodificador; porton = llavero chico de portón/alarma.` }]);

    T.push(Date.now());
    let crop = cliente;
    try {
      const b = p1.box;
      if (Array.isArray(b) && b.length === 4) {
        const buf = Buffer.from(data, 'base64'); const img = sharp(buf).rotate(); const m = await img.metadata();
        const W = m.width, H = m.height; const pad = 0.04;
        let y0 = Math.max(0, b[0] / 1000 - pad) * H, x0 = Math.max(0, b[1] / 1000 - pad) * W, y1 = Math.min(1, b[2] / 1000 + pad) * H, x1 = Math.min(1, b[3] / 1000 + pad) * W;
        if (x1 - x0 > 20 && y1 - y0 > 20) {
          const out = await sharp(buf).rotate().extract({ left: Math.round(x0), top: Math.round(y0), width: Math.round(x1 - x0), height: Math.round(y1 - y0) }).resize({ height: 900, withoutEnlargement: false }).jpeg({ quality: 85 }).toBuffer();
          crop = { inline_data: { mime_type: 'image/jpeg', data: out.toString('base64') } };
        }
      }
    } catch (e) {}
    const tipo = ['aire', 'tv', 'porton'].includes(p1.tipo) ? p1.tipo : null;
    if (!tipo) return res.status(200).json({ tipo: 'otro', marca: p1.marca || '', modelo: p1.modelo || '', codigos: [], seguro: false,
      explicacion: 'No pudimos reconocer el control en la foto. Probá con otra foto de frente y con buena luz, o escribinos por WhatsApp.' });

    // Paso 2: comparar con nuestras fotos de ese tipo
    const pref = tipo === 'aire' ? /^AR/ : tipo === 'tv' ? /^L\d/ : /^[A-Z][a-z]/;
    const cands = Object.entries(fmap).filter(([c, f]) => pref.test(c) && (/^[\w-]+\.(jpg|jpeg|png|webp)$/i.test(String(f)) || /^\/ecr\/AR\d+\.jpg$/.test(String(f))));
    const marcas = {}; cat.split('\n').forEach(l => { const i = l.indexOf(':'); if (i > 0) marcas[l.slice(0, i).trim()] = l.slice(i + 1).toUpperCase(); });
    const mk = String(p1.marca || '').toUpperCase().trim();
    let pool = cands;
    if (mk.length >= 2) { const f = cands.filter(([c]) => (marcas[c] || '').includes(mk)); if (f.length) pool = f; }
    const seen = new Set(); const uniq = pool.filter(([c, f]) => !seen.has(f) && seen.add(f)).slice(0, 80);
    const imgs = await Promise.all(uniq.map(async ([c, f]) => [c, await foto(f, req.headers.host)]));
    T.push(Date.now());
    const parts = [ { text: 'FOTO DEL CLIENTE (recortada al control):' }, crop,
      { text: `Datos leídos: marca "${p1.marca || ''}", modelo "${p1.modelo || ''}", ${p1.forma || ''}.
A continuación van las fotos de los controles que vendemos, cada una precedida por su código.` } ];
    for (const [c, im] of imgs) if (im) parts.push({ text: 'Código ' + c + ':' }, { inline_data: { mime_type: im.mime, data: im.data } });
    parts.push({ text:
`Además, esta lista dice qué marcas sirve cada código (código: marcas):
${cat}

Compará con cuidado, uno por uno: forma y color del cuerpo, cantidad y ubicación de botones de apps (Netflix, YouTube, Prime, etc.), forma del pad de navegación (redondo/cuadrado), si los números están arriba o abajo, botones de colores. Elegí hasta 3 códigos de NUESTRAS fotos que sean el MISMO control que el del cliente o uno equivalente: compará forma del cuerpo, pantalla, disposición y color de los botones, y logotipos. Si se leyó la marca, priorizá los códigos que la listan. Ordená del más parecido al menos.
Respondé SOLO JSON: {"codigos":["..."],"seguro":true|false,"explicacion":"una frase corta para el cliente, en castellano rioplatense"}
"seguro" true SOLO si uno es visualmente idéntico (misma forma de cuerpo y misma botonera). Si es de la misma familia o tiene funciones parecidas pero distinta forma, "seguro" false y en la explicación decí que es compatible pero no idéntico y que nos mande la foto por WhatsApp para confirmar. Nunca digas "reemplazo exacto" si no es idéntico.` });
    const p2 = await gemini(key, parts, uniq.length > 40, 4096);
    return res.status(200).json({ tipo, marca: p1.marca || '', modelo: p1.modelo || '', codigos: p2.codigos || [], seguro: !!p2.seguro, explicacion: p2.explicacion || '', t: T.concat(Date.now()).map((x, i, a) => i ? x - a[i - 1] : 0).slice(1), n: uniq.length });
  } catch (e) {
    return res.status(502).json({ error: 'api', detail: String(e.message || e).slice(0, 300) });
  }
}
