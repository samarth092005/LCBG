FROM node:20-alpine AS builder

WORKDIR /app

COPY package.json tsconfig.json vite.config.ts index.html ./
COPY public ./public
COPY src ./src

RUN npm install && npm run build

FROM nginx:1.27-alpine

COPY --from=builder /app/dist /usr/share/nginx/html
EXPOSE 5173
CMD ["sh", "-c", "sed -i 's/listen  *80;/listen 5173;/' /etc/nginx/conf.d/default.conf && nginx -g 'daemon off;'"]
