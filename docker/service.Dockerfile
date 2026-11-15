FROM node:22-alpine AS build
WORKDIR /workspace
RUN npm install -g pnpm@11.20.0
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build
FROM node:22-alpine
WORKDIR /workspace
ENV NODE_ENV=production
COPY --from=build /workspace /workspace
ARG SERVICE
ENV SERVICE=${SERVICE}
CMD ["sh", "-c", "exec node services/${SERVICE}-service/dist/main.js"]
