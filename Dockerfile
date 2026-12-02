# Imagem de produção do ClosrFlow (uma instância por clínica; dados em /app/data).
# Imagem completa: traz git, usado pelo npm para a dependência libsignal (vem do GitHub)
FROM node:22-bookworm AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev

# Imagem completa do Node: já traz python3 (usado por server/doc_engine.py para gerar
# documentos) e certificados, sem precisar de apt-get no build.
FROM node:22-bookworm
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4180 TZ=America/Sao_Paulo
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/server ./server
COPY --from=build /app/public ./public
RUN mkdir -p /app/data && chown -R node:node /app
USER node
EXPOSE 4180
VOLUME ["/app/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4180/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Rode com init (docker run --init / "init: true" no compose) para encerrar processos corretamente.
CMD ["node", "--no-warnings", "server/index.mjs"]
