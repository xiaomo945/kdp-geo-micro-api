FROM node:20-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY apify ./apify
COPY .actor ./.actor
CMD ["node", "apify/main.mjs"]
