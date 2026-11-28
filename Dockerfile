FROM node:24-slim
ENV CI=1
WORKDIR /app
RUN npm install -g pnpm@9.15.9
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build && mkdir -p .cache .data && chown -R node:node .cache .data
USER node
# node directly, not pnpm, so it receives SIGTERM and can finish its work.
CMD ["node", "--import", "tsx", "apps/server/src/main.ts"]
