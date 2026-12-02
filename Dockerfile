# syntax=docker/dockerfile:1.7
# Production image (CI: .github/workflows/container.yml). @nodeknit/* are installed from the
# GitHub npm registry instead of file:./local_modules/* (submodules are not in the build context):
# CI pins them to the submodule commits, the sed below maps any remaining file: dep to the
# "commit" dist-tag.

ARG NODE_ENV=production
ARG GIT_SHA=unknown
ARG BUILD_TIME=unknown

# Stage 1: all dependencies (tsx runs the server, vite builds the web app).
FROM node:22-alpine AS deps
WORKDIR /app
RUN apk add --no-cache python3 make g++
COPY package.json package-lock.json ./
RUN sed -r -i 's#"(@nodeknit/[^"]+)":\s*"file:[^"]+"#"\1": "commit"#g' package.json
# The auth token lives in .npmrc for the duration of the install only.
RUN --mount=type=secret,id=github_npm_token,required=false \
    --mount=type=cache,target=/root/.npm \
    set -eu; \
    printf "@nodeknit:registry=https://npm.pkg.github.com\n" > .npmrc; \
    if [ -s /run/secrets/github_npm_token ]; then \
        printf "//npm.pkg.github.com/:_authToken=%s\n" "$(cat /run/secrets/github_npm_token)" >> .npmrc; \
    fi; \
    npm install --no-audit --no-fund; \
    rm -f .npmrc

# Stage 2: client bundle + SSR renderer of the web app (web/dist is gitignored).
FROM deps AS web
COPY layers ./layers
RUN npm run build:frontend

# Stage 3: runtime.
FROM node:22-alpine AS release
WORKDIR /app

ARG NODE_ENV
ARG GIT_SHA
ARG BUILD_TIME
ENV NODE_ENV=${NODE_ENV}
ENV GIT_SHA=${GIT_SHA}
ENV BUILD_TIME=${BUILD_TIME}
ENV PORT=17280

# ffmpeg / ffprobe: video review (duration, storyboard, waveform, frames — services/video).
RUN apk add --no-cache ffmpeg

# package.json and node_modules come from `deps`; the source comes from the build context.
COPY . .
COPY --from=deps /app/package.json /app/package-lock.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=web /app/layers/app-openpost-web/web/dist ./layers/app-openpost-web/web/dist

# SQLite database and uploaded media.
VOLUME ["/app/data"]

EXPOSE 17280
CMD ["node_modules/.bin/tsx", "--tsconfig", "./tsconfig.runtime.json", "./index.ts"]
