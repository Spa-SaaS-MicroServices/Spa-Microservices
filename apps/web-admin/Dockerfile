FROM node:22-alpine AS build
WORKDIR /workspace
RUN npm install -g pnpm@11.20.0
COPY . .
RUN pnpm install --frozen-lockfile && pnpm --filter @spa/web-admin build
FROM nginx:1.27-alpine
COPY apps/web-admin/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /workspace/apps/web-admin/dist /usr/share/nginx/html
