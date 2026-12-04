# The image that runs on staging (ADR-0006). It migrates the database
# itself on start (ADR-0007): CMD runs src/app/main.ts, built.
# Build: docker build --build-arg GIT_SHA=$(git rev-parse --short=7 HEAD) -t cinema .

# Node 26 to match .nvmrc.
FROM node:26-alpine AS build
WORKDIR /app
# The workspace (spec 05 FR-9): the root and every package's package.json,
# so npm ci links the packages into node_modules.
COPY package.json package-lock.json ./
COPY packages/kernel/package.json ./packages/kernel/
COPY packages/bookings/package.json ./packages/bookings/
# --ignore-scripts: `prepare` installs git hooks, not needed here.
RUN npm ci --ignore-scripts
COPY tsconfig.json tsconfig.build.json ./
COPY packages ./packages
COPY src ./src
# Builds the packages first, then the app against their declarations.
RUN npm run build

FROM node:26-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/kernel/package.json ./packages/kernel/
COPY packages/bookings/package.json ./packages/bookings/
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
# Each package: its package.json (exports) and dist; node_modules/@cinema/*
# link to them.
COPY --from=build /app/packages/kernel/package.json ./packages/kernel/
COPY --from=build /app/packages/kernel/dist ./packages/kernel/dist
COPY --from=build /app/packages/bookings/package.json ./packages/bookings/
COPY --from=build /app/packages/bookings/dist ./packages/bookings/dist
COPY migrations ./migrations
# Last, so a new commit doesn't invalidate the layers above.
ARG GIT_SHA=unknown
ENV GIT_SHA=$GIT_SHA
USER node
EXPOSE 3000
CMD ["node", "dist/app/main.js"]
