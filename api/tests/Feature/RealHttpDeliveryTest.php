<?php

use App\Delivery\HttpSender;
use App\Delivery\ResolvedTarget;
use App\Enums\AttemptOutcome;
use Symfony\Component\Process\Process;

/*
 * These tests use a real socket and the real cURL handler (no Http::fake),
 * against a PHP built-in server on loopback. They prove the client options
 * are accepted by cURL and that the connection really goes to the pinned IP.
 */

beforeEach(function () {
    $dir = sys_get_temp_dir().DIRECTORY_SEPARATOR.'relaybox-receiver-'.bin2hex(random_bytes(4));
    mkdir($dir);
    file_put_contents($dir.'/index.php', <<<'PHP'
        <?php
        $path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
        if ($path === '/redirect') { header('Location: http://169.254.169.254/'); http_response_code(302); exit; }
        if ($path === '/big') { http_response_code(500); echo str_repeat('y', 50000); exit; }
        header('Content-Type: application/json');
        echo json_encode(['host' => $_SERVER['HTTP_HOST'] ?? null, 'sig' => $_SERVER['HTTP_RELAYBOX_SIGNATURE'] ?? null, 'body' => file_get_contents('php://input')]);
        PHP);

    $socket = stream_socket_server('tcp://127.0.0.1:0');
    $this->port = (int) substr(strrchr(stream_socket_get_name($socket, false), ':'), 1);
    fclose($socket);

    $this->server = new Process([PHP_BINARY, '-S', '127.0.0.1:'.$this->port, '-t', $dir]);
    $this->server->start();
    $this->dir = $dir;

    $deadline = microtime(true) + 5;
    while (microtime(true) < $deadline && ! @fsockopen('127.0.0.1', $this->port)) {
        usleep(50_000);
    }
});

afterEach(function () {
    $this->server->stop();
    array_map('unlink', glob($this->dir.'/*'));
    rmdir($this->dir);
});

function sendTo(string $host, int $port, string $path, string $ip = '127.0.0.1')
{
    $target = new ResolvedTarget("http://$host:$port$path", $host, $port, $ip);

    return app(HttpSender::class)->send($target, '{"id":"evt_real"}', ['Relaybox-Signature' => 't=1,v1=abc'], 'application/json', 5);
}

it('delivers over a real connection with the cURL options accepted', function () {
    $result = sendTo('127.0.0.1', $this->port, '/hook');

    expect($result->outcome)->toBe(AttemptOutcome::Success)
        ->and(json_decode($result->responseExcerpt, true))->toMatchArray(['body' => '{"id":"evt_real"}', 'sig' => 't=1,v1=abc']);
});

it('connects to the pinned IP even when the hostname does not resolve, keeping the Host header', function () {
    // .invalid never resolves in DNS; only CURLOPT_RESOLVE can make this work.
    $result = sendTo('pinned.relaybox.invalid', $this->port, '/hook');

    expect($result->outcome)->toBe(AttemptOutcome::Success)
        ->and(json_decode($result->responseExcerpt, true)['host'])->toBe('pinned.relaybox.invalid:'.$this->port);
});

it('does not follow a real redirect', function () {
    $result = sendTo('127.0.0.1', $this->port, '/redirect');

    expect($result->outcome)->toBe(AttemptOutcome::HttpError)
        ->and($result->statusCode)->toBe(302)
        ->and($result->error)->toBe('Redirect not followed');
});

it('keeps only an excerpt of a large response', function () {
    $result = sendTo('127.0.0.1', $this->port, '/big');

    expect($result->statusCode)->toBe(500)->and(strlen($result->responseExcerpt))->toBe(2048);
});
