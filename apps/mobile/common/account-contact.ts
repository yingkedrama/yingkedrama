export function maskPhone(phone: string | null) {
  if (!phone) return '未绑定';
  return phone.slice(0, 4) + '****' + phone.slice(-4);
}

export function maskEmail(email: string | null) {
  if (!email) return '未绑定';
  const separator = email.indexOf('@');
  return separator > 0
    ? email.slice(0, 1) + '***' + email.slice(separator)
    : '已绑定';
}
