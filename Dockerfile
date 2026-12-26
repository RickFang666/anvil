# The Anvil image: the published CLI with every package it needs and the built web client, served by
# `anvil ui` / `anvil demo --ui` from /app/. One image, two entry points:
#
#   docker run --rm -p 8787:8787 -v anvil-data:/data ghcr.io/<org>/anvil \
#     gateway --host 0.0.0.0 --upstream https://api.anthropic.com
#
#   docker run --rm -p 8788:8788 ghcr.io/<org>/anvil \
#     demo --ui --host 0.0.0.0 --port 8788
#
# `/data` is the working directory (and owned by the unprivileged `node` user), so the gateway keeps
# `.anvil/gateway.json`, `.anvil/gateway-usage.jsonl` and `.anvil/gateway-tokens.json` there; mount a
# volume on it to keep them across runs. A non-loopback `--host` on `ui` / `demo --ui` needs a
# `--token`; the entrypoint generates one for the run and prints the URL when none was given.

FROM node:22-bookworm-slim AS build
WORKDIR /src

# The exact pnpm the root manifest names, then the workspace with the lockfile frozen.
RUN npm install -g pnpm@12.21.0 && npm cache clean --force
COPY . .
# clients/mobile stays in the workspace so it matches pnpm-lock.yaml, but its Expo/React Native tree
# is never installed: the image builds the CLI, its packages and clients/web only.
RUN pnpm install --frozen-lockfile --filter '!@anvil-agent/mobile'
RUN pnpm build

# Pack the publishable packages the way `pnpm publish` would (exports and bin point at dist,
# workspace:* becomes the version) and install those tarballs into a clean production-only tree.
# This is the same layout an `npm install -g @anvil-agent/cli` gets, so the image exercises it.
RUN pnpm -r --filter './packages/*' --filter './apps/*' pack --pack-destination /packs \
 && mkdir -p /runtime && cd /runtime \
 && printf '{"name":"anvil-runtime","private":true}\n' > package.json \
 && npm install --omit=dev --no-audit --no-fund /packs/*.tgz \
 && npm cache clean --force \
 && rm -rf /packs

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /data

COPY --from=build /runtime /app
COPY scripts/docker-entrypoint.sh /usr/local/bin/anvil-entrypoint
RUN sed -i 's/\r$//' /usr/local/bin/anvil-entrypoint \
 && chmod +x /usr/local/bin/anvil-entrypoint \
 && chmod +x /app/node_modules/@anvil-agent/cli/dist/bin/anvil.js \
 && ln -s /app/node_modules/@anvil-agent/cli/dist/bin/anvil.js /usr/local/bin/anvil \
 && mkdir -p /data/.anvil \
 && chown -R node:node /data

USER node
EXPOSE 8787 8788
ENTRYPOINT ["anvil-entrypoint"]
CMD ["--help"]
