import { logger as defaultLogger } from '../utils/logger.js';

const errorHandler = (err, req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }

  const requestId = req?.requestId;
  const log = req?.log || defaultLogger;

  if (err?.type === 'entity.too.large') {
    return res.status(413).json({
      success: false,
      message: 'Request payload is too large',
      ...(requestId && { requestId }),
    });
  }

  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({
      success: false,
      message: 'Malformed JSON payload',
      ...(requestId && { requestId }),
    });
  }

  if (err?.name === 'MulterError') {
    const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? 'Uploaded file exceeds the maximum allowed size'
        : 'Invalid file upload';
    return res.status(status).json({
      success: false,
      message,
      ...(requestId && { requestId }),
    });
  }

  const explicitStatus = err?.status || err?.statusCode;
  if (typeof explicitStatus === 'number' && explicitStatus >= 400 && explicitStatus < 500) {
    return res.status(explicitStatus).json({
      success: false,
      message: err.expose ? err.message : 'Bad request',
      ...(requestId && { requestId }),
    });
  }

  log.error('unhandled_request_error', {
    requestId,
    error: err,
  });

  return res.status(500).json({
    success: false,
    message: 'Internal server error',
    ...(requestId && { requestId }),
  });
};

export { errorHandler };
export default errorHandler;
