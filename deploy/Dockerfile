# Imagen del backend Prisma (§12). Contexto = raíz del repo (ver
# docker-compose.yml): el server espera ../src/assets para /static.
FROM node:24-bookworm-slim

WORKDIR /repo/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev
COPY server ./
COPY src/assets /repo/src/assets

EXPOSE 3000
CMD ["node", "index.js"]
