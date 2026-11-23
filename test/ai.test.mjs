import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signRequest } from '../server/ai/sigv4.js';
import { complete, parseJson, oauthToken, CATALOGUE } from '../server/ai/index.js';

// AWS SigV4 test suite, "get-vanilla"
test('sigv4 matches the AWS reference vector', () => {
  const h = signRequest({ method: 'GET', url: 'https://example.amazonaws.com/', service: 'service', region: 'us-east-1', accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', now: new Date('2015-08-30T12:36:00Z'), contentSha: false });
  assert.equal(h.authorization, 'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31');
});
test('sigv4 "get-vanilla-query-order-key-case"', () => {
  const h = signRequest({ method: 'GET', url: 'https://example.amazonaws.com/?Param2=value2&Param1=value1', service: 'service', region: 'us-east-1', accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', now: new Date('2015-08-30T12:36:00Z'), contentSha: false });
  assert.match(h.authorization, /Signature=b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500$/);
});

function mockFetch(handler) {
  const calls = [];
  const f = async (url, opts = {}) => {
    const call = { url: String(url), method: opts.method || 'GET', headers: Object.fromEntries(Object.entries(opts.headers || {}).map(([k, v]) => [k.toLowerCase(), v])), body: opts.body };
    calls.push(call);
    const [status, json] = await handler(call);
    return new Response(typeof json === 'string' ? json : JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });
  };
  f.calls = calls;
  return f;
}
const req = { system: 'sys', messages: [{ role: 'user', content: 'hi' }], json: true, maxTokens: 50 };

test('OpenAI: bearer key, JSON mode, max_completion_tokens', async () => {
  const f = mockFetch(() => [200, { choices: [{ message: { content: '{"a":1}' } }] }]);
  const r = await complete({ type: 'openai', model: 'gpt-4.1-mini', apiKey: 'sk-1' }, req, f);
  assert.equal(r.text, '{"a":1}');
  const c = f.calls[0];
  assert.equal(c.url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(c.headers.authorization, 'Bearer sk-1');
  const b = JSON.parse(c.body);
  assert.deepEqual(b.response_format, { type: 'json_object' });
  assert.equal(b.max_completion_tokens, 50);
  assert.equal(b.messages[0].role, 'system');
});

test('OpenAI-compatible: retries without JSON mode when the server refuses it', async () => {
  let n = 0;
  const f = mockFetch(() => (n++ === 0 ? [400, { error: { message: 'response_format not supported' } }] : [200, { choices: [{ message: { content: 'ok' } }] }]));
  const r = await complete({ type: 'groq', model: 'm', apiKey: 'k' }, req, f);
  assert.equal(r.text, 'ok');
  assert.equal(f.calls.length, 2);
  assert.equal(JSON.parse(f.calls[1].body).response_format, undefined);
  assert.equal(f.calls[0].url, 'https://api.groq.com/openai/v1/chat/completions');
});

test('Custom gateway with OAuth client credentials: token fetched once and reused', async () => {
  const f = mockFetch((c) => {
    if (c.url.endsWith('/token')) return [200, { access_token: 'tok-9', expires_in: 3600 }];
    return [200, { choices: [{ message: { content: 'ok' } }] }];
  });
  const p = { type: 'custom', model: 'x', baseUrl: 'https://gw.example/v1', auth: 'oauth', tokenUrl: 'https://login.example/token', clientId: 'cid', clientSecret: 'csecret', scope: 'llm' };
  await complete(p, req, f);
  await complete(p, req, f);
  const tokenCalls = f.calls.filter((c) => c.url.endsWith('/token'));
  assert.equal(tokenCalls.length, 1);
  assert.match(String(tokenCalls[0].body), /grant_type=client_credentials/);
  assert.match(String(tokenCalls[0].body), /scope=llm/);
  assert.equal(tokenCalls[0].headers.authorization, 'Basic ' + Buffer.from('cid:csecret').toString('base64'));
  assert.equal(f.calls.at(-1).headers.authorization, 'Bearer tok-9');
});

test('OAuth: a failing token endpoint gives a clear error', async () => {
  const f = mockFetch(() => [401, { error: 'invalid_client', error_description: 'bad secret' }]);
  await assert.rejects(oauthToken({ tokenUrl: 'https://x/t2', clientId: 'a', clientSecret: 'b' }, f), /bad secret/);
});

test('Anthropic: x-api-key, version header, JSON prefill', async () => {
  const f = mockFetch(() => [200, { content: [{ type: 'text', text: '"a":2}' }] }]);
  const r = await complete({ type: 'anthropic', model: 'claude-sonnet-4-5', apiKey: 'ak' }, req, f);
  assert.deepEqual(parseJson(r.text), { a: 2 });
  const c = f.calls[0];
  assert.equal(c.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(c.headers['x-api-key'], 'ak');
  assert.equal(c.headers['anthropic-version'], '2023-06-01');
  const b = JSON.parse(c.body);
  assert.equal(b.system, 'sys');
  assert.deepEqual(b.messages.at(-1), { role: 'assistant', content: '{' });
});

test('Gemini: systemInstruction, roles, JSON mime type', async () => {
  const f = mockFetch(() => [200, { candidates: [{ content: { parts: [{ text: '{"g":1}' }] } }] }]);
  const r = await complete({ type: 'gemini', model: 'gemini-2.5-flash', apiKey: 'gk' }, { ...req, messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }] }, f);
  assert.equal(r.text, '{"g":1}');
  const c = f.calls[0];
  assert.equal(c.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
  assert.equal(c.headers['x-goog-api-key'], 'gk');
  const b = JSON.parse(c.body);
  assert.deepEqual(b.contents.map((x) => x.role), ['user', 'model', 'user']);
  assert.equal(b.generationConfig.responseMimeType, 'application/json');
});

test('Azure OpenAI: deployment URL, api-key header; Entra ID app uses client credentials', async () => {
  const f = mockFetch((c) => (c.url.includes('login.microsoftonline.com') ? [200, { access_token: 'entra', expires_in: 3600 }] : [200, { choices: [{ message: { content: 'ok' } }] }]));
  await complete({ type: 'azure', model: 'my-gpt', endpoint: 'https://res.openai.azure.com/', apiKey: 'az' }, req, f);
  assert.equal(f.calls[0].url, 'https://res.openai.azure.com/openai/deployments/my-gpt/chat/completions?api-version=2024-10-21');
  assert.equal(f.calls[0].headers['api-key'], 'az');
  await complete({ type: 'azure', model: 'my-gpt', endpoint: 'https://res.openai.azure.com', auth: 'oauth', tenantId: 'ten', clientId: 'c', clientSecret: 's' }, req, f);
  assert.match(f.calls[1].url, /login\.microsoftonline\.com\/ten\/oauth2\/v2\.0\/token/);
  assert.match(String(f.calls[1].body), /scope=https%3A%2F%2Fcognitiveservices\.azure\.com%2F\.default/);
  assert.equal(f.calls[2].headers.authorization, 'Bearer entra');
});

test('Bedrock with access key id + secret: SigV4 on the Converse API', async () => {
  const f = mockFetch(() => [200, { output: { message: { content: [{ text: 'hello' }] } } }]);
  const r = await complete({ type: 'bedrock', auth: 'keys', region: 'eu-west-3', model: 'eu.anthropic.claude-sonnet-4-6', accessKeyId: 'AKIA123', secretAccessKey: 'shh', sessionToken: 'sess' }, req, f);
  assert.equal(r.text, 'hello');
  const c = f.calls[0];
  assert.equal(c.url, 'https://bedrock-runtime.eu-west-3.amazonaws.com/model/eu.anthropic.claude-sonnet-4-6/converse');
  assert.match(c.headers.authorization, /^AWS4-HMAC-SHA256 Credential=AKIA123\/\d{8}\/eu-west-3\/bedrock\/aws4_request, SignedHeaders=accept;content-type;host;x-amz-content-sha256;x-amz-date;x-amz-security-token, Signature=[0-9a-f]{64}$/);
  assert.equal(c.headers['x-amz-security-token'], 'sess');
  const b = JSON.parse(c.body);
  assert.deepEqual(b.system, [{ text: 'sys' }]);
  assert.deepEqual(b.messages, [{ role: 'user', content: [{ text: 'hi' }] }]);
});

test('Bedrock with an API key, and with OAuth client id/secret through a gateway', async () => {
  const f = mockFetch((c) => (c.url.endsWith('/oauth/token') ? [200, { access_token: 'gw', expires_in: 600 }] : [200, { output: { message: { content: [{ text: 'ok' }] } } }]));
  await complete({ type: 'bedrock', auth: 'apikey', region: 'us-east-1', model: 'm:0', bedrockApiKey: 'ABSK123' }, req, f);
  assert.equal(f.calls[0].headers.authorization, 'Bearer ABSK123');
  assert.equal(f.calls[0].url, 'https://bedrock-runtime.us-east-1.amazonaws.com/model/m%3A0/converse');
  await complete({ type: 'bedrock', auth: 'oauth', region: 'us-east-1', model: 'm', tokenUrl: 'https://idp.example/oauth/token', clientId: 'id', clientSecret: 'sec', endpoint: 'https://bedrock-gw.example' }, req, f);
  assert.equal(f.calls.at(-1).url, 'https://bedrock-gw.example/model/m/converse');
  assert.equal(f.calls.at(-1).headers.authorization, 'Bearer gw');
});

test('errors carry the provider message', async () => {
  const f = mockFetch(() => [403, { message: 'You don\'t have access to the model' }]);
  await assert.rejects(complete({ type: 'bedrock', auth: 'keys', region: 'us-east-1', model: 'x', accessKeyId: 'a', secretAccessKey: 'b' }, req, f), /403 You don't have access/);
});

test('parseJson finds the object in fenced or chatty answers', () => {
  assert.deepEqual(parseJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJson('Sure! Here it is: {"a":{"b":"}"}} hope it helps'), { a: { b: '}' } });
  assert.throws(() => parseJson('no json'), /no JSON/);
});

test('catalogue: every provider has a type, label, family and fields', () => {
  assert.ok(CATALOGUE.length >= 15);
  for (const c of CATALOGUE) { assert.ok(c.type && c.label && c.family); assert.ok(Array.isArray(c.fields)); }
  const bedrock = CATALOGUE.find((c) => c.type === 'bedrock');
  assert.deepEqual(bedrock.fields.find((f) => f.name === 'auth').options.map((o) => o[0]), ['keys', 'apikey', 'profile', 'oauth']);
});
