FROM node:22-alpine
WORKDIR /app
COPY apps/api-gateway/src ./src
CMD ["node","src/main.mjs"]
