# Small production image for Cloud Run. Node 22+ runs the .ts files directly (type stripping).
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
USER node
EXPOSE 8080
CMD ["node", "src/server.ts"]
