/** An expected problem with a message for the user. `data` lets a client react, e.g. upload what is missing. */
export class DomainError extends Error {
  constructor(public status: 400 | 401 | 403 | 404 | 409 | 429 | 503, message: string, public data: Record<string, unknown> = {}) {
    super(message);
  }
}
