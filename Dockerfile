FROM node:22-slim

WORKDIR /app

# Note: better-sqlite3 ships prebuilt binaries for Node 22 glibc Linux (x64/arm64),
# so python3/make/g++ are not required during standard installs.
COPY package.json ./
RUN npm install --legacy-peer-deps --no-audit --no-fund

COPY . .
RUN npm run build

ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0 IZANAGI_DATA_DIR=/data
VOLUME ["/data"]
EXPOSE 3000

CMD ["npx", "tsx", "server.ts"]
