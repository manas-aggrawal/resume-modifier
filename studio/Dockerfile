# Everything Resume Studio needs, off-screen: LibreOffice for the PDFs and Claude Code for the writing.
FROM node:24-trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      libreoffice-writer-nogui poppler-utils fontconfig fonts-liberation python3 procps tini ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN npm install -g @anthropic-ai/claude-code
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
# Stand-ins for the Mac commands tools/apply.js calls (Pages, Swift), so its own code stays unchanged.
COPY docker/bin/ /usr/local/bin/
RUN chmod +x /usr/local/bin/open /usr/local/bin/osascript /usr/local/bin/swift
COPY src ./src
COPY ui ./ui
USER node
ENV DISABLE_AUTOUPDATER=1
ENTRYPOINT ["tini", "--", "node", "src/server.js"]
