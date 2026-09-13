// Cloudflare edge configuration for PC MCP: SSL/TLS, forced HTTPS, WAF, rate limit.
// Run: node scripts/edge-setup.mjs
import fs from 'node:fs';

const env = Object.fromEntries(
  fs
    .readFileSync('.env', 'utf8')
    .split(/\r?\n/)
    .filter((line) => line && !line.startsWith('#') && line.includes('='))
    .map((line) => {
      const i = line.indexOf('=');
      return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
    }),
);

const token = env.CLOUDFLARE_EDGE_TOKEN;
const zoneId = env.CLOUDFLARE_ZONE_ID;
const publicHost = env.PUBLIC_HOST;
if (!token || !zoneId || !publicHost) {
  console.error('CLOUDFLARE_EDGE_TOKEN, CLOUDFLARE_ZONE_ID and PUBLIC_HOST are required in .env');
  process.exit(1);
}

const base = `https://api.cloudflare.com/client/v4/zones/${zoneId}`;

async function call(method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!json.success) {
    return { ok: false, status: res.status, errors: json.errors };
  }
  return { ok: true, result: json.result };
}

// 1. SSL/TLS + forced HTTPS + minimum TLS version
for (const [setting, value] of [
  ['ssl', 'strict'],
  ['always_use_https', 'on'],
  ['min_tls_version', '1.2'],
  ['tls_1_3', 'on'],
]) {
  const r = await call('PATCH', `/settings/${setting}`, { value });
  console.log(`setting ${setting}: ${r.ok ? r.result.value : JSON.stringify(r.errors)}`);
}

// 2. Custom WAF rules
const customRules = [
  {
    action: 'block',
    description: 'pc-mcp: only POST/GET/OPTIONS',
    expression: `(http.host eq "${publicHost}" and not http.request.method in {"POST" "GET" "OPTIONS"})`,
  },
  {
    action: 'block',
    description: 'pc-mcp: only MCP, healthz, oauth metadata paths',
    expression:
      `(http.host eq "${publicHost}" and not starts_with(http.request.uri.path, "/t/") and http.request.uri.path ne "/healthz" and not starts_with(http.request.uri.path, "/.well-known/"))`,
  },
  {
    action: 'block',
    description: 'pc-mcp: block oversized URLs',
    expression: `(http.host eq "${publicHost}" and http.request.uri.path contains "/t/" and len(http.request.uri) gt 2048)`,
  },
];

const putRules = await call('PUT', '/rulesets/phases/http_request_firewall_custom/entrypoint', {
  rules: customRules,
});
if (putRules.ok) {
  console.log(`custom rules installed: ${putRules.result.rules.length}`);
} else {
  console.log('custom rules failed:', JSON.stringify(putRules.errors));
}

// 3. Rate limit (if the plan supports it)
const rl = await call('PUT', '/rulesets/phases/http_ratelimit/entrypoint', {
  rules: [
    {
      action: 'block',
      description: 'pc-mcp: 10 req/10s per IP (Free plan limit)',
      expression: `(http.host eq "${publicHost}" and http.request.method eq "POST")`,
      ratelimit: {
        characteristics: ['ip.src', 'cf.colo.id'],
        period: 10,
        requests_per_period: 10,
        mitigation_timeout: 10,
        requests_to_origin: false,
      },
    },
  ],
});
if (rl.ok) {
  console.log(`rate limit installed: ${rl.result.rules.length}`);
} else {
  console.log('rate limit not installed:', JSON.stringify(rl.errors));
}
