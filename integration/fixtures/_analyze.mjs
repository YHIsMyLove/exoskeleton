import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const files = ['newapi-api.json', 'newapi-relay.json'];
const METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace']);
// 疑似真实密钥：sk- 后跟 16+ 位；JWT eyJ...；长 hex/base64 token 32+
const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /\b[A-Fa-f0-9]{40,}\b/g,
];
const SENSITIVE_KEYS = /api[-_ ]?key|authorization|bearer|token|password|passwd|secret|access[-_ ]?key|private[-_ ]?key/i;
const PLACEHOLDER = /^(string|example|test|xxx+|your[-_ ]?\w*|placeholder|<.*>|\{\{.*\}\}|REDACTED|none|null|true|false|\d+)$/i;

function walk(node, keypath, hits) {
  if (node === null || typeof node !== 'object') {
    if (typeof node === 'string') {
      for (const re of SECRET_PATTERNS) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(node))) hits.push({ keypath, kind: 'pattern', value: m[0] });
      }
    }
    return;
  }
  for (const [k, v] of Object.entries(node)) {
    const kp = keypath ? `${keypath}.${k}` : k;
    if (SENSITIVE_KEYS.test(k) && typeof v === 'string' && v.length >= 8 && !PLACEHOLDER.test(v) && !/^\$ref|^#\//.test(v)) {
      hits.push({ keypath: kp, kind: 'sensitive-field', value: v });
    }
    walk(v, kp, hits);
  }
}

for (const f of files) {
  const p = path.join(dir, f);
  const raw = fs.readFileSync(p, 'utf8');
  let doc;
  try { doc = JSON.parse(raw); } catch (e) { console.log(`${f}: JSON PARSE FAILED: ${e.message}`); continue; }
  const paths = doc.paths || {};
  let ops = 0;
  for (const item of Object.values(paths)) for (const m of METHODS) if (item[m]) ops++;
  const schemas = doc.components?.schemas ? Object.keys(doc.components.schemas).length : 0;
  const secSchemes = doc.components?.securitySchemes ? Object.keys(doc.components.securitySchemes) : [];
  const hits = [];
  walk(doc, '', hits);
  console.log(`\n=== ${f} ===`);
  console.log(`bytes=${Buffer.byteLength(raw)} openapi=${doc.openapi} paths=${Object.keys(paths).length} operations=${ops} schemas=${schemas}`);
  console.log(`securitySchemes=${JSON.stringify(secSchemes)}`);
  console.log(`secretHits=${hits.length}`);
  for (const h of hits.slice(0, 40)) {
    console.log(`  [${h.kind}] ${h.keypath} = ${h.value.slice(0, 24)}${h.value.length > 24 ? '…(' + h.value.length + ')' : ''}`);
  }
}
