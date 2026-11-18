export class HttpError extends Error {
  constructor(status, code, message, fields) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

export function handleError(error, _request, response, next) {
  if (response.headersSent) return next(error);

  if (error instanceof HttpError) {
    const { status, code, message, fields } = error;
    return response.status(status).json({ error: { code, message, fields } });
  }

  if (error.type === 'entity.parse.failed') {
    return response.status(400).json({
      error: { code: 'INVALID_JSON', message: 'Не удалось прочитать данные запроса.' },
    });
  }

  if (error.type === 'entity.too.large') {
    return response.status(413).json({
      error: { code: 'BODY_TOO_LARGE', message: 'Данные запроса слишком большие.' },
    });
  }

  const unavailable = ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', '57P01', '57P02', '57P03'].includes(error.code)
    || /^08[0-9A-Z]{3}$/.test(error.code ?? '');
  console.error('Ошибка обработки запроса.', error.code ?? error.name);
  if (unavailable) {
    return response.status(503).json({
      error: { code: 'DATABASE_UNAVAILABLE', message: 'База данных временно недоступна.' },
    });
  }
  return response.status(500).json({
    error: { code: 'INTERNAL_ERROR', message: 'Не удалось выполнить запрос. Попробуйте позже.' },
  });
}
