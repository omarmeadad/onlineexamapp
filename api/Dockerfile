FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
# onnxruntime-node ships CPU binaries; never try to fetch the optional CUDA ones.
ENV ONNXRUNTIME_NODE_INSTALL_CUDA=skip
COPY package*.json ./
RUN npm ci
COPY . .
RUN npx prisma generate && npm run build
EXPOSE 4000
# Apply migrations + grants, load demo data (idempotent), then start.
CMD ["sh", "-c", "npm run db:migrate && npm run db:seed && node dist/server.js"]
