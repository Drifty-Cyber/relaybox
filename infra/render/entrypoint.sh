#!/bin/sh
# Prepares the Relaybox container, then hands off to supervisord.
# Never drops anything: it only creates the schema if missing and runs forward migrations.
set -eu

cd /app

# Render's generateValue yields base64 of 32 random bytes with no prefix; Laravel wants "base64:".
if [ -z "${APP_KEY:-}" ]; then
    echo "APP_KEY is not set" >&2
    exit 1
fi
case "$APP_KEY" in
    base64:*) ;;
    *) APP_KEY="base64:$APP_KEY"; export APP_KEY ;;
esac

# Bake the environment into the config cache; php-fpm and the workers read it from there.
php artisan config:clear >/dev/null
php artisan config:cache
php artisan route:cache
php artisan event:cache

php artisan relay:ensure-schema
php artisan migrate --force --no-interaction

# nginx listens on the port Render assigns.
PORT="${PORT:-10000}"
export PORT
envsubst '${PORT}' < /etc/nginx/relaybox.conf.template > /etc/nginx/conf.d/relaybox.conf

chown -R www-data:www-data storage bootstrap/cache

exec "$@"
