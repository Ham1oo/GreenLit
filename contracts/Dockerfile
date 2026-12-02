FROM node:24.22.1-bookworm-slim
WORKDIR /app
RUN npm install -g pnpm@10.30.3
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY hardhat.config.ts tsconfig.json ./
COPY contracts ./contracts
COPY test ./test
COPY scripts ./scripts
RUN pnpm exec hardhat compile
CMD ["pnpm", "exec", "hardhat", "node", "--hostname", "0.0.0.0", "--port", "8545"]
