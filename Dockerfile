FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    NODE_ENV=production \
    MIP_CHROME_PATH=/usr/bin/chromium \
    MIP_CHROME_NO_SANDBOX=1

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    chromium \
    ca-certificates \
    fonts-liberation \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy zero-dependency runtime artifacts (dist/ is committed in SayBanzai/modelinputprotocol
# so builds succeed directly from a fresh git clone with no host pre-steps or devDependencies).
COPY --chown=node:node package.json REGISTRY.json server.json glama.json ./
COPY --chown=node:node dist ./dist
COPY --chown=node:node bin ./bin
COPY --chown=node:node hosts ./hosts
COPY --chown=node:node schema ./schema

USER node

# Default: expose the zero-dependency MIP CDP Web Host as an 8-tool MCP stdio server.
ENTRYPOINT ["node", "/app/bin/mip.mjs", "bridge", "--", "node", "/app/hosts/cdp-web/host.mjs"]
