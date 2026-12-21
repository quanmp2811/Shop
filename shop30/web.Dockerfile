FROM caddy:2-alpine
COPY shop30/web.Caddyfile /etc/caddy/Caddyfile
COPY index.html /srv/index.html
COPY pages /srv/pages
COPY images /srv/images
COPY scripts /srv/scripts
COPY styles /srv/styles
