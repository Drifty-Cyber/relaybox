<?php

namespace App\Webhooks;

use RuntimeException;

/**
 * Thrown when an inbound webhook fails verification. The message is for logs
 * only; the HTTP response never says which check failed.
 */
final class InvalidSignature extends RuntimeException {}
