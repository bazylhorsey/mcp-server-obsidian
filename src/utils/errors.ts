/**
 * Error helpers.
 */

import { types } from 'node:util';

/**
 * True for any error object, including one from another realm. Node's own
 * `fetch` and `fs` errors look foreign from inside a vm context, where
 * `instanceof Error` is false for them, and a foreign `DOMException` (the
 * timeout of a `fetch`) is not a native error either on older Node.js 22
 * releases. Anything with a name and a message is treated as an error.
 */
export function isError(value: unknown): value is Error {
  if (value instanceof Error || types.isNativeError(value)) {
    return true;
  }
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { name?: unknown }).name === 'string' &&
    typeof (value as { message?: unknown }).message === 'string'
  );
}

/**
 * The message of an error, or the value itself as text.
 */
export function errorMessage(value: unknown): string {
  return isError(value) ? value.message : String(value);
}
