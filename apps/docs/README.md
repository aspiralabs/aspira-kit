# docs

The design-system site: a renderer of the MDX that ships in `@aspiralabs/ui`, never a second copy. Ported from SAAS_BOILER's `admin/design-system` page on 2026-09-19 and now showing every component, layout pattern, and overview doc it showed.

Three views map to three folders in the package: `/overview` to `docs/overview`, `/components` to `docs`, `/patterns` to `docs/patterns`. The nav is derived from each doc's `group` frontmatter.

## How a doc renders

SAAS_BOILER used contentlayer2 and mdx-bundler. Next 16 builds with Turbopack and `next-contentlayer2` is a webpack plugin, and `next-mdx-remote` strips MDX `export` statements, which the docs rely on for interactive demos. So:

1. `lib/mdx.ts` compiles the body on the server with `@mdx-js/mdx` to a function-body module string (remark-gfm, rehype-slug).
2. `components/doc-body.tsx` (client) evaluates it with a scope: every `@aspiralabs/ui` export, React hooks, `dayjs`, `z`, `NiceModal`, `useModal`, `toast`, plus `Demo` and `Lead`. Names the doc declares itself are left out of the scope destructure. An error boundary shows a doc's runtime error inline instead of taking the page down.
3. `components/mdx.tsx` holds the markdown element styling (same classes as SAAS_BOILER's `design-system-mdx.tsx`) and the scope.

`components/providers.tsx` mounts the same providers as SAAS_BOILER (TanStack Query, NiceModal, Tooltip, Toaster, the BlockUI overlay). `app/api/design-system/cities` is the mock endpoint the InputSelect remote demos call.

```bash
pnpm dev        # from the kit root: ui in watch mode plus this site on :3100
```

Code fences are highlighted at compile time: `lib/highlight.ts` plugs Shiki into the MDX compile in `lib/mdx.ts`, so the highlighted markup is part of the compiled doc and no highlighter reaches the browser. The theme's colours are CSS variables (`--code-*` in `app/globals.css`, one set for light and one for dark), so code follows the theme toggle.

## Deploy

The site is published at https://design.aspiralabs.co as the image `ghcr.io/aspiralabs/aspira-design-system` (GitHub Container Registry), built from `apps/docs/Dockerfile` with the repo root as context (it needs `packages/ui`: the site imports its `dist` and reads its `docs/*.mdx` at runtime):

```bash
docker build -f apps/docs/Dockerfile -t aspira-design-system .   # from the kit root
docker run -p 3000:3000 aspira-design-system
```

`next.config.ts` builds with `output: 'standalone'`, traced from the monorepo root, so the runner image holds only `server.js`, its traced `node_modules` (including the package's MDX) and `.next/static`. No GitHub Packages token is needed: every `@aspiralabs/*` dependency is a workspace link.

`.github/workflows/design-deploy.yml` runs on every push to `main` that touches `apps/docs`, `packages/ui`, the lockfile or the workspace manifests (and by hand from the Actions tab; to roll back, re-run an earlier successful run, which deploys that run's commit). It pushes `:<sha>` and `:main` to ghcr.io with the workflow's own `GITHUB_TOKEN` (`packages: write`; the `org.opencontainers.image.source` label links the package to this repo), then calls the Dokploy API: `application.update` to the `:<sha>` image, `application.deploy`, and waits up to 10 minutes for status `done`.

| Name | Kind | What |
| --- | --- | --- |
| `DOKPLOY_URL` | secret | Dokploy base URL (the workflow calls `<url>/api/...`) |
| `DOKPLOY_CORE_API_KEY` | secret | Dokploy API key for the org that owns the app |
| `DESIGN_DOKPLOY_APP_ID` | variable | the Dokploy application id of design.aspiralabs.co |

Dokploy pulls the image from ghcr.io. While the package is private, the Dokploy app needs a ghcr.io registry entry (a GitHub username plus a classic token with `read:packages`); if the package is made public, no credentials are needed.
