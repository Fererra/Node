# The image that runs on staging (ADR-0006). It migrates the database
# itself on start (ADR-0007): CMD runs src/app/main.ts, built.
# Build: docker build --build-arg GIT_SHA=$(git rev-parse --short=7 HEAD) -t cinema .

# Node 26 to match .nvmrc.
FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
# --ignore-scripts: `prepare` installs git hooks, not needed here.
RUN npm ci --ignore-scripts
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

FROM node:26-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

FROM node:26-alpine
LABEL org.opencontainers.image.source=https://github.com/Fererra/Node
ENV NODE_ENV=production
# Listen on every interface in a container; the port comes from PORT
# (Render sets it), 3000 by default.
ENV HOST=0.0.0.0
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
# package.json: "type": "module" for dist/.
COPY package.json ./
COPY --from=build /app/dist ./dist
COPY migrations ./migrations
# Last, so a new commit doesn't invalidate the layers above.
ARG GIT_SHA=unknown
ENV GIT_SHA=$GIT_SHA
USER node
EXPOSE 3000
CMD ["node", "dist/app/main.js"]
