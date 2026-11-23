// Every AI provider behind one call: complete(provider, {system, messages, json, maxTokens}).
// Families: OpenAI-compatible (OpenAI, Mistral, Groq, DeepSeek, xAI, OpenRouter, Together,
// Fireworks, Perplexity, Cohere, Ollama, LM Studio, any custom gateway), Anthropic,
// Google Gemini, Azure OpenAI and Amazon Bedrock (Converse API).
// Auth: API key, AWS access key id/secret (SigV4), AWS profile, Bedrock API key,
// or OAuth2 client credentials (client id/secret) for corporate gateways.
import { signRequest, profileCredentials } from './sigv4.js';

const OAUTH = [
  { name: 'tokenUrl', label: 'Token URL', placeholder: 'https://login.example.com/oauth2/token', showIf: { auth: 'oauth' }, required: true },
  { name: 'clientId', label: 'Client ID', showIf: { auth: 'oauth' }, required: true },
  { name: 'clientSecret', label: 'Client secret', secret: true, showIf: { auth: 'oauth' }, required: true },
  { name: 'scope', label: 'Scope (optional)', showIf: { auth: 'oauth' } },
  { name: 'audience', label: 'Audience (optional)', showIf: { auth: 'oauth' } }
];
const KEY = { name: 'apiKey', label: 'API key', secret: true, required: true };
const compat = (type, label, baseUrl, defaultModel, models = [], extra = {}) => ({
  type, label, family: 'openai', baseUrl, defaultModel, models,
  fields: [{ ...KEY, required: !extra.keyOptional }, { name: 'baseUrl', label: 'Base URL', placeholder: baseUrl }],
  ...extra
});

export const CATALOGUE = [
  compat('openai', 'OpenAI', 'https://api.openai.com/v1', 'gpt-4.1-mini', ['gpt-5', 'gpt-5-mini', 'gpt-4.1', 'gpt-4.1-mini', 'gpt-4o', 'o4-mini']),
  { type: 'anthropic', label: 'Anthropic', family: 'anthropic', baseUrl: 'https://api.anthropic.com', defaultModel: 'claude-sonnet-4-5', models: ['claude-opus-4-1', 'claude-sonnet-4-5', 'claude-haiku-4-5'], fields: [KEY, { name: 'baseUrl', label: 'Base URL', placeholder: 'https://api.anthropic.com' }] },
  { type: 'gemini', label: 'Google Gemini', family: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', defaultModel: 'gemini-2.5-flash', models: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'], fields: [KEY] },
  {
    type: 'bedrock', label: 'Amazon Bedrock', family: 'bedrock', defaultModel: 'eu.anthropic.claude-sonnet-4-6',
    models: ['us.anthropic.claude-sonnet-4-5-20250929-v1:0', 'eu.anthropic.claude-sonnet-4-6', 'us.anthropic.claude-opus-4-1-20250805-v1:0', 'us.amazon.nova-pro-v1:0', 'eu.amazon.nova-lite-v1:0', 'us.meta.llama3-3-70b-instruct-v1:0', 'mistral.mistral-large-2407-v1:0'],
    fields: [
      { name: 'region', label: 'Region', placeholder: 'us-east-1', required: true },
      { name: 'auth', label: 'Authentication', options: [['keys', 'Access key ID + secret'], ['apikey', 'Bedrock API key'], ['profile', 'AWS profile on this computer'], ['oauth', 'OAuth client ID + secret (gateway)']], default: 'keys' },
      { name: 'accessKeyId', label: 'Access key ID', showIf: { auth: 'keys' }, required: true },
      { name: 'secretAccessKey', label: 'Secret access key', secret: true, showIf: { auth: 'keys' }, required: true },
      { name: 'sessionToken', label: 'Session token (temporary keys only)', secret: true, showIf: { auth: 'keys' } },
      { name: 'bedrockApiKey', label: 'Bedrock API key', secret: true, showIf: { auth: 'apikey' }, required: true },
      { name: 'profile', label: 'Profile name', placeholder: 'default', showIf: { auth: 'profile' } },
      ...OAUTH,
      { name: 'endpoint', label: 'Endpoint (optional: VPC endpoint or gateway)', placeholder: 'https://bedrock-runtime.<region>.amazonaws.com' }
    ]
  },
  {
    type: 'azure', label: 'Azure OpenAI', family: 'azure', defaultModel: '', models: [],
    fields: [
      { name: 'endpoint', label: 'Endpoint', placeholder: 'https://my-resource.openai.azure.com', required: true },
      { name: 'auth', label: 'Authentication', options: [['apikey', 'API key'], ['oauth', 'Entra ID app (client ID + secret)']], default: 'apikey' },
      { ...KEY, showIf: { auth: 'apikey' } },
      { name: 'tenantId', label: 'Tenant ID', showIf: { auth: 'oauth' }, required: true },
      { name: 'clientId', label: 'Client ID', showIf: { auth: 'oauth' }, required: true },
      { name: 'clientSecret', label: 'Client secret', secret: true, showIf: { auth: 'oauth' }, required: true },
      { name: 'apiVersion', label: 'API version', placeholder: '2024-10-21' }
    ],
    modelLabel: 'Deployment name'
  },
  compat('mistral', 'Mistral', 'https://api.mistral.ai/v1', 'mistral-large-latest', ['mistral-large-latest', 'mistral-medium-latest', 'mistral-small-latest']),
  compat('groq', 'Groq', 'https://api.groq.com/openai/v1', 'llama-3.3-70b-versatile', ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b', 'moonshotai/kimi-k2-instruct']),
  compat('deepseek', 'DeepSeek', 'https://api.deepseek.com/v1', 'deepseek-chat', ['deepseek-chat', 'deepseek-reasoner']),
  compat('xai', 'xAI (Grok)', 'https://api.x.ai/v1', 'grok-4', ['grok-4', 'grok-3-mini']),
  compat('openrouter', 'OpenRouter', 'https://openrouter.ai/api/v1', 'anthropic/claude-sonnet-4.5', ['anthropic/claude-sonnet-4.5', 'openai/gpt-5', 'google/gemini-2.5-pro', 'meta-llama/llama-3.3-70b-instruct']),
  compat('together', 'Together AI', 'https://api.together.xyz/v1', 'meta-llama/Llama-3.3-70B-Instruct-Turbo'),
  compat('fireworks', 'Fireworks AI', 'https://api.fireworks.ai/inference/v1', 'accounts/fireworks/models/llama-v3p3-70b-instruct'),
  compat('perplexity', 'Perplexity', 'https://api.perplexity.ai', 'sonar-pro', ['sonar', 'sonar-pro'], { noJsonMode: true }),
  compat('cohere', 'Cohere', 'https://api.cohere.ai/compatibility/v1', 'command-a-03-2025'),
  compat('ollama', 'Ollama (local)', 'http://127.0.0.1:11434/v1', 'llama3.1', [], { keyOptional: true }),
  compat('lmstudio', 'LM Studio (local)', 'http://127.0.0.1:1234/v1', 'local-model', [], { keyOptional: true }),
  {
    type: 'custom', label: 'Custom (OpenAI-compatible)', family: 'openai', defaultModel: '', models: [],
    fields: [
      { name: 'baseUrl', label: 'Base URL', placeholder: 'https://gateway.example.com/v1', required: true },
      { name: 'auth', label: 'Authentication', options: [['apikey', 'API key (Bearer)'], ['oauth', 'OAuth client ID + secret'], ['none', 'None']], default: 'apikey' },
      { ...KEY, showIf: { auth: 'apikey' } },
      ...OAUTH,
      { name: 'headers', label: 'Extra headers (JSON, optional)', placeholder: '{"X-Team":"trading"}' }
    ]
  }
];
export const byType = (t) => CATALOGUE.find((c) => c.type === t);

// ---------- helpers ----------
export class AIError extends Error {
  constructor(msg, status) { super(msg); this.status = status; }
}
async function post(fetchImpl, url, headers, body) {
  const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body), signal: AbortSignal.timeout(120000) });
  const text = await res.text();
  if (!res.ok) {
    let msg = text;
    try { const j = JSON.parse(text); msg = j.error?.message || j.message || j.error || j.Message || text; } catch {}
    throw new AIError(`${res.status} ${typeof msg === 'string' ? msg.slice(0, 400) : JSON.stringify(msg).slice(0, 400)}`, res.status);
  }
  try { return JSON.parse(text); } catch { throw new AIError('Provider returned something that is not JSON: ' + text.slice(0, 200)); }
}

const tokenCache = new Map();
export async function oauthToken({ tokenUrl, clientId, clientSecret, scope, audience }, fetchImpl = fetch) {
  const k = tokenUrl + '|' + clientId + '|' + (scope || '');
  const hit = tokenCache.get(k);
  if (hit && hit.exp > Date.now() + 30000) return hit.token;
  const form = new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret });
  if (scope) form.set('scope', scope);
  if (audience) form.set('audience', audience);
  const res = await fetchImpl(tokenUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', authorization: 'Basic ' + Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString('base64') }, body: form, signal: AbortSignal.timeout(30000) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) throw new AIError(`OAuth token request failed (${res.status}): ${j.error_description || j.error || 'no access_token'}`, res.status);
  tokenCache.set(k, { token: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 });
  return j.access_token;
}

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p.text || '').join('') : '');

// ---------- families ----------
async function openaiFamily(p, req, f) {
  const cat = byType(p.type) || {};
  const base = (p.baseUrl || cat.baseUrl || '').replace(/\/+$/, '');
  if (!base) throw new AIError('Base URL is missing');
  const headers = {};
  const auth = p.auth || (p.apiKey ? 'apikey' : cat.fields?.some((x) => x.name === 'auth') ? 'apikey' : 'apikey');
  if (auth === 'oauth') headers.authorization = 'Bearer ' + await oauthToken(p, f);
  else if (auth !== 'none' && p.apiKey) headers.authorization = 'Bearer ' + p.apiKey;
  if (p.headers) { try { Object.assign(headers, typeof p.headers === 'string' ? JSON.parse(p.headers) : p.headers); } catch { throw new AIError('Extra headers must be JSON'); } }
  if (p.type === 'openrouter') { headers['x-title'] = 'Tradeboard'; }
  const body = { model: p.model || cat.defaultModel, messages: [{ role: 'system', content: req.system }, ...req.messages] };
  if (p.type === 'openai') body.max_completion_tokens = req.maxTokens; else body.max_tokens = req.maxTokens;
  if (req.json && !cat.noJsonMode) body.response_format = { type: 'json_object' };
  let j;
  try { j = await post(f, base + '/chat/completions', headers, body); }
  catch (e) {
    // some compatible servers reject response_format or max_tokens: retry plainly once
    if (e.status === 400 && (body.response_format || body.max_completion_tokens)) {
      delete body.response_format;
      if (body.max_completion_tokens) { body.max_tokens = body.max_completion_tokens; delete body.max_completion_tokens; }
      j = await post(f, base + '/chat/completions', headers, body);
    } else throw e;
  }
  return { text: textOf(j.choices?.[0]?.message?.content), usage: j.usage };
}

async function azure(p, req, f) {
  const base = (p.endpoint || '').replace(/\/+$/, '');
  if (!base || !p.model) throw new AIError('Endpoint and deployment name are required');
  const headers = {};
  if (p.auth === 'oauth') headers.authorization = 'Bearer ' + await oauthToken({ tokenUrl: `https://login.microsoftonline.com/${p.tenantId}/oauth2/v2.0/token`, clientId: p.clientId, clientSecret: p.clientSecret, scope: 'https://cognitiveservices.azure.com/.default' }, f);
  else headers['api-key'] = p.apiKey;
  const url = `${base}/openai/deployments/${encodeURIComponent(p.model)}/chat/completions?api-version=${encodeURIComponent(p.apiVersion || '2024-10-21')}`;
  const body = { messages: [{ role: 'system', content: req.system }, ...req.messages], max_completion_tokens: req.maxTokens };
  if (req.json) body.response_format = { type: 'json_object' };
  const j = await post(f, url, headers, body);
  return { text: textOf(j.choices?.[0]?.message?.content), usage: j.usage };
}

async function anthropic(p, req, f) {
  const base = (p.baseUrl || 'https://api.anthropic.com').replace(/\/+$/, '');
  const msgs = mergeRoles(req.messages);
  if (req.json) msgs.push({ role: 'assistant', content: '{' }); // prefill: forces a JSON object
  let j;
  try {
    j = await post(f, base + '/v1/messages', { 'x-api-key': p.apiKey, 'anthropic-version': '2023-06-01' }, { model: p.model || 'claude-sonnet-4-5', system: req.system, messages: msgs, max_tokens: req.maxTokens });
  } catch (e) {
    if (e.status === 400 && req.json && /prefill|final assistant/i.test(e.message)) return anthropic(p, { ...req, json: false }, f);
    throw e;
  }
  const t = (j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
  return { text: req.json ? '{' + t : t, usage: j.usage };
}

async function gemini(p, req, f) {
  const model = p.model || 'gemini-2.5-flash';
  const url = `${(p.baseUrl || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '')}/models/${encodeURIComponent(model)}:generateContent`;
  const body = {
    systemInstruction: { parts: [{ text: req.system }] },
    contents: mergeRoles(req.messages).map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
    generationConfig: { maxOutputTokens: req.maxTokens, ...(req.json ? { responseMimeType: 'application/json' } : {}) }
  };
  const j = await post(f, url, { 'x-goog-api-key': p.apiKey }, body);
  const t = (j.candidates?.[0]?.content?.parts || []).map((x) => x.text || '').join('');
  if (!t && j.promptFeedback?.blockReason) throw new AIError('Gemini blocked the request: ' + j.promptFeedback.blockReason);
  return { text: t, usage: j.usageMetadata };
}

async function bedrock(p, req, f) {
  let region = p.region;
  let keys = null;
  const auth = p.auth || 'keys';
  if (auth === 'profile') { keys = profileCredentials(p.profile || 'default'); region = region || keys.region; }
  if (!region) throw new AIError('Bedrock: no region (set it on the provider, or AWS_REGION when hosted)');
  if (auth === 'keys') {
    if (!p.accessKeyId || !p.secretAccessKey) throw new AIError('Access key ID and secret access key are required');
    keys = { accessKeyId: p.accessKeyId, secretAccessKey: p.secretAccessKey, sessionToken: p.sessionToken };
  }
  region = region || 'us-east-1';
  const model = p.model;
  if (!model) throw new AIError('Model ID is required (e.g. us.anthropic.claude-sonnet-4-5-20250929-v1:0)');
  const base = (p.endpoint || `https://bedrock-runtime.${region}.amazonaws.com`).replace(/\/+$/, '');
  const url = `${base}/model/${encodeURIComponent(model)}/converse`;
  const body = JSON.stringify({
    system: [{ text: req.system }],
    messages: mergeRoles(req.messages).map((m) => ({ role: m.role, content: [{ text: m.content }] })),
    inferenceConfig: { maxTokens: req.maxTokens }
  });
  let headers = { 'content-type': 'application/json', accept: 'application/json' };
  if (auth === 'apikey') headers.authorization = 'Bearer ' + p.bedrockApiKey;
  else if (auth === 'oauth') headers.authorization = 'Bearer ' + await oauthToken(p, f);
  else headers = signRequest({ method: 'POST', url, headers, body, service: 'bedrock', accessKeyId: keys?.accessKeyId, secretAccessKey: keys?.secretAccessKey, sessionToken: keys?.sessionToken, region });
  const j = await post(f, url, headers, body);
  const t = (j.output?.message?.content || []).map((c) => c.text || '').join('');
  return { text: t, usage: j.usage };
}

// Most APIs want alternating user/assistant turns that start with the user
function mergeRoles(messages) {
  const out = [];
  for (const m of messages) {
    const role = m.role === 'assistant' ? 'assistant' : 'user';
    const content = textOf(m.content);
    if (!content) continue;
    if (out.length && out[out.length - 1].role === role) out[out.length - 1].content += '\n\n' + content;
    else out.push({ role, content });
  }
  if (out[0]?.role === 'assistant') out.unshift({ role: 'user', content: '(conversation start)' });
  return out;
}

export async function complete(provider, { system = '', messages = [], json = false, maxTokens = 2000 } = {}, fetchImpl = fetch) {
  const cat = byType(provider.type);
  if (!cat) throw new AIError('Unknown AI provider type: ' + provider.type);
  const req = { system, messages, json, maxTokens };
  switch (cat.family) {
    case 'openai': return openaiFamily(provider, req, fetchImpl);
    case 'azure': return azure(provider, req, fetchImpl);
    case 'anthropic': return anthropic(provider, req, fetchImpl);
    case 'gemini': return gemini(provider, req, fetchImpl);
    case 'bedrock': return bedrock(provider, req, fetchImpl);
  }
  throw new AIError('Unsupported family ' + cat.family);
}

// Pull a JSON object out of a model answer (code fences, prose around it...)
export function parseJson(text) {
  if (!text) throw new Error('empty answer');
  let t = String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(t); } catch {}
  const start = t.indexOf('{');
  if (start < 0) throw new Error('no JSON object in answer');
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < t.length; i++) {
    const c = t[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return JSON.parse(t.slice(start, i + 1));
  }
  throw new Error('unterminated JSON object in answer');
}
