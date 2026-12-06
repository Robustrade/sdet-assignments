// Carries an HTTP status code from the domain/application layer to the API error handler.
export class DomainError extends Error {
    constructor(message: string, public readonly statusCode = 400) { super(message); this.name = 'DomainError'; }
}
