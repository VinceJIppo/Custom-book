# One image for the web app and the background worker.
# The Playwright base image includes headless Chromium (for print PDFs) and Node.
# Its version must match the "playwright" package version in package.json.
FROM mcr.microsoft.com/playwright:v1.63.0-noble

WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

# Dependencies first (cached between deploys unless package files change).
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci

# App source, then the production (Postgres) Prisma client and the Next.js build.
COPY . .
# Render passes the service's settings to the build as build arguments. This one has to be the same
# when building and running: it keeps the buttons of pages opened before a deploy working after it.
ARG NEXT_SERVER_ACTIONS_ENCRYPTION_KEY
# The commit being deployed, which Render sets for the build and for the running site alike. The build
# writes it into the pages (deploymentIdFor in next.config.ts). Without this line the site has to run
# without an id, and no longer notices that a page is from before a deploy.
ARG RENDER_GIT_COMMIT
RUN npm run build:production

ENV NODE_ENV=production
# Render sets PORT; Next.js listens on it.
EXPOSE 10000
# The website alone. render.yaml and render.two-services.yaml each set their own command.
CMD ["npm", "run", "start"]
