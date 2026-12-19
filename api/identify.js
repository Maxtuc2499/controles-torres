// Identifica un control remoto a partir de una foto usando Claude (visión).
// Requiere la variable de entorno ANTHROPIC_API_KEY en Vercel.
export const config = { api: { bodyParser: { sizeLimit: '3mb' } } };

const ALLOWED = /^https:\/\/(controles-torres[\w-]*\.vercel\.app|controles\.torreselectronica\.com\.ar)$/;

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  const origin = req.headers.origin || '';
  if (origin && !ALLOWED.test(origin)) return res.status(403).json({ error: 'origin' });
  const gkey = process.env.GEMINI_API_KEY;
  const key = process.env.ANTHROPIC_API_KEY;
  if (!gkey && !key) return res.status(503).json({ error: 'sin_clave' });

  const { image, catalog } = req.body || {};
  if (typeof image !== 'string' || image.length > 2_800_000) return res.status(400).json({ error: 'imagen' });
  const data = image.replace(/^data:image\/\w+;base64,/, '');
  const cat = typeof catalog === 'string' ? catalog.slice(0, 40000) : '';

  const prompt = `Sos vendedor experto en controles remotos de reemplazo en Argentina.
Mirá la foto del control remoto del cliente. Identificá:
- tipo: "aire" (aire acondicionado), "tv" (televisor, decodificador), "porton" (portón/alarma, llaveros chicos) u "otro"
- marca: la marca impresa en el control (si no se lee, deducila por el diseño si estás bastante seguro; si no, vacío)
- modelo: cualquier código o modelo impreso en el control (ej. "RG57A6", "BN59-01199F", "YKR-H/102E"), o vacío
Después elegí del CATÁLOGO hasta 4 códigos que le sirvan, priorizando los que listan esa marca. Para TV, los códigos son de la forma L###; para aire, AR###; para portón, el nombre del producto.
CATÁLOGO (código: marcas compatibles):
${cat}
IMPORTANTE: si la foto no es de un control remoto, tipo "otro" y codigos vacío. Si no se lee la marca ni el modelo, poné "seguro":false y en la explicación pedile que saque otra foto donde se vea la marca (suele estar arriba o atrás del control) o que nos escriba por WhatsApp. No inventes marcas.
Respondé SOLO un JSON, sin texto alrededor:
{"tipo":"aire|tv|porton|otro","marca":"","modelo":"","codigos":["..."],"seguro":true,"explicacion":"una frase corta para el cliente, en castellano rioplatense"}`;

  try {
    let text = '';
    if (gkey) {
      const models = (process.env.GEMINI_MODEL || 'gemini-flash-latest,gemini-2.5-flash,gemini-flash-lite-latest').split(',');
      let last = '';
      for (const model of models) {
        try {
          const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 25000);
          const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model.trim() + ':generateContent', {
            method: 'POST', signal: ctl.signal,
            headers: { 'x-goog-api-key': gkey, 'content-type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts: [ { inline_data: { mime_type: 'image/jpeg', data } }, { text: prompt } ] }],
              generationConfig: { responseMimeType: 'application/json', temperature: 0.2 }
            })
          });
          clearTimeout(tm);
          const j = await r.json();
          if (!r.ok) { last += model + ':' + (j?.error?.status || r.status) + ' ' + String(j?.error?.message || '').slice(0,120) + ' | '; continue; }
          text = (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
          if (text) break;
        } catch (e) { last += model + ':timeout | '; }
      }
      if (!text) return res.status(502).json({ error: 'api', detail: last });
    } else {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({
          model: process.env.CLAUDE_MODEL || 'claude-sonnet-5-5',
          max_tokens: 400,
          messages: [{ role: 'user', content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } },
            { type: 'text', text: prompt }
          ] }]
        })
      });
      const j = await r.json();
      if (!r.ok) return res.status(502).json({ error: 'api', detail: j?.error?.type || r.status });
      text = (j.content || []).map(c => c.text || '').join('');
    }
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) return res.status(502).json({ error: 'formato' });
    return res.status(200).json(JSON.parse(m[0]));
  } catch (e) {
    return res.status(500).json({ error: 'fallo' });
  }
}
