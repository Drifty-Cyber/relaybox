<?php

namespace App\Delivery;

use App\Enums\AttemptOutcome;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Support\Facades\Http;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\StreamInterface;
use RuntimeException;
use Throwable;

/**
 * Sends one delivery attempt to an address that already passed UrlGuard.
 * The connection is pinned to that address, redirects are not followed and
 * only a bounded excerpt of the response is read.
 */
class HttpSender
{
    public function __construct(private readonly int $excerptBytes) {}

    /**
     * @param  array<string, string>  $headers
     */
    public function send(ResolvedTarget $target, string $body, array $headers, string $contentType, int $timeoutSeconds): SendResult
    {
        try {
            $response = Http::withHeaders($headers)
                ->withUserAgent('Relaybox/1.0')
                ->withBody($body, $contentType)
                ->timeout($timeoutSeconds)
                ->connectTimeout(min(5, $timeoutSeconds))
                ->withOptions($this->options($target))
                ->post($target->url);
        } catch (ConnectionException $e) {
            $timedOut = str_contains($e->getMessage(), 'cURL error 28') || stripos($e->getMessage(), 'timed out') !== false;

            return new SendResult(
                $timedOut ? AttemptOutcome::Timeout : AttemptOutcome::NetworkError,
                error: $this->clip($timedOut ? 'Timed out' : $e->getMessage()),
            );
        } catch (Throwable $e) {
            return new SendResult(AttemptOutcome::NetworkError, error: $this->clip($e->getMessage()));
        }

        $excerpt = $this->excerpt($response->toPsrResponse()->getBody());
        $status = $response->status();

        if ($status >= 200 && $status < 300) {
            return new SendResult(AttemptOutcome::Success, $status, null, $excerpt);
        }

        $error = ($status >= 300 && $status < 400) ? 'Redirect not followed' : 'HTTP '.$status;

        return new SendResult(AttemptOutcome::HttpError, $status, $error, $excerpt);
    }

    /** Hard ceiling on a receiver's response body; only an excerpt is kept. */
    public const MAX_RESPONSE_BYTES = 1024 * 1024;

    /**
     * Guzzle options for the cURL handler. CURLOPT_RESOLVE pins host:port to
     * the checked IP so no second DNS lookup can swap the address (DNS
     * rebinding). Do not add `stream`: it switches Guzzle to the stream
     * handler, which rejects cURL options. Guzzle 8 only accepts allow-listed
     * cURL options, so protocols and the body cap use its own request options.
     *
     * @return array<string, mixed>
     */
    public function options(ResolvedTarget $target): array
    {
        $tooLarge = fn () => new RuntimeException('Response too large');

        return [
            'allow_redirects' => false,
            'protocols' => ['http', 'https'],
            // An HTTP(S)_PROXY in the environment would connect somewhere other than the pinned IP.
            'proxy' => '',
            'curl' => [
                CURLOPT_RESOLVE => [$target->curlResolve()],
            ],
            'on_headers' => function (ResponseInterface $response) use ($tooLarge) {
                if ((int) $response->getHeaderLine('Content-Length') > self::MAX_RESPONSE_BYTES) {
                    throw $tooLarge();
                }
            },
            'progress' => function ($downloadTotal, $downloaded) use ($tooLarge) {
                if ($downloaded > self::MAX_RESPONSE_BYTES) {
                    throw $tooLarge();
                }
            },
        ];
    }

    private function excerpt(StreamInterface $stream): string
    {
        try {
            $data = '';
            while (! $stream->eof() && strlen($data) < $this->excerptBytes) {
                $chunk = $stream->read($this->excerptBytes - strlen($data));
                if ($chunk === '') {
                    break;
                }
                $data .= $chunk;
            }
            $stream->close();
        } catch (Throwable) {
            return '';
        }

        return mb_convert_encoding($data, 'UTF-8', 'UTF-8');
    }

    private function clip(string $message): string
    {
        return mb_substr($message, 0, 480);
    }
}
