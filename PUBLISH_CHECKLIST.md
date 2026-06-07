# Publish Checklist

- [ ] `npm test`
- [ ] `npm run scan`
- [ ] `npm pack --dry-run`
- [ ] Forbidden public-artifact grep for credentials, private payment terms,
      operator names, and non-user-facing planning language
- [ ] GitHub source pushed to `agentlaunchops-ai/nuxt-env-guard`
- [ ] npm package published with `--access public`
- [ ] `npm view @agentlaunchopsai/nuxt-env-guard version`
- [ ] exact-version `npx @agentlaunchopsai/nuxt-env-guard@1.0.0 --help`
