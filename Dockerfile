FROM node:22-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends sqlite3 ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json ./
COPY bin/ ./bin/
COPY src/ ./src/
COPY web/ ./web/
COPY extensions/ ./extensions/

USER node
EXPOSE 4790/tcp
ENTRYPOINT ["node", "bin/fleet-hub.mjs"]
