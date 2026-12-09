ARG NODE_IMAGE=node:24.15.0-alpine@sha256:d1b3b4da11eefd5941e7f0b9cf17783fc99d9c6fc34884a665f40a06dbdfc94f

FROM ${NODE_IMAGE} AS prepare
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js ./

FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=prepare /app/node_modules ./node_modules
COPY --from=prepare /app/server.js ./server.js
USER node
EXPOSE 8080
CMD ["node", "server.js"]
