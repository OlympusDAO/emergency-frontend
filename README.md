# Olympus Emergency Shutdown Dashboard

A dashboard where Safe multisig signers propose emergency shutdowns of Olympus protocol components. Built with React, TypeScript, Vite, and shadcn/ui.

See [docs/EMERGENCY_SHUTDOWN.md](docs/EMERGENCY_SHUTDOWN.md) for setup and architecture.

## Security hardening

### Package manager enforcement

- `pnpm` is the only supported package manager.
- `packageManager` is pinned to `pnpm@11.25.0`.
- `engines` require Node.js 24+ and pnpm 11.25.0+, and mark npm and yarn as unsupported. npm only prints a warning about this.

### Frozen lockfile policy

- `preferFrozenLockfile: true` in `pnpm-workspace.yaml` makes `pnpm install` use the lockfile as is when it matches `package.json`.
- CI installs with `--frozen-lockfile`, which fails if the lockfile is out of date.
- Standard install command:

```bash
pnpm install --frozen-lockfile
```

- To intentionally update dependencies and regenerate lockfile, use `--no-frozen-lockfile` instead:

```bash
pnpm install --no-frozen-lockfile
```

Use that flag only when intentionally changing dependency resolution.

### CI security gates

GitHub Actions enforces:

- Biome lint and format check (`lint:check`, no autofix)
- Build
- Tests (`test`)
- Dependency audit at moderate level and above (`audit:deps`)

### Vulnerability remediation strategy

To reduce breakage risk, remediation follows a non-breaking policy:

1. Prefer patch/minor updates for direct dependencies.
2. Use `overrides` in `pnpm-workspace.yaml` to force patched transitive versions when safe.
3. Avoid major upgrades unless no viable non-breaking remediation exists.

### Local verification

```bash
pnpm install --frozen-lockfile
pnpm run lint:check
pnpm run build
pnpm test
pnpm run audit:deps
snyk test
```

`snyk test` needs the Snyk CLI, which is not a dependency of this repo, and CI does not run it.

For local cleanup, `pnpm run lint` runs Biome lint fixes and formatting.
