import vm from 'node:vm';
import { errorMessage, isError } from '../errors.js';

describe('Error utils', () => {
  describe('isError', () => {
    it('recognises errors and their subclasses', () => {
      class CustomError extends Error {}

      expect(isError(new Error('boom'))).toBe(true);
      expect(isError(new RangeError('boom'))).toBe(true);
      expect(isError(new CustomError('boom'))).toBe(true);
    });

    // Errors thrown by Node.js itself come from another realm when the code
    // runs inside a vm context, as it does under Jest.
    it('recognises an error from another realm', () => {
      const foreign: unknown = vm.runInNewContext('new TypeError("from elsewhere")');

      expect(foreign instanceof Error).toBe(false);
      expect(isError(foreign)).toBe(true);
      expect(errorMessage(foreign)).toBe('from elsewhere');
    });

    it('recognises an object shaped like an error', () => {
      // What a DOMException from another realm looks like on Node.js 22.13.
      const timeout = { name: 'TimeoutError', message: 'The operation was aborted due to timeout' };

      expect(isError(timeout)).toBe(true);
      expect(errorMessage(timeout)).toBe('The operation was aborted due to timeout');
    });

    it.each([undefined, null, 'text', 42, true, {}, [], { message: 'no name' }, { name: 'NoMessage' }, { name: 1, message: 2 }])(
      'does not take %p for an error',
      value => {
        expect(isError(value)).toBe(false);
      }
    );
  });

  describe('errorMessage', () => {
    it('gives the message of an error', () => {
      expect(errorMessage(new Error('boom'))).toBe('boom');
    });

    it('turns anything else into text', () => {
      expect(errorMessage('plain')).toBe('plain');
      expect(errorMessage(42)).toBe('42');
      expect(errorMessage(undefined)).toBe('undefined');
      expect(errorMessage(null)).toBe('null');
    });
  });
});
