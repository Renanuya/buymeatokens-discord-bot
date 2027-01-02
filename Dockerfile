FROM node:26-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY assets/*.png assets/*.gif ./assets/
USER node
ENV NODE_ENV=production
CMD ["node", "src/index.js"]
