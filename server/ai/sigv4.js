// AWS Signature Version 4 (no SDK needed). Used for Amazon Bedrock with an
// access key id + secret access key (+ optional session token).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const hmac = (k, s) => crypto.createHmac('sha256', k).update(s, 'utf8').digest();
const sha = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

// RFC 3986 encoding as AWS wants it
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

export function signRequest({ method, url, headers = {}, body = '', service, region, accessKeyId, secretAccessKey, sessionToken, now = new Date(), contentSha = true }) {
  const u = new URL(url);
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = amzDate.slice(0, 8);
  const h = { ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()])) };
  h.host = u.host;
  h['x-amz-date'] = amzDate;
  const payloadHash = sha(body);
  if (contentSha) h['x-amz-content-sha256'] = payloadHash;
  if (sessionToken) h['x-amz-security-token'] = sessionToken;
  const names = Object.keys(h).sort();
  // Non-S3 services: each path segment is encoded again (the URL path is already encoded once)
  const canonicalPath = u.pathname.split('/').map((seg) => enc(seg)).join('/') || '/';
  const query = [...u.searchParams.entries()].map(([k, v]) => [enc(k), enc(v)]).sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('&');
  const canonical = [method.toUpperCase(), canonicalPath, query, names.map((n) => `${n}:${h[n]}`).join('\n') + '\n', names.join(';'), payloadHash].join('\n');
  const scope = `${date}/${region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha(canonical)].join('\n');
  const kSigning = hmac(hmac(hmac(hmac('AWS4' + secretAccessKey, date), region), service), 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(toSign, 'utf8').digest('hex');
  h.authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`;
  delete h.host; // fetch sets it
  return h;
}

function readIni(file) {
  const out = {};
  let cur = null;
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return out; }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/[#;].*$/, '').trim();
    if (!line) continue;
    const m = line.match(/^\[(.+)\]$/);
    if (m) { cur = m[1].replace(/^profile\s+/, '').trim(); out[cur] = out[cur] || {}; continue; }
    const kv = line.match(/^([^=]+)=(.*)$/);
    if (kv && cur) out[cur][kv[1].trim()] = kv[2].trim();
  }
  return out;
}

// Credentials of a named profile in ~/.aws (static keys only; SSO profiles are not supported here)
export function profileCredentials(profile = 'default', home = os.homedir()) {
  const file = process.env.AWS_SHARED_CREDENTIALS_FILE || path.join(home, '.aws', 'credentials');
  if (!fs.existsSync(file) && process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) {
    return { accessKeyId: process.env.AWS_ACCESS_KEY_ID, secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY, sessionToken: process.env.AWS_SESSION_TOKEN || undefined, region: process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || undefined };
  }
  const creds = readIni(process.env.AWS_SHARED_CREDENTIALS_FILE || path.join(home, '.aws', 'credentials'))[profile] || {};
  const conf = readIni(process.env.AWS_CONFIG_FILE || path.join(home, '.aws', 'config'))[profile] || {};
  const c = { ...conf, ...creds };
  if (!c.aws_access_key_id || !c.aws_secret_access_key) throw new Error(`AWS profile "${profile}" has no access key in ~/.aws/credentials`);
  return { accessKeyId: c.aws_access_key_id, secretAccessKey: c.aws_secret_access_key, sessionToken: c.aws_session_token, region: c.region };
}
