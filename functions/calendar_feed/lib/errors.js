'use strict';

/** An answer for the caller. `extra` is added to the JSON. */
class ApiError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

module.exports = { ApiError };
