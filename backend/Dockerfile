FROM node:20-slim

# System libraries required by Puppeteer's bundled Chromium, PLUS a virtual X server (Xvfb)
# and VNC server (x11vnc) so headed Chromium can render on this display-less container — see
# backend/src/services/displayPool.ts. AUTOMATION_USE_XVFB=true (set only on the `worker`
# compose service) is what actually turns this on; unset (e.g. local dev), Chromium behaves
# exactly as before.
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates fonts-liberation libasound2 libatk-bridge2.0-0 libatk1.0-0 \
    libc6 libcairo2 libcups2 libdbus-1-3 libexpat1 libfontconfig1 libgbm1 \
    libglib2.0-0 libgtk-3-0 libnspr4 libnss3 libpango-1.0-0 libpangocairo-1.0-0 \
    libstdc++6 libx11-6 libx11-xcb1 libxcb1 libxcomposite1 libxcursor1 libxdamage1 \
    libxext6 libxfixes3 libxi6 libxrandr2 libxrender1 libxss1 libxtst6 \
    xvfb x11vnc xauth xfonts-base \
    wget xdg-utils unzip \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci
RUN npx prisma generate

COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
RUN npm run build

ENV NODE_ENV=production
ENV PORT=5050
EXPOSE 5050

# Production databases must be baselined once before this image is restarted. See
# ../POSTGRES_ROLLOUT.md for the backup, drift check, and baseline sequence.
# `exec` replaces the shell with node, so `docker stop`'s SIGTERM reaches node (and its
# graceful-shutdown handler) instead of a shell that ignores it.
CMD ["sh", "-c", "npx prisma migrate deploy && exec node dist/server.js"]
