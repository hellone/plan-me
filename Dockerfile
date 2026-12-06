FROM node:22-alpine
ENV NODE_ENV=production \
    PORT=3000 \
    DB_FILE=/data/planning.db \
    TZ=Europe/Paris
RUN apk add --no-cache tzdata
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY public ./public
RUN mkdir -p /data && chown -R node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- "http://127.0.0.1:3000${BASE_PATH}/api/health" || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.js"]
