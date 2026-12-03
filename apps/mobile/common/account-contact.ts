export function maskEmail(email: string | null) {
  if (!email) return '未绑定';
  const separator = email.indexOf('@');
  return separator > 0
    ? email.slice(0, 1) + '***' + email.slice(separator)
    : '已绑定';
}
