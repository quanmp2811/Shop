FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY shop30/api/package.json shop30/api/package-lock.json ./
RUN npm ci --omit=dev
COPY shop30/api/ ./
COPY scripts/google-sheets-config.js ./google-sheets-config.js
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=5s --retries=5 CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1
CMD ["node", "server.js"]
