// Errors that map to an HTTP status and a stable code the clients (core's local adapters) switch on.
export class ApiError extends Error {
  readonly status: 400 | 401 | 404 | 409 | 413 | 502 | 507; // 502: chain mode, the node failed
  readonly code: string;
  constructor(status: ApiError["status"], code: string, message?: string) {
    super(message ?? code);
    this.status = status;
    this.code = code;
  }
}
