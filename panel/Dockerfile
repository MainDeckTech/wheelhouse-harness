FROM node:22-alpine
WORKDIR /panel
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
EXPOSE 5270
CMD ["node", "server.mjs"]
