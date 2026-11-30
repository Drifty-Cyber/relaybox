# Relaybox API for a single Render web service: nginx + php-fpm (HTTP on $PORT),
# one queue worker and the scheduler (relay:pump), supervised in one container.
# Build context is the repository root (Render: Dockerfile path infra/render/Dockerfile,
# Docker context ".").
FROM php:8.4-fpm-bookworm

RUN apt-get update \
    && apt-get install -y --no-install-recommends nginx supervisor gettext-base libpq-dev unzip git ca-certificates \
    && docker-php-ext-install pdo_pgsql pcntl opcache \
    && pecl install redis && docker-php-ext-enable redis \
    && apt-get purge -y --auto-remove git \
    && rm -rf /var/lib/apt/lists/* /tmp/pear

COPY --from=composer:2 /usr/bin/composer /usr/bin/composer

WORKDIR /app
COPY api/composer.json api/composer.lock ./
RUN composer install --no-dev --no-scripts --no-interaction --prefer-dist --no-progress
COPY api/ ./
RUN rm -f .env && composer dump-autoload --optimize --no-dev \
    && php artisan package:discover --ansi \
    && mkdir -p storage/framework/cache storage/framework/views storage/framework/sessions storage/logs bootstrap/cache \
    && chown -R www-data:www-data storage bootstrap/cache

COPY infra/render/php.ini /usr/local/etc/php/conf.d/zz-relaybox.ini
COPY infra/render/php-fpm.conf /usr/local/etc/php-fpm.d/zz-relaybox.conf
COPY infra/render/nginx.conf.template /etc/nginx/relaybox.conf.template
COPY infra/render/supervisord.conf /etc/supervisor/conf.d/relaybox.conf
COPY infra/render/entrypoint.sh /usr/local/bin/relaybox-entrypoint
RUN chmod +x /usr/local/bin/relaybox-entrypoint && rm -f /etc/nginx/sites-enabled/default

ENV APP_ENV=production \
    APP_DEBUG=false \
    LOG_CHANNEL=stderr \
    PORT=10000

EXPOSE 10000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s CMD php -r 'exit(@file_get_contents("http://127.0.0.1:".getenv("PORT")."/up") === false ? 1 : 0);'

ENTRYPOINT ["relaybox-entrypoint"]
CMD ["supervisord", "-n", "-c", "/etc/supervisor/supervisord.conf"]
