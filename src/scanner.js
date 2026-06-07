import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const rules = {
  NEG001: 'Public Nuxt env variable name looks secret-bearing',
  NEG002: 'Nuxt public runtime config key looks secret-bearing',
  NEG003: 'Client-side Nuxt code reads private runtime config',
  NEG004: 'Non-example dotenv file is tracked by git',
  NEG005: 'Nuxt config maps runtime config from differently named process.env keys',
  NEG006: 'Client-side Nuxt code reads non-public import.meta.env keys',
  NEG000: 'Nuxt env guard parse error'
};

const envFilePattern = /^\.env(?:\..+)?$/;
const exampleEnvPattern = /^\.env(?:\..+)?\.(?:example|sample|template)$|^\.env\.(?:example|sample|template)$/;
const sourceExtPattern = /\.(?:vue|[cm]?[jt]sx?)$/;
const nuxtConfigPattern = /^nuxt\.config\.(?:[cm]?[jt]s)$/;
const ignoredDirs = new Set(['.git', 'node_modules', 'dist', 'build', 'coverage', '.nuxt', '.output']);
const secretNamePattern = /(?:SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE|API[_-]?KEY|AUTH|BEARER|SESSION|COOKIE|JWT|CLIENT[_-]?SECRET)/i;
const builtInEnvKeys = new Set(['BASE_URL', 'MODE', 'DEV', 'PROD', 'SSR']);
const publicPrefix = 'NUXT_PUBLIC_';

export function scanProject(rootDir) {
  const root = path.resolve(rootDir);
  const files = discoverFiles(root);
  if (!hasNuxtEvidence(files, root)) return [];

  const tracked = trackedFiles(root);
  const findings = [];

  for (const filePath of files) {
    const base = path.basename(filePath);
    if (envFilePattern.test(base)) findings.push(...scanEnvFile(filePath));
    if (nuxtConfigPattern.test(base)) findings.push(...scanNuxtConfig(filePath));
    if (sourceExtPattern.test(base)) findings.push(...scanSourceFile(filePath, root));
  }

  for (const relative of tracked) {
    const base = path.basename(relative);
    if (envFilePattern.test(base) && !exampleEnvPattern.test(base)) {
      findings.push(finding('NEG004', 'non-example dotenv file is tracked by git', path.join(root, relative), 1, 'error'));
    }
  }

  return findings.sort((a, b) => a.filePath.localeCompare(b.filePath) || a.line - b.line || a.ruleId.localeCompare(b.ruleId));
}

function hasNuxtEvidence(files, rootDir) {
  if (files.some((filePath) => nuxtConfigPattern.test(path.basename(filePath)))) return true;
  const packagePath = path.join(rootDir, 'package.json');
  try {
    const pkg = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
    return ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].some((field) =>
      Boolean(pkg[field] && Object.prototype.hasOwnProperty.call(pkg[field], 'nuxt'))
    );
  } catch {
    return false;
  }
}

export function discoverFiles(rootDir) {
  const found = [];
  walk(path.resolve(rootDir), found);
  return found.sort();
}

function walk(dir, found) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!ignoredDirs.has(entry.name)) walk(path.join(dir, entry.name), found);
      continue;
    }
    if (!entry.isFile()) continue;
    const fullPath = path.join(dir, entry.name);
    if (envFilePattern.test(entry.name) || sourceExtPattern.test(entry.name) || nuxtConfigPattern.test(entry.name)) {
      found.push(fullPath);
    }
  }
}

function scanEnvFile(filePath) {
  const findings = [];
  const text = fs.readFileSync(filePath, 'utf8');
  const lines = text.split(/\r?\n/);

  lines.forEach((line, index) => {
    const parsed = parseEnvLine(line);
    if (!parsed) return;
    if (parsed.key.startsWith(publicPrefix) && secretNamePattern.test(parsed.key)) {
      findings.push(
        finding('NEG001', `public env variable "${parsed.key}" looks secret-bearing`, filePath, index + 1, 'error')
      );
    }
  });

  return findings;
}

function scanNuxtConfig(filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  return [...scanPublicRuntimeConfig(text, filePath), ...scanProcessEnvRuntimeConfig(text, filePath)];
}

function scanPublicRuntimeConfig(text, filePath) {
  const findings = [];
  for (const block of objectBlocksNamed(text, 'public')) {
    const keys = objectKeys(block.text);
    for (const key of keys) {
      if (secretNamePattern.test(key)) {
        findings.push(
          finding('NEG002', `runtimeConfig.public key "${key}" looks secret-bearing`, filePath, block.startLine + lineAt(block.text, key) - 1, 'error')
        );
      }
    }
  }
  return findings;
}

function scanProcessEnvRuntimeConfig(text, filePath) {
  const findings = [];
  if (!/runtimeConfig\s*:/.test(text)) return findings;
  const pattern = /([A-Za-z_$][\w$]*)\s*:\s*process\.env\.([A-Z0-9_]+)/g;
  let match;

  while ((match = pattern.exec(text))) {
    const configKey = match[1];
    const envKey = match[2];
    if (envKey === expectedNuxtEnvName(configKey)) continue;
    if (envKey === expectedNuxtEnvName(configKey, true)) continue;
    findings.push(
      finding('NEG005', `runtime config "${configKey}" maps from "${envKey}"; Nuxt runtime overrides require matching NUXT_* names`, filePath, lineAt(text, match.index), 'warning')
    );
  }

  return findings;
}

function scanSourceFile(filePath, rootDir) {
  const text = fs.readFileSync(filePath, 'utf8');
  if (!isClientReachableFile(filePath, rootDir)) return [];
  return [...scanRuntimeConfigClientReads(text, filePath), ...scanImportMetaEnv(text, filePath)];
}

function scanRuntimeConfigClientReads(text, filePath) {
  const findings = [];
  const configVars = new Set();
  const assignPattern = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*useRuntimeConfig\s*\(/g;
  let match;

  while ((match = assignPattern.exec(text))) configVars.add(match[1]);
  if (/useRuntimeConfig\s*\(\s*\)\.([A-Za-z_$][\w$]*)/.test(text)) configVars.add('useRuntimeConfig()');

  for (const name of configVars) {
    if (name === 'useRuntimeConfig()') {
      const directPattern = /useRuntimeConfig\s*\(\s*\)\.([A-Za-z_$][\w$]*)/g;
      while ((match = directPattern.exec(text))) {
        if (match[1] !== 'public' && match[1] !== 'app') {
          findings.push(finding('NEG003', `client code reads private runtime config "${match[1]}"`, filePath, lineAt(text, match.index), 'error'));
        }
      }
      continue;
    }
    const propertyPattern = new RegExp(`\\b${escapeRegExp(name)}\\.([A-Za-z_$][\\w$]*)`, 'g');
    while ((match = propertyPattern.exec(text))) {
      if (match[1] !== 'public' && match[1] !== 'app') {
        findings.push(finding('NEG003', `client code reads private runtime config "${match[1]}"`, filePath, lineAt(text, match.index), 'error'));
      }
    }
  }

  return findings;
}

function scanImportMetaEnv(text, filePath) {
  const findings = [];
  const importMetaPattern = /import\.meta\.env\.([A-Za-z_$][\w$]*)/g;
  let match;

  while ((match = importMetaPattern.exec(text))) {
    const key = match[1];
    if (builtInEnvKeys.has(key) || key.startsWith(publicPrefix)) continue;
    findings.push(
      finding('NEG006', `import.meta.env.${key} is not exposed to Nuxt client code`, filePath, lineAt(text, match.index), 'warning')
    );
  }

  return findings;
}

function isClientReachableFile(filePath, rootDir) {
  const rel = path.relative(rootDir, filePath).split(path.sep).join('/');
  const base = path.basename(filePath);
  if (rel.startsWith('server/')) return false;
  if (base.includes('.server.')) return false;
  if (filePath.endsWith('.vue')) return true;
  if (/^(?:pages|components|layouts|plugins|middleware|composables)\//.test(rel)) return true;
  const text = fs.readFileSync(filePath, 'utf8');
  return /^\s*(['"])use client\1\s*;?/m.test(text);
}

function objectBlocksNamed(text, name) {
  const blocks = [];
  const pattern = new RegExp(`\\b${name}\\s*:\\s*\\{`, 'g');
  let match;
  while ((match = pattern.exec(text))) {
    const open = text.indexOf('{', match.index);
    const close = matchingBrace(text, open);
    if (close !== -1) blocks.push({ text: text.slice(open + 1, close), startLine: lineAt(text, open) });
  }
  return blocks;
}

function objectKeys(text) {
  const keys = [];
  const pattern = /(?:^|[,{\n])\s*([A-Za-z_$][\w$]*)\s*:/g;
  let match;
  while ((match = pattern.exec(text))) keys.push(match[1]);
  return keys;
}

function matchingBrace(text, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    if (text[i] === '}') depth -= 1;
    if (depth === 0) return i;
  }
  return -1;
}

function expectedNuxtEnvName(configKey, publicKey = false) {
  const prefix = publicKey ? 'NUXT_PUBLIC_' : 'NUXT_';
  return prefix + configKey.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
}

function parseEnvLine(line) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) return null;
  const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(trimmed);
  return match ? { key: match[1] } : null;
}

function trackedFiles(rootDir) {
  const result = spawnSync('git', ['-C', rootDir, 'ls-files'], { encoding: 'utf8' });
  if (result.status !== 0) return [];
  return result.stdout.split(/\r?\n/).filter(Boolean);
}

function lineAt(text, offset) {
  return text.slice(0, offset).split(/\r?\n/).length;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function finding(ruleId, message, filePath, line, severity) {
  return { ruleId, message, filePath, line, severity };
}

export function formatText(findings, rootDir = process.cwd()) {
  if (findings.length === 0) return 'nuxt-env-guard: no findings';
  return findings
    .map((item) => {
      const rel = path.relative(rootDir, item.filePath) || item.filePath;
      return `${rel}:${item.line} ${item.ruleId} ${item.message}`;
    })
    .join('\n');
}

export function toSarif(findings, rootDir = process.cwd()) {
  const usedRules = new Set(findings.map((item) => item.ruleId));
  return {
    version: '2.1.0',
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    runs: [
      {
        tool: {
          driver: {
            name: 'nuxt-env-guard',
            informationUri: 'https://github.com/agentlaunchops-ai/nuxt-env-guard',
            rules: Object.entries(rules)
              .filter(([id]) => usedRules.has(id))
              .map(([id, shortDescription]) => ({
                id,
                shortDescription: { text: shortDescription }
              }))
          }
        },
        results: findings.map((item) => ({
          ruleId: item.ruleId,
          level: item.severity === 'error' ? 'error' : 'warning',
          message: { text: item.message },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: path.relative(rootDir, item.filePath) || item.filePath },
                region: { startLine: item.line }
              }
            }
          ]
        }))
      }
    ]
  };
}
