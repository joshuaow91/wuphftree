# Repository configuration

Each repository owns its WUPHFtree lifecycle in `.wuphftree/config.json`. The file is committed,
reviewed with the repository, and read from the active worktree. Machine-local command
configuration is intentionally unsupported.

```json
{
  "$schema": "https://raw.githubusercontent.com/joshuaow91/wuphftree/main/schema/repo-config-v1.schema.json",
  "version": 1,
  "service": { "port": 3000 },
  "commands": {
    "dev": "npm run dev",
    "prod": "npm run dev",
    "test": "npm test",
    "build": "npm run build"
  },
  "preview": {
    "path": "/index.html",
    "query": { "storeId": "${env:VITE_STORE_ID}" }
  }
}
```

`commands.dev` starts the normal local service. `commands.prod` starts the same service
with WUPHFtree's production environment selection; it may be omitted when the executable is
identical. `test` and `build` describe the repository's standard verification commands.

Preview paths are appended to either the direct localhost origin or the allocated
worktree proxy origin. Query values may contain `${env:NAME}`. WUPHFtree resolves those from
`.env`, then `.env.development` or `.env.production` according to the selected profile,
then the service/process environment. Secrets and personal launch values therefore stay
outside the committed manifest.
