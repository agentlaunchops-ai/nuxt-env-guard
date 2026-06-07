# Nuxt Env Guard

Nuxt Env Guard scans Nuxt projects for environment variable exposure
mistakes before they reach browser bundles or CI releases.

It checks for:

- public `NUXT_PUBLIC_` env variable names that look secret-bearing
- `runtimeConfig.public` keys that look secret-bearing
- client-side files reading private runtime config
- tracked non-example dotenv files
- `runtimeConfig` mappings from differently named `process.env` keys
- client-side `import.meta.env` reads of non-public keys

## Install

```sh
npm install -g @agentlaunchopsai/nuxt-env-guard
```

## Use

```sh
nuxt-env-guard .
nuxt-env-guard . --json
nuxt-env-guard . --sarif
nuxt-env-guard . --no-fail
npx @agentlaunchopsai/nuxt-env-guard .
```

By default it scans dotenv files, Nuxt config files, Vue components, and
JavaScript or TypeScript source recursively while skipping dependency and
generated-output directories.

## CI

```yaml
name: nuxt-env-guard
on:
  pull_request:
  push:
    branches: [main]

jobs:
  scan:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      security-events: write
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "20"
      - run: npx -y @agentlaunchopsai/nuxt-env-guard . --sarif --no-fail > nuxt-env-guard.sarif
      - uses: github/codeql-action/upload-sarif@v3
        with:
          sarif_file: nuxt-env-guard.sarif
```

## Rules

| Rule | Check |
| --- | --- |
| `NEG001` | Public Nuxt env variable name looks secret-bearing |
| `NEG002` | Nuxt public runtime config key looks secret-bearing |
| `NEG003` | Client-side Nuxt code reads private runtime config |
| `NEG004` | Non-example dotenv file is tracked by git |
| `NEG005` | Nuxt config maps runtime config from differently named `process.env` keys |
| `NEG006` | Client-side Nuxt code reads non-public `import.meta.env` keys |

## License

MIT
