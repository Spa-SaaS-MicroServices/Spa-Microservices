FROM node:22-alpine AS build
WORKDIR /workspace
RUN npm install -g pnpm@11.20.0
COPY . .
RUN pnpm install --frozen-lockfile && pnpm --filter @spa/web-client build
FROM nginx:1.27-alpine
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /workspace/apps/web-client/dist /usr/share/nginx/html
