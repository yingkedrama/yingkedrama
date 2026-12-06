export class ApiError extends Error {
  constructor(
    public status:
      | 400
      | 401
      | 403
      | 404
      | 405
      | 408
      | 409
      | 410
      | 413
      | 429
      | 502
      | 503,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
export const requireRow = <T>(
  row: T | undefined,
  message = '记录不存在',
): T => {
  if (!row) throw new ApiError(404, 'NOT_FOUND', message);
  return row;
};
export const conflict = () =>
  new ApiError(409, 'VERSION_CONFLICT', '内容已发生变化，请刷新后重试');
