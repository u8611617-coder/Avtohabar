FROM oven/bun:1
WORKDIR /app
COPY package.json ./
RUN bun install --production
COPY tsconfig.json ./
COPY src ./src
CMD ["bun", "src/railway/main.ts"]
