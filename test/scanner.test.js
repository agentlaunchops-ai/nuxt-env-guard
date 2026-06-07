import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { discoverFiles, formatText, scanProject, toSarif } from '../src/scanner.js';

const cli = path.resolve('src/cli.js');

test('clean Nuxt project has no findings', () => {
  const dir = fixture({
    '.env.example': 'NUXT_PUBLIC_SITE_URL=https://example.invalid\n',
    'nuxt.config.ts': "export default defineNuxtConfig({ runtimeConfig: { apiSecret: '', public: { siteUrl: '' } } });\n",
    'pages/index.vue': '<script setup>const config = useRuntimeConfig(); console.log(config.public.siteUrl)</script>\n',
    'server/api/token.ts': 'export default defineEventHandler(() => useRuntimeConfig().apiSecret);\n'
  });

  assert.deepEqual(scanProject(dir), []);
});

test('public env variable names that look secret-bearing are reported', () => {
  const dir = fixture({
    '.env': 'NUXT_PUBLIC_API_KEY=abc\nNUXT_PUBLIC_SITE_URL=https://example.invalid\n',
    'nuxt.config.ts': 'export default defineNuxtConfig({});\n'
  });

  const findings = scanProject(dir).filter((finding) => finding.ruleId === 'NEG001');
  assert.equal(findings.length, 1);
  assert.match(findings[0].message, /NUXT_PUBLIC_API_KEY/);
});

test('secret-looking public runtime config keys are reported', () => {
  const dir = fixture({
    'nuxt.config.ts': "export default defineNuxtConfig({ runtimeConfig: { public: { apiKey: '', siteUrl: '' } } });\n"
  });

  const findings = scanProject(dir);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].ruleId, 'NEG002');
});

test('client reads of private runtime config are reported', () => {
  const dir = fixture({
    'package.json': JSON.stringify({ dependencies: { nuxt: '^3.0.0' } }),
    'pages/index.vue': '<script setup>const config = useRuntimeConfig(); console.log(config.apiSecret, config.public.siteUrl)</script>\n'
  });

  const findings = scanProject(dir);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].ruleId, 'NEG003');
});

test('direct client useRuntimeConfig private reads are reported', () => {
  const dir = fixture({
    'nuxt.config.ts': 'export default defineNuxtConfig({});\n',
    'components/Auth.vue': '<script setup>console.log(useRuntimeConfig().apiSecret)</script>\n'
  });

  const findings = scanProject(dir);
  assert.equal(findings[0].ruleId, 'NEG003');
});

test('server files can read private runtime config', () => {
  const dir = fixture({
    'nuxt.config.ts': 'export default defineNuxtConfig({});\n',
    'server/api/token.ts': 'export default defineEventHandler(() => useRuntimeConfig().apiSecret);\n'
  });

  assert.deepEqual(scanProject(dir), []);
});

test('differently named process.env runtime mappings are reported', () => {
  const dir = fixture({
    'nuxt.config.ts': "export default defineNuxtConfig({ runtimeConfig: { apiSecret: process.env.SECRET_TOKEN, public: { apiBase: process.env.NUXT_PUBLIC_API_BASE } } });\n"
  });

  const findings = scanProject(dir);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].ruleId, 'NEG005');
});

test('client import.meta.env reads of non-public keys are reported', () => {
  const dir = fixture({
    'nuxt.config.ts': 'export default defineNuxtConfig({});\n',
    'pages/index.vue': '<script setup>console.log(import.meta.env.API_URL, import.meta.env.NUXT_PUBLIC_OK)</script>\n'
  });

  const findings = scanProject(dir);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].ruleId, 'NEG006');
});

test('tracked dotenv files are reported while examples are ignored', () => {
  const dir = fixture({
    'nuxt.config.ts': 'export default defineNuxtConfig({});\n',
    '.env': 'NUXT_PUBLIC_SITE_URL=https://example.invalid\n',
    '.env.example': 'NUXT_PUBLIC_SITE_URL=https://example.invalid\n'
  });
  spawnSync('git', ['init'], { cwd: dir });
  spawnSync('git', ['add', '.env', '.env.example'], { cwd: dir });

  const trackedFindings = scanProject(dir).filter((finding) => finding.ruleId === 'NEG004');
  assert.equal(trackedFindings.length, 1);
  assert.equal(path.basename(trackedFindings[0].filePath), '.env');
});

test('discovery skips generated and dependency directories', () => {
  const dir = fixture({
    'nuxt.config.ts': 'export default defineNuxtConfig({});\n',
    'pages/index.vue': '<script setup>console.log(import.meta.env.NUXT_PUBLIC_OK)</script>\n',
    'node_modules/pkg/index.ts': "console.log(import.meta.env.SECRET);\n",
    '.nuxt/dist/client.js': "console.log(import.meta.env.SECRET);\n"
  });

  assert.equal(discoverFiles(dir).length, 2);
});

test('text and sarif output include rules and locations', () => {
  const dir = fixture({ 'nuxt.config.ts': 'export default defineNuxtConfig({});\n', 'pages/index.vue': '<script setup>console.log(import.meta.env.API_URL)</script>\n' });
  const findings = scanProject(dir);

  assert.match(formatText(findings, dir), /pages\/index\.vue:1 NEG006/);
  const sarif = toSarif(findings, dir);
  assert.equal(sarif.runs[0].tool.driver.name, 'nuxt-env-guard');
  assert.equal(sarif.runs[0].results[0].ruleId, 'NEG006');
});

test('cli exits 0 when clean, 1 when findings exist, and supports machine output', () => {
  const clean = fixture({ 'nuxt.config.ts': 'export default defineNuxtConfig({});\n', 'pages/index.vue': '<script setup>console.log(import.meta.env.NUXT_PUBLIC_OK)</script>\n' });
  const risky = fixture({ 'nuxt.config.ts': 'export default defineNuxtConfig({});\n', 'pages/index.vue': '<script setup>console.log(import.meta.env.API_URL)</script>\n' });

  assert.equal(spawnSync(process.execPath, [cli, clean]).status, 0);
  assert.equal(spawnSync(process.execPath, [cli, risky]).status, 1);

  const advisory = spawnSync(process.execPath, [cli, risky, '--no-fail'], { encoding: 'utf8' });
  assert.equal(advisory.status, 0);
  assert.match(advisory.stdout, /NEG006/);

  const json = spawnSync(process.execPath, [cli, risky, '--json'], { encoding: 'utf8' });
  const sarif = spawnSync(process.execPath, [cli, risky, '--sarif'], { encoding: 'utf8' });
  assert.equal(JSON.parse(json.stdout)[0].ruleId, 'NEG006');
  assert.equal(JSON.parse(sarif.stdout).version, '2.1.0');
});

function fixture(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuxt-env-guard-'));
  for (const [relative, content] of Object.entries(files)) {
    const filePath = path.join(dir, relative);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content);
  }
  return dir;
}
