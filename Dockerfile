FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY assets/roles-banner.png ./assets/
USER node
ENV NODE_ENV=production
CMD ["node", "src/index.js"]
